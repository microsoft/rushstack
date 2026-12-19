// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import { randomUUID } from 'node:crypto';
import * as path from 'node:path';

import { FileSystem, JsonFile, Path } from '@rushstack/node-core-library';
import type { ITerminal } from '@rushstack/terminal';

import { FlagFile } from '../../api/FlagFile';
import { RushConstants } from '../RushConstants';

// Edits are shared, but each variant publishes a different lockfile. Restoring the edits does
// not imply that the corresponding lockfile was saved.
export function getPnpmPatchRefreshFlag(tempFolder: string, variant: string | undefined): FlagFile {
  return new FlagFile(
    tempFolder,
    `.pnpm-patch-refresh${variant ? `-${encodeURIComponent(variant)}` : ''}`,
    {}
  );
}

export class PnpmPatchEdits {
  readonly #folder: string;
  readonly #backup: string;

  public constructor(tempFolder: string) {
    this.#folder = path.join(tempFolder, RushConstants.nodeModulesFolderName, '.pnpm_patches');
    this.#backup = `${tempFolder}/.pnpm_patches.rush-backup`;
  }

  public async restoreAsync(): Promise<boolean> {
    if (!(await FileSystem.existsAsync(this.#backup))) return false;
    if (await FileSystem.existsAsync(this.#folder)) {
      throw this.#conflictingEditsError();
    }
    await FileSystem.moveAsync({
      sourcePath: this.#backup,
      destinationPath: this.#folder,
      ensureFolderExists: true,
      overwrite: false
    });
    return true;
  }

  public async preserveAsync(installAsync: () => Promise<void>): Promise<void> {
    if (await FileSystem.existsAsync(this.#folder)) {
      if (await FileSystem.existsAsync(this.#backup)) {
        throw this.#conflictingEditsError();
      }
      await FileSystem.moveAsync({
        sourcePath: this.#folder,
        destinationPath: this.#backup,
        overwrite: false
      });
    }

    try {
      await installAsync();
    } finally {
      // This can also be a backup left by an interrupted install.
      await this.restoreAsync();
    }
  }

  /** PNPM 10 leaves the default edit directory occupied after patch-remove. Keep any unsaved edits. */
  public async archiveRemovedAsync(removed: ReadonlySet<string>, terminal: ITerminal): Promise<void> {
    const statePath: string = path.join(this.#folder, 'state.json');
    if (!removed.size || !(await FileSystem.existsAsync(statePath))) return;
    const state: Record<string, { patchedPkg: string; applyToAll: boolean }> =
      await JsonFile.loadAsync(statePath);
    for (const [dir, session] of Object.entries(state)) {
      // Match only PNPM's own <name>@<resolved version> directories, never a custom --edit-dir.
      const relative: string = Path.convertToSlashes(path.relative(this.#folder, dir));
      const match: RegExpExecArray | null = /^((?:@[^/]+\/)?[^/@]+)@[^/]+$/.exec(relative);
      if (
        !match ||
        !removed.has(session.applyToAll ? match[1] : relative) ||
        (session.patchedPkg !== match[1] && !session.patchedPkg.startsWith(`${match[1]}@`)) ||
        !(await FileSystem.existsAsync(dir)) ||
        !Path.isUnder(await FileSystem.getRealPathAsync(dir), await FileSystem.getRealPathAsync(this.#folder))
      ) {
        continue;
      }
      const archive: string = path.join(this.#folder, `.rush-removed-${randomUUID()}`);
      await FileSystem.moveAsync({ sourcePath: dir, destinationPath: archive, overwrite: false });
      terminal.writeWarningLine(`Kept the previous patch edits for "${relative}" in "${archive}".`);
      delete state[dir];
      state[archive] = session;
      await JsonFile.saveAsync(state, statePath);
    }
  }

  #conflictingEditsError(): Error {
    return new Error(
      `Cannot restore "${this.#backup}" because "${this.#folder}" also exists. ` +
        'Reconcile the two patch edit folders before retrying. Rush has kept both.'
    );
  }
}
