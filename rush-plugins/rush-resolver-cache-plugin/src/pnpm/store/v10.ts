// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

// Store v10 index path format (used by pnpm 10):
// {storeDir}/index/{hash[0:2]}/{hash[2:64]}-{name}@{version}.json
// where {storeDir} is the "v10" folder of the pnpm store.
// Falls back to directory scan when the primary path doesn't exist.

import { type Dirent, existsSync, readdirSync } from 'node:fs';

import type { IResolverContext } from '../../types';
import { type IPnpmStoreIndex, integrityToHex, tryReadJsonIndexFileAsync } from './common';

const SCOPE_SEPARATOR_REGEX: RegExp = /\//g;

export function getStoreIndexPath(storeDir: string, context: IResolverContext, hash: string): string {
  // pnpm 10 truncates integrity hashes to 32 bytes (64 hex chars) for index paths.
  const truncHash: string = hash.length > 64 ? hash.slice(0, 64) : hash;
  const hashDir: string = truncHash.slice(0, 2);
  const hashRest: string = truncHash.slice(2);
  // pnpm 10 index path format: <hash (0-2)>/<hash (2-64)>-<name>@<version>.json
  const pkgName: string = (context.name || '').replace(SCOPE_SEPARATOR_REGEX, '+');
  const nameVer: string = context.version ? `${pkgName}@${context.version}` : pkgName;
  let indexPath: string = `${storeDir}/index/${hashDir}/${hashRest}-${nameVer}.json`;
  // For truncated/hashed folder names, nameVer from the key may be wrong.
  // Fallback: scan the directory for a file matching the hash prefix.
  if (!existsSync(indexPath)) {
    const dir: string = `${storeDir}/index/${hashDir}/`;
    const filePrefix: string = `${hashRest}-`;
    try {
      const entries: Dirent[] = readdirSync(dir, { withFileTypes: true });
      const match: Dirent | undefined = entries.find((e) => e.isFile() && e.name.startsWith(filePrefix));
      if (match) {
        indexPath = dir + match.name;
      }
    } catch {
      // ignore
    }
  }
  return indexPath;
}

/**
 * Opens the index of a pnpm 10 store.
 * @param storeDir - The "v10" folder of the pnpm store
 */
export function createStoreIndex(storeDir: string): IPnpmStoreIndex {
  return {
    tryGetNestedPackageJsonDirsAsync: (context, integrity) =>
      tryReadJsonIndexFileAsync(getStoreIndexPath(storeDir, context, integrityToHex(integrity))),
    dispose: () => {
      // Nothing to release
    }
  };
}
