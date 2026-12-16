// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import * as path from 'node:path';

import { FileSystem, Path } from '@rushstack/node-core-library';

import { RushConstants } from '../RushConstants';

export interface IInstalledLayout {
  virtualStoreDir: string;
  virtualStoreDirMaxLength: number;
  packageManager?: string;
}

interface IModulesManifest extends Partial<IInstalledLayout> {
  nodeLinker?: string;
}

export async function readIsolatedPnpmLayoutAsync(
  workspaceFolder: string
): Promise<IInstalledLayout | undefined> {
  const modulesFolder: string = path.join(workspaceFolder, RushConstants.nodeModulesFolderName);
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
  const installed: IModulesManifest | undefined = yaml.load(contents, { filename: manifest }) as
    | IModulesManifest
    | undefined;
  if (installed?.nodeLinker !== 'isolated' || typeof installed.virtualStoreDir !== 'string') {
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
    virtualStoreDir: path.resolve(modulesFolder, installed.virtualStoreDir),
    virtualStoreDirMaxLength: maxLength,
    packageManager
  };
}

/**
 * PNPM 12 can leave links between packages pointing at their old names when reusing an external
 * virtual store. Check before recycling node_modules, while the previous layout is still available.
 */
export async function checkExternalVirtualStoreLayoutAsync(
  workspaceFolder: string,
  getPnpmConfigAsync: (key: string) => Promise<string>
): Promise<void> {
  const installed: IInstalledLayout | undefined = await readIsolatedPnpmLayoutAsync(workspaceFolder);
  if (!installed) {
    return;
  }
  const modulesFolder: string = path.join(workspaceFolder, RushConstants.nodeModulesFolderName);
  const oldStore: string = installed.virtualStoreDir;
  if (Path.isUnderOrEqual(oldStore, modulesFolder)) {
    return;
  }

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
