// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import { realpathSync } from 'node:fs';
import * as path from 'node:path';

import * as semver from 'semver';

import {
  FileConstants,
  FileSystem,
  type IPackageJson,
  JsonFile,
  Objects,
  Path
} from '@rushstack/node-core-library';

import type { Subspace } from '../../api/Subspace';
import { PnpmLockfileEditor, type IPnpmYamlCodec } from '../pnpm/PnpmLockfileEditor';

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
  if (!Objects.isRecord(error) || error.code !== 'MODULE_NOT_FOUND' || typeof error.message !== 'string') {
    return false;
  }
  const importer: unknown = Array.isArray(error.requireStack) && error.requireStack[0];
  const request: string | undefined = /^Cannot find module '(.+)'/.exec(error.message)?.[1];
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
    if (path.isAbsolute(request) || request.startsWith('.')) {
      // A broken relative import inside an installed package is a hook error, not a bootstrap request.
      if (
        Path.isUnderOrEqual(tryGetRealPathOfAncestor(path.resolve(importerFolder, request)), dependency) &&
        !Path.isUnder(realImporter, dependency)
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

export async function hasPackageJsonConfigDependenciesAsync(packageJsonFilename: string): Promise<boolean> {
  let packageJson: Record<string, unknown>;
  try {
    packageJson = await JsonFile.loadAsync(packageJsonFilename);
  } catch (error) {
    if (FileSystem.isNotExistError(error)) {
      return false;
    }
    // Do not include excerpts of the PNPM configuration in the error.
    throw new Error(`Unable to read the PNPM settings from ${packageJsonFilename}.`);
  }
  const { pnpm } = packageJson;
  const configDependencies: unknown =
    pnpm && typeof pnpm === 'object' ? (pnpm as Record<string, unknown>).configDependencies : undefined;
  return (
    !!configDependencies &&
    (typeof configDependencies !== 'object' || Object.keys(configDependencies).length > 0)
  );
}

const PNPMFILE_SETTING_NAMES: ReadonlySet<string> = new Set(['pnpmfile', 'globalpnpmfile']);

/**
 * Since PNPM 10.8, "updateConfig" hooks can change any setting after "pnpm config list" reports it.
 * Rush's generated pnpmfiles don't have this hook, so only other pnpmfiles and config dependency plugins matter.
 * PNPM loads a global pnpmfile that it doesn't ignore before the update anyway, so Rush loads it to allow
 * one without "updateConfig".
 * @param checkGlobalPnpmfileAsync - Describes why a global pnpmfile may change the settings, or returns undefined
 * if it does not. If omitted, any global pnpmfile other than Rush's own is reported.
 */
export async function getUpdateConfigHookSourcesAsync(
  pnpmVersion: string,
  settings: Record<string, unknown>,
  workspaceSettings: Record<string, unknown>,
  workingDirectory: string,
  rushPnpmfiles: string[],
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
        path.resolve(workingDirectory, value)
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
