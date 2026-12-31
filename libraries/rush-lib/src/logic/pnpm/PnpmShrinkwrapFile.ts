// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import { realpathSync } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import crypto from 'node:crypto';

import * as semver from 'semver';
import type {
  ProjectId,
  Lockfile,
  PatchFile,
  PackageSnapshot,
  ProjectSnapshot,
  LockfileFileV9,
  ResolvedDependencies
} from '@pnpm/lockfile.types-900';

import {
  FileSystem,
  AlreadyReportedError,
  Import,
  Objects,
  Path,
  type IPackageJson,
  InternalError
} from '@rushstack/node-core-library';
import { Colorize, type ITerminal } from '@rushstack/terminal';
import type { IReadonlyLookupByPath } from '@rushstack/lookup-by-path';

import { BaseShrinkwrapFile } from '../base/BaseShrinkwrapFile';
import { DependencySpecifier } from '../DependencySpecifier';
import type { RushConfiguration } from '../../api/RushConfiguration';
import type { IShrinkwrapFilePolicyValidatorOptions } from '../policy/ShrinkwrapFilePolicy';
import { PnpmLockfileEditor, type IPnpmYamlCodec } from './PnpmLockfileEditor';
import { RushConstants } from '../RushConstants';
import { InstallHelpers } from '../installManager/InstallHelpers';
import type { IExperimentsJson } from '../../api/ExperimentsConfiguration';
import { DependencyType, type PackageJsonDependency, PackageJsonEditor } from '../../api/PackageJsonEditor';
import type { RushConfigurationProject } from '../../api/RushConfigurationProject';
import { type IPnpmHookProcessOptions, PnpmfileConfiguration } from './PnpmfileConfiguration';
import { PnpmProjectShrinkwrapFile } from './PnpmProjectShrinkwrapFile';
import type { PackageManagerOptionsConfigurationBase } from '../base/BasePackageManagerOptionsConfiguration';
import { PnpmOptionsConfiguration } from './PnpmOptionsConfiguration';
import { getPatchFileHash, getPnpm9PatchHash } from './RushPnpmSyncState';
import {
  getEffectivePatchedDependencies,
  getEffectivePnpmCatalogs,
  getEffectivePnpmOptions,
  type IPnpmPatchSettings,
  mayIncludePatchedDependencies,
  type PnpmCatalogs
} from './EffectivePnpmOptions';
import { tryGetPnpmCatalogVersion, tryResolvePnpmCatalogReference } from './PnpmCatalogReference';
import {
  getPnpmInstallSettingsAsync,
  getPnpmLinkSettingsAsync,
  type IPnpmInstallSettings,
  type PnpmLinkExclusion
} from './PnpmLinkExclusion';
import { PnpmOverrides, type ResolvePnpmOverride } from './PnpmOverrides';
import type { IPnpmfile } from './IPnpmfile';
import { loadPnpmfileAsync } from './loadPnpmfileAsync';
import type { Subspace } from '../../api/Subspace';
import { CustomTipId, type CustomTipsConfiguration } from '../../api/CustomTipsConfiguration';
import { convertLockfileV9ToLockfileObject } from './PnpmShrinkWrapFileConverters';

const pnpmKitV8: typeof import('@rushstack/rush-pnpm-kit-v8') = Import.lazy(
  '@rushstack/rush-pnpm-kit-v8',
  require
);
const pnpmKitV9: typeof import('@rushstack/rush-pnpm-kit-v9') = Import.lazy(
  '@rushstack/rush-pnpm-kit-v9',
  require
);

export enum ShrinkwrapFileMajorVersion {
  V6 = 6,
  V9 = 9
}

export interface IPeerDependenciesMetaYaml {
  optional?: boolean;
}
export interface IDependenciesMetaYaml {
  injected?: boolean;
}

export type IPnpmV7VersionSpecifier = string;
export interface IPnpmV8VersionSpecifier {
  version: string;
  specifier: string;
}
export type IPnpmV9VersionSpecifier = string;
export type IPnpmVersionSpecifier =
  | IPnpmV7VersionSpecifier
  | IPnpmV8VersionSpecifier
  | IPnpmV9VersionSpecifier;

export interface IPnpmShrinkwrapDependencyYaml extends Omit<PackageSnapshot, 'resolution'> {
  resolution: {
    /** The directory this package should clone, for injected dependencies */
    directory?: string;
    /** The hash of the tarball, to ensure archive integrity */
    integrity?: string;
    /** The name of the tarball, if this was from a TGZ file */
    tarball?: string;
  };
}

export type IPnpmShrinkwrapImporterYaml = ProjectSnapshot;

export interface IPnpmShrinkwrapYaml extends Lockfile {
  /**
   * This interface represents the raw pnpm-lock.YAML file
   * Example:
   *  {
   *    "dependencies": {
   *      "@rush-temp/project1": "file:./projects/project1.tgz"
   *    },
   *    "packages": {
   *      "file:projects/library1.tgz": {
   *        "dependencies: {
   *          "markdown": "0.5.0"
   *        },
   *        "name": "@rush-temp/library1",
   *        "resolution": {
   *          "tarball": "file:projects/library1.tgz"
   *        },
   *        "version": "0.0.0"
   *      },
   *      "markdown/0.5.0": {
   *        "resolution": {
   *          "integrity": "sha1-KCBbVlqK51kt4gdGPWY33BgnIrI="
   *        }
   *      }
   *    },
   *    "registry": "http://localhost:4873/",
   *    "shrinkwrapVersion": 3,
   *    "specifiers": {
   *      "@rush-temp/project1": "file:./projects/project1.tgz"
   *    }
   *  }
   */
  /** The list of resolved version numbers for direct dependencies */
  dependencies?: Record<string, string>;
  /** The list of specifiers used to resolve direct dependency versions */
  specifiers?: Record<string, string>;
  /** URL of the registry which was used */
  registry?: string;
}

export interface ILoadFromStringOptions {
  subspaceHasNoProjects: boolean;
}

export interface ILoadFromFileOptions extends ILoadFromStringOptions {
  withCaching?: boolean;
}

export function parsePnpm9DependencyKey(
  dependencyName: string,
  versionSpecifier: IPnpmVersionSpecifier
): DependencySpecifier | undefined {
  if (!versionSpecifier) {
    return undefined;
  }

  const dependencyKey: string = normalizePnpmVersionSpecifier(versionSpecifier);

  // Example: file:projects/project2
  // Example: project-2@file:projects/project2
  // Example: link:../projects/project1
  if (/(file|link):/.test(dependencyKey)) {
    // If it starts with an NPM scheme such as "file:projects/my-app.tgz", we don't support that
    return undefined;
  }

  const { peersIndex } = pnpmKitV9.dependencyPath.indexOfPeersSuffix(dependencyKey);
  if (peersIndex !== -1) {
    // Remove peer suffix
    const key: string = dependencyKey.slice(0, peersIndex);

    // Example: 7.26.0
    if (semver.valid(key)) {
      return DependencySpecifier.parseWithCache(dependencyName, key);
    }
  }

  // Example: @babel/preset-env@7.26.0                                                          -> name=@babel/preset-env version=7.26.0
  // Example: @babel/preset-env@7.26.0(peer@1.2.3)                                              -> name=@babel/preset-env version=7.26.0
  // Example: https://github.com/jonschlinkert/pad-left/tarball/2.1.0                           -> name=undefined         version=undefined
  // Example: pad-left@https://github.com/jonschlinkert/pad-left/tarball/2.1.0                  -> name=pad-left          nonSemverVersion=https://xxxx
  // Example: pad-left@https://codeload.github.com/jonschlinkert/pad-left/tar.gz/7798d648225aa5 -> name=pad-left          nonSemverVersion=https://xxxx
  const dependency: import('@rushstack/rush-pnpm-kit-v9').dependencyPath.DependencyPath =
    pnpmKitV9.dependencyPath.parse(dependencyKey);

  const name: string = dependency.name ?? dependencyName;
  const version: string = dependency.version ?? dependency.nonSemverVersion ?? dependencyKey;

  // Example: https://xxxx/pad-left/tarball/2.1.0
  // Example: https://github.com/jonschlinkert/pad-left/tarball/2.1.0
  // Example: https://codeload.github.com/jonschlinkert/pad-left/tar.gz/7798d648225aa5d879660a37c408ab4675b65ac7
  if (/^https?:/.test(version)) {
    return DependencySpecifier.parseWithCache(name, version);
  }

  // Is it an alias for a different package?
  if (name === dependencyName) {
    // No, it's a regular dependency
    return DependencySpecifier.parseWithCache(name, version);
  } else {
    // If the parsed package name is different from the dependencyName, then this is an NPM package alias
    return DependencySpecifier.parseWithCache(dependencyName, `npm:${name}@${version}`);
  }
}

/**
 * Given an encoded "dependency key" from the PNPM shrinkwrap file, this parses it into an equivalent
 * DependencySpecifier.
 *
 * @returns a SemVer string, or undefined if the version specifier cannot be parsed
 */
