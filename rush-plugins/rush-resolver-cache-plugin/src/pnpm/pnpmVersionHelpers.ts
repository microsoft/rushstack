// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import type { IPnpmStoreIndex } from './store/common';
import { DEFAULT_VIRTUAL_STORE_DIR_MAX_LENGTH } from './depPath/common';
import type { Pnpm11FilenameRules } from './depPath/v11';
import type { Pnpm12FilenameRules } from './depPath/v12';

/**
 * The major version of pnpm being used. Each version uses a different lockfile format
 * and store layout:
 * - pnpm 8: lockfile v6, store v3, MD5 base32 hash for dep paths
 * - pnpm 9: lockfile v9, store v3, MD5 base32 hash for dep paths
 * - pnpm 10: lockfile v9, store v10, SHA-256 hex hash for dep paths
 * - pnpm 11: lockfile v9, store v11 (SQLite index), SHA-256 hex hash for dep paths
 * - pnpm 12: lockfile v9, store v11 (SQLite or per-file index), SHA-256 hex hash for dep paths
 */
export type PnpmMajorVersion = 8 | 9 | 10 | 11 | 12;

/**
 * Version-specific helpers for resolving pnpm dependency paths, lockfile keys,
 * and store indexes. Each pnpm major version has its own implementation.
 */
export interface IPnpmVersionHelpers {
  /**
   * Converts a pnpm dependency path to its on-disk folder name.
   * Uses MD5 base32 hashing for pnpm 8/9 and SHA-256 hex hashing for pnpm 10 and newer.
   */
  depPathToFilename(depPath: string): string;

  /**
   * Returns alternative folder names when pnpm releases or install modes disagree.
   */
  getDepPathToFilenameCandidates?(depPath: string): string[];

  /**
   * Constructs the full lockfile package key from a package name and version specifier.
   * pnpm 8 uses `/{name}\@{specifier}` (v6 key format); pnpm 9 and newer use `{name}\@{specifier}` (v9 key format).
   */
  buildDependencyKey(name: string, specifier: string): string;

  /**
   * The name of the folder in the pnpm store path that holds the store for this pnpm version, e.g. `v10`.
   */
  storeVersionFolderName: string;

  /**
   * Opens the package index of a pnpm store.
   * @param storeDir - The versioned store folder, e.g. `~/.local/share/pnpm/store/v10`
   */
  createStoreIndex(storeDir: string): IPnpmStoreIndex;
}

/**
 * Options for {@link getPnpmVersionHelpersAsync}.
 */
export interface IPnpmVersionHelpersOptions {
  /**
   * The value of pnpm's `virtualStoreDirMaxLength` setting, which is the maximum length of
   * a folder name in the virtual store. Ignored for pnpm 8, which always uses 120.
   * @defaultValue 120
   */
  virtualStoreDirMaxLength?: number;
  /**
   * The full installed pnpm version. When supplied, use that release's folder naming rules rather than
   * trying candidate names from other releases.
   * Prerelease versions of pnpm 11 and 12 are not supported because their naming rules are not known.
   */
  pnpmVersion?: string;
}

function getReleaseNumber(pnpmVersion: string, major: PnpmMajorVersion): [number, number] {
  const match: RegExpExecArray | null =
    /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.exec(pnpmVersion);
  if (!match || Number(match[1]) !== major) {
    throw new Error(`Invalid pnpm version for major version ${major}: ${pnpmVersion}`);
  }
  if (match[4] && major >= 11) {
    throw new Error(`Unsupported pnpm prerelease version: ${pnpmVersion}`);
  }
  return [Number(match[2]), Number(match[3])];
}

function isAtLeast(release: [number, number], minor: number, patch: number = 0): boolean {
  return release[0] > minor || (release[0] === minor && release[1] >= patch);
}

function getPnpm11FilenameRules(release: [number, number]): Pnpm11FilenameRules {
  if (isAtLeast(release, 28, 5)) return 'current';
  if (isAtLeast(release, 28)) return 'trailing';
  return 'legacy';
}

function getPnpm12FilenameRules(release: [number, number]): Pnpm12FilenameRules {
  if (isAtLeast(release, 25)) return 'current';
  if (isAtLeast(release, 24)) return 'file-parens';
  if (isAtLeast(release, 10)) return 'ambiguous';
  if (isAtLeast(release, 7)) return 'trailing';
  return 'legacy';
}

/**
 * Loads the version-specific pnpm helpers for the given major version.
 * Uses async imports so that only the needed version's code is loaded.
 */
export async function getPnpmVersionHelpersAsync(
  version: PnpmMajorVersion,
  options: IPnpmVersionHelpersOptions = {}
): Promise<IPnpmVersionHelpers> {
  const { virtualStoreDirMaxLength = DEFAULT_VIRTUAL_STORE_DIR_MAX_LENGTH, pnpmVersion } = options;
  const release: [number, number] | undefined =
    pnpmVersion === undefined ? undefined : getReleaseNumber(pnpmVersion, version);
  switch (version) {
    case 8:
      return (await import('./v8')).helpers;
    case 9:
      return (await import('./v9')).createHelpers(virtualStoreDirMaxLength);
    case 10:
      return (await import('./v10')).createHelpers(virtualStoreDirMaxLength);
    case 11:
      return (await import('./v11')).createHelpers(
        virtualStoreDirMaxLength,
        release ? getPnpm11FilenameRules(release) : undefined
      );
    case 12:
      return (await import('./v12')).createHelpers(
        virtualStoreDirMaxLength,
        release ? getPnpm12FilenameRules(release) : undefined,
        release
          ? {
              tool: isAtLeast(release, 12, 1),
              aqua: isAtLeast(release, 26),
              ghRelease: isAtLeast(release, 27)
            }
          : undefined
      );
    default:
      throw new Error(`Unsupported pnpm major version: ${version}`);
  }
}

/**
 * Returns helpers that pick the folder name for a dependency path from the folders that exist in the
 * virtual store, for pnpm releases or install modes that disagree on the folder names.
 * @param helpers - The version-specific helpers
 * @param virtualStoreFolderNames - The names of the folders in the virtual store, if known
 */
export function withVirtualStoreFolderNames(
  helpers: IPnpmVersionHelpers,
  virtualStoreFolderNames: ReadonlySet<string> | undefined
): IPnpmVersionHelpers {
  const { depPathToFilename, getDepPathToFilenameCandidates } = helpers;
  if (!virtualStoreFolderNames || !getDepPathToFilenameCandidates) {
    return helpers;
  }

  return {
    ...helpers,
    depPathToFilename: (depPath: string): string => {
      const filename: string = depPathToFilename(depPath);
      if (!virtualStoreFolderNames.has(filename)) {
        for (const candidate of getDepPathToFilenameCandidates(depPath)) {
          if (virtualStoreFolderNames.has(candidate)) {
            return candidate;
          }
        }
      }
      return filename;
    }
  };
}
