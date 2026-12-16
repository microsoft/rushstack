// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

// pnpm 9: lockfile v9 (keys have no leading '/'), store v3, MD5 base32 hash

import type { IPnpmVersionHelpers } from './pnpmVersionHelpers';
// pnpm 9 uses the same dep-path hashing algorithm as pnpm 8 (MD5 base32)
// but a different depPathToFilenameUnescaped (indexOf('@') vs lastIndexOf('/'))
import { createDepPathToFilenameV9 } from './depPath/v9';
import { buildDependencyKey } from './keys/v9';
import { createStoreIndex } from './store/v3';

export function createHelpers(virtualStoreDirMaxLength: number): IPnpmVersionHelpers {
  return {
    depPathToFilename: createDepPathToFilenameV9(virtualStoreDirMaxLength),
    buildDependencyKey,
    storeVersionFolderName: 'v3',
    createStoreIndex
  };
}
