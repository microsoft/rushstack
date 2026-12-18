// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

// Helpers shared by the pnpm 11 and pnpm 12 depPathToFilename implementations.
// pnpm 11 and 12 escape dependency paths like pnpm 10, but also force a hash suffix when a URL or
// path dependency escapes ambiguously, or when the name ends with dots or spaces (which Windows strips).
// The exact rules changed during the pnpm 11 and 12 release lines, so callers that can see the
// virtual store use `createDepPathToFilenameCandidates` to match the folder that pnpm actually created.

import { escapeDepPath, SPECIAL_CHARS_REGEX } from './common';
import { createShortSha256Hash } from './hash';

/**
 * The length of the hash suffix (including the `_` separator) that pnpm 10 and newer append.
 */
export const HASH_SUFFIX_LENGTH: number = 33;

const RESERVED_VERSION_PREFIXES: ReadonlySet<string> = new Set([
  'aqua',
  'bitbucket',
  'catalog',
  'custom',
  'file',
  'gh-release',
  'git',
  'github',
  'gitlab',
  'http',
  'https',
  'jsr',
  'link',
  'npm',
  'pkg',
  'runtime',
  'ssh',
  'tool',
  'workspace'
]);

const REGISTRY_NAME_REGEX: RegExp = /^[a-z][\w.-]*$/i;
// https://semver.org/#is-there-a-suggested-regular-expression-regex-to-check-a-semver-string
const SEMVER_REGEX: RegExp =
  /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*))?(?:\+([0-9a-zA-Z-]+(?:\.[0-9a-zA-Z-]+)*))?$/;
