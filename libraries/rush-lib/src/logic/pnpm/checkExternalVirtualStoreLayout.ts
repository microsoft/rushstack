// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import { type BigIntStats, statSync } from 'node:fs';
import * as path from 'node:path';

import * as semver from 'semver';

import { FileSystem, JsonFile, Path } from '@rushstack/node-core-library';

import type { ILastInstallFlagJson } from '../../api/LastInstallFlag';
import { RushConstants } from '../RushConstants';

export interface IInstalledLayout {
  virtualStoreDir: string;
  virtualStoreDirMaxLength: number;
  isExternal: boolean;
  packageManager?: string;
}

interface IModulesManifest extends Partial<IInstalledLayout> {
  nodeLinker?: string;
  storeDir?: string;
  ignoredBuilds?: string[];
}

interface IPnpmWorkspaceState {
  settings?: { enableGlobalVirtualStore?: unknown; virtualStoreType?: unknown };
}

const PNPM_WORKSPACE_STATE_FILENAME: string = '.pnpm-workspace-state-v1.json';
export const MINIMUM_PNPM_VERSION_FOR_GLOBAL_VIRTUAL_STORE: string = '10.12.1';

export function getStoreFolderIdentity(folder: string): string | undefined {
  const stats: BigIntStats | undefined = statSync(folder, { bigint: true, throwIfNoEntry: false });
  return stats && `${stats.dev}:${stats.ino}:${stats.birthtimeNs}`;
}

/**
 * PNPM's global virtual store is shared by every checkout that uses the same content-addressable store,
 * and its folders are keyed by hashes rather than by `virtualStoreDirMaxLength`. PNPM places it at
 * `storeDir/links` unless `virtualStoreDir` moves it, as PNPM 10.34, 11.29 and 12.30 all do.
 */
async function usesGlobalVirtualStoreAsync(
  modulesFolder: string,
  installed: IModulesManifest,
  virtualStoreDir: string,
  installFlag: Partial<ILastInstallFlagJson> | undefined
): Promise<boolean> {
  const version: string | null =
    typeof installed.packageManager === 'string' && installed.packageManager.startsWith('pnpm@')
      ? semver.valid(installed.packageManager.slice('pnpm@'.length))
      : null;
  if (version && semver.lt(version, MINIMUM_PNPM_VERSION_FOR_GLOBAL_VIRTUAL_STORE)) {
    return false;
  }
  let state: IPnpmWorkspaceState | undefined;
  try {
    state = await JsonFile.loadAsync(path.join(modulesFolder, PNPM_WORKSPACE_STATE_FILENAME));
  } catch (error) {
    if (!FileSystem.isNotExistError(error)) {
      throw error;
    }
  }
  // PNPM 11.29 and 12.30 record only enableGlobalVirtualStore, but virtualStoreType takes precedence in
  // PNPM's settings, as in the resolver cache plugin.
  const type: unknown = state?.settings?.virtualStoreType;
  if (typeof type === 'string') {
    return type === 'global';
  }
  const enabled: unknown = state?.settings?.enableGlobalVirtualStore;
  if (typeof enabled === 'boolean') {
    return enabled;
  }
  // PNPM 12 omits false settings. The path alone is ambiguous for private stores.
  if (version?.startsWith('12.') && state?.settings && enabled === undefined) {
    return false;
  }
  // PNPM 10 and early PNPM 11 omit the setting, and a partial restore can omit PNPM 12's state.
  // Either store can have any path, even storeDir/links, so only a matching install flag identifies it.
  if (version) {
    const flagVersion: unknown = installFlag?.packageManagerVersion;
    return (
      installFlag?.packageManager === 'pnpm' &&
      typeof flagVersion === 'string' &&
      installed.packageManager === `pnpm@${flagVersion}` &&
      installFlag.pnpmGlobalVirtualStore === true
    );
  }
  return (
    typeof installed.storeDir === 'string' &&
    Path.isEqual(virtualStoreDir, path.resolve(modulesFolder, installed.storeDir, 'links'))
  );
}

export async function readPnpmModulesManifestAsync(
  modulesFolder: string
): Promise<IModulesManifest | undefined> {
  const manifest: string = path.join(modulesFolder, RushConstants.pnpmModulesFilename);
  let contents: string;
  try {
    contents = await FileSystem.readFileAsync(manifest);
  } catch (error) {
    if (FileSystem.isNotExistError(error)) {
      return;
    }
    throw error;
  }
  const yaml: typeof import('js-yaml') = await import('js-yaml');
  return yaml.load(contents, { filename: manifest }) as IModulesManifest | undefined;
}

