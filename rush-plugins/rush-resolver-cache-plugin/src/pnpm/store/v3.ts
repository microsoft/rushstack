// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

// Store v3 index path format (used by pnpm 8 and 9):
// {storeDir}/files/{hash[0:2]}/{hash[2:]}-index.json
// where {storeDir} is the "v3" folder of the pnpm store.

import { type IPnpmStoreIndex, integrityToHex, tryReadJsonIndexFileAsync } from './common';

export function getStoreIndexPath(storeDir: string, hash: string): string {
  return `${storeDir}/files/${hash.slice(0, 2)}/${hash.slice(2)}-index.json`;
}

/**
 * Opens the index of a pnpm 8 or 9 store.
 * @param storeDir - The "v3" folder of the pnpm store
 */
export function createStoreIndex(storeDir: string): IPnpmStoreIndex {
  return {
    tryGetNestedPackageJsonDirsAsync: (context, integrity) =>
      tryReadJsonIndexFileAsync(getStoreIndexPath(storeDir, integrityToHex(integrity))),
    dispose: () => {
      // Nothing to release
    }
  };
}