const AMBIGUOUS_LOCATION_CHARS_REGEX: RegExp = /[+\\:*?"<>|#]/;
const TRAILING_DOTS_AND_SPACES_REGEX: RegExp = /[. ]+$/;
const HASH_SUFFIX_REGEX: RegExp = /_[0-9a-f]{32}$/;

export interface IRegistryVersionRules {
  pnpm11?: boolean;
  tool?: boolean;
  aqua?: boolean;
  ghRelease?: boolean;
}

/**
 * Whether `version` is a registry-qualified version (`<registryName>:<version>`, e.g. `work:1.0.0`),
 * which pnpm uses for packages that are resolved from a named registry.
 */
export function isRegistryQualifiedVersion(version: string, rules?: IRegistryVersionRules): boolean {
  const colonIndex: number = version.indexOf(':');
  if (colonIndex < 1) {
    return false;
  }
  const registryName: string = version.slice(0, colonIndex);
  let reserved: boolean = RESERVED_VERSION_PREFIXES.has(registryName);
  if (rules) {
    switch (registryName) {
      case 'pkg':
        reserved = !rules.pnpm11;
        break;
      case 'tool':
        reserved = !!rules.tool;
        break;
      case 'aqua':
        reserved = !!rules.aqua;
        break;
      case 'gh-release':
        reserved = !!rules.ghRelease;
        break;
    }
  }
  if (reserved || !REGISTRY_NAME_REGEX.test(registryName)) {
    return false;
  }
  const qualifiedVersion: string = version.slice(colonIndex + 1);
  const rustSemver: boolean = !!rules && !rules.pnpm11;
  if (
    rustSemver
      ? qualifiedVersion.startsWith('v') || qualifiedVersion !== qualifiedVersion.trim()
      : qualifiedVersion.length > 256
  ) {
    return false;
  }
  const match: RegExpExecArray | null = SEMVER_REGEX.exec(
    rustSemver ? qualifiedVersion : qualifiedVersion.trim()
  );
  if (!match) {
    return false;
  }
  // Rust's semver components are u64; node-semver limits them to JavaScript safe integers.
  const limit: string = rustSemver ? '18446744073709551615' : '9007199254740991';
  return match.slice(1, 4).every((component) => {
    return component.length < limit.length || (component.length === limit.length && component <= limit);
  });
}

/**
 * Removes the peer dependency suffix and the `(patch_hash=...)` suffix from a dependency path.
 * Based on `indexOfDepPathSuffix` and `removeSuffix` from `@pnpm/deps.path`.
 */
export function removeDepPathSuffix(depPath: string): string {
  if (!depPath.endsWith(')')) {
    return depPath;
  }
  let open: number = 1;
  for (let i: number = depPath.length - 2; i >= 0; i--) {
    const char: string = depPath[i];
    if (char === '(') {
      open--;
    } else if (char === ')') {
      open++;
    } else if (!open) {
      return depPath.slice(0, i + 1);
    }
  }
  return depPath;
}

/**
 * Gets the index of the `@` that separates the package name from the version in a package id.
 */
function getVersionSeparatorIndex(pkgId: string): number {
  return pkgId.indexOf('@', pkgId.startsWith('@') ? 1 : 0);
}

interface IDepPathLocation {
  /**
   * The version part of the dependency path, e.g. `https://example.com/foo.tgz` or `file:../foo`.
   */
  version: string;
  /**
   * The part of the version after the scheme, e.g. `//example.com/foo.tgz` or `../foo`.
   */
  location: string;
}

/**
 * Gets the URL or path of a dependency path that points at a URL or a local path.
 */
function getDepPathLocation(
  pkgId: string,
  registryRules?: IRegistryVersionRules
): IDepPathLocation | undefined {
  if (pkgId.startsWith('/')) {
    pkgId = pkgId.slice(1);
  }
  let version: string;
  if (pkgId.startsWith('file:')) {
    version = pkgId;
  } else {
    const separatorIndex: number = getVersionSeparatorIndex(pkgId);
    if (separatorIndex === -1) {
      return undefined;
    }
    version = pkgId.slice(separatorIndex + 1);
  }
  const colonIndex: number = version.indexOf(':');
  if (colonIndex === -1 || isRegistryQualifiedVersion(version, registryRules)) {
    return undefined;
  }
  return { version, location: version.slice(colonIndex + 1) };
}

function stripLeadingSlashes(location: string): string {
  return location.startsWith('//') ? location.slice(2) : location;
}

/**
 * Whether escaping the URL or path of a dependency could map two distinct dependency paths to one name.
 * Based on `hasAmbiguousEscape` in pnpm 11.29 (`@pnpm/deps.path`).
 */
export function hasAmbiguousEscapeV11(
  depPath: string,
  registryRules: IRegistryVersionRules = { pnpm11: true }
): boolean {
  const parsed: IDepPathLocation | undefined = getDepPathLocation(depPath.split('(', 1)[0], registryRules);
  return !!parsed && AMBIGUOUS_LOCATION_CHARS_REGEX.test(stripLeadingSlashes(parsed.location));
}

/**
 * pnpm 12.24 parses suffixes separately and also hashes local paths containing parentheses.
 */
export function hasAmbiguousEscapeV12FileParens(
  depPath: string,
  registryRules?: IRegistryVersionRules
): boolean {
  const parsed: IDepPathLocation | undefined = getDepPathLocation(
    removeDepPathSuffix(depPath),
    registryRules
  );
  if (!parsed) {
    return false;
  }
  const { version, location } = parsed;
  return (
    (version.startsWith('file:') && (location.includes('(') || location.includes(')'))) ||
    AMBIGUOUS_LOCATION_CHARS_REGEX.test(stripLeadingSlashes(location))
  );
}

/**
 * Whether escaping the URL or path of a dependency could map two distinct dependency paths to one name.
 * Based on `has_ambiguous_escape` in pnpm 12 (`pnpm-deps-path` crate).
 */
export function hasAmbiguousEscapeV12(
  depPath: string,
  filename: string,
  registryRules?: IRegistryVersionRules
): boolean {
  const pkgId: string = removeDepPathSuffix(depPath);
  const parsed: IDepPathLocation | undefined = getDepPathLocation(pkgId, registryRules);
  if (!parsed) {
    return false;
  }
  const { version, location } = parsed;
  if (HASH_SUFFIX_REGEX.test(filename) || location.includes('(') || location.includes(')')) {
    return true;
  }
  // A local path is chosen by the project, so its peer suffix keeps the unhashed name.
  if (pkgId.length < depPath.length && !version.startsWith('file:')) {
    return true;
  }
  return AMBIGUOUS_LOCATION_CHARS_REGEX.test(stripLeadingSlashes(location));
}

/**
 * Replaces trailing dots and spaces, which Windows strips from path segments, with `+`.
 */
export function escapeTrailingDotsAndSpaces(filename: string): string {
  return filename.replace(TRAILING_DOTS_AND_SPACES_REGEX, (match: string) => '+'.repeat(match.length));
}

/**
 * The string functions that differ between pnpm 11 (TypeScript, which measures UTF-16 code units)
 * and pnpm 12 (Rust, which measures UTF-8 bytes).
 */
export interface IFilenameLengthSemantics {
  exceedsLength(filename: string, maxLength: number): boolean;
  hasUppercase(filename: string): boolean;
  truncate(filename: string, maxLength: number): string;
}

/**
 * Appends a hash of `hashInput` to the truncated `filename`.
 */
export function hashSuffixFilename(
  filename: string,
  hashInput: string,
  virtualStoreDirMaxLength: number,
  semantics: IFilenameLengthSemantics
): string {
  const prefix: string = semantics.truncate(
    filename,
    Math.max(virtualStoreDirMaxLength - HASH_SUFFIX_LENGTH, 0)
  );
  return `${prefix}_${createShortSha256Hash(hashInput)}`;
}

/**
 * Hash-shortens `filename` if it is too long, or if it has uppercase characters and is not a `file:` dependency.
 */
export function shortenFilename(
  filename: string,
  virtualStoreDirMaxLength: number,
  semantics: IFilenameLengthSemantics
): string {
  if (
    semantics.exceedsLength(filename, virtualStoreDirMaxLength) ||
    (semantics.hasUppercase(filename) && !filename.startsWith('file+'))
  ) {
    return hashSuffixFilename(filename, filename, virtualStoreDirMaxLength, semantics);
  }
  return filename;
}

/**
 * Creates a depPathToFilename function with the behavior of pnpm 11 or pnpm 12.
 * @param virtualStoreDirMaxLength - The value of pnpm's `virtualStoreDirMaxLength` setting
 * @param hasAmbiguousEscape - The version-specific check for ambiguously escaped URLs and paths
 * @param semantics - How lengths are measured
 */
export function createHashedEscapeDepPathToFilename(
  virtualStoreDirMaxLength: number,
  hasAmbiguousEscape: (depPath: string, filename: string) => boolean,
  semantics: IFilenameLengthSemantics,
  escapeTrailing: boolean = true
): (depPath: string) => string {
  return (depPath: string): string => {
    const filename: string = escapeDepPath(depPath, SPECIAL_CHARS_REGEX);
    const escapedFilename: string = escapeTrailing ? escapeTrailingDotsAndSpaces(filename) : filename;
    const escapesAmbiguously: boolean = hasAmbiguousEscape(depPath, filename);
    if (escapesAmbiguously || escapedFilename !== filename) {
      // Hashing the unescaped name keeps it apart from a literal `+` path.
      return hashSuffixFilename(
        escapedFilename,
        escapesAmbiguously ? depPath : filename,
        virtualStoreDirMaxLength,
        semantics
      );
    }
    return shortenFilename(filename, virtualStoreDirMaxLength, semantics);
  };
}

/**
 * Creates a function that gets every folder name that a release of pnpm 10, 11, or 12 could use for a
 * dependency path. Releases of pnpm 11 and 12 differ in which URLs and paths they consider ambiguous.
 * @param virtualStoreDirMaxLength - The value of pnpm's `virtualStoreDirMaxLength` setting
 * @param semantics - How lengths are measured
 */
export function createDepPathToFilenameCandidates(
  virtualStoreDirMaxLength: number,
  semantics: IFilenameLengthSemantics
): (depPath: string) => string[] {
  return (depPath: string): string[] => {
    const filename: string = escapeDepPath(depPath, SPECIAL_CHARS_REGEX);
    const escapedFilename: string = escapeTrailingDotsAndSpaces(filename);
    const candidates: Set<string> = new Set([
      // pnpm 10, and the releases of pnpm 11 and 12 that did not hash ambiguous names
      shortenFilename(filename, virtualStoreDirMaxLength, semantics),
      // Names that end with dots or spaces
      hashSuffixFilename(escapedFilename, filename, virtualStoreDirMaxLength, semantics),
      // Names that escape ambiguously
      hashSuffixFilename(escapedFilename, depPath, virtualStoreDirMaxLength, semantics)
    ]);
    return Array.from(candidates);
  };
}
