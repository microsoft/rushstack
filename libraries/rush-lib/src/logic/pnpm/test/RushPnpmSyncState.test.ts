// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import * as path from 'node:path';
import { symlink } from 'node:fs/promises';

import { FileSystem, JsonFile } from '@rushstack/node-core-library';

import { type IPnpmOptionsJson, PnpmOptionsConfiguration } from '../PnpmOptionsConfiguration';
import {
  checkPnpm10PatchRemovalAsync,
  discardUnpublishedPatchFilesAsync,
  type IRushPnpmRollback,
  isRushPnpmLockHeldByParent,
  markRushPnpmLockOwner,
  readProtectedPatchFilesAsync,
  restoreProtectedPatchFilesAsync,
  setRushPnpmLockOwner,
  wereBuildDecisionsSaved,
  writeFileAtomicallyAsync,
  writeFileIfAbsentAsync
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
    { folder: 'a@1', name: 'a', recorded: false, refused: false },
    // A specifier can also be a noncanonical version.
    { folder: 'a@v1.0.0', name: 'a', recorded: true, refused: true },
    { folder: 'a@1.0.0+tag', name: 'a', recorded: true, refused: true },
    { folder: 'a@v1.0.0', name: 'a', recorded: false, refused: true },
    // Such as a GitHub tag that differs from the version in the manifest, which PNPM commits.
    { folder: 'a@v1.0.1', name: 'a', recorded: true, refused: true }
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
  const repo: string = `${TEMP_FOLDER}/repo/common/temp`;
  const other: string = `${TEMP_FOLDER}/other/common/temp`;

  beforeEach(async () => {
    await FileSystem.ensureEmptyFolderAsync(TEMP_FOLDER);
    await FileSystem.ensureFolderAsync(repo);
    await FileSystem.ensureFolderAsync(other);
  });

  afterAll(async () => {
    await FileSystem.deleteFolderAsync(TEMP_FOLDER);
  });

  it('recognizes the lock of a running parent process for the same folder only', () => {
    const environment: NodeJS.ProcessEnv = {};
    expect(isRushPnpmLockHeldByParent(repo, environment)).toBe(false);
    environment._RUSH_PNPM_LOCK_OWNER = JSON.stringify([[process.ppid, repo]]);
    expect(isRushPnpmLockHeldByParent(repo, environment)).toBe(true);
    expect(isRushPnpmLockHeldByParent(other, environment)).toBe(false);
    // Another operation in the same process releases the lock on its own.
    environment._RUSH_PNPM_LOCK_OWNER = undefined;
    setRushPnpmLockOwner(environment, repo);
    expect(isRushPnpmLockHeldByParent(repo, environment)).toBe(false);
    // A process that outlived the command inherits the variable.
    environment._RUSH_PNPM_LOCK_OWNER = JSON.stringify([[2147483646, repo]]);
    expect(isRushPnpmLockHeldByParent(repo, environment)).toBe(false);
  });

  it('keeps the locks of every ancestor, including in another repository', () => {
    // Repository A holds its lock, and a Rush command that it starts in repository B holds B's lock.
    const environment: NodeJS.ProcessEnv = { _RUSH_PNPM_LOCK_OWNER: JSON.stringify([[process.ppid, repo]]) };
    setRushPnpmLockOwner(environment, other);
    expect(isRushPnpmLockHeldByParent(repo, environment)).toBe(true);
  });

  it('recognizes a folder that it reaches through a different path', async () => {
    const link: string = `${TEMP_FOLDER}/link`;
    await symlink(path.resolve(TEMP_FOLDER, 'repo'), link, 'junction');
    const environment: NodeJS.ProcessEnv = {
      _RUSH_PNPM_LOCK_OWNER: JSON.stringify([[process.ppid, `${link}/common/temp`]])
    };
    expect(isRushPnpmLockHeldByParent(repo, environment)).toBe(true);
  });
});