/**
 * Reads the layout of an isolated installation with its own virtual store. Returns undefined for other
 * node linkers and for the global virtual store, whose links Rush must not interpret.
 *
 * @param installFlag - Rush's last-install flag for this installation, if known. When it matches the
 * installed PNPM version, it identifies a global virtual store that the workspace state doesn't record.
 */
export async function readIsolatedPnpmLayoutAsync(
  workspaceFolder: string,
  installFlag?: Partial<ILastInstallFlagJson>
): Promise<IInstalledLayout | undefined> {
  const modulesFolder: string = path.join(workspaceFolder, RushConstants.nodeModulesFolderName);
  const installed: IModulesManifest | undefined = await readPnpmModulesManifestAsync(modulesFolder);
  if (installed?.nodeLinker !== 'isolated' || typeof installed.virtualStoreDir !== 'string') {
    return;
  }
  const virtualStoreDir: string = path.resolve(modulesFolder, installed.virtualStoreDir);
  if (await usesGlobalVirtualStoreAsync(modulesFolder, installed, virtualStoreDir, installFlag)) {
    return;
  }
  const packageManager: string | undefined =
    typeof installed.packageManager === 'string' ? installed.packageManager : undefined;
  // PNPM 8 used a fixed limit and didn't write it to .modules.yaml.
  const maxLength: number | undefined = packageManager?.startsWith('pnpm@8.')
    ? 120
    : installed.virtualStoreDirMaxLength;
  if (typeof maxLength !== 'number') {
    return;
  }
  return {
    virtualStoreDir,
    virtualStoreDirMaxLength: maxLength,
    isExternal: !Path.isUnderOrEqual(virtualStoreDir, modulesFolder),
    packageManager
  };
}

/**
 * PNPM 12 can leave links between packages pointing at their old names when reusing an external
 * virtual store. Check before recycling node_modules, while the previous layout is still available.
 */
export async function checkExternalVirtualStoreLayoutAsync(
  workspaceFolder: string,
  getPnpmConfigAsync: (key: string) => Promise<string>,
  previousLayout?: IInstalledLayout
): Promise<void> {
  const installed: IInstalledLayout | undefined =
    previousLayout ?? (await readIsolatedPnpmLayoutAsync(workspaceFolder));
  if (!installed?.isExternal) {
    return;
  }
  const modulesFolder: string = path.join(workspaceFolder, RushConstants.nodeModulesFolderName);
  const oldStore: string = installed.virtualStoreDir;

  // Ask PNPM for the effective settings rather than guessing workspace, user, and environment precedence.
  const configuredLength: unknown = JSON.parse(await getPnpmConfigAsync('virtualStoreDirMaxLength'));
  const newLength: number =
    configuredLength === null ? (process.platform === 'win32' ? 60 : 120) : Number(configuredLength);
  if (
    (configuredLength !== null &&
      typeof configuredLength !== 'number' &&
      typeof configuredLength !== 'string') ||
    !Number.isSafeInteger(newLength) ||
    newLength < 0
  ) {
    throw new Error('PNPM virtualStoreDirMaxLength must be a nonnegative integer.');
  }
  if (newLength === installed.virtualStoreDirMaxLength) {
    return;
  }
  // The new installation will not reuse the old store's folder names.
  if (JSON.parse(await getPnpmConfigAsync('enableGlobalVirtualStore')) === true) {
    return;
  }
  const configuredDir: unknown = JSON.parse(await getPnpmConfigAsync('virtualStoreDir'));
  if (configuredDir !== null && typeof configuredDir !== 'string') {
    throw new Error('PNPM virtualStoreDir must be a path.');
  }
  const newStore: string =
    configuredDir === null ? path.join(modulesFolder, '.pnpm') : path.resolve(workspaceFolder, configuredDir);
  try {
    if (
      !Path.isEqual(await FileSystem.getRealPathAsync(oldStore), await FileSystem.getRealPathAsync(newStore))
    ) {
      return;
    }
    if (!(await FileSystem.readFolderItemNamesAsync(oldStore)).length) {
      return;
    }
  } catch (error) {
    if (FileSystem.isNotExistError(error)) {
      return;
    }
    throw error;
  }
  throw new Error(
    `Cannot reuse external PNPM virtual store "${oldStore}" after changing virtualStoreDirMaxLength ` +
      `from ${installed.virtualStoreDirMaxLength} to ${newLength}. A frozen install can retain links ` +
      'to the old folders. Run rush install in a clean checkout with a new, empty virtualStoreDir. ' +
      'The content-addressable PNPM store can be reused.'
  );
}
