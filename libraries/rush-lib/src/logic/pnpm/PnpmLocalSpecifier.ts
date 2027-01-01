// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import * as os from 'node:os';
import * as path from 'node:path';

import * as semver from 'semver';

import { FileSystem, Path } from '@rushstack/node-core-library';

import type { RushConfiguration } from '../../api/RushConfiguration';
import type { RushConfigurationProject } from '../../api/RushConfigurationProject';
import type { Subspace } from '../../api/Subspace';
import { InstallHelpers } from '../installManager/InstallHelpers';
import { getRealFolder } from './PnpmLinkExclusion';

function getPnpmRealPath(folder: string, pnpmVersion: string): string {
  const physical: string = getRealFolder(folder);
  // From 12.19 PNPM restores the mapped drive letter but keeps resolved junctions and folder casing.
  if (
    process.platform === 'win32' &&
    physical.startsWith('\\\\') &&
    /^[a-z]:[\\/]/i.test(folder) &&
    semver.gte(pnpmVersion, '12.19.0')
  ) {
    const driveRoot: string = path.parse(folder).root.toUpperCase();
    const share: string = getRealFolder(driveRoot);
    return Path.isUnderOrEqual(physical, share)
      ? path.join(driveRoot, path.relative(share, physical))
      : folder;
  }
  return physical;
}

// PNPM canonicalizes its working directory, but keeps the spelling of the importer and link target.
const realWorkspaceRoots: WeakMap<Subspace, string> = new WeakMap();

export function getPnpmProjectPaths(
  project: RushConfigurationProject,
  subspace: Subspace,
  isV6: boolean
): { workspaceRoot: string; projectFolder: string } {
  const cwd: string = subspace.getSubspaceTempFolderPath();
  if (isV6) {
    return { workspaceRoot: cwd, projectFolder: project.projectFolder };
  }
  let workspaceRoot: string | undefined = realWorkspaceRoots.get(subspace);
  if (!workspaceRoot) {
    const { rushJsonFolder, packageManagerToolVersion } = project.rushConfiguration;
    if (FileSystem.exists(cwd)) {
      workspaceRoot = getPnpmRealPath(cwd, packageManagerToolVersion);
      realWorkspaceRoots.set(subspace, workspaceRoot);
    } else {
      // Standalone checks can run before Rush creates the temporary workspace.
      workspaceRoot = path.resolve(
        getPnpmRealPath(rushJsonFolder, packageManagerToolVersion),
        path.relative(rushJsonFolder, cwd)
      );
    }
  }
  return {
    workspaceRoot,
    projectFolder: path.resolve(workspaceRoot, path.relative(cwd, project.projectFolder))
  };
}

export function getPnpmHomeFolder(rushConfiguration: RushConfiguration): string {
  // PNPM resolves "~/" against the home directory in the environment Rush passes to it.
  const environment: NodeJS.ProcessEnv = InstallHelpers.getPackageManagerEnvironment(rushConfiguration, {
    suppressOutput: true
  });
  const isWindows: boolean = process.platform === 'win32';
  const homeVariable: string = isWindows ? 'USERPROFILE' : 'HOME';
  const name: string | undefined = Object.keys(environment).find(
    (key) => (isWindows ? key.toUpperCase() : key) === homeVariable
  );
  return (name && environment[name]) || os.homedir();
}

// After a protocol, PNPM strips leading slashes before a drive, dot or tilde; otherwise it keeps one.
function normalizePnpmLocalPath(target: string): string {
  const forward: string = Path.convertToSlashes(target);
  const trimmed: string = forward.replace(/^\/+/, '');
  return trimmed === forward || /^(?:[a-z]:|[.~])/i.test(trimmed) ? trimmed : `/${trimmed}`;
}

export function linkTargetMatches(
  projectFolder: string,
  homeFolder: string,
  specifier: string,
  resolution: string,
  isPnpm12: boolean
): boolean {
  // PNPM 12 ignores drive-letter case, not folder case.
  const normalizeDrive = (resolved: string): string =>
    isPnpm12 && process.platform === 'win32'
      ? resolved.replace(/^[a-z]:/, (drive) => drive.toUpperCase())
      : resolved;
  let declared: string = normalizePnpmLocalPath(specifier.slice(5));
  const recorded: string = resolution.slice(5);
  if (isPnpm12) {
    // A drive after "~/" can remain in the specifier, but PNPM resolves it without the home prefix.
    declared = declared.replace(/^~\/(?=[a-z]:(?:\/|$))/i, '');
  }
  // Only the declaration expands "~/" -- a recorded "~/x" can come from a literal "./~/x".
  const expected: string = declared.startsWith('~/')
    ? path.resolve(homeFolder, declared.slice(2))
    : path.resolve(projectFolder, declared);
  const actual: string = path.resolve(projectFolder, isPnpm12 ? Path.convertToSlashes(recorded) : recorded);
  return normalizeDrive(expected) === normalizeDrive(actual);
}

