// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import * as path from 'node:path';

import { FileSystem } from '@rushstack/node-core-library';

import { FlagFile } from '../../api/FlagFile';
import { RushConstants } from '../RushConstants';

/**
 * PNPM keeps the edit folders and state of `pnpm patch` here, under the subspace's node_modules.
 * Rush never moves or deletes them; only PNPM and the user do.
 */
export const PNPM_PATCH_EDITS_FOLDER_NAME: string = '.pnpm_patches';

/**
 * The generated PNPM inputs that a `rush-pnpm` command had before PNPM changed them. It exists only
 * until Rush has saved the result, so that an interrupted command can be retried from the same state.
 */
export const RUSH_PNPM_ROLLBACK_FILENAME: string = 'rush-pnpm-rollback.json';

/**
 * PNPM 10 leaves the default edit folder occupied after patch-remove. Like `pnpm patch`, check
 * the folder itself: state.json can outlive a moved edit, and custom edit paths don't block reuse.
 */
export async function checkPnpm10PatchRemovalAsync(
  tempFolder: string,
  patchKeys: readonly string[]
): Promise<void> {
  const edits: string = path.join(
    tempFolder,
    RushConstants.nodeModulesFolderName,
    PNPM_PATCH_EDITS_FOLDER_NAME
  );
  if (!patchKeys.length || !(await FileSystem.existsAsync(edits))) return;

  for (const item of await FileSystem.readFolderItemsAsync(edits)) {
    if (!item.isDirectory() && !item.isSymbolicLink()) continue;
    if (item.name.startsWith('@') && !patchKeys.some((key) => key.startsWith(`${item.name}/`))) continue;
    // PNPM uses <name>@<resolved version> even for a patch applying to every version of <name>.
    const names: string[] = item.name.startsWith('@')
      ? (await FileSystem.readFolderItemNamesAsync(path.join(edits, item.name))).map(
          (name) => `${item.name}/${name}`
        )
      : [item.name];
    for (const name of names) {
      const separator: number = name.indexOf('@', 1);
      if (separator < 0) continue;
      const key: string = patchKeys.includes(name) ? name : name.slice(0, separator);
      if (!patchKeys.includes(key)) continue;
      const folder: string = path.join(edits, name);
      if ((await FileSystem.readFolderItemNamesAsync(folder)).length) {
        throw new Error(
          `Cannot remove "${key}" because PNPM 10 would leave its patch edit folder occupied: "${folder}". ` +
            'Move this folder outside the Rush temp folder to keep your edits, then retry "rush-pnpm patch-remove".'
        );
      }
    }
  }
}

// Edits are shared, but each variant publishes a different lockfile.
export function getPnpmPatchRefreshFlag(tempFolder: string, variant: string | undefined): FlagFile {
  return new FlagFile(
    tempFolder,
    `.pnpm-patch-refresh${variant ? `-${encodeURIComponent(variant)}` : ''}`,
    {}
  );
}

/** Every variant of the subspace uses the same patches, so each of its lockfiles must be refreshed. */
export async function markPnpmPatchRefreshPendingAsync(
  tempFolder: string,
  variants: Iterable<string>
): Promise<void> {
  for (const variant of [undefined, ...variants]) {
    await getPnpmPatchRefreshFlag(tempFolder, variant).createAsync();
  }
}
