// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import { readFile } from 'node:fs/promises';

import type { IResolverContext } from '../../types';

/**
 * Reads the package index of a pnpm store, which lists the files in each package.
 */
export interface IPnpmStoreIndex {
  /**
   * Looks up a package in the store index, and finds the folders in the package that contain a
   * nested "package.json" file.
   * @param context - The package
   * @param integrity - The integrity hash of the package from the lockfile
   * @returns The paths of the folders relative to the package root, or `undefined` if the store
   * index does not have the package
   */
  tryGetNestedPackageJsonDirsAsync(
    context: IResolverContext,
    integrity: string
  ): Promise<string[] | undefined>;

  /**
   * Releases the resources held by the store index.
   */
  dispose(): void;
}

const PACKAGE_JSON_SUFFIX: '/package.json' = '/package.json';
const JSON_INDEX_END_TOKEN: string = `${PACKAGE_JSON_SUFFIX}":`;

/**
 * Converts an integrity hash like
 * sha512-C6uiGQJ+Gt4RyHXXYt+v9f+SN1v83x68URwgxNQ98cvH8kxiuywWGP4XeNZ1paOzZ63aY3cTciCEQJNFUljlLw==
 * to its hex representation, e.g.
 * 0baba219027e1ade11c875d762dfaff5ff92375bfcdf1ebc511c20c4d43df1cbc7f24c62bb2c1618fe1778d675a5a3b367adda6377137220844093455258e52f
 */
export function integrityToHex(integrity: string): string {
  const prefixIndex: number = integrity.indexOf('-');
  return Buffer.from(integrity.slice(prefixIndex + 1), 'base64').toString('hex');
}

export function isNotFoundError(error: unknown): boolean {
  const code: unknown = (error as NodeJS.ErrnoException | undefined)?.code;
  return code === 'ENOENT' || code === 'ENOTDIR';
}

/**
 * Finds the folders that contain a nested "package.json" file, given the paths of the files in a package.
 */
export function getNestedPackageJsonDirs(filePaths: Iterable<unknown>): string[] {
  const nestedPackageDirs: string[] = [];
  for (const filePath of filePaths) {
    if (typeof filePath === 'string' && filePath.endsWith(PACKAGE_JSON_SUFFIX)) {
      nestedPackageDirs.push(filePath.slice(0, -PACKAGE_JSON_SUFFIX.length));
    }
  }
  return nestedPackageDirs;
}

/**
 * Finds the folders that contain a nested "package.json" file in the content of a JSON index file
 * from a pnpm 8, 9, or 10 store, without parsing the JSON.
 */
export function getNestedPackageJsonDirsFromJsonIndex(indexContent: string, indexPath: string): string[] {
  const nestedPackageDirs: string[] = [];
  let endIndex: number = indexContent.lastIndexOf(JSON_INDEX_END_TOKEN);
  while (endIndex > 0) {
    const startIndex: number = indexContent.lastIndexOf('"', endIndex);
    if (startIndex < 0) {
      throw new Error(
        `Malformed index file at ${indexPath}: missing starting quote for nested package.json path`
      );
    }
    nestedPackageDirs.push(indexContent.slice(startIndex + 1, endIndex));
    endIndex = indexContent.lastIndexOf(JSON_INDEX_END_TOKEN, startIndex - 1);
  }
  return nestedPackageDirs;
}

/**
 * Reads a JSON index file from a pnpm 8, 9, or 10 store.
 * @returns The nested "package.json" folders, or `undefined` if the index file does not exist
 */
export async function tryReadJsonIndexFileAsync(indexPath: string): Promise<string[] | undefined> {
  let indexContent: string;
  try {
    indexContent = await readFile(indexPath, 'utf8');
  } catch (error) {
    if (isNotFoundError(error)) {
      return undefined;
    }
    throw error;
  }
  return getNestedPackageJsonDirsFromJsonIndex(indexContent, indexPath);
}

/**
 * A store index for stores whose index cannot be read. Every lookup misses.
 */
export const EMPTY_STORE_INDEX: IPnpmStoreIndex = {
  tryGetNestedPackageJsonDirsAsync: async () => undefined,
  dispose: () => {
    // Nothing to release
  }
};
