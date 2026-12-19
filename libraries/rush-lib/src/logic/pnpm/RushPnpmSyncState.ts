// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import { FlagFile } from '../../api/FlagFile';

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
