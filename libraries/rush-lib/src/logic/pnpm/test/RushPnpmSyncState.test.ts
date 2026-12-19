// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import * as path from 'node:path';

import { FileSystem, JsonFile } from '@rushstack/node-core-library';

import { type IPnpmOptionsJson, PnpmOptionsConfiguration } from '../PnpmOptionsConfiguration';
import {
  checkPnpm10PatchRemovalAsync,
  type IRushPnpmRollback,
  isRushPnpmLockHeldByParent,
  readProtectedPatchFilesAsync,
  restoreProtectedPatchFilesAsync,
  setRushPnpmLockOwner,
  wereBuildDecisionsSaved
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
    { folder: 'a@1.0.0', name: 'a', recorded: true, refused: true, version: '1.0.1' }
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
    await restoreProtectedPatchFilesAsync(temp, protectedFiles, { a: '../pnpm-patches/kept.patch' });
    expect(await FileSystem.readFileAsync(kept)).toBe('kept');
    expect(await FileSystem.existsAsync(removed)).toBe(false);
    expect(await FileSystem.existsAsync(`${kept}.tmp`)).toBe(false);
  });
});

describe(isRushPnpmLockHeldByParent.name, () => {
  it('recognizes the lock of a running rush-pnpm command for the same folder only', () => {
    const environment: NodeJS.ProcessEnv = {};
    expect(isRushPnpmLockHeldByParent('/repo/common/temp', environment)).toBe(false);
    setRushPnpmLockOwner(environment, '/repo/common/temp');
    expect(isRushPnpmLockHeldByParent('/repo/common/temp', environment)).toBe(true);
    expect(isRushPnpmLockHeldByParent('/other/common/temp', environment)).toBe(false);
    // A process that outlived the command inherits the variable.
    environment._RUSH_PNPM_LOCK_OWNER = '2147483646:/repo/common/temp';
    expect(isRushPnpmLockHeldByParent('/repo/common/temp', environment)).toBe(false);
  });
});