export function parsePnpmDependencyKey(
  dependencyName: string,
  versionSpecifier: IPnpmVersionSpecifier
): DependencySpecifier | undefined {
  if (!versionSpecifier) {
    return undefined;
  }

  const dependencyKey: string = normalizePnpmVersionSpecifier(versionSpecifier);

  if (/^\w+:/.test(dependencyKey)) {
    // If it starts with an NPM scheme such as "file:projects/my-app.tgz", we don't support that
    return undefined;
  }

  // The package name parsed from the dependency key, or dependencyName if it was omitted.
  // Example: "@scope/depame"
  let parsedPackageName: string;

  // The trailing portion of the dependency key that includes the version and optional peer dependency path.
  // Example: "2.8.0/chai@3.5.0+sinon@1.17.7"
  let parsedInstallPath: string;

  // Example: "path.pkgs.visualstudio.com/@scope/depame/1.4.0"  --> 0="@scope/depame" 1="1.4.0"
  // Example: "/isarray/2.0.1"                                  --> 0="isarray"       1="2.0.1"
  // Example: "/sinon-chai/2.8.0/chai@3.5.0+sinon@1.17.7"       --> 0="sinon-chai"    1="2.8.0/chai@3.5.0+sinon@1.17.7"
  // Example: "/typescript@5.1.6"                               --> 0=typescript      1="5.1.6"
  // Example: 1.2.3_peer-dependency@.4.5.6                      --> no match
  // Example: 1.2.3_@scope+peer-dependency@.4.5.6               --> no match
  // Example: 1.2.3(peer-dependency@.4.5.6)                     --> no match
  // Example: 1.2.3(@scope/peer-dependency@.4.5.6)              --> no match
  const packageNameMatch: RegExpMatchArray | null = /^[^\/(]*\/((?:@[^\/(]+\/)?[^\/(]+)[\/@](.*)$/.exec(
    dependencyKey
  );
  if (packageNameMatch) {
    parsedPackageName = packageNameMatch[1];
    parsedInstallPath = packageNameMatch[2];
  } else {
    parsedPackageName = dependencyName;

    // Example: "23.6.0_babel-core@6.26.3"
    // Example: "23.6.0"
    parsedInstallPath = dependencyKey;
  }

  // The SemVer value
  // Example: "2.8.0"
  let parsedVersionPart: string;

  // Example: "23.6.0_babel-core@6.26.3" --> "23.6.0"
  // Example: "2.8.0/chai@3.5.0+sinon@1.17.7" --> "2.8.0"
  // Example: "0.53.1(@types/node@14.18.36)" --> "0.53.1"
  const versionMatch: RegExpMatchArray | null = /^([^\(\/_]+)[(\/_]/.exec(parsedInstallPath);
  if (versionMatch) {
    parsedVersionPart = versionMatch[1];
  } else {
    // Example: "2.8.0"
    parsedVersionPart = parsedInstallPath;
  }

  // By this point, we expect parsedVersionPart to be a valid SemVer range
  if (!parsedVersionPart) {
    return undefined;
  }

  if (!semver.valid(parsedVersionPart)) {
    const urlRegex: RegExp =
      /^(git@|@)?([a-z0-9]+(-[a-z0-9]+)*\.)+[a-z]{2,}(\/|\+)([^\/\\]+\/?)*([^\/\\]+)$/i;
    // Test for urls:
    // Examples:
    //     @github.com/abc/def/188ed64efd5218beda276e02f2277bf3a6b745b2
    //     github.com/abc/def/188ed64efd5218beda276e02f2277bf3a6b745b2
    //     github.com.au/abc/def/188ed64efd5218beda276e02f2277bf3a6b745b2
    //     bitbucket.com/abc/def/188ed64efd5218beda276e02f2277bf3a6b745b2
    //     bitbucket.com+abc/def/188ed64efd5218beda276e02f2277bf3a6b745b2
    //     git@bitbucket.com+abc/def/188ed64efd5218beda276e02f2277bf3a6b745b2
    //     bitbucket.co.in/abc/def/188ed64efd5218beda276e02f2277bf3a6b745b2
    if (urlRegex.test(dependencyKey)) {
      const dependencySpecifier: DependencySpecifier = DependencySpecifier.parseWithCache(
        dependencyName,
        dependencyKey
      );
      return dependencySpecifier;
    } else {
      return undefined;
    }
  }

  // Is it an alias for a different package?
  if (parsedPackageName === dependencyName) {
    // No, it's a regular dependency
    return DependencySpecifier.parseWithCache(parsedPackageName, parsedVersionPart);
  } else {
    // If the parsed package name is different from the dependencyName, then this is an NPM package alias
    return DependencySpecifier.parseWithCache(
      dependencyName,
      `npm:${parsedPackageName}@${parsedVersionPart}`
    );
  }
}

export function normalizePnpmVersionSpecifier(versionSpecifier: IPnpmVersionSpecifier): string {
  if (typeof versionSpecifier === 'string') {
    return versionSpecifier;
  } else {
    return versionSpecifier.version;
  }
}

function getPnpmRealPath(folder: string, pnpmVersion: string): string {
  const physical: string = realpathSync.native(folder);
  // From 12.19 PNPM restores the mapped drive letter but keeps resolved junctions and folder casing.
  if (
    process.platform === 'win32' &&
    physical.startsWith('\\\\') &&
    /^[a-z]:[\\/]/i.test(folder) &&
    semver.gte(pnpmVersion, '12.19.0')
  ) {
    const driveRoot: string = path.parse(folder).root.toUpperCase();
    const share: string = realpathSync.native(driveRoot);
    return Path.isUnderOrEqual(physical, share)
      ? path.join(driveRoot, path.relative(share, physical))
      : folder;
  }
  return physical;
}

// PNPM canonicalizes its working directory, but keeps the spelling of the importer and link target.
const realWorkspaceRoots: WeakMap<Subspace, string> = new WeakMap();

function getPnpmProjectPaths(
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

function getPnpmHomeFolder(rushConfiguration: RushConfiguration): string {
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

function linkTargetMatches(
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
function rebasePnpmLocalSpecifier(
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

export type TransformPnpmProject = (project: RushConfigurationProject) => Promise<PackageJsonEditor>;

/**
 * Apply the workspace's pnpmfiles once per project, before selecting overrides or comparing importers.
 * @param hookProcess - The environment and working directory that PNPM runs the hooks with. If specified, the
 * pnpmfiles run in a new process, which can also load replaced configuration dependencies.
 */
export async function createPnpmProjectTransformerAsync(
  rushConfiguration: RushConfiguration,
  subspace: Subspace,
  variant: string | undefined,
  {
    ignorePnpmfile,
    globalPnpmfile: globalFilename
  }: Pick<IPnpmInstallSettings, 'ignorePnpmfile' | 'globalPnpmfile'>,
  hookProcess?: IPnpmHookProcessOptions
): Promise<TransformPnpmProject> {
  if (ignorePnpmfile) {
    // PNPM loads neither Rush's shims nor the pnpmfiles that they call.
    return async (project) => project.packageJsonEditor;
  }
  const pnpmfile: PnpmfileConfiguration = await PnpmfileConfiguration.initializeAsync(
    rushConfiguration,
    subspace,
    variant
  );
  // Like PNPM, skip a global pnpmfile that does not exist.
  const globalPnpmfilePath: string | undefined =
    globalFilename && (await FileSystem.existsAsync(globalFilename)) ? globalFilename : undefined;

  // Rush's own shim needs no environment, but a user's pnpmfile can read it.
  if (
    hookProcess &&
    (globalPnpmfilePath || (await FileSystem.existsAsync(subspace.getPnpmfilePath(variant))))
  ) {
    const projects: readonly RushConfigurationProject[] = subspace.getProjects();
    const { packages: transformed, updateConfig } = await pnpmfile.transformInWorkerAsync(
      projects.map((project) => project.packageJsonEditor.saveToObject()),
      globalPnpmfilePath,
      hookProcess
    );
    if (updateConfig && semver.gte(rushConfiguration.packageManagerToolVersion, '10.8.0')) {
      // Since PNPM 10.8, this hook runs after Rush checks the settings, so it could change how PNPM writes the
      // lockfile.
      throw new Error(
        `The global pnpmfile "${globalPnpmfilePath}" defines an "updateConfig" hook, which Rush does not support.`
      );
    }
    const byProject: Map<RushConfigurationProject, IPackageJson> = new Map(
      projects.map((project, index) => [project, transformed[index]])
    );
    return async (project) =>
      PackageJsonEditor.fromObject(byProject.get(project)!, project.packageJsonEditor.filePath);
  }
  const globalPnpmfile: IPnpmfile | undefined = globalPnpmfilePath
    ? await loadPnpmfileAsync(globalPnpmfilePath, rushConfiguration.packageManagerToolVersion)
    : undefined;
  return async (project) => {
    const packageJson: IPackageJson = project.packageJsonEditor.saveToObject();
    const globalResult: IPackageJson | undefined = await globalPnpmfile?.hooks?.readPackage?.(packageJson, {
      // eslint-disable-next-line no-console
      log: (message) => console.log(message)
    });
    const transformed: IPackageJson = globalResult ?? packageJson;
    const result: IPackageJson = await pnpmfile.transform(transformed);
    return PackageJsonEditor.fromObject(result ?? transformed, project.packageJsonEditor.filePath);
  };
}

const cacheByLockfileHash: Map<string, PnpmShrinkwrapFile | undefined> = new Map();
// Importer keys are paths and package keys include a version, so this key can't collide with either.
const CONFIG_DEPENDENCIES_INTEGRITY_KEY: string = 'configDependencies';

export class PnpmShrinkwrapFile extends BaseShrinkwrapFile {
  public readonly shrinkwrapFileMajorVersion: number;
  public readonly isWorkspaceCompatible: boolean;
  public readonly registry: string;
  public readonly dependencies: ReadonlyMap<string, IPnpmVersionSpecifier>;
  public readonly importers: ReadonlyMap<string, IPnpmShrinkwrapImporterYaml>;
  public readonly specifiers: ReadonlyMap<string, string>;
  public readonly packages: ReadonlyMap<string, IPnpmShrinkwrapDependencyYaml>;
  public readonly overrides: ReadonlyMap<string, string>;
  public readonly packageExtensionsChecksum: undefined | string;
  public readonly hash: string;
  public readonly environmentIntegrity: string | undefined;

  readonly #shrinkwrapJson: IPnpmShrinkwrapYaml;
  readonly #environmentLockfile: LockfileFileV9 | undefined;
  readonly #integrities: Map<string, Map<string, string>>;
  #transformProject: TransformPnpmProject | undefined;
  readonly #yaml: IPnpmYamlCodec;

  private constructor(
    shrinkwrapJson: IPnpmShrinkwrapYaml,
    hash: string,
    subspaceHasNoProjects: boolean,
    yaml: IPnpmYamlCodec,
    environmentLockfile?: LockfileFileV9
  ) {
    super();
    this.hash = hash;
    this.#yaml = yaml;
    this.#shrinkwrapJson = shrinkwrapJson;
    this.#environmentLockfile = environmentLockfile;
    // Configuration dependencies can change how PNPM installs every importer.
    this.environmentIntegrity = environmentLockfile
      ? `${CONFIG_DEPENDENCIES_INTEGRITY_KEY}:${crypto
          .createHash('sha256')
          .update(JSON.stringify(environmentLockfile))
          .digest('base64')}:`
      : undefined;
    cacheByLockfileHash.set(hash, this);

    // Normalize the data
    const lockfileVersion: string | number | undefined = shrinkwrapJson.lockfileVersion;
    if (typeof lockfileVersion === 'string') {
      const isDotIncluded: boolean = lockfileVersion.includes('.');
      this.shrinkwrapFileMajorVersion = parseInt(
        lockfileVersion.substring(0, isDotIncluded ? lockfileVersion.indexOf('.') : undefined),
        10
      );
    } else if (typeof lockfileVersion === 'number') {
      this.shrinkwrapFileMajorVersion = Math.floor(lockfileVersion);
    } else {
      this.shrinkwrapFileMajorVersion = 0;
    }

    this.registry = shrinkwrapJson.registry || '';
    this.dependencies = new Map(Object.entries(shrinkwrapJson.dependencies || {}));
    this.importers = new Map(Object.entries(shrinkwrapJson.importers || {}));
    this.specifiers = new Map(Object.entries(shrinkwrapJson.specifiers || {}));
    this.packages = new Map(Object.entries(shrinkwrapJson.packages || {}));
    this.overrides = new Map(Object.entries(shrinkwrapJson.overrides || {}));
    this.packageExtensionsChecksum = shrinkwrapJson.packageExtensionsChecksum;

    let isWorkspaceCompatible: boolean;
    const importerCount: number = this.importers.size;
    if (this.shrinkwrapFileMajorVersion >= ShrinkwrapFileMajorVersion.V9) {
      // Lockfile v9 always has "." in importers filed.
      if (subspaceHasNoProjects) {
        // If there are no projects in this subspace, the "." importer will be the only importer
        isWorkspaceCompatible = importerCount === 1;
      } else {
        isWorkspaceCompatible = importerCount > 1;
      }
    } else {
      isWorkspaceCompatible = importerCount > 0;
    }

    this.isWorkspaceCompatible = isWorkspaceCompatible;

    this.#integrities = new Map();
  }

  public static getLockfileV9PackageId(name: string, version: string): string {
    /**
     * name@1.2.3                -> name@1.2.3
     * name@1.2.3(peer)          -> name@1.2.3(peer)
     * https://xxx/@a/b          -> name@https://xxx/@a/b
     * file://xxx                -> name@file://xxx
     * 1.2.3                     -> name@1.2.3
     */

    if (/https?:/.test(version)) {
      return /@https?:/.test(version) ? version : `${name}@${version}`;
    } else if (/file:/.test(version)) {
      return /@file:/.test(version) ? version : `${name}@${version}`;
    }

    return pnpmKitV9.dependencyPath.removeSuffix(version).includes('@', 1) ? version : `${name}@${version}`;
  }

  /**
   * Clears the cache of PnpmShrinkwrapFile instances to free up memory.
   */
  public static clearCache(): void {
    cacheByLockfileHash.clear();
  }

  public static async loadFromFileAsync(
    shrinkwrapYamlFilePath: string,
    options: ILoadFromFileOptions
  ): Promise<PnpmShrinkwrapFile | undefined> {
    try {
      const shrinkwrapContent: string = await FileSystem.readFileAsync(shrinkwrapYamlFilePath);
      return await PnpmShrinkwrapFile.loadFromStringAsync(shrinkwrapContent, options);
    } catch (error) {
      if (FileSystem.isNotExistError(error as Error)) {
        return undefined; // file does not exist
      }
      throw new Error(`Error reading "${shrinkwrapYamlFilePath}":\n  ${(error as Error).message}`);
    }
  }

  public static async loadFromStringAsync(
    shrinkwrapContent: string,
    options: ILoadFromStringOptions
  ): Promise<PnpmShrinkwrapFile> {
    const hash: string = crypto.createHash('sha-256').update(shrinkwrapContent, 'utf8').digest('hex');
    const yaml: IPnpmYamlCodec = await PnpmLockfileEditor.loadYamlAsync();
    const cached: PnpmShrinkwrapFile | undefined = cacheByLockfileHash.get(hash);
    if (cached) {
      return cached;
    }

    const { subspaceHasNoProjects } = options;
    const documents: unknown[] = yaml.parseAll(shrinkwrapContent);
    const shrinkwrapJson: IPnpmShrinkwrapYaml = documents.pop() as IPnpmShrinkwrapYaml;
    let environmentLockfile: LockfileFileV9 | undefined;
    if (documents.length > 0) {
      // PNPM 12 can prepend a separate graph for config dependencies. Its package IDs may
      // overlap the workspace's, so keep it separate for hashing and policy validation.
      environmentLockfile = documents[0] as LockfileFileV9;
      const environmentRoot: unknown = environmentLockfile?.importers?.['.'];
      const workspaceRoot: unknown = shrinkwrapJson?.importers?.['.' as ProjectId];
      if (
        documents.length !== 1 ||
        Number(environmentLockfile?.lockfileVersion) !== ShrinkwrapFileMajorVersion.V9 ||
        !Objects.isRecord(environmentRoot) ||
        !Objects.isRecord(environmentRoot.configDependencies) ||
        Object.keys(environmentLockfile.importers ?? {}).length !== 1 ||
        Number(shrinkwrapJson?.lockfileVersion) !== ShrinkwrapFileMajorVersion.V9 ||
        !Objects.isRecord(workspaceRoot) ||
        'configDependencies' in workspaceRoot
      ) {
        throw new Error(
          'Expected a PNPM configuration dependency lockfile followed by a workspace lockfile.'
        );
      }
    }
    const shrinkwrapFileMajorVersion: number = parseInt(String(shrinkwrapJson.lockfileVersion), 10);
    // PNPM can omit snapshots when the lockfile contains only workspace links.
    if (shrinkwrapFileMajorVersion >= ShrinkwrapFileMajorVersion.V9) {
      const lockfile: IPnpmShrinkwrapYaml | null = convertLockfileV9ToLockfileObject(
        shrinkwrapJson as LockfileFileV9
      );
      /**
       * In Lockfile V9,
       * 1. There is no top-level dependencies field, but it is a property of the importers field.
       * 2. The version may is not equal to the key in the package field. Thus, it needs to be standardized in the form of `<name>:<version>`.
       *
       * importers:
       *  .:
       *    dependencies:
       *      'project1':
       *        specifier: file:./projects/project1
       *        version: file:projects/project1
       *
       * packages:
       *   project1@file:projects/project1:
       *     resolution: {directory: projects/project1, type: directory}
       */
      const dependencies: ResolvedDependencies | undefined =
        lockfile.importers['.' as ProjectId]?.dependencies;
      if (dependencies) {
        lockfile.dependencies = {};
        for (const [name, versionSpecifier] of Object.entries(dependencies)) {
          lockfile.dependencies[name] = PnpmShrinkwrapFile.getLockfileV9PackageId(name, versionSpecifier);
        }
      }

      return new PnpmShrinkwrapFile(lockfile, hash, subspaceHasNoProjects, yaml, environmentLockfile);
    }

    return new PnpmShrinkwrapFile(shrinkwrapJson, hash, subspaceHasNoProjects, yaml);
  }

  public hasEnvironmentLockfileChanges(other: PnpmShrinkwrapFile): boolean {
    return !Objects.areDeepEqual(this.#environmentLockfile, other.#environmentLockfile);
  }

  public getConfigDependencyVersion(name: string): string | undefined {
    const root: unknown = this.#environmentLockfile?.importers?.['.'];
    const entry: unknown =
      Objects.isRecord(root) && Objects.isRecord(root.configDependencies)
        ? root.configDependencies[name]
        : undefined;
    return Objects.isRecord(entry) && typeof entry.version === 'string' ? entry.version : undefined;
  }

  /**
   * Compares the requested configuration dependencies with the lockfile's configuration document.
   * A lockfile without that document isn't compared: PNPM 10 never writes one, and PNPM 11 adds it only
   * when it installs new configuration dependencies.
   * @returns `'retargeted'` if an entry pins a "1.0.0+sha512-..." integrity, including a tarball entry's
   * integrity, that the lockfile doesn't record for its locked version. PNPM rejects it until a full update,
   * even after a version change. Returns `'modified'` for other changes; otherwise `undefined`.
   */
  public getConfigDependencyGraphChange(
    requested: Record<string, unknown> | undefined
  ): 'modified' | 'retargeted' | undefined {
    const root: unknown = this.#environmentLockfile?.importers?.['.'];
    if (!Objects.isRecord(root) || !Objects.isRecord(root.configDependencies)) {
      return undefined;
    }
    const locked: Record<string, unknown> = root.configDependencies;
    const packages: unknown = this.#environmentLockfile?.packages;
    const entries: [string, unknown][] = Object.entries(requested ?? {});
    let change: 'modified' | undefined =
      entries.length !== Object.keys(locked).length ? 'modified' : undefined;
    for (const [name, specifier] of entries) {
      const entry: unknown = Object.hasOwn(locked, name) ? locked[name] : undefined;
      if (!Objects.isRecord(entry)) {
        change = 'modified';
        continue;
      }
      // PNPM records only the version of a "1.0.0+sha512-..." pin, including a tarball entry's integrity.
      const pin: unknown = Objects.isRecord(specifier) ? specifier.integrity : specifier;
      if (typeof pin !== 'string') {
        continue;
      }
      const [, version, integrity] = /^(.+?)\+(sha\d+-.*)$/.exec(pin) ?? [];
      if (integrity !== undefined) {
        // PNPM checks the pinned version and integrity against the locked resolution.
        const metadata: unknown =
          Objects.isRecord(packages) && typeof entry.version === 'string'
            ? packages[`${name}@${entry.version}`]
            : undefined;
        const resolution: unknown = Objects.isRecord(metadata) ? metadata.resolution : undefined;
        if (
          version !== entry.specifier ||
          !Objects.isRecord(resolution) ||
          resolution.integrity !== integrity
        ) {
          return 'retargeted';
        }
      } else if (
        !Objects.isRecord(specifier) &&
        typeof entry.specifier === 'string' &&
        pin !== entry.specifier
      ) {
        change = 'modified';
      }
    }
    return change;
  }

  public getShrinkwrapHash(experimentsConfig?: IExperimentsJson): string {
    // The 'omitImportersFromPreventManualShrinkwrapChanges' experiment skips the 'importers' section
    // when computing the hash, since the main concern is changes to the overall external dependency footprint
    const { omitImportersFromPreventManualShrinkwrapChanges } = experimentsConfig || {};

    const shrinkwrapContent: string = this.#serializeInternal(
      omitImportersFromPreventManualShrinkwrapChanges
    );
    return crypto.createHash('sha1').update(shrinkwrapContent).digest('hex');
  }

  /**
   * Determine whether `pnpm-lock.yaml` contains insecure sha1 hashes.
   * @internal
   */
  #disallowInsecureSha1(
    customTipsConfiguration: CustomTipsConfiguration,
    exemptPackageVersions: Record<string, string[]>,
    terminal: ITerminal,
    subspaceName: string
  ): boolean {
    const exemptPackageList: Map<string, boolean> = new Map();
    for (const [pkgName, versions] of Object.entries(exemptPackageVersions)) {
      for (const version of versions) {
        exemptPackageList.set(this.#getPackageId(pkgName, version), true);
      }
    }

    for (const packages of [this.packages, Object.entries(this.#environmentLockfile?.packages ?? {})]) {
      for (const [pkgName, { resolution }] of packages) {
        if (
          resolution &&
          'integrity' in resolution &&
          resolution.integrity?.startsWith('sha1') &&
          !exemptPackageList.has(this.#parseDependencyPath(pkgName))
        ) {
          terminal.writeErrorLine(
            'Error: An integrity field with "sha1" was detected in the pnpm-lock.yaml file located in subspace ' +
              `${subspaceName}; this conflicts with the "disallowInsecureSha1" policy from pnpm-config.json.\n`
          );

          customTipsConfiguration._showErrorTip(terminal, CustomTipId.TIP_RUSH_DISALLOW_INSECURE_SHA1);

          return true; // Indicates an error was found
        }
      }
    }
    return false;
  }

  public hasOutdatedCatalogs(catalogs: PnpmCatalogs | undefined): boolean {
    // PNPM only records the catalog entries it used, not unused or overridden entries.
    for (const [catalogName, entries] of Object.entries(this.#shrinkwrapJson.catalogs ?? {})) {
      for (const [packageName, { specifier }] of Object.entries(entries)) {
        if (specifier !== tryGetPnpmCatalogVersion(catalogs, catalogName, packageName)) {
          return true;
        }
      }
    }
    return false;
  }

  public hasPatchedDependencies(): boolean {
    return Object.keys(this.#shrinkwrapJson.patchedDependencies ?? {}).length > 0;
  }

  /**
   * @param patchSettings - Patch sources resolved for this installation.
   * @returns Whether the lockfile records other patches than those configured, or `undefined` if PNPM can take
   * the patches from settings that Rush does not read.
   */
  public hasOutdatedPatches(
    tempFolder: string,
    pnpmMajor: number,
    pnpmOptions: PnpmOptionsConfiguration,
    patchSettings?: IPnpmPatchSettings,
    deferredFiles?: ReadonlySet<string>
  ): boolean | undefined {
    if (patchSettings?.unknown ?? mayIncludePatchedDependencies(pnpmOptions, pnpmMajor)) {
      return undefined;
    }
    const configured: Record<string, string> =
      patchSettings?.overrides ?? getEffectivePatchedDependencies(pnpmOptions, pnpmMajor) ?? {};
    // The v9 lockfile types describe PNPM 9 and 10. PNPM 11+ stores just the hash.
    const locked: Record<string, PatchFile | string> = this.#shrinkwrapJson.patchedDependencies ?? {};
    if (Object.keys(configured).length !== Object.keys(locked).length) return true;

    const hashOnly: boolean = pnpmMajor >= 11;
    for (const [key, file] of Object.entries(configured)) {
      const patch: PatchFile | string | undefined = locked[key];
      if (!patch || (typeof patch === 'string') !== hashOnly) return true;
      const absolute: string = path.resolve(tempFolder, file);
      if (
        typeof patch !== 'string' &&
        patch.path !== Path.convertToSlashes(path.relative(tempFolder, absolute))
      ) {
        return true;
      }
      if (deferredFiles?.has(absolute)) continue;
      // BaseInstallManager copies the committed patches here before workspace preparation. PNPM
      // normalizes CRLF, but not other whitespace, before computing its lockfile checksum.
      const contents: string = FileSystem.readFile(absolute).replace(/\r\n/g, '\n');
      const hash: string = pnpmMajor === 9 ? getPnpm9PatchHash(contents) : getPatchFileHash(contents);
      if (hash !== (typeof patch === 'string' ? patch : patch.hash)) return true;
    }
    return deferredFiles?.size ? undefined : false;
  }

  public override validateShrinkwrapAfterUpdate(
    rushConfiguration: RushConfiguration,
    subspace: Subspace,
    terminal: ITerminal,
    patchSettings?: IPnpmPatchSettings
  ): void {
    const pnpmOptions: PnpmOptionsConfiguration = getEffectivePnpmOptions(
      subspace,
      rushConfiguration
    ).pnpmOptions;
    const { pnpmLockfilePolicies } = pnpmOptions;

    if (this.hasOutdatedCatalogs(pnpmOptions.globalCatalogs)) {
      throw new Error(
        `PNPM left outdated catalog specifiers in "${subspace.getTempShrinkwrapFilename()}". ` +
          'Make sure lockfile generation is enabled and run "rush update" again.'
      );
    }
    const pnpmMajor: number = semver.major(rushConfiguration.packageManagerToolVersion);
    if (
      rushConfiguration.pnpmOptions.useWorkspaces &&
      pnpmMajor >= 9 &&
      this.hasOutdatedPatches(subspace.getSubspaceTempFolderPath(), pnpmMajor, pnpmOptions, patchSettings)
    ) {
      throw new Error(
        `PNPM left outdated patches in "${subspace.getTempShrinkwrapFilename()}". ` +
          'Make sure lockfile generation is enabled and run "rush update" again.'
      );
    }

    let invalidPoliciesCount: number = 0;

    if (pnpmLockfilePolicies?.disallowInsecureSha1?.enabled) {
      const isError: boolean = this.#disallowInsecureSha1(
        rushConfiguration.customTipsConfiguration,
        pnpmLockfilePolicies.disallowInsecureSha1.exemptPackageVersions,
        terminal,
        subspace.subspaceName
      );
      if (isError) {
        invalidPoliciesCount += 1;
      }
    }

    if (invalidPoliciesCount > 0) {
      throw new AlreadyReportedError();
    }
  }

  public override validate(
    packageManagerOptionsConfig: PackageManagerOptionsConfigurationBase,
    policyOptions: IShrinkwrapFilePolicyValidatorOptions,
    experimentsConfig?: IExperimentsJson
  ): void {
    super.validate(packageManagerOptionsConfig, policyOptions);
    if (!(packageManagerOptionsConfig instanceof PnpmOptionsConfiguration)) {
      throw new Error('The provided package manager options are not valid for PNPM shrinkwrap files.');
    }

    if (!policyOptions.allowShrinkwrapUpdates) {
      if (!policyOptions.repoState.isValid) {
        // eslint-disable-next-line no-console
        console.log(
          Colorize.red(
            `The ${RushConstants.repoStateFilename} file is invalid. There may be a merge conflict marker ` +
              'in the file. You may need to run "rush update" to refresh its contents.'
          ) + '\n'
        );
        throw new AlreadyReportedError();
      }

      // Only check the hash if allowShrinkwrapUpdates is false. If true, the shrinkwrap file
      // may have changed and the hash could be invalid.
      if (packageManagerOptionsConfig.preventManualShrinkwrapChanges) {
        if (!policyOptions.repoState.pnpmShrinkwrapHash) {
          // eslint-disable-next-line no-console
          console.log(
            Colorize.red(
              'The existing shrinkwrap file hash could not be found. You may need to run "rush update" to ' +
                'populate the hash. See the "preventManualShrinkwrapChanges" setting documentation for details.'
            ) + '\n'
          );
          throw new AlreadyReportedError();
        }

        if (this.getShrinkwrapHash(experimentsConfig) !== policyOptions.repoState.pnpmShrinkwrapHash) {
          // eslint-disable-next-line no-console
          console.log(
            Colorize.red(
              'The shrinkwrap file hash does not match the expected hash. Please run "rush update" to ensure the ' +
                'shrinkwrap file is up to date. See the "preventManualShrinkwrapChanges" setting documentation for ' +
                'details.'
            ) + '\n'
          );
          throw new AlreadyReportedError();
        }
      }
    }
  }

  /**
   * This operation exactly mirrors the behavior of PNPM's own implementation:
   * https://github.com/pnpm/pnpm/blob/73ebfc94e06d783449579cda0c30a40694d210e4/lockfile/lockfile-file/src/experiments/inlineSpecifiersLockfileConverters.ts#L162
   */
  #convertLockfileV6DepPathToV5DepPath(newDepPath: string): string {
    if (!newDepPath.includes('@', 2) || newDepPath.startsWith('file:')) return newDepPath;
    const index: number = newDepPath.indexOf('@', newDepPath.indexOf('/@') + 2);
    if (newDepPath.includes('(') && index > pnpmKitV8.dependencyPath.indexOfPeersSuffix(newDepPath))
      return newDepPath;
    return `${newDepPath.substring(0, index)}/${newDepPath.substring(index + 1)}`;
  }

  /**
   * Normalize dependency paths for PNPM shrinkwrap files.
   * Example: "/eslint-utils@3.0.0(eslint@8.23.1)" --> "/eslint-utils@3.0.0"
   * Example: "/@typescript-eslint/experimental-utils/5.9.1_eslint@8.6.0+typescript@4.4.4" --> "/@typescript-eslint/experimental-utils/5.9.1"
   */
  #parseDependencyPath(packagePath: string): string {
    let name: string | undefined;
    let version: string | undefined;

    /**
     * For PNPM lockfile version 9 and above, use pnpmKitV9 to parse the dependency path.
     * Example: "@some/pkg@1.0.0" --> "@some/pkg@1.0.0"
     * Example: "@some/pkg@1.0.0(peer@2.0.0)" --> "@some/pkg@1.0.0"
     * Example: "pkg@1.0.0(patch_hash)" --> "pkg@1.0.0"
     */
    if (this.shrinkwrapFileMajorVersion >= ShrinkwrapFileMajorVersion.V9) {
      ({ name, version } = pnpmKitV9.dependencyPath.parse(packagePath));
    } else {
      if (this.shrinkwrapFileMajorVersion >= ShrinkwrapFileMajorVersion.V6) {
        packagePath = this.#convertLockfileV6DepPathToV5DepPath(packagePath);
      }

      ({ name, version } = pnpmKitV8.dependencyPath.parse(packagePath));
    }

    if (!name || !version) {
      throw new InternalError(`Unable to parse package path: ${packagePath}`);
    }

    return this.#getPackageId(name, version);
  }

  public override getTempProjectNames(): ReadonlyArray<string> {
    return this._getTempProjectNames(this.#shrinkwrapJson.dependencies || {});
  }

  /**
   * Gets the path to the tarball file if the package is a tarball.
   * Returns undefined if the package entry doesn't exist or the package isn't a tarball.
   * Example of return value: file:projects/build-tools.tgz
   */
  public getTarballPath(packageName: string): string | undefined {
    const dependency: IPnpmShrinkwrapDependencyYaml | undefined = this.packages.get(packageName);
    return dependency?.resolution?.tarball;
  }

  public getTopLevelDependencyKey(dependencyName: string): IPnpmVersionSpecifier | undefined {
    return this.dependencies.get(dependencyName);
  }

  /**
   * Gets the version number from the list of top-level dependencies in the "dependencies" section
   * of the shrinkwrap file. Sample return values:
   *   '2.1.113'
   *   '1.9.0-dev.27'
   *   'file:projects/empty-webpart-project.tgz'
   *   undefined
   */
  public override getTopLevelDependencyVersion(dependencyName: string): DependencySpecifier | undefined {
    let value: IPnpmVersionSpecifier | undefined = this.dependencies.get(dependencyName);
    if (value) {
      value = normalizePnpmVersionSpecifier(value);

      // Getting the top level dependency version from a PNPM lockfile version 5.x or 6.1
      // --------------------------------------------------------------------------
      //
      // 1) Top-level tarball dependency entries in pnpm-lock.yaml look like in 5.x:
      //    ```
      //    '@rush-temp/sp-filepicker': 'file:projects/sp-filepicker.tgz_0ec79d3b08edd81ebf49cd19ca50b3f5'
      //    ```
      //    And in version 6.1, they look like:
      //    ```
      //    '@rush-temp/sp-filepicker':
      //      specifier: file:./projects/generate-api-docs.tgz
      //      version: file:projects/generate-api-docs.tgz
      //    ```

      //    Then, it would be defined below (version 5.x):
      //    ```
      //    'file:projects/sp-filepicker.tgz_0ec79d3b08edd81ebf49cd19ca50b3f5':
      //      dependencies:
      //       '@microsoft/load-themed-styles': 1.10.7
      //       ...
      //      resolution:
      //       integrity: sha512-guuoFIc**==
      //       tarball: 'file:projects/sp-filepicker.tgz'
      //    ```
      //    Or in version 6.1:
      //    ```
      //    file:projects/sp-filepicker.tgz:
      //      resolution: {integrity: sha512-guuoFIc**==, tarball: file:projects/sp-filepicker.tgz}
      //      name: '@rush-temp/sp-filepicker'
      //      version: 0.0.0
      //      dependencies:
      //        '@microsoft/load-themed-styles': 1.10.7
      //        ...
      //      dev: false
      //    ```

      //    Here, we are interested in the part 'file:projects/sp-filepicker.tgz'. Splitting by underscores is not the
      //    best way to get this because file names could have underscores in them. Instead, we could use the tarball
      //    field in the resolution section.

      // 2) Top-level non-tarball dependency entries in pnpm-lock.yaml would look like in 5.x:
      //    ```
      //    '@rushstack/set-webpack-public-path-plugin': 2.1.133
      //    @microsoft/sp-build-node': 1.9.0-dev.27_typescript@2.9.2
      //    ```
      //    And in version 6.1, they look like:
      //    ```
      //    '@rushstack/set-webpack-public-path-plugin':
      //      specifier: ^2.1.133
      //      version: 2.1.133
      //    '@microsoft/sp-build-node':
      //      specifier: 1.9.0-dev.27
      //      version: 1.9.0-dev.27(typescript@2.9.2)
      //    ```

      //    Here, we could either just split by underscores and take the first part (5.x) or use the specifier field
      //    (6.1).

      // The below code is also compatible with lockfile versions < 5.1

      const dependency: IPnpmShrinkwrapDependencyYaml | undefined = this.packages.get(value);
      if (dependency?.resolution?.tarball && value.startsWith(dependency.resolution.tarball)) {
        return DependencySpecifier.parseWithCache(dependencyName, dependency.resolution.tarball);
      }

      if (this.shrinkwrapFileMajorVersion >= ShrinkwrapFileMajorVersion.V9) {
        const { version, nonSemverVersion } = pnpmKitV9.dependencyPath.parse(value);
        value = version ?? nonSemverVersion ?? value;
      } else {
        let underscoreOrParenthesisIndex: number = value.indexOf('_');
        if (underscoreOrParenthesisIndex < 0) {
          underscoreOrParenthesisIndex = value.indexOf('(');
        }

        if (underscoreOrParenthesisIndex >= 0) {
          value = value.substring(0, underscoreOrParenthesisIndex);
        }
      }

      return DependencySpecifier.parseWithCache(dependencyName, value);
    }
    return undefined;
  }

  /**
   * The PNPM shrinkwrap file has top-level dependencies on the temp projects like this (version 5.x):
   *
   * ```
   * dependencies:
   *   '@rush-temp/my-app': 'file:projects/my-app.tgz_25c559a5921686293a001a397be4dce0'
   * packages:
   *   /@types/node/10.14.15:
   *     dev: false
   *   'file:projects/my-app.tgz_25c559a5921686293a001a397be4dce0':
   *     dev: false
   *     name: '@rush-temp/my-app'
   *     version: 0.0.0
   * ```
   *
   * or in version 6.1, like this:
   * ```
   * dependencies:
   *  '@rush-temp/my-app':
   *    specifier: file:./projects/my-app.tgz
   *    version: file:projects/my-app.tgz
   *  packages:
   *    /@types/node@10.14.15:
   *      resolution: {integrity: sha512-iAB+**==}
   *      dev: false
   *    file:projects/my-app.tgz
   *      resolution: {integrity: sha512-guuoFIc**==, tarball: file:projects/sp-filepicker.tgz}
   *      name: '@rush-temp/my-app'
   *      version: 0.0.0
   *      dependencies:
   *        '@microsoft/load-themed-styles': 1.10.7
   *        ...
   *      dev: false
   * ```
   *
   * We refer to 'file:projects/my-app.tgz_25c559a5921686293a001a397be4dce0' or 'file:projects/my-app.tgz' as
   * the temp project dependency key of the temp project '@rush-temp/my-app'.
   */
  public getTempProjectDependencyKey(tempProjectName: string): string | undefined {
    const tempProjectDependencyKey: IPnpmVersionSpecifier | undefined =
      this.dependencies.get(tempProjectName);
    return tempProjectDependencyKey ? normalizePnpmVersionSpecifier(tempProjectDependencyKey) : undefined;
  }

  public getShrinkwrapEntryFromTempProjectDependencyKey(
    tempProjectDependencyKey: string
  ): IPnpmShrinkwrapDependencyYaml | undefined {
    return this.packages.get(tempProjectDependencyKey);
  }

  public getShrinkwrapEntry(
    name: string,
    version: IPnpmVersionSpecifier
  ): IPnpmShrinkwrapDependencyYaml | undefined {
    const packageId: string = this.#getPackageId(name, version);
    return this.packages.get(packageId);
  }

  /**
   * Serializes the PNPM Shrinkwrap file
   */
  protected override serialize(): string {
    return this.#serializeInternal(false);
  }

  /**
   * Gets the resolved version number of a dependency for a specific temp project.
   * For PNPM, we can reuse the version that another project is using.
   * Note that this function modifies the shrinkwrap data if tryReusingPackageVersionsFromShrinkwrap is set to true.
   */
  protected override tryEnsureDependencyVersion(
    dependencySpecifier: DependencySpecifier,
    tempProjectName: string
  ): DependencySpecifier | undefined {
    // PNPM doesn't have the same advantage of NPM, where we can skip generate as long as the
    // shrinkwrap file puts our dependency in either the top of the node_modules folder
    // or underneath the package we are looking at.
    // This is because the PNPM shrinkwrap file describes the exact links that need to be created
    // to recreate the graph..
    // Because of this, we actually need to check for a version that this package is directly
    // linked to.

    const packageName: string = dependencySpecifier.packageName;

    const tempProjectDependencyKey: string | undefined = this.getTempProjectDependencyKey(tempProjectName);
    if (!tempProjectDependencyKey) {
      return undefined;
    }

    const packageDescription: IPnpmShrinkwrapDependencyYaml | undefined =
      this.#getPackageDescription(tempProjectDependencyKey);
    if (
      !packageDescription ||
      !packageDescription.dependencies ||
      !packageDescription.dependencies.hasOwnProperty(packageName)
    ) {
      return undefined;
    }

    const dependencyKey: IPnpmVersionSpecifier = packageDescription.dependencies[packageName];
    return this.#parsePnpmDependencyKey(packageName, dependencyKey);
  }

  public override findOrphanedProjects(
    rushConfiguration: RushConfiguration,
    subspace: Subspace
  ): ReadonlyArray<string> {
    // The base shrinkwrap handles orphaned projects the same across all package managers,
    // but this is only valid for non-workspace installs
    if (!this.isWorkspaceCompatible) {
      return super.findOrphanedProjects(rushConfiguration, subspace);
    }

    const subspaceTempFolder: string = subspace.getSubspaceTempFolderPath();
    const lookup: IReadonlyLookupByPath<RushConfigurationProject> =
      rushConfiguration.getProjectLookupForRoot(subspaceTempFolder);

    const orphanedProjectPaths: string[] = [];
    for (const importerKey of this.getImporterKeys()) {
      if (!lookup.findChildPath(importerKey)) {
        // PNPM importer keys are relative paths from the workspace root, which is the common temp folder
        orphanedProjectPaths.push(path.resolve(subspaceTempFolder, importerKey));
      }
    }
    return orphanedProjectPaths;
  }

  public override getProjectShrinkwrap(project: RushConfigurationProject): PnpmProjectShrinkwrapFile {
    return new PnpmProjectShrinkwrapFile(this, project);
  }

  public *getImporterKeys(): Iterable<string> {
    // Filter out the root importer used for the generated package.json in the root
    // of the install, since we do not use this.
    for (const key of this.importers.keys()) {
      if (key !== '.') {
        yield key;
      }
    }
  }

  public getImporterKeyByPath(workspaceRoot: string, projectFolder: string): string {
    return Path.convertToSlashes(path.relative(workspaceRoot, projectFolder));
  }

  public getImporter(importerKey: string): IPnpmShrinkwrapImporterYaml | undefined {
    return this.importers.get(importerKey);
  }

  public hasUnselectedWorkspaceLinks(selectedImporters: ReadonlySet<string>): boolean {
    for (const key of selectedImporters) {
      const importer: IPnpmShrinkwrapImporterYaml | undefined = this.getImporter(key);
      if (!importer) {
        continue;
      }
      for (const group of [importer.dependencies, importer.devDependencies, importer.optionalDependencies]) {
        for (const ref of Object.values(group ?? {})) {
          const version: string = normalizePnpmVersionSpecifier(ref);
          if (version.startsWith('link:')) {
            const target: string = path.posix.join(key, version.slice('link:'.length));
            if (!selectedImporters.has(target) && this.importers.has(target)) {
              return true;
            }
          }
        }
      }
    }
    return false;
  }

  public getIntegrityForImporter(importerKey: string): Map<string, string> | undefined {
    // This logic formerly lived in PnpmProjectShrinkwrapFile. Moving it here allows caching of the external
    // dependency integrity relationships across projects
    let integrityMap: Map<string, string> | undefined = this.#integrities.get(importerKey);
    if (!integrityMap) {
      const importer: IPnpmShrinkwrapImporterYaml | undefined = this.getImporter(importerKey);
      if (importer) {
        const resolvedIntegrityMap: Map<string, string> = new Map();
        integrityMap = resolvedIntegrityMap;
        this.#integrities.set(importerKey, resolvedIntegrityMap);

        const sha256Digest: string = crypto
          .createHash('sha256')
          .update(JSON.stringify(importer))
          .digest('base64');
        const selfIntegrity: string = `${importerKey}:${sha256Digest}:`;
        resolvedIntegrityMap.set(importerKey, selfIntegrity);
        if (this.environmentIntegrity) {
          resolvedIntegrityMap.set(CONFIG_DEPENDENCIES_INTEGRITY_KEY, this.environmentIntegrity);
        }

        const { dependencies, devDependencies, optionalDependencies } = importer;

        const processCollection = (
          collection: Record<string, IPnpmVersionSpecifier>,
          optional: boolean
        ): void => {
          const externalDeps: Record<string, IPnpmVersionSpecifier> = {};
          for (const [name, versionSpecifier] of Object.entries(collection)) {
            const version: string = normalizePnpmVersionSpecifier(versionSpecifier);
            if (version.startsWith('link:')) {
              // This is a workspace-local dependency; resolve it to an importer key and recurse.
              // The link: path is relative to the project folder (which is the importer key itself),
              // so we join the importer key with the link path (not dirname).
              // Lockfile paths are always POSIX, so we use path.posix helpers.
              const linkPath: string = version.slice('link:'.length);
              const targetKey: string = path.posix.normalize(path.posix.join(importerKey, linkPath));
              const linkedIntegrities: Map<string, string> | undefined =
                this.getIntegrityForImporter(targetKey);
              if (linkedIntegrities) {
                for (const [dep, integrity] of linkedIntegrities) {
                  resolvedIntegrityMap.set(dep, integrity);
                }
              }
            } else {
              externalDeps[name] = versionSpecifier;
            }
          }
          this.#addIntegrities(resolvedIntegrityMap, externalDeps, optional);
        };

        if (dependencies) {
          processCollection(dependencies, false);
        }

        if (devDependencies) {
          processCollection(devDependencies, false);
        }

        if (optionalDependencies) {
          processCollection(optionalDependencies, true);
        }
      }
    }

    return integrityMap;
  }

  public isLinkExclusionModified(configured: PnpmLinkExclusion | undefined): boolean {
    const recorded: PnpmLinkExclusion | undefined = this.#shrinkwrapJson.settings?.excludeLinksFromLockfile;
    return configured !== undefined && recorded != null && recorded !== configured;
  }

  /** PNPM filters links by the setting's truthiness. If Rush cannot determine it, PNPM checks the recorded value. */
  public getEffectiveLinkExclusion(configured: PnpmLinkExclusion | undefined): boolean {
    return !!(configured === undefined
      ? this.#shrinkwrapJson.settings?.excludeLinksFromLockfile
      : configured);
  }

  /** If Rush cannot determine the setting, PNPM checks the recorded value, and otherwise it defaults to true. */
  public getEffectiveAutoInstallPeers(configured: boolean | undefined): boolean {
    return configured ?? !!(this.#shrinkwrapJson.settings?.autoInstallPeers ?? true);
  }

  public override async isWorkspaceProjectModifiedAsync(
    project: RushConfigurationProject,
    subspace: Subspace,
    variant: string | undefined,
    prepared?: {
      editor: PackageJsonEditor;
      overrides: PnpmOverrides;
      resolveOverride: ResolvePnpmOverride;
      excludeLinksFromLockfile: boolean;
      autoInstallPeers: boolean;
      onNonLinkResolution: (dependencyName: string) => void;
    }
  ): Promise<boolean> {
    const workspaceRoot: string = subspace.getSubspaceTempFolderPath();
    const importerKey: string = this.getImporterKeyByPath(workspaceRoot, project.projectFolder);

    const importer: IPnpmShrinkwrapImporterYaml | undefined = this.getImporter(importerKey);
    if (!importer) {
      return true;
    }

    let editor: PackageJsonEditor;
    let autoInstallPeers: boolean;
    if (prepared) {
      ({ editor, autoInstallPeers } = prepared);
    } else {
      // Standalone comparisons lack the merged project .npmrc.
      const settings: IPnpmInstallSettings = await getPnpmInstallSettingsAsync(
        project.rushConfiguration,
        subspace
      );
      if (settings.ignorePnpmfile) {
        editor = project.packageJsonEditor;
      } else {
        this.#transformProject ??= await createPnpmProjectTransformerAsync(
          project.rushConfiguration,
          subspace,
          variant,
          settings
        );
        editor = await this.#transformProject(project);
      }
      autoInstallPeers = this.getEffectiveAutoInstallPeers(settings.autoInstallPeers);
    }

    const pnpmVersion: string = project.rushConfiguration.packageManagerToolVersion;
    const catalogs: PnpmCatalogs | undefined = getEffectivePnpmCatalogs(subspace, project.rushConfiguration);
    const overrides: PnpmOverrides = prepared?.overrides ?? new PnpmOverrides(this.overrides, pnpmVersion);
    const resolveOverride: ResolvePnpmOverride =
      prepared?.resolveOverride ?? overrides.forProject(editor, catalogs);
    const allDependencies: PackageJsonDependency[] = [...editor.dependencyList, ...editor.devDependencyList];

    if (this.shrinkwrapFileMajorVersion < ShrinkwrapFileMajorVersion.V6) {
      // PNPM <= v7

      // Then get the unique package names and map them to package versions.
      const dependencyVersions: Map<string, PackageJsonDependency> = new Map();
      for (const packageDependency of allDependencies) {
        // We will also filter out peer dependencies since these are not installed at development time.
        if (packageDependency.dependencyType === DependencyType.Peer) {
          continue;
        }

        const foundDependency: PackageJsonDependency | undefined = dependencyVersions.get(
          packageDependency.name
        );
        if (!foundDependency) {
          dependencyVersions.set(packageDependency.name, packageDependency);
        } else {
          // Shrinkwrap will prioritize optional dependencies, followed by regular dependencies, with dev being
          // the least prioritized. We will only keep the most prioritized option.
          // See: https://github.com/pnpm/pnpm/blob/main/packages/lockfile-utils/src/satisfiesPackageManifest.ts
          switch (foundDependency.dependencyType) {
            case DependencyType.Optional:
              break;
            case DependencyType.Regular:
              if (packageDependency.dependencyType === DependencyType.Optional) {
                dependencyVersions.set(packageDependency.name, packageDependency);
              }
              break;
            case DependencyType.Dev:
              dependencyVersions.set(packageDependency.name, packageDependency);
              break;
          }
        }
      }

      // Then validate that the dependency fields are as expected in the shrinkwrap to avoid false-negatives
      // when moving a package from one field to the other.
      for (const { dependencyType, name } of dependencyVersions.values()) {
        switch (dependencyType) {
          case DependencyType.Optional:
            if (!importer.optionalDependencies?.[name]) return true;
            break;
          case DependencyType.Regular:
            if (!importer.dependencies?.[name]) return true;
            break;
          case DependencyType.Dev:
            if (!importer.devDependencies?.[name]) return true;
            break;
        }
      }

      const specifiers: Record<string, IPnpmVersionSpecifier> | undefined = importer.specifiers;
      if (!specifiers) {
        throw new InternalError('Expected specifiers to be defined, but is expected in lockfile version 5');
      }

      // Then validate the length matches between the importer and the dependency list, since duplicates are
      // a valid use-case. Importers will only take one of these values, so no need to do more work here.
      if (dependencyVersions.size !== Object.keys(specifiers).length) {
        return true;
      }

      // Finally, validate that all values in the importer are also present in the dependency list.
      for (const [importerPackageName, importerVersionSpecifier] of Object.entries(specifiers)) {
        const foundDependency: PackageJsonDependency | undefined =
          dependencyVersions.get(importerPackageName);
        if (!foundDependency) {
          return true;
        }
        const resolvedVersion: string = resolveOverride(foundDependency) ?? foundDependency.version;
        if (resolvedVersion !== importerVersionSpecifier) {
          return true;
        }
      }
    } else {
      //  >= PNPM v8
      const importerOptionalDependencies: Set<string> = new Set(
        Object.keys(importer.optionalDependencies ?? {})
      );
      const importerDependencies: Set<string> = new Set(Object.keys(importer.dependencies ?? {}));
      const importerDevDependencies: Set<string> = new Set(Object.keys(importer.devDependencies ?? {}));
      const importerDependenciesMeta: Set<string> = new Set(Object.keys(importer.dependenciesMeta ?? {}));

      // Standalone comparisons lack the merged project .npmrc. Use the recorded value if necessary.
      let excludeLinksFromLockfile: boolean | undefined = prepared?.excludeLinksFromLockfile;
      if (excludeLinksFromLockfile === undefined) {
        const { linkExclusion: configured } = await getPnpmLinkSettingsAsync(
          project.rushConfiguration,
          subspace
        );
        if (this.isLinkExclusionModified(configured)) {
          return true;
        }
        excludeLinksFromLockfile = this.getEffectiveLinkExclusion(configured);
      }

      const isPnpm12: boolean = semver.gte(pnpmVersion, '12.0.0');
      const isV6: boolean = this.shrinkwrapFileMajorVersion === ShrinkwrapFileMajorVersion.V6;
      const shadowedDevDependencies: Set<string> = new Set();
      for (const dependency of allDependencies) {
        const { name, version } = dependency;
        if (dependency.dependencyType === DependencyType.Dev && shadowedDevDependencies.has(name)) {
          continue;
        }
        let override: string | undefined = resolveOverride(dependency);
        const dependencyType: DependencyType | undefined = overrides.getDependencyType(dependency, override);
        if (dependencyType === undefined) {
          // Do not consume a removed edge: any leftover importer entry makes the lockfile stale.
          continue;
        }
        const isPeer: boolean = dependencyType === DependencyType.Peer;
        // From 12.6 PNPM accepts link: catalog entries and resolves them from its workspace root.
        const catalogVersion: string | undefined =
          override === undefined && semver.gte(pnpmVersion, '12.6.0')
            ? tryResolvePnpmCatalogReference(name, version, catalogs)?.resolvedVersion
            : undefined;
        const isLink: boolean = (override ?? catalogVersion ?? version).startsWith('link:');
        if (isPeer && isLink) {
          const dev: PackageJsonDependency | undefined = editor.tryGetDevDependency(name);
          if (
            !autoInstallPeers ||
            (dev && overrides.getDependencyType(dev, resolveOverride(dev)) !== undefined)
          ) {
            continue;
          }
          // An unprovided peer link is auto-installed in dependencies, unless links are excluded.
          if (!importer.dependencies?.[name]) {
            if (excludeLinksFromLockfile) {
              continue;
            }
            return true;
          }
        }
        const catalogLink: string | undefined = isLink ? catalogVersion : undefined;
        // Before 12.23 PNPM's frozen check still requires a catalog link that it excluded.
        const excludeLink: boolean =
          isLink &&
          excludeLinksFromLockfile &&
          (catalogLink === undefined || semver.gte(pnpmVersion, '12.23.0'));
        const allowRetainedLink: boolean = excludeLink && !isPnpm12;
        if (allowRetainedLink && !isPeer) {
          // PNPM 10/11 filters links after applying precedence, even if the lockfile retained the link.
          shadowedDevDependencies.add(name);
        } else if (excludeLink && isPnpm12) {
          // PNPM 12's frozen check filters links first, exposing any surviving dev or auto-installed peer.
          if (
            isPeer ||
            version.startsWith('link:') ||
            dependency.dependencyType !== DependencyType.Peer ||
            !autoInstallPeers
          ) {
            continue;
          }
          const devDependency: PackageJsonDependency | undefined = editor.tryGetDevDependency(name);
          if (devDependency) {
            const devSpecifier: string = resolveOverride(devDependency) ?? devDependency.version;
            if (devSpecifier !== '-' && !devSpecifier.startsWith('link:')) {
              continue;
            }
          }
          override = undefined;
        }
        let specifierFromLockfile: IPnpmVersionSpecifier | undefined;
        switch (dependencyType) {
          case DependencyType.Optional: {
            specifierFromLockfile = importer.optionalDependencies?.[name];
            importerOptionalDependencies.delete(name);
            break;
          }

          // A peer can be omitted, installed as a regular dependency or provided by a dev dependency.
          case DependencyType.Peer:
          case DependencyType.Dev: {
            specifierFromLockfile = importer.devDependencies?.[name];
            if (specifierFromLockfile) {
              // A peer must not consume a declared dev dependency that may itself be removed.
              if (!isPeer || !editor.tryGetDevDependency(name)) {
                importerDevDependencies.delete(name);
              }
              break;
            }
            if (!isPeer) {
              break;
            }
          }

          // eslint-disable-next-line no-fallthrough
          case DependencyType.Regular:
            specifierFromLockfile = importer.dependencies?.[name];
            importerDependencies.delete(name);
            break;
        }

        if (!specifierFromLockfile) {
          if (!isPeer && !allowRetainedLink) {
            return true;
          }
        } else {
          let specifier: string;
          if (this.shrinkwrapFileMajorVersion >= ShrinkwrapFileMajorVersion.V9) {
            specifier = importer.specifiers[name];
          } else {
            if (typeof specifierFromLockfile === 'string') {
              throw new Error(
                `The PNPM lockfile is in an unexpected format. The "${name}" package is specified as ` +
                  `"${specifierFromLockfile}" instead of an object.`
              );
            }
            specifier = specifierFromLockfile.specifier;
          }

          const expected: string =
            override !== undefined
              ? rebasePnpmLocalSpecifier(override, project, subspace, isV6)
              : isLink
                ? version
                : Path.convertToSlashes(version);
          // Preserve flexible semver peer resolution, but detect changing to or from a link.
          const checkSpecifier: boolean =
            !isPeer ||
            isLink ||
            (!!importer.dependencies?.[name] &&
              (specifier?.startsWith('link:') ||
                normalizePnpmVersionSpecifier(specifierFromLockfile).startsWith('link:')));
          if (checkSpecifier && !allowRetainedLink && specifier !== expected) {
            return true;
          }
          // A catalog link keeps its "catalog:" specifier, but its resolution must match the catalog's target.
          const linkSpecifier: string = catalogLink
            ? rebasePnpmLocalSpecifier(catalogLink, project, subspace, isV6)
            : expected;
          if (linkSpecifier.startsWith('link:')) {
            const resolution: string = normalizePnpmVersionSpecifier(specifierFromLockfile);
            if (allowRetainedLink && !specifier?.startsWith('link:')) {
              return true;
            }
            if (!resolution.startsWith('link:')) {
              // PNPM's own frozen check accepts and installs a non-link resolution. When a plain update
              // keeps it, "rush update --full" resolves the link again.
              if (allowRetainedLink || semver.gte(pnpmVersion, '9.0.0')) {
                prepared?.onNonLinkResolution(name);
                return true;
              }
            } else if (
              semver.satisfies(pnpmVersion, '>=11.28.0 <12 || >=12.15.0') &&
              !linkTargetMatches(
                getPnpmProjectPaths(project, subspace, isV6).projectFolder,
                getPnpmHomeFolder(project.rushConfiguration),
                linkSpecifier,
                resolution,
                isPnpm12
              )
            ) {
              return true;
            }
          }
          if (dependencyType === DependencyType.Regular || dependencyType === DependencyType.Optional) {
            shadowedDevDependencies.add(name);
          }
        }
      }

      for (const { name, injected } of editor.dependencyMetaList) {
        if (importer.dependenciesMeta?.[name]?.injected === injected) {
          importerDependenciesMeta.delete(name);
        }
      }

      // Finally, validate that all values in the importer are also present in the dependency list.
      if (
        importerOptionalDependencies.size > 0 ||
        importerDependencies.size > 0 ||
        importerDevDependencies.size > 0 ||
        importerDependenciesMeta.size > 0
      ) {
        return true;
      }
    }

    return false;
  }

  #getIntegrityForPackage(specifier: string, optional: boolean): Map<string, string> {
    const integrities: Map<string, Map<string, string>> = this.#integrities;

    let integrityMap: Map<string, string> | undefined = integrities.get(specifier);
    if (integrityMap) {
      return integrityMap;
    }

    integrityMap = new Map();
    integrities.set(specifier, integrityMap);

    const shrinkwrapEntry: IPnpmShrinkwrapDependencyYaml | undefined = this.packages.get(specifier);
    if (!shrinkwrapEntry) {
      if (!optional) {
        // This algorithm heeds to be robust against missing shrinkwrap entries, so we can't just throw
        // Instead set it to a value which will not match any valid shrinkwrap record
        integrityMap.set(specifier, 'Missing shrinkwrap entry!');
      }

      // Indicate an empty entry
      return integrityMap;
    }

    // Hash the full shrinkwrap entry instead of using just resolution.integrity.
    // This ensures that changes to sub-dependency resolutions are detected.
    // For example, if package A depends on B@1.0 and B@1.0's resolution of C changes
    // from C@1.3 to C@1.2, the hash of A's shrinkwrap entry will change because
    // the dependencies field in the entry reflects the resolved versions.
    const sha256Digest: string = crypto
      .createHash('sha256')
      .update(JSON.stringify(shrinkwrapEntry))
      .digest('base64');
    const selfIntegrity: string = `${specifier}:${sha256Digest}:`;

    integrityMap.set(specifier, selfIntegrity);
    const { dependencies, optionalDependencies } = shrinkwrapEntry;

    if (dependencies) {
      this.#addIntegrities(integrityMap, dependencies, false);
    }

    if (optionalDependencies) {
      this.#addIntegrities(integrityMap, optionalDependencies, true);
    }

    return integrityMap;
  }

  #addIntegrities(
    integrityMap: Map<string, string>,
    collection: Record<string, IPnpmVersionSpecifier>,
    optional: boolean
  ): void {
    for (const [name, version] of Object.entries(collection)) {
      const normalizedVersion: string = normalizePnpmVersionSpecifier(version);
      if (normalizedVersion.startsWith('link:')) {
        // In a package snapshot, link: paths are resolved relative to the pnpm workspace root,
        // which means they are already direct keys into the importer map.
        const targetKey: string = normalizedVersion.slice('link:'.length);
        const linkedIntegrities: Map<string, string> | undefined = this.getIntegrityForImporter(targetKey);
        if (linkedIntegrities) {
          for (const [dep, integrity] of linkedIntegrities) {
            integrityMap.set(dep, integrity);
          }
        }
      } else {
        const packageId: string = this.#getPackageId(name, version);
        if (integrityMap.has(packageId)) {
          // The entry could already have been added as a nested dependency
          continue;
        }

        const contribution: Map<string, string> = this.#getIntegrityForPackage(packageId, optional);
        for (const [dep, integrity] of contribution) {
          integrityMap.set(dep, integrity);
        }
      }
    }
  }

  /**
   * Gets the package description for a tempProject from the shrinkwrap file.
   */
  #getPackageDescription(tempProjectDependencyKey: string): IPnpmShrinkwrapDependencyYaml | undefined {
    const packageDescription: IPnpmShrinkwrapDependencyYaml | undefined =
      this.packages.get(tempProjectDependencyKey);

    return packageDescription && packageDescription.dependencies ? packageDescription : undefined;
  }

  #getPackageId(name: string, versionSpecifier: IPnpmVersionSpecifier): string {
    const version: string = normalizePnpmVersionSpecifier(versionSpecifier);
    if (this.shrinkwrapFileMajorVersion >= ShrinkwrapFileMajorVersion.V9) {
      return PnpmShrinkwrapFile.getLockfileV9PackageId(name, version);
    } else if (this.shrinkwrapFileMajorVersion >= ShrinkwrapFileMajorVersion.V6) {
      if (version.startsWith('@github')) {
        // This is a github repo reference
        return version;
      } else {
        return version.startsWith('/') ? version : `/${name}@${version}`;
      }
    } else {
      // Version can sometimes be in the form of a path that's already in the /name/version format.
      return version.indexOf('/') !== -1 ? version : `/${name}/${version}`;
    }
  }

  #parsePnpmDependencyKey(
    dependencyName: string,
    pnpmDependencyKey: IPnpmVersionSpecifier
  ): DependencySpecifier | undefined {
    if (pnpmDependencyKey) {
      const result: DependencySpecifier | undefined =
        this.shrinkwrapFileMajorVersion >= ShrinkwrapFileMajorVersion.V9
          ? parsePnpm9DependencyKey(dependencyName, pnpmDependencyKey)
          : parsePnpmDependencyKey(dependencyName, pnpmDependencyKey);

      if (!result) {
        throw new Error(
          `Cannot parse PNPM shrinkwrap version specifier: "${pnpmDependencyKey}"` +
            ` for "${dependencyName}"`
        );
      }

      return result;
    } else {
      return undefined;
    }
  }

  #serializeInternal(omitImporters: boolean = false): string {
    const workspace: string = serializeDocument(this.#yaml, this.#shrinkwrapJson, omitImporters);
    if (!this.#environmentLockfile) {
      return workspace;
    }
    const environment: string = serializeDocument(this.#yaml, this.#environmentLockfile, omitImporters);
    return `---\n${environment}---\n${workspace}`;
  }
}

function serializeDocument(
  yaml: IPnpmYamlCodec,
  document: IPnpmShrinkwrapYaml | LockfileFileV9,
  omitImporters: boolean
): string {
  // Omit empty top-level properties populated by Rush but not written by PNPM.
  const shrinkwrapToSerialize: { [key: string]: unknown } = {};
  for (const [key, value] of Object.entries(document)) {
    if (omitImporters && key === 'importers') {
      continue;
    }

    if (!value || typeof value !== 'object' || Object.keys(value).length > 0) {
      shrinkwrapToSerialize[key] = value;
    }
  }

  return yaml.serialize(shrinkwrapToSerialize);
}
