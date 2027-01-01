// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import { realpathSync } from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

import * as semver from 'semver';

import {
  FileConstants,
  FileSystem,
  type IPackageJson,
  JsonFile,
  Objects,
  Path
} from '@rushstack/node-core-library';

import type { ILastInstallFlagJson } from '../../api/LastInstallFlag';
import type { Subspace } from '../../api/Subspace';
import { RushConstants } from '../RushConstants';
import { resolvePnpmfilePath } from '../pnpm/PnpmLinkExclusion';
import { PnpmLockfileEditor, type IPnpmYamlCodec } from '../pnpm/PnpmLockfileEditor';
import type { PnpmShrinkwrapFile } from '../pnpm/PnpmShrinkwrapFile';

export type ConfigDependencyState = 'current' | 'missing' | 'outdated';

/** Identify only patches that PNPM installs itself, including through an alias of the workspace, by provider. */
export function getConfigDependencyPatches(
  folder: string,
  dependencies: Record<string, unknown> | undefined,
  patches: Record<string, string> | undefined
): Map<string, string> {
  const files: Map<string, string> = new Map();
  if (dependencies && patches) {
    const packages: [string, string][] = Object.entries(dependencies).map(([name, specifier]) => {
      const pin: unknown = Objects.isRecord(specifier) ? specifier.integrity : specifier;
      const version: string = typeof pin === 'string' ? `@${pin.split('+')[0]}` : '';
      return [
        tryGetRealPathOfAncestor(path.join(folder, 'node_modules', '.pnpm-config', name)),
        name + version
      ];
    });
    for (const file of Object.values(patches)) {
      const absolute: string = path.resolve(folder, file);
      const real: string = tryGetRealPathOfAncestor(absolute);
      const provider: [string, string] | undefined = packages.find(([dependency]) =>
        Path.isUnder(real, dependency)
      );
      if (provider) {
        files.set(absolute, provider[1]);
      }
    }
  }
  return files;
}

export function isMissingConfigImport(
  error: unknown,
  subspace: Subspace,
  configDependencies: Record<string, unknown>
): boolean {
  if (!Objects.isRecord(error) || typeof error.message !== 'string') {
    return false;
  }
  let importer: unknown;
  let request: string | undefined;
  if (error.code === 'MODULE_NOT_FOUND') {
    importer = Array.isArray(error.requireStack) && error.requireStack[0];
    request = /^Cannot find module '(.+)'/.exec(error.message)?.[1];
  } else if (error.code === 'ERR_MODULE_NOT_FOUND') {
    // An ES module reports the resolved path (or a bare package name) and its importer only in the message.
    const match: RegExpExecArray | null =
      /^Cannot find (?:module|package) '(.+)' imported from ([^\r\n]+)/.exec(error.message);
    request = match?.[1];
    importer = match?.[2]?.startsWith('file:') ? fileURLToPath(match[2]) : match?.[2];
  }
  if (typeof importer !== 'string' || !request) {
    return false;
  }
  // Compare real paths, since either path can use a symlink or (on Windows) a short folder name.
  const folder: string = path.join(
    tryGetRealPath(subspace.getSubspaceTempFolderPath()),
    'node_modules',
    '.pnpm-config'
  );
  const importerFolder: string = tryGetRealPath(path.dirname(importer));
  const realImporter: string = path.join(importerFolder, path.basename(importer));
  for (const name of Object.keys(configDependencies)) {
    const dependency: string = path.join(folder, name);
    // PNPM 12 links each configuration dependency to its global virtual store.
    const isInDependency = (target: string, equal: boolean): boolean =>
      [dependency, tryGetRealPath(dependency)].some((root) =>
        equal ? Path.isUnderOrEqual(target, root) : Path.isUnder(target, root)
      );
    if (path.isAbsolute(request) || request.startsWith('.')) {
      // A broken relative import inside an installed package is a hook error, not a bootstrap request.
      if (
        isInDependency(tryGetRealPathOfAncestor(path.resolve(importerFolder, request)), true) &&
        !isInDependency(realImporter, false)
      ) {
        return true;
      }
    } else if (Path.isUnder(realImporter, tryGetRealPath(dependency))) {
      // PNPM can repair a missing optional child without replacing its parent's package.json.
      const manifest: IPackageJson = JsonFile.load(path.join(dependency, FileConstants.PackageJson));
      if (
        Object.keys(manifest.optionalDependencies ?? {}).some(
          (child) => request === child || request.startsWith(`${child}/`)
        )
      ) {
        return true;
      }
    }
  }
  return false;
}