describe(markRushPnpmLockOwner.name, () => {
  it('identifies this process to the processes that it starts until it is unmarked', () => {
    const original: string | undefined = process.env._RUSH_PNPM_LOCK_OWNER;
    const outer: string = JSON.stringify([[process.ppid, '/outer/common/temp']]);
    process.env._RUSH_PNPM_LOCK_OWNER = outer;
    try {
      const unmark: () => void = markRushPnpmLockOwner('/repo/common/temp');
      const owners: [number, string][] = JSON.parse(process.env._RUSH_PNPM_LOCK_OWNER);
      expect(owners).toHaveLength(2);
      expect(owners[0]).toEqual([process.ppid, '/outer/common/temp']);
      expect(owners[1][0]).toBe(process.pid);
      unmark();
      expect(process.env._RUSH_PNPM_LOCK_OWNER).toBe(outer);
    } finally {
      if (original === undefined) {
        delete process.env._RUSH_PNPM_LOCK_OWNER;
      } else {
        process.env._RUSH_PNPM_LOCK_OWNER = original;
      }
    }
  });
});

describe(writeFileIfAbsentAsync.name, () => {
  beforeEach(async () => {
    await FileSystem.ensureEmptyFolderAsync(TEMP_FOLDER);
  });

  afterAll(async () => {
    await FileSystem.deleteFolderAsync(TEMP_FOLDER);
  });

  it('never replaces a file that another process creates meanwhile', async () => {
    const file: string = `${TEMP_FOLDER}/x.patch`;
    const writeFileAsync: typeof FileSystem.writeFileAsync = FileSystem.writeFileAsync.bind(FileSystem);
    // Another process creates the file after this one checked that it was missing.
    jest.spyOn(FileSystem, 'writeFileAsync').mockImplementationOnce(async (temporary, contents) => {
      await writeFileAsync(file, 'USER');
      await writeFileAsync(temporary, contents);
    });
    try {
      expect(await writeFileIfAbsentAsync(file, 'STALE')).toBe(false);
    } finally {
      jest.restoreAllMocks();
    }
    expect(await FileSystem.readFileAsync(file)).toBe('USER');
    expect(await FileSystem.readFolderItemNamesAsync(TEMP_FOLDER)).toEqual(['x.patch']);

    await FileSystem.deleteFileAsync(file);
    expect(await writeFileIfAbsentAsync(file, 'RESTORED')).toBe(true);
    expect(await FileSystem.readFileAsync(file)).toBe('RESTORED');
  });
});

describe(discardUnpublishedPatchFilesAsync.name, () => {
  beforeEach(async () => {
    await FileSystem.ensureEmptyFolderAsync(TEMP_FOLDER);
  });

  afterAll(async () => {
    await FileSystem.deleteFolderAsync(TEMP_FOLDER);
  });

  it('discards partial and unreferenced files, but keeps referenced and rewritten ones', async () => {
    const names: string[] = [
      'added.patch',
      'added.patch.0123456789abcdef.tmp',
      // A mapping can refer to a file with any name.
      'added.patch.fedcba9876543210.tmp',
      'saved.patch',
      'changed.patch'
    ];
    for (const name of names) {
      await FileSystem.writeFileAsync(`${TEMP_FOLDER}/${name}`, name);
    }
    await discardUnpublishedPatchFilesAsync(
      TEMP_FOLDER,
      {
        files: {},
        publishingPatchFiles: ['added.patch', 'saved.patch', 'changed.patch'],
        changedPatchFiles: ['changed.patch']
      },
      new Set(['saved.patch', 'added.patch.fedcba9876543210.tmp'])
    );
    expect((await FileSystem.readFolderItemNamesAsync(TEMP_FOLDER)).sort()).toEqual([
      'added.patch.fedcba9876543210.tmp',
      'changed.patch',
      'saved.patch'
    ]);
  });
});
