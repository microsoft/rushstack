// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

// Shared logic for the pnpm depPathToFilename implementations.
// The overall structure is identical between pnpm versions; the hash function, hash length,
// special-character regex, and (since pnpm 11) the rules for forcing a hash differ.

const TRAILING_PAREN_REGEX: RegExp = /\)$/;
const PARENS_REGEX: RegExp = /\)\(|\(|\)/g;

/**
 * Characters that pnpm 10 and newer replace with `+` in virtual store folder names.
 */
export const SPECIAL_CHARS_REGEX: RegExp = /[\\/:*?"<>|#]/g;

/**
 * The default value of pnpm's `virtualStoreDirMaxLength` setting on Linux and macOS, and the fixed
 * length used by pnpm 8.
 */
export const DEFAULT_VIRTUAL_STORE_DIR_MAX_LENGTH: number = 120;

export function depPathToFilenameUnescaped(depPath: string): string {
  if (depPath.indexOf('file:') !== 0) {
    if (depPath[0] === '/') {
      depPath = depPath.substring(1);
    }
    const index: number = depPath.indexOf('@', 1);
    if (index === -1) return depPath;
    return `${depPath.substring(0, index)}@${depPath.slice(index + 1)}`;
  }
  return depPath.replace(':', '+');
}

/**
 * Replaces the characters that pnpm escapes in virtual store folder names, and flattens the peer suffix.
 */
export function escapeDepPath(depPath: string, specialCharsRegex: RegExp): string {
  let filename: string = depPathToFilenameUnescaped(depPath).replace(specialCharsRegex, '+');
  if (filename.includes('(')) {
    filename = filename.replace(TRAILING_PAREN_REGEX, '').replace(PARENS_REGEX, '_');
  }
  return filename;
}

export interface IDepPathToFilenameOptions {
  specialCharsRegex: RegExp;
  /**
   * The length of the strings returned by `hashFn`.
   */
  hashLength: number;
  hashFn: (input: string) => string;
}

/**
 * Creates a depPathToFilename function with the behavior of pnpm 8, 9, and 10.
 * @param options - The version-specific escaping and hashing options
 * @param virtualStoreDirMaxLength - The value of pnpm's `virtualStoreDirMaxLength` setting
 */
export function createDepPathToFilename(
  options: IDepPathToFilenameOptions,
  virtualStoreDirMaxLength: number
): (depPath: string) => string {
  const { specialCharsRegex, hashLength, hashFn } = options;
  const maxLengthWithoutHash: number = virtualStoreDirMaxLength - hashLength - 1;
  return (depPath: string): string => {
    const filename: string = escapeDepPath(depPath, specialCharsRegex);
    if (
      filename.length > virtualStoreDirMaxLength ||
      (filename !== filename.toLowerCase() && !filename.startsWith('file+'))
    ) {
      return `${filename.substring(0, maxLengthWithoutHash)}_${hashFn(filename)}`;
    }
    return filename;
  };
}