/** Resolves the nearest existing ancestor, so that a missing path uses the same spelling as real paths. */
export function tryGetRealPathOfAncestor(target: string): string {
  try {
    return realpathSync.native(target);
  } catch (error) {
    if (!FileSystem.isNotExistError(error)) {
      throw error;
    }
  }
  const parent: string = path.dirname(target);
  return parent === target ? target : path.join(tryGetRealPathOfAncestor(parent), path.basename(target));
}

// A missing path can't be a Rush project folder, so keep it unchanged.
export function tryGetRealPath(folder: string): string {
  try {
    return realpathSync.native(folder);
  } catch (error) {
    if (!FileSystem.isNotExistError(error)) {
      throw error;
    }
    return folder;
  }
}

/** Whether a path is in the folder where PNPM installs one of these configuration dependencies. */
export function isInConfigDependency(
  subspace: Subspace,
  configDependencies: Record<string, unknown>,
  target: string
): boolean {
  const tempFolder: string = subspace.getSubspaceTempFolderPath();
  const getFolder = (root: string, name: string): string =>
    path.join(root, RushConstants.nodeModulesFolderName, '.pnpm-config', name);
  const realTempFolder: string = tryGetRealPath(tempFolder);
  const resolvedTarget: string = path.resolve(target);
  const realTarget: string = tryGetRealPathOfAncestor(resolvedTarget);
  // PNPM 12 links each configuration dependency to its global virtual store.
  return Object.keys(configDependencies).some(
    (name) =>
      Path.isUnder(resolvedTarget, getFolder(tempFolder, name)) ||
      Path.isUnder(realTarget, getFolder(realTempFolder, name)) ||
      Path.isUnder(realTarget, tryGetRealPath(getFolder(tempFolder, name)))
  );
}

export async function readWorkspaceSettingsAsync(
  workspaceFilename: string
): Promise<Record<string, unknown>> {
  let workspaceYaml: unknown;
  try {
    const yaml: IPnpmYamlCodec = await PnpmLockfileEditor.loadYamlAsync();
    workspaceYaml = yaml.parse(await FileSystem.readFileAsync(workspaceFilename));
  } catch (error) {
    if (FileSystem.isNotExistError(error)) {
      return {};
    }
    // Do not include excerpts of the user's PNPM configuration in the error.
    throw new Error(`Unable to read the lockfile settings from ${workspaceFilename}.`);
  }
  return workspaceYaml && typeof workspaceYaml === 'object' && !Array.isArray(workspaceYaml)
    ? (workspaceYaml as Record<string, unknown>)
    : {};
}

const PNPMFILE_SETTING_NAMES: ReadonlySet<string> = new Set(['pnpmfile', 'globalpnpmfile']);

/**
 * Since PNPM 10.8, "updateConfig" hooks can change any setting after "pnpm config list" reports it.
 * Rush's generated pnpmfiles don't have this hook, so only other pnpmfiles and config dependency plugins matter.
 * PNPM loads a global pnpmfile that it doesn't ignore before the update anyway, so Rush loads it to allow
 * one without "updateConfig".
 * @param environment - The environment of the PNPM child process, which resolves a "~/" global pnpmfile path
 * @param checkGlobalPnpmfileAsync - Describes why a global pnpmfile may change the settings, or returns undefined
 * if it does not. If omitted, any global pnpmfile other than Rush's own is reported.
 */
export async function getUpdateConfigHookSourcesAsync(
  pnpmVersion: string,
  settings: Record<string, unknown>,
  workspaceSettings: Record<string, unknown>,
  workingDirectory: string,
  rushPnpmfiles: string[],
  environment: NodeJS.ProcessEnv,
  checkGlobalPnpmfileAsync: ((filename: string) => Promise<string | undefined>) | undefined
): Promise<string[]> {
  if (semver.lt(pnpmVersion, '10.8.0')) {
    return [];
  }
  // PNPM resolves relative paths from the folder where Rush runs it, which contains Rush's pnpmfiles.
  const rushPnpmfilePaths: string[] = rushPnpmfiles.map((filename) =>
    path.resolve(workingDirectory, filename)
  );
  const isOtherPnpmfile = (value: unknown): boolean =>
    Array.isArray(value)
      ? value.some(isOtherPnpmfile)
      : !!value &&
        (typeof value !== 'string' ||
          !rushPnpmfilePaths.some((filename) =>
            Path.isEqual(path.resolve(workingDirectory, value), filename)
          ));
  const sources: string[] = [];
  for (const [key, value] of Object.entries(settings)) {
    const name: string = key.replace(/[-_]/g, '').toLowerCase();
    if (!PNPMFILE_SETTING_NAMES.has(name) || !isOtherPnpmfile(value)) {
      continue;
    }
    if (name === 'globalpnpmfile' && checkGlobalPnpmfileAsync && typeof value === 'string') {
      const reason: string | undefined = await checkGlobalPnpmfileAsync(
        resolvePnpmfilePath(value, workingDirectory, environment)
      );
      if (reason) {
        sources.push(`the "${key}" setting (${reason})`);
      }
    } else {
      sources.push(`the "${key}" setting`);
    }
  }
  // PNPM 10.13 added config dependency plugins.
  const { configDependencies } = workspaceSettings;
  if (semver.gte(pnpmVersion, '10.13.0') && configDependencies && typeof configDependencies === 'object') {
    for (const name of Object.keys(configDependencies)) {
      if (
        name.startsWith('pnpm-plugin-') ||
        name.startsWith('@pnpm/plugin-') ||
        name.includes('/pnpm-plugin-')
      ) {
        sources.push(`the "${name}" config dependency`);
      }
    }
  }
  return sources;
}

