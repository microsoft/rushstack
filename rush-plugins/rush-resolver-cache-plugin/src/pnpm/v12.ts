// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

// pnpm 12: lockfile v9 (keys have no leading '/'), store v11 (SQLite or per-file index), SHA-256 hex hash

import type { IPnpmVersionHelpers } from './pnpmVersionHelpers';
import {
  createDepPathToFilenameCandidatesV12,
  createDepPathToFilenameV12,
  type Pnpm12FilenameRules
} from './depPath/v12';
import type { IRegistryVersionRules } from './depPath/ambiguousEscapes';
import { buildDependencyKey } from './keys/v9';
import { createStoreIndex } from './store/v11';

export function createHelpers(
  virtualStoreDirMaxLength: number,
  rules?: Pnpm12FilenameRules,
  registryRules?: IRegistryVersionRules
): IPnpmVersionHelpers {
  return {
    depPathToFilename: createDepPathToFilenameV12(virtualStoreDirMaxLength, rules, registryRules),
    getDepPathToFilenameCandidates:
      rules === undefined ? createDepPathToFilenameCandidatesV12(virtualStoreDirMaxLength) : undefined,
    buildDependencyKey,
    storeVersionFolderName: 'v11',
    createStoreIndex
  };
}
