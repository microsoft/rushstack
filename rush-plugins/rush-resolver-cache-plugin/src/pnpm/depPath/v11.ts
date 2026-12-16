// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

// Based on depPathToFilename from \@pnpm/deps.path (pnpm v11.29.0).
// https://github.com/pnpm/pnpm/blob/36efb211fc1ed8eca08a5c45a30ae5108f58a98c/pnpm11/deps/path/src/index.ts

import {
  createDepPathToFilenameCandidates,
  createHashedEscapeDepPathToFilename,
  hasAmbiguousEscapeV11,
  type IFilenameLengthSemantics
} from './ambiguousEscapes';

/**
 * pnpm 11 is written in TypeScript, so it measures lengths in UTF-16 code units.
 */
const UTF16_SEMANTICS: IFilenameLengthSemantics = {
  exceedsLength: (filename: string, maxLength: number) => filename.length > maxLength,
  hasUppercase: (filename: string) => filename !== filename.toLowerCase(),
  truncate: (filename: string, maxLength: number) => filename.substring(0, maxLength)
};

export type Pnpm11FilenameRules = 'legacy' | 'trailing' | 'current';

/**
 * Creates the pnpm 11 depPathToFilename function.
 * @param virtualStoreDirMaxLength - The value of pnpm's `virtualStoreDirMaxLength` setting
 */
export function createDepPathToFilenameV11(
  virtualStoreDirMaxLength: number,
  rules: Pnpm11FilenameRules = 'current'
): (depPath: string) => string {
  return createHashedEscapeDepPathToFilename(
    virtualStoreDirMaxLength,
    rules === 'current' ? (depPath: string) => hasAmbiguousEscapeV11(depPath) : () => false,
    UTF16_SEMANTICS,
    rules !== 'legacy'
  );
}

/**
 * Creates a function that returns the folder names that any pnpm 11 release could use for a dependency path.
 * @param virtualStoreDirMaxLength - The value of pnpm's `virtualStoreDirMaxLength` setting
 */
export function createDepPathToFilenameCandidatesV11(
  virtualStoreDirMaxLength: number
): (depPath: string) => string[] {
  return createDepPathToFilenameCandidates(virtualStoreDirMaxLength, UTF16_SEMANTICS);
}