export async function isConfigDependencyMissingAsync(
  subspace: Subspace,
  configDependencies: Record<string, unknown>
): Promise<boolean> {
  const folder: string = `${subspace.getSubspaceTempFolderPath()}/${RushConstants.nodeModulesFolderName}/.pnpm-config`;
  for (const name of Object.keys(configDependencies)) {
    if (!(await FileSystem.existsAsync(`${folder}/${name}/${FileConstants.PackageJson}`))) {
      return true;
    }
  }
  return false;
}

export interface IConfigDependencyStateOptions {
  pnpmVersion: string;
  /** Whether PNPM may resolve the configuration dependencies again, as for "rush update" */
  allowShrinkwrapUpdates: boolean;
  fullUpgrade: boolean;
  /**
   * The install flag of the installation that contains the configuration dependencies. BaseInstallManager
   * moves the flag before its later checks, so read it before then.
   */
  installFlag: Partial<ILastInstallFlagJson> | undefined;
}

/**
 * "outdated" means the hook must not run before PNPM replaces a package. "missing" means a package
 * is absent, which the hook may not need.
 */
export async function getConfigDependencyStateAsync(
  subspace: Subspace,
  configDependencies: Record<string, unknown>,
  shrinkwrapFile: PnpmShrinkwrapFile | undefined,
  { pnpmVersion, allowShrinkwrapUpdates, fullUpgrade, installFlag }: IConfigDependencyStateOptions
): Promise<ConfigDependencyState> {
  const folder: string = `${subspace.getSubspaceTempFolderPath()}/${RushConstants.nodeModulesFolderName}/.pnpm-config`;
  let compareLockfile: boolean = false;
  let missing: boolean = false;
  for (const [name, specifier] of Object.entries(configDependencies)) {
    let installed: unknown;
    try {
      ({ version: installed } = await JsonFile.loadAsync(`${folder}/${name}/${FileConstants.PackageJson}`));
    } catch (error) {
      if (FileSystem.isNotExistError(error)) {
        missing = true;
        continue;
      }
      throw error;
    }
    const pin: unknown = Objects.isRecord(specifier) ? specifier.integrity : specifier;
    const range: string | undefined =
      (typeof pin === 'string' && semver.validRange(pin.split('+')[0])) || undefined;
    if (fullUpgrade && typeof pin === 'string' && !pin.includes('+') && !semver.valid(pin)) {
      // Without a lockfile, PNPM resolves a range or dist-tag again and may replace the installed package.
      return 'outdated';
    }
    const locked: string | undefined = shrinkwrapFile?.getConfigDependencyVersion(name);
    if (
      !locked &&
      allowShrinkwrapUpdates &&
      typeof pin === 'string' &&
      /\+sha\d+-/.test(pin) &&
      semver.gte(pnpmVersion, '11.0.0')
    ) {
      // Without a locked resolution, PNPM 11 and later install a pinned integrity even at the installed
      // version. Only a frozen install keeps the installed package, and it fails instead.
      return 'outdated';
    }
    if (
      typeof installed !== 'string' ||
      (range !== undefined && !semver.satisfies(installed, range)) ||
      (locked && semver.valid(locked) && installed !== locked)
    ) {
      return 'outdated';
    }
    compareLockfile ||= !!locked;
  }
  // lock.yaml omits the configuration document, and a refused install may have staged a different
  // wanted lockfile. Only a successful install can establish the previous resolution.
  if (
    compareLockfile &&
    shrinkwrapFile?.environmentIntegrity &&
    installFlag?.pnpmConfigDependenciesHash !== shrinkwrapFile.environmentIntegrity
  ) {
    return 'outdated';
  }
  return missing ? 'missing' : 'current';
}
