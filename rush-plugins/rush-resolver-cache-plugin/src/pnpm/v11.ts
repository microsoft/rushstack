// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

// pnpm 11: lockfile v9 (keys have no leading '/'), store v11 (SQLite index), SHA-256 hex hash

import type { IPnpmVersionHelpers } from './pnpmVersionHelpers';
import {
  createDepPathToFilenameCandidatesV11,
  createDepPathToFilenameV11,
  type Pnpm11FilenameRules
} from './depPath/v11';
import { buildDependencyKey } from './keys/v9';
import { createStoreIndex } from './store/v11';

export function createHelpers(
  virtualStoreDirMaxLength: number,
  rules?: Pnpm11FilenameRules
): IPnpmVersionHelpers {
  return {
    depPathToFilename: createDepPathToFilenameV11(virtualStoreDirMaxLength, rules),
    getDepPathToFilenameCandidates:
      rules === undefined ? createDepPathToFilenameCandidatesV11(virtualStoreDirMaxLength) : undefined,
    buildDependencyKey,
    storeVersionFolderName: 'v11',
    createStoreIndex
  };
}
