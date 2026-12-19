// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import * as path from 'node:path';

import { FileSystem, JsonFile } from '@rushstack/node-core-library';

import { type IPnpmOptionsJson, PnpmOptionsConfiguration } from '../PnpmOptionsConfiguration';
import {
  checkPnpm10PatchRemovalAsync,
  hasOpenPnpmPatchEditAsync,
  type IRushPnpmRollback,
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

  async function createEditAsync(folder: string, name: string, recorded: boolean): Promise<void> {
    await JsonFile.saveAsync({ name, version: '1.0.0' }, `${EDITS_FOLDER}/${folder}/package.json`, {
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
    { folder: 'a@1.0.0', name: 'a', recorded: false, refused: true }
  ])(
    'identifies a $folder edit folder for PNPM 10 (recorded: $recorded)',
    async ({ folder, name, recorded, refused }) => {
      await createEditAsync(folder, name, recorded);
      const key: string = `${name}@1.0.0`;
      const check: Promise<void> = checkPnpm10PatchRemovalAsync(TEMP_FOLDER, [key, 'b'], new Set([key]));
      if (refused) {
        await expect(check).rejects.toThrow(`Cannot remove "${key}"`);
      } else {
        await expect(check).resolves.toBeUndefined();
      }
    }
  );

  it('recognizes only open edit sessions that PNPM recorded', async () => {
    expect(await hasOpenPnpmPatchEditAsync(TEMP_FOLDER)).toBe(false);
    await createEditAsync('a@1.0.0', 'a', false);
    expect(await hasOpenPnpmPatchEditAsync(TEMP_FOLDER)).toBe(false);
    await createEditAsync('a@1.0.0', 'a', true);
    expect(await hasOpenPnpmPatchEditAsync(TEMP_FOLDER)).toBe(true);
    await FileSystem.deleteFolderAsync(`${EDITS_FOLDER}/a@1.0.0`);
    expect(await hasOpenPnpmPatchEditAsync(TEMP_FOLDER)).toBe(false);
  });
});
