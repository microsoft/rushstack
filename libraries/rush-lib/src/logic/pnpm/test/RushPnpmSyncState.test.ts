// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import * as path from 'node:path';

import { FileSystem, JsonFile } from '@rushstack/node-core-library';

import { type IPnpmOptionsJson, PnpmOptionsConfiguration } from '../PnpmOptionsConfiguration';
import {
  checkPnpm10PatchRemovalAsync,
  type IRushPnpmRollback,
  isRushPnpmLockHeldByParent,
  markRushPnpmLockOwner,
  readProtectedPatchFilesAsync,
  restoreProtectedPatchFilesAsync,
  setRushPnpmLockOwner,
  wereBuildDecisionsSaved,
  writeFileAtomicallyAsync
} from '../RushPnpmSyncState';

const TEMP_FOLDER: string = `${__dirname}/temp/RushPnpmSyncState`;
const EDITS_FOLDER: string = `${TEMP_FOLDER}/node_modules/.pnpm_patches`;

describe(wereBuildDecisionsSaved.name, () => {
  it.each<[string, Partial<IRushPnpmRollback>, IPnpmOptionsJson, boolean]>([
    [
      'an unsaved approval',
      { onlyBuiltDependencies: ['old', 'a'] },
      { globalOnlyBuiltDependencies: ['old'] },
      false
    ],
    [
      'a saved approval followed by other edits',
      { onlyBuiltDependencies: ['old', 'a'] },
      { globalOnlyBuiltDependencies: ['other', 'a', 'old'] },
      true
    ],
    [
      'a saved denial',
      { ignoredBuiltDependencies: ['b'] },
      { pnpmWorkspaceSettings: { ignoredBuiltDependencies: ['c', 'b'] } },
      true
    ],
    ['an unsaved denial', { ignoredBuiltDependencies: ['b'] }, { globalOnlyBuiltDependencies: ['b'] }, false],
    [
      'a saved approval with an unsaved denial',
      { onlyBuiltDependencies: ['a'], ignoredBuiltDependencies: ['b'] },
      { globalOnlyBuiltDependencies: ['a'] },
      false
    ],
    ['a record without decisions', {}, { globalOnlyBuiltDependencies: ['a'] }, false]
  ])('recognizes %s for PNPM 10', (name, decisions, json, saved) => {
    const options = PnpmOptionsConfiguration.loadFromJsonObject(json, '/repo/common/temp');
    expect(wereBuildDecisionsSaved({ files: {}, ...decisions }, options)).toBe(saved);
  });
});

describe('PNPM patch edit sessions', () => {
  beforeEach(async () => {
    await FileSystem.ensureEmptyFolderAsync(TEMP_FOLDER);
  });

  afterAll(async () => {
    await FileSystem.deleteFolderAsync(TEMP_FOLDER);
  });

  async function createEditAsync(
    folder: string,
    name: string,
    recorded: boolean,
    version: string = '1.0.0'
  ): Promise<void> {
    await JsonFile.saveAsync({ name, version }, `${EDITS_FOLDER}/${folder}/package.json`, {
      ensureFolderExists: true
    });
    if (recorded) {
      // PNPM 10 records the absolute folder that it created for the session.
      const state = { [path.resolve(EDITS_FOLDER, folder)]: { patchedPkg: folder, applyToAll: false } };
      await JsonFile.saveAsync(state, `${EDITS_FOLDER}/state.json`);
    }
  }

  it.each([
    // PNPM names the folder after only the alias of a GitHub-hosted dependency, but commits name@version.
    { folder: 'a', name: 'a', recorded: true, refused: true },
    { folder: '@scope/a', name: '@scope/a', recorded: true, refused: true },
    { folder: 'a', name: 'a', recorded: false, refused: false },
    { folder: 'a@1.0.0.bak', name: 'a', recorded: false, refused: false },
    { folder: 'a@1.0.0', name: 'a', recorded: false, refused: true },
    // PNPM reuses the versioned folder by its name, even after its manifest changed.
    { folder: 'a@1.0.0', name: 'a', recorded: true, refused: true, version: '1.0.1' },
    // PNPM names the folder of a GitHub-hosted dependency after the specifier, such as a range.
    { folder: 'a@1', name: 'a', recorded: true, refused: true },
    { folder: 'a@1', name: 'a', recorded: false, refused: false }
  ])(
    'identifies a $folder edit folder for PNPM 10 (recorded: $recorded)',
    async ({ folder, name, recorded, refused, version }) => {
      await createEditAsync(folder, name, recorded, version);
      const key: string = `${name}@1.0.0`;
      const check: Promise<void> = checkPnpm10PatchRemovalAsync(TEMP_FOLDER, [key, 'b'], new Set([key]));
      if (refused) {
        await expect(check).rejects.toThrow(`Cannot remove "${key}"`);
      } else {
        await expect(check).resolves.toBeUndefined();
      }
    }
  );
});

