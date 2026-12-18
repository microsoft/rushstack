// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import type { Dirent } from 'node:fs';
import { readdir } from 'node:fs/promises';

import { isNotFoundError } from './pnpm/store/common';

/**
 * Finds the folders in an installed package that contain a nested "package.json" file by scanning the
 * package folder. This is slower than reading the pnpm store index, so it is only used for packages that
 * cannot be found in the store index.
 * @param packageRoot - The folder of the installed package
 * @returns The paths of the folders relative to the package root, or `undefined` if the package folder
 * does not exist
 */
export async function tryFindNestedPackageJsonDirsOnDiskAsync(
  packageRoot: string
): Promise<string[] | undefined> {
  let rootEntries: Dirent[];
  try {
    rootEntries = await readdir(packageRoot, { withFileTypes: true });
  } catch (error) {
    if (isNotFoundError(error)) {
      return undefined;
    }
    throw error;
  }

  const nestedPackageDirs: string[] = [];
  const relativeFolders: string[] = [''];
  for (let i: number = 0; i < relativeFolders.length; i++) {
    const relativeFolder: string = relativeFolders[i];
    const entries: Dirent[] =
      i === 0 ? rootEntries : await readdir(`${packageRoot}/${relativeFolder}`, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.isDirectory()) {
        relativeFolders.push(relativeFolder ? `${relativeFolder}/${entry.name}` : entry.name);
      } else if (relativeFolder && entry.name === 'package.json') {
        nestedPackageDirs.push(relativeFolder);
      }
    }
  }
  return nestedPackageDirs;
}
