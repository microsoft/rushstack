// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import * as path from 'node:path';

import type { PatchFile } from '@pnpm/lockfile.types-900';

import { FileSystem, Path } from '@rushstack/node-core-library';

import {
  getEffectivePatchedDependencies,
  type IPnpmPatchSettings,
  mayIncludePatchedDependencies
} from './EffectivePnpmOptions';
import type { PnpmOptionsConfiguration } from './PnpmOptionsConfiguration';
import { getPatchFileHash, getPnpm9PatchHash } from './RushPnpmSyncState';

/**
 * @param locked - The "patchedDependencies" that the lockfile records. The v9 lockfile types describe PNPM 9
 * and 10. PNPM 11+ stores just the hash, but installs from the `{ hash, path }` entries of PNPM 10 as well and
 * ignores their path.
 * @param patchSettings - Patch sources resolved for this installation.
 * @returns Whether the lockfile records other patches than those configured, or `undefined` if PNPM can take
 * the patches from settings that Rush does not read.
 */
export function hasOutdatedLockedPatches(
  locked: Record<string, PatchFile | string>,
  tempFolder: string,
  pnpmMajor: number,
  pnpmOptions: PnpmOptionsConfiguration,
  patchSettings?: IPnpmPatchSettings,
  deferredFiles?: ReadonlySet<string>
): boolean | undefined {
  if (patchSettings?.unknown ?? mayIncludePatchedDependencies(pnpmOptions, pnpmMajor)) {
    return undefined;
  }
  const configured: Record<string, string> =
    patchSettings?.overrides ?? getEffectivePatchedDependencies(pnpmOptions, pnpmMajor) ?? {};
  if (Object.keys(configured).length !== Object.keys(locked).length) return true;

  const legacyFormat: boolean = pnpmMajor < 11;
  for (const [key, file] of Object.entries(configured)) {
    const patch: PatchFile | string | undefined = locked[key];
    if (!patch || (legacyFormat && typeof patch === 'string')) return true;
    const absolute: string = path.resolve(tempFolder, file);
    if (
      legacyFormat &&
      typeof patch !== 'string' &&
      patch.path !== Path.convertToSlashes(path.relative(tempFolder, absolute))
    ) {
      return true;
    }
    if (deferredFiles?.has(absolute)) continue;
    // BaseInstallManager copies the committed patches here before workspace preparation. PNPM
    // normalizes CRLF, but not other whitespace, before computing its lockfile checksum.
    let contents: string;
    try {
      contents = FileSystem.readFile(absolute).replace(/\r\n/g, '\n');
    } catch (error) {
      if (!FileSystem.isNotExistError(error as Error)) throw error;
      throw new Error(
        `The patch file "${absolute}" that is configured for "${key}" does not exist. ` +
          'Restore the file, or correct the path of the patch in its mapping.'
      );
    }
    const hash: string = pnpmMajor === 9 ? getPnpm9PatchHash(contents) : getPatchFileHash(contents);
    if (hash !== (typeof patch === 'string' ? patch : patch.hash)) return true;
  }
  return deferredFiles?.size ? undefined : false;
}