describe(restoreProtectedPatchFilesAsync.name, () => {
  const committed: string = `${TEMP_FOLDER}/common/pnpm-patches`;

  beforeEach(async () => {
    await FileSystem.ensureEmptyFolderAsync(TEMP_FOLDER);
  });

  afterAll(async () => {
    await FileSystem.deleteFolderAsync(TEMP_FOLDER);
  });

  it('restores only the patch files outside the generated folder that saved mappings still use', async () => {
    const temp: string = `${TEMP_FOLDER}/common/temp`;
    const kept: string = `${TEMP_FOLDER}/common/pnpm-patches/kept.patch`;
    const removed: string = `${TEMP_FOLDER}/common/pnpm-patches/removed.patch`;
    await FileSystem.writeFileAsync(kept, 'kept', { ensureFolderExists: true });
    await FileSystem.writeFileAsync(removed, 'removed');
    await FileSystem.writeFileAsync(`${temp}/patches/generated.patch`, 'generated', {
      ensureFolderExists: true
    });
    const protectedFiles: Record<string, string> | undefined = await readProtectedPatchFilesAsync(temp, {
      a: '../pnpm-patches/kept.patch',
      b: '../pnpm-patches/removed.patch',
      c: 'patches/generated.patch',
      d: '../pnpm-patches/missing.patch'
    });
    expect(protectedFiles).toEqual({ [path.resolve(kept)]: 'kept', [path.resolve(removed)]: 'removed' });

    await FileSystem.deleteFileAsync(kept);
    await FileSystem.deleteFileAsync(removed);
    await restoreProtectedPatchFilesAsync(temp, committed, protectedFiles, {
      a: '../pnpm-patches/kept.patch'
    });
    expect(await FileSystem.readFileAsync(kept)).toBe('kept');
    expect(await FileSystem.existsAsync(removed)).toBe(false);
    expect(await FileSystem.readFolderItemNamesAsync(committed)).toEqual(['kept.patch']);
  });

  it('restores a file that a generated mapping uses through its committed copy, but never overwrites one', async () => {
    const temp: string = `${TEMP_FOLDER}/common/temp`;
    const shared: string = `${committed}/x.patch`;
    const edited: string = `${committed}/edited.patch`;
    await FileSystem.writeFileAsync(shared, 'shared', { ensureFolderExists: true });
    await FileSystem.writeFileAsync(edited, 'before');
    const mappings: Record<string, string> = {
      'a@1.0.0': '../pnpm-patches/x.patch',
      'a@1.0.1': 'patches/x.patch',
      b: '../pnpm-patches/edited.patch'
    };
    const protectedFiles: Record<string, string> | undefined = await readProtectedPatchFilesAsync(
      temp,
      mappings
    );

    // PNPM deleted the file of the removed mapping, and the user edited another one meanwhile.
    await FileSystem.deleteFileAsync(shared);
    await FileSystem.writeFileAsync(edited, 'USER-EDIT');
    await restoreProtectedPatchFilesAsync(temp, committed, protectedFiles, {
      'a@1.0.1': mappings['a@1.0.1'],
      b: mappings.b
    });
    expect(await FileSystem.readFileAsync(shared)).toBe('shared');
    expect(await FileSystem.readFileAsync(edited)).toBe('USER-EDIT');
  });
});

describe(writeFileAtomicallyAsync.name, () => {
  beforeEach(async () => {
    await FileSystem.ensureEmptyFolderAsync(TEMP_FOLDER);
  });

  afterAll(async () => {
    await FileSystem.deleteFolderAsync(TEMP_FOLDER);
  });

  it('does not use a fixed temporary name that another file can have', async () => {
    const other: string = `${TEMP_FOLDER}/a@1.0.0.patch.tmp`;
    await FileSystem.writeFileAsync(other, 'other');
    await writeFileAtomicallyAsync(`${TEMP_FOLDER}/a@1.0.0.patch`, 'new');
    expect(await FileSystem.readFileAsync(`${TEMP_FOLDER}/a@1.0.0.patch`)).toBe('new');
    expect(await FileSystem.readFileAsync(other)).toBe('other');
    expect((await FileSystem.readFolderItemNamesAsync(TEMP_FOLDER)).sort()).toEqual([
      'a@1.0.0.patch',
      'a@1.0.0.patch.tmp'
    ]);
  });
});

describe(isRushPnpmLockHeldByParent.name, () => {
  it('recognizes the lock of a running parent process for the same folder only', () => {
    const environment: NodeJS.ProcessEnv = {};
    expect(isRushPnpmLockHeldByParent('/repo/common/temp', environment)).toBe(false);
    environment._RUSH_PNPM_LOCK_OWNER = `${process.ppid}:/repo/common/temp`;
    expect(isRushPnpmLockHeldByParent('/repo/common/temp', environment)).toBe(true);
    expect(isRushPnpmLockHeldByParent('/other/common/temp', environment)).toBe(false);
    // Another operation in the same process releases the lock on its own.
    setRushPnpmLockOwner(environment, '/repo/common/temp');
    expect(isRushPnpmLockHeldByParent('/repo/common/temp', environment)).toBe(false);
    // A process that outlived the command inherits the variable.
    environment._RUSH_PNPM_LOCK_OWNER = '2147483646:/repo/common/temp';
    expect(isRushPnpmLockHeldByParent('/repo/common/temp', environment)).toBe(false);
  });
});

describe(markRushPnpmLockOwner.name, () => {
  it('identifies this process to the processes that it starts until it is unmarked', () => {
    const original: string | undefined = process.env._RUSH_PNPM_LOCK_OWNER;
    process.env._RUSH_PNPM_LOCK_OWNER = 'outer';
    try {
      const unmark: () => void = markRushPnpmLockOwner('/repo/common/temp');
      expect(process.env._RUSH_PNPM_LOCK_OWNER).toBe(`${process.pid}:/repo/common/temp`);
      unmark();
      expect(process.env._RUSH_PNPM_LOCK_OWNER).toBe('outer');
    } finally {
      if (original === undefined) {
        delete process.env._RUSH_PNPM_LOCK_OWNER;
      } else {
        process.env._RUSH_PNPM_LOCK_OWNER = original;
      }
    }
  });
});
