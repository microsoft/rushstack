// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

// Vendored from \@pnpm/dependency-path (pnpm v10.34.9).
// https://github.com/pnpm/pnpm/blob/06272f41b83007b8f000b0dff3443d2ce66cef56/packages/dependency-path/src/index.ts

import { createDepPathToFilename, SPECIAL_CHARS_REGEX } from './common';
import { createShortSha256Hash } from './hash';

/**
 * Creates the pnpm 10 depPathToFilename function.
 * @param virtualStoreDirMaxLength - The value of pnpm's `virtualStoreDirMaxLength` setting
 */
export function createDepPathToFilenameV10(virtualStoreDirMaxLength: number): (depPath: string) => string {
  return createDepPathToFilename(
    {
      specialCharsRegex: SPECIAL_CHARS_REGEX,
      hashLength: 32,
      hashFn: createShortSha256Hash
    },
    virtualStoreDirMaxLength
  );
}