function rebaseEarlyPnpm12Override(target: string, workspaceRoot: string, projectFolder: string): string {
  const isWindows: boolean = process.platform === 'win32';
  const specifier: string = isWindows ? Path.convertToSlashes(target) : target;
  if (path.isAbsolute(target) && (!isWindows || path.parse(target).root.length > 1)) {
    return specifier;
  }

  // Before 12.6 PNPM dropped "." components but preserved ".." in the importer specifier.
  const parts: string[] = specifier.split('/').filter((part) => part !== '' && part !== '.');
  if (specifier.startsWith('/')) {
    // For a rooted Windows path without a drive, PNPM compares components case-sensitively.
    const projectParts: string[] = projectFolder.slice(path.parse(projectFolder).root.length).split(path.sep);
    let shared: number = 0;
    while (shared < projectParts.length && projectParts[shared] === parts[shared]) {
      shared++;
    }
    return [...projectParts.slice(shared).map(() => '..'), ...parts.slice(shared)].join('/');
  }
  const prefix: string = Path.convertToSlashes(path.relative(projectFolder, workspaceRoot));
  return [prefix, ...parts].filter(Boolean).join('/');
}

function normalizePnpm12OverridePath(target: string, pnpmVersion: string): string {
  // Joining "." drops trailing separators except at a native root.
  if (target.startsWith('~/')) {
    if (semver.lt(pnpmVersion, '12.23.0')) {
      return path.posix.join(target, '.');
    }
    // From 12.23 PNPM joins the normalized remainder to "~", unless it is already absolute.
    target = target.slice(2);
    if (target.startsWith('/')) {
      return path.posix.join(target, '.');
    }
    if (!path.isAbsolute(target)) {
      const relativeTarget: string = path.posix.join(target, '.');
      return relativeTarget === '.' ? '~/' : `~/${relativeTarget}`;
    }
  }
  return Path.convertToSlashes(path.join(target, '.'));
}

/** Render a workspace-relative override or local catalog entry as PNPM sees it in the importer. */
export function rebasePnpmLocalSpecifier(
  specifier: string,
  project: RushConfigurationProject,
  subspace: Subspace,
  isV6: boolean
): string {
  const pnpmVersion: string = project.rushConfiguration.packageManagerToolVersion;
  // Starting with 12.6 PNPM recognizes Windows roots and separators even on POSIX.
  const portablePaths: boolean = semver.gte(pnpmVersion, '12.6.0');
  const earlyPnpm12: boolean = !portablePaths && semver.gte(pnpmVersion, '12.0.0');
  const supportsBarePaths: boolean = !earlyPnpm12 && semver.gte(pnpmVersion, '11.27.1');
  const { isAbsolute, sep } = portablePaths ? path.win32 : path;
  const isBarePath: boolean =
    supportsBarePaths && (specifier[0] === '.' || specifier[0] === '/' || specifier[0] === sep);
  if (!isBarePath && !specifier.startsWith('file:') && !specifier.startsWith('link:')) {
    return specifier;
  }
  const protocol: string = isBarePath ? '' : specifier.slice(0, 5);
  let target: string = specifier.slice(protocol.length);
  if (portablePaths) {
    target = isBarePath ? Path.convertToSlashes(target) : normalizePnpmLocalPath(target);
  }
  // PNPM 8 joins even absolute link: targets to the workspace root.
  const legacyLink: boolean = protocol === 'link:' && isV6;
  if (
    !earlyPnpm12 &&
    ((!legacyLink && isAbsolute(target)) || (supportsBarePaths && /^~[\\/]/.test(target)))
  ) {
    if (portablePaths) {
      return protocol + normalizePnpm12OverridePath(target, pnpmVersion);
    }
    return isBarePath ? Path.convertToSlashes(target) : specifier;
  }
  const { workspaceRoot, projectFolder } = getPnpmProjectPaths(project, subspace, isV6);
  if (earlyPnpm12) {
    return protocol + rebaseEarlyPnpm12Override(target, workspaceRoot, projectFolder);
  }
  const absoluteTarget: string = path.join(workspaceRoot, target);
  // PNPM 8 records an absolute native path for file: overrides, unlike PNPM 9+.
  if (protocol === 'file:' && isV6) {
    return `file:${absoluteTarget}`;
  }
  const relative: string = path.relative(projectFolder, absoluteTarget).replace(/[\\/]+/g, '/');
  if (portablePaths && !relative) {
    return `${protocol}.`;
  }
  if (isBarePath && !relative.startsWith('.')) {
    // A bare child path needs "./" so it cannot be read as a hosted Git shorthand.
    return relative ? `./${relative}` : '.';
  }
  return protocol + relative;
}

/** The directory PNPM links, before following any symlinks in the target. */
export function getPnpmLinkTarget(
  project: RushConfigurationProject,
  link: string,
  fromWorkspace: boolean
): string {
  const { rushConfiguration, subspace } = project;
  const isV6: boolean = semver.major(rushConfiguration.packageManagerToolVersion) === 8;
  const specifier: string = fromWorkspace ? rebasePnpmLocalSpecifier(link, project, subspace, isV6) : link;
  const target: string = normalizePnpmLocalPath(specifier.slice('link:'.length));
  return target.startsWith('~/')
    ? path.resolve(getPnpmHomeFolder(rushConfiguration), target.slice(2))
    : path.resolve(getPnpmProjectPaths(project, subspace, isV6).projectFolder, target);
}
