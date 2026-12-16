// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

// Based on dep_path_to_filename from the pnpm-deps-path and pnpm-crypto-hash crates (pnpm v12).
// https://github.com/pnpm/pnpm/blob/6eac10121b/pnpm/crates/deps-path/src/dep_path_to_filename.rs
// https://github.com/pnpm/pnpm/blob/6eac10121b/pnpm/crates/crypto-hash/src/lib.rs

import {
  createDepPathToFilenameCandidates,
  createHashedEscapeDepPathToFilename,
  hasAmbiguousEscapeV11,
  hasAmbiguousEscapeV12FileParens,
  hasAmbiguousEscapeV12,
  type IFilenameLengthSemantics,
  type IRegistryVersionRules
} from './ambiguousEscapes';

const ASCII_UPPERCASE_REGEX: RegExp = /[A-Z]/;

/**
 * pnpm 12 is written in Rust, so it measures lengths in UTF-8 bytes, and only lowercases ASCII characters.
 */
const UTF8_SEMANTICS: IFilenameLengthSemantics = {
  exceedsLength: (filename: string, maxLength: number) => Buffer.byteLength(filename, 'utf8') > maxLength,
  hasUppercase: (filename: string) => ASCII_UPPERCASE_REGEX.test(filename),
  truncate: (filename: string, maxLength: number) => {
    const bytes: Buffer = Buffer.from(filename, 'utf8');
    if (bytes.length <= maxLength) {
      return filename;
    }
    let end: number = maxLength;
    // Back up to the start of a UTF-8 character
    // eslint-disable-next-line no-bitwise
    while (end > 0 && (bytes[end] & 0xc0) === 0x80) {
      end--;
    }
    return bytes.toString('utf8', 0, end);
  }
};

export type Pnpm12FilenameRules = 'legacy' | 'trailing' | 'ambiguous' | 'file-parens' | 'current';

/**
 * Creates the pnpm 12 depPathToFilename function.
 * @param virtualStoreDirMaxLength - The value of pnpm's `virtualStoreDirMaxLength` setting
 */
export function createDepPathToFilenameV12(
  virtualStoreDirMaxLength: number,
  rules: Pnpm12FilenameRules = 'current',
  registryRules: IRegistryVersionRules = { tool: true, aqua: true, ghRelease: true }
): (depPath: string) => string {
  let hasAmbiguousEscape: (depPath: string, filename: string) => boolean;
  switch (rules) {
    case 'current':
      hasAmbiguousEscape = (depPath, filename) => hasAmbiguousEscapeV12(depPath, filename, registryRules);
      break;
    case 'file-parens':
      hasAmbiguousEscape = (depPath) => hasAmbiguousEscapeV12FileParens(depPath, registryRules);
      break;
    case 'ambiguous':
      hasAmbiguousEscape = (depPath) => hasAmbiguousEscapeV11(depPath, registryRules);
      break;
    default:
      hasAmbiguousEscape = () => false;
  }
  return createHashedEscapeDepPathToFilename(
    virtualStoreDirMaxLength,
    hasAmbiguousEscape,
    UTF8_SEMANTICS,
    rules !== 'legacy'
  );
}

/**
 * Creates a function that returns the folder names that any pnpm 12 release could use for a dependency path.
 * @param virtualStoreDirMaxLength - The value of pnpm's `virtualStoreDirMaxLength` setting
 */
export function createDepPathToFilenameCandidatesV12(
  virtualStoreDirMaxLength: number
): (depPath: string) => string[] {
  return createDepPathToFilenameCandidates(virtualStoreDirMaxLength, UTF8_SEMANTICS);
}
