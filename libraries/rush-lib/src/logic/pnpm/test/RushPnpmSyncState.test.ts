// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import fs from 'node:fs';
import * as path from 'node:path';
import { symlink } from 'node:fs/promises';

import { Async, FileSystem, JsonFile, LockFile } from '@rushstack/node-core-library';
import { StringBufferTerminalProvider, Terminal } from '@rushstack/terminal';

import type { Subspace } from '../../../api/Subspace';
import type { PnpmCatalogs } from '../EffectivePnpmOptions';
import { type IPnpmOptionsJson, PnpmOptionsConfiguration } from '../PnpmOptionsConfiguration';
import {
  applyWorkspaceCatalogChanges,
  checkPatchOverrides,
  checkPnpm10PatchRemovalAsync,
  clearRecordedInstalledVariantAsync,
  deletePatchFilesAsync,
  discardUnpublishedPatchFilesAsync,
  getPatchFileHash,
  getReferencedPatchFiles,
  invalidateInstallationAsync,
  type IRushPnpmRollback,
  isRushPnpmLockHeldByParent,
  publishRegeneratedInputsAsync,
  readProtectedPatchFileAttributes,
  readProtectedPatchFilesAsync,
  recordInstalledVariantAsync,
  recoverInterruptedPatchFilesAsync,
  recoverPendingBuildsBeforeInstallAsync,
  restorePendingBuildsBeforeInstallAsync,
  restoreProtectedPatchFilesAsync,
  RUSH_PNPM_INSTALLED_VARIANT_FILENAME,
  RUSH_PNPM_LOCK_NAME,
  RUSH_PNPM_LOCK_OWNER_FILENAME,
  saveRushPnpmRollbackAsync,
  setRushPnpmLockOwner,
  tryGetRecordedInstalledVariantAsync,
  wereBuildDecisionsSaved,
  withRushPnpmLockAsync,
  withPhasedPackLockAsync,
  writeFileAtomicallyAsync,
  writeFileIfAbsentAsync,
  writePatchFilesAsync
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

  it('restores the file that a link to it leaves dangling when another mapping removed it', async () => {
    const temp: string = `${TEMP_FOLDER}/common/temp`;
    const target: string = path.resolve(committed, 'x.patch');
    const alias: string = path.resolve(TEMP_FOLDER, 'common/x-alias.patch');
    await FileSystem.writeFileAsync(target, 'shared', { ensureFolderExists: true });
    await symlink(target, alias, 'file');
    const mappings: Record<string, string> = { a: '../pnpm-patches/x.patch', b: '../x-alias.patch' };
    const protectedFiles: Record<string, string> | undefined = await readProtectedPatchFilesAsync(
      temp,
      mappings
    );

    // PNPM deleted the file of the removed direct mapping, which left the link of the other one dangling.
    await FileSystem.deleteFileAsync(target);
    await restoreProtectedPatchFilesAsync(temp, committed, protectedFiles, { b: mappings.b });
    expect(await FileSystem.readFileAsync(target)).toBe('shared');
    expect(await FileSystem.readFileAsync(alias)).toBe('shared');
  });

  // A patch can be private, for example because it describes a fix that is not public yet. Windows has no
  // permission bits that control who can read a file.
  (process.platform === 'win32' ? it.skip : it)(
    'restores a deleted patch file with the permissions that it had',
    async () => {
      const temp: string = `${TEMP_FOLDER}/common/temp`;
      const patch: string = path.resolve(committed, 'private.patch');
      await FileSystem.writeFileAsync(patch, 'private', { ensureFolderExists: true });
      fs.chmodSync(patch, 0o600);
      const mappings: Record<string, string> = { a: '../pnpm-patches/private.patch' };
      const protectedFiles: Record<string, string> | undefined = await readProtectedPatchFilesAsync(
        temp,
        mappings
      );
      const attributes = readProtectedPatchFileAttributes(protectedFiles);
      expect(attributes).toEqual({ [patch]: { mode: 0o600 } });

      await FileSystem.deleteFileAsync(patch);
      const umask: number = process.umask(0o022);
      try {
        await restoreProtectedPatchFilesAsync(
          temp,
          committed,
          protectedFiles,
          mappings,
          undefined,
          false,
          attributes
        );
      } finally {
        process.umask(umask);
      }
      expect(await FileSystem.readFileAsync(patch)).toBe('private');
      // eslint-disable-next-line no-bitwise
      expect(fs.statSync(patch).mode & 0o777).toBe(0o600);
    }
  );

  describe('a patch file that is a link', () => {
    const temp: string = `${TEMP_FOLDER}/common/temp`;
    const target: string = path.resolve(TEMP_FOLDER, 'common/shared/x.patch');
    const alias: string = path.resolve(committed, 'x.patch');
    const mappings: Record<string, string> = { a: '../pnpm-patches/x.patch' };

    async function snapshotAndUnlinkAsync(): Promise<{
      protectedFiles: Record<string, string> | undefined;
      attributes: ReturnType<typeof readProtectedPatchFileAttributes>;
    }> {
      await FileSystem.writeFileAsync(target, 'shared', { ensureFolderExists: true });
      await FileSystem.ensureFolderAsync(committed);
      // A relative link leads somewhere else if it is moved to another folder.
      await symlink(path.relative(committed, target), alias, 'file');
      const protectedFiles: Record<string, string> | undefined = await readProtectedPatchFilesAsync(
        temp,
        mappings
      );
      const attributes = readProtectedPatchFileAttributes(protectedFiles);
      expect(attributes).toEqual({ [alias]: { linkTarget: fs.readlinkSync(alias) } });
      // PNPM removes only the link, and leaves the file that it leads to.
      fs.unlinkSync(alias);
      return { protectedFiles, attributes };
    }

    it('restores the link that PNPM unlinked, not a copy of the file that it leads to', async () => {
      const { protectedFiles, attributes } = await snapshotAndUnlinkAsync();
      await restoreProtectedPatchFilesAsync(
        temp,
        committed,
        protectedFiles,
        mappings,
        undefined,
        false,
        attributes
      );
      expect(FileSystem.getLinkStatistics(alias).isSymbolicLink()).toBe(true);
      expect(fs.readlinkSync(alias)).toBe(attributes![alias].linkTarget);
      // It still follows the edits of the file that it leads to.
      await FileSystem.writeFileAsync(target, 'edited');
      expect(await FileSystem.readFileAsync(alias)).toBe('edited');
    });

    it('restores a copy where a link cannot be created', async () => {
      const { protectedFiles, attributes } = await snapshotAndUnlinkAsync();
      // As on Windows without the privilege to create links
      let attempts: number = 0;
      const symlinkSpy = jest.spyOn(fs.promises, 'symlink').mockImplementation(async () => {
        attempts++;
        throw Object.assign(new Error('EPERM'), { code: 'EPERM' });
      });
      try {
        await restoreProtectedPatchFilesAsync(
          temp,
          committed,
          protectedFiles,
          mappings,
          undefined,
          false,
          attributes
        );
      } finally {
        symlinkSpy.mockRestore();
      }
      expect(attempts).toBe(1);
      expect(FileSystem.getLinkStatistics(alias).isSymbolicLink()).toBe(false);
      expect(await FileSystem.readFileAsync(alias)).toBe('shared');
    });
  });
});

describe(saveRushPnpmRollbackAsync.name, () => {
  const journal: string = `${TEMP_FOLDER}/rush-pnpm-rollback.json`;

  beforeEach(async () => {
    await FileSystem.ensureEmptyFolderAsync(TEMP_FOLDER);
  });

  afterAll(async () => {
    await FileSystem.deleteFolderAsync(TEMP_FOLDER);
  });

  // The journal holds the contents of the protected patch files, which can be private. Windows has no permission
  // bits that control who can read a file.
  (process.platform === 'win32' ? it.skip : it).each([false, true])(
    'lets only its owner read the journal, also while it is staged (stale staged copy: %s)',
    async (stale) => {
      // eslint-disable-next-line no-bitwise
      const getPermissions = (file: string): number => fs.statSync(file).mode & 0o777;
      // A journal of an earlier command, and the staged copy of a process that stopped while it wrote one, which
      // others can read
      await FileSystem.writeFileAsync(journal, 'older');
      fs.chmodSync(journal, 0o644);
      if (stale) {
        await FileSystem.writeFileAsync(`${journal}.tmp`, 'stale');
        fs.chmodSync(`${journal}.tmp`, 0o644);
      }
      const writeFileAsync: typeof FileSystem.writeFileAsync = FileSystem.writeFileAsync.bind(FileSystem);
      const stagedPermissions: number[] = [];
      jest.spyOn(FileSystem, 'writeFileAsync').mockImplementation(async (staged, contents, options) => {
        await writeFileAsync(staged, contents, options);
        stagedPermissions.push(getPermissions(staged));
      });
      const record: IRushPnpmRollback = {
        files: {},
        protectedPatchFiles: { '/patches/private.patch': 'secret' }
      };
      const umask: number = process.umask(0o022);
      try {
        await saveRushPnpmRollbackAsync(TEMP_FOLDER, record);
      } finally {
        process.umask(umask);
        jest.restoreAllMocks();
      }
      expect(stagedPermissions).toEqual([0o600]);
      expect(getPermissions(journal)).toBe(0o600);
      expect(await JsonFile.loadAsync(journal)).toEqual(record);
      expect(await FileSystem.readFolderItemNamesAsync(TEMP_FOLDER)).toEqual(['rush-pnpm-rollback.json']);
    }
  );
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

  it('keeps the file and discards the staged copy if the check declines the replacement', async () => {
    const file: string = `${TEMP_FOLDER}/a@1.0.0.patch`;
    await FileSystem.writeFileAsync(file, 'USER');
    const seen: (string | undefined)[] = [];
    await writeFileAtomicallyAsync(file, 'RUSH', (current) => {
      seen.push(current);
      return current === 'EXPECTED';
    });
    expect(seen).toEqual(['USER']);
    expect(await FileSystem.readFileAsync(file)).toBe('USER');
    expect(await FileSystem.readFolderItemNamesAsync(TEMP_FOLDER)).toEqual(['a@1.0.0.patch']);
  });

  it('replaces the file that a link leads to, and keeps the link', async () => {
    const shared: string = `${TEMP_FOLDER}/shared/a@1.0.0.patch`;
    const file: string = `${TEMP_FOLDER}/patches/a@1.0.0.patch`;
    await FileSystem.writeFileAsync(shared, 'OLD', { ensureFolderExists: true });
    await FileSystem.ensureFolderAsync(path.dirname(file));
    // A relative link leads somewhere else if it is moved to another folder.
    await symlink(path.relative(path.dirname(file), shared), file, 'file');

    await writeFileAtomicallyAsync(file, 'NEW', (current) => current === 'OLD');

    expect(FileSystem.getLinkStatistics(file).isSymbolicLink()).toBe(true);
    expect(await FileSystem.readFileAsync(shared)).toBe('NEW');
    expect(await FileSystem.readFileAsync(file)).toBe('NEW');
    expect(await FileSystem.readFolderItemNamesAsync(path.dirname(shared))).toEqual(['a@1.0.0.patch']);
    expect(await FileSystem.readFolderItemNamesAsync(path.dirname(file))).toEqual(['a@1.0.0.patch']);
  });

  it('replaces nothing when a link is pointed elsewhere while the copy is staged', async () => {
    const shared: string = `${TEMP_FOLDER}/shared/a@1.0.0.patch`;
    const other: string = `${TEMP_FOLDER}/shared/other.patch`;
    const file: string = `${TEMP_FOLDER}/patches/a@1.0.0.patch`;
    await FileSystem.writeFileAsync(shared, 'OLD', { ensureFolderExists: true });
    await FileSystem.writeFileAsync(other, 'OLD');
    await FileSystem.ensureFolderAsync(path.dirname(file));
    await symlink(shared, file, 'file');

    await expect(
      writeFileAtomicallyAsync(file, 'NEW', (current) => {
        fs.unlinkSync(file);
        fs.symlinkSync(other, file, 'file');
        return current === 'OLD';
      })
    ).rejects.toThrow('changed');

    expect(await FileSystem.readFileAsync(shared)).toBe('OLD');
    expect(await FileSystem.readFileAsync(other)).toBe('OLD');
    expect((await FileSystem.readFolderItemNamesAsync(path.dirname(shared))).sort()).toEqual([
      'a@1.0.0.patch',
      'other.patch'
    ]);
  });

  // Windows has no permission bits that control who can read a file.
  (process.platform === 'win32' ? it.skip : it).each([
    { existing: true, check: true },
    { existing: true, check: false },
    { existing: false, check: true }
  ])(
    'gives the file the permissions of the one it replaces, and stages it with no wider ones ($existing, $check)',
    async ({ existing, check }) => {
      // eslint-disable-next-line no-bitwise
      const getPermissions = (file: string): number => fs.statSync(file).mode & 0o777;
      const file: string = `${TEMP_FOLDER}/a@1.0.0.patch`;
      if (existing) {
        await FileSystem.writeFileAsync(file, 'OLD');
        fs.chmodSync(file, 0o600);
      }
      const writeFileAsync: typeof FileSystem.writeFileAsync = FileSystem.writeFileAsync.bind(FileSystem);
      const stagedPermissions: number[] = [];
      jest.spyOn(FileSystem, 'writeFileAsync').mockImplementation(async (staged, contents, options) => {
        await writeFileAsync(staged, contents, options);
        stagedPermissions.push(getPermissions(staged));
      });
      const umask: number = process.umask(0o022);
      try {
        await writeFileAtomicallyAsync(file, 'NEW', check ? () => true : undefined);
      } finally {
        process.umask(umask);
        jest.restoreAllMocks();
      }
      // A new file has the permissions that any file that Rush writes has.
      const expected: number = existing ? 0o600 : 0o644;
      expect(stagedPermissions).toEqual([expected]);
      expect(getPermissions(file)).toBe(expected);
      expect(await FileSystem.readFileAsync(file)).toBe('NEW');
    }
  );
});

describe(publishRegeneratedInputsAsync.name, () => {
  const journal: string = `${TEMP_FOLDER}/rush-pnpm-rollback.json`;
  const workspace: string = `${TEMP_FOLDER}/pnpm-workspace.yaml`;

  beforeEach(async () => {
    await FileSystem.ensureEmptyFolderAsync(TEMP_FOLDER);
    // PNPM's unsaved changes, which recovery replaces with the recorded inputs.
    await FileSystem.writeFileAsync(workspace, 'unsaved');
  });

  afterAll(async () => {
    await FileSystem.deleteFolderAsync(TEMP_FOLDER);
  });

  const generateAsync = async (getFilePath: (name: string) => string): Promise<void> => {
    await FileSystem.writeFileAsync(getFilePath('pnpm-workspace.yaml'), 'regenerated');
    await FileSystem.writeFileAsync(getFilePath('package.json'), '{}');
  };

  it('records the regenerated inputs of an interrupted command before publishing them', async () => {
    const record: IRushPnpmRollback = {
      files: { 'pnpm-workspace.yaml': 'recorded', 'package.json': 'recorded' }
    };
    await JsonFile.saveAsync(record, journal);
    const saveAsync = JsonFile.saveAsync.bind(JsonFile);
    jest.spyOn(JsonFile, 'saveAsync').mockImplementation(async (object, file, options) => {
      if (file.endsWith('.json.tmp')) throw new Error('ENOSPC');
      return saveAsync(object, file, options);
    });
    try {
      await expect(publishRegeneratedInputsAsync(TEMP_FOLDER, generateAsync)).rejects.toThrow('ENOSPC');
    } finally {
      jest.restoreAllMocks();
    }
    // Recovery would restore the recorded inputs over newer ones that were published before the record.
    expect(await FileSystem.readFileAsync(workspace)).toBe('unsaved');
    expect(await JsonFile.loadAsync(journal)).toEqual(record);
    expect((await FileSystem.readFolderItemNamesAsync(TEMP_FOLDER)).sort()).toEqual([
      'pnpm-workspace.yaml',
      'rush-pnpm-rollback.json'
    ]);

    await publishRegeneratedInputsAsync(TEMP_FOLDER, generateAsync);
    expect(await FileSystem.readFileAsync(workspace)).toBe('regenerated');
    expect((await JsonFile.loadAsync(journal)).files).toEqual({
      'pnpm-workspace.yaml': 'regenerated',
      'package.json': '{}'
    });
    expect((await FileSystem.readFolderItemNamesAsync(TEMP_FOLDER)).sort()).toEqual([
      'package.json',
      'pnpm-workspace.yaml',
      'rush-pnpm-rollback.json'
    ]);
  });

  it('keeps the recorded catalogs of a catalog command when the inputs are regenerated', async () => {
    const recorded: string = 'catalog: { react: ^18.0.0 }\nallowBuilds: { a: true }\n';
    await JsonFile.saveAsync({ files: { 'pnpm-workspace.yaml': recorded } }, journal);
    const regenerated: string = 'allowBuilds: { a: false }\ncatalogs: { default: { react: ^19.0.0 } }\n';
    await publishRegeneratedInputsAsync(
      TEMP_FOLDER,
      async (getFilePath) => await FileSystem.writeFileAsync(getFilePath('pnpm-workspace.yaml'), regenerated)
    );
    expect(await FileSystem.readFileAsync(workspace)).toBe(regenerated);
    // A failed follow-up restores the settings that were saved meanwhile, and a retry still updates the catalogs.
    const yaml: typeof import('js-yaml') = await import('js-yaml');
    expect(yaml.load((await JsonFile.loadAsync(journal)).files['pnpm-workspace.yaml'])).toEqual({
      allowBuilds: { a: false },
      catalog: { react: '^18.0.0' }
    });
  });
});

describe(writePatchFilesAsync.name, () => {
  beforeEach(async () => {
    await FileSystem.ensureEmptyFolderAsync(TEMP_FOLDER);
  });

  afterAll(async () => {
    await FileSystem.deleteFolderAsync(TEMP_FOLDER);
  });

  it('never replaces a new file that another process created meanwhile', async () => {
    await FileSystem.writeFileAsync(`${TEMP_FOLDER}/changed.patch`, 'old');
    const writeFileAsync: typeof FileSystem.writeFileAsync = FileSystem.writeFileAsync.bind(FileSystem);
    // An editor creates the file after Rush checked that it was missing.
    jest.spyOn(FileSystem, 'writeFileAsync').mockImplementation(async (file, contents, options) => {
      if (file.includes('added.patch.')) await writeFileAsync(`${TEMP_FOLDER}/added.patch`, 'USER');
      await writeFileAsync(file, contents, options);
    });
    try {
      await expect(
        writePatchFilesAsync(
          TEMP_FOLDER,
          {},
          { 'changed.patch': 'new', 'added.patch': 'RUSH' },
          { 'changed.patch': 'old' }
        )
      ).rejects.toThrow(`"added.patch" changed in ${TEMP_FOLDER} while "rush-pnpm" was running`);
    } finally {
      jest.restoreAllMocks();
    }
    expect(await FileSystem.readFileAsync(`${TEMP_FOLDER}/added.patch`)).toBe('USER');
    expect(await FileSystem.readFileAsync(`${TEMP_FOLDER}/changed.patch`)).toBe('new');
    expect((await FileSystem.readFolderItemNamesAsync(TEMP_FOLDER)).sort()).toEqual([
      'added.patch',
      'changed.patch'
    ]);
    // A file that already has the same contents is not a conflict.
    await writePatchFilesAsync(TEMP_FOLDER, {}, { 'added.patch': 'USER' }, {});
  });

  it('never replaces an existing file that an editor saves while its replacement is staged', async () => {
    const file: string = `${TEMP_FOLDER}/changed.patch`;
    await FileSystem.writeFileAsync(file, 'old');
    const open: typeof fs.promises.open = fs.promises.open;
    jest
      .spyOn(fs.promises, 'open')
      .mockImplementation(async (...args: Parameters<typeof fs.promises.open>) => {
        const handle: fs.promises.FileHandle = await open(...args);
        if (String(args[0]).startsWith(`${file}.`)) await FileSystem.writeFileAsync(file, 'USER');
        return handle;
      });
    try {
      await expect(
        writePatchFilesAsync(TEMP_FOLDER, {}, { 'changed.patch': 'new' }, { 'changed.patch': 'old' })
      ).rejects.toThrow(`"changed.patch" changed in ${TEMP_FOLDER} while "rush-pnpm" was running`);
    } finally {
      jest.restoreAllMocks();
    }
    expect(await FileSystem.readFileAsync(file)).toBe('USER');
    expect(await FileSystem.readFolderItemNamesAsync(TEMP_FOLDER)).toEqual(['changed.patch']);
  });

  it.each(['replace', 'retire', 'recover'])(
    'preserves an edit made at displacement during %s',
    async (action) => {
      const name = 'changed.patch';
      const file = `${TEMP_FOLDER}/${name}`;
      const before = { [name]: 'old' };
      FileSystem.writeFile(file, 'old');
      const rename = fs.renameSync;
      const spy = jest.spyOn(fs, 'renameSync').mockImplementationOnce((from, to) => {
        FileSystem.writeFile(file, 'USER');
        rename(from, to);
      });
      try {
        if (action === 'replace') {
          await expect(writePatchFilesAsync(TEMP_FOLDER, before, { [name]: 'new' }, before)).rejects.toThrow(
            'changed'
          );
        } else if (action === 'retire') {
          expect(await deletePatchFilesAsync(TEMP_FOLDER, before, {}, undefined, before)).toEqual([name]);
        } else {
          expect(
            await discardUnpublishedPatchFilesAsync(
              TEMP_FOLDER,
              {
                files: {},
                publishingPatchFiles: [name],
                publishingPatchFileHashes: { [name]: getPatchFileHash('old') }
              },
              new Set()
            )
          ).toEqual([name]);
        }
      } finally {
        spy.mockRestore();
      }
      expect(FileSystem.readFile(file)).toBe('USER');
      expect(FileSystem.readFolderItemNames(TEMP_FOLDER)).toEqual([name]);
    }
  );

  it('restores a retired patch edited through an already open handle during the first comparison', async () => {
    const name = 'changed.patch';
    const file = `${TEMP_FOLDER}/${name}`;
    const before = { [name]: 'old' };
    FileSystem.writeFile(file, 'old');
    const fd = fs.openSync(file, 'r+');
    const read = FileSystem.readFile.bind(FileSystem);
    let edited = false;
    const spy = jest.spyOn(FileSystem, 'readFile').mockImplementation((filename, options) => {
      const contents = read(filename, options);
      if (!edited && path.basename(filename) === 'original') {
        edited = true;
        fs.writeSync(fd, 'USER', 0);
      }
      return contents;
    });
    try {
      expect(await deletePatchFilesAsync(TEMP_FOLDER, before, {}, undefined, before)).toEqual([name]);
      expect(FileSystem.readFile(file)).toBe('USER');
    } finally {
      spy.mockRestore();
      fs.closeSync(fd);
    }
  });

  it('retains both editor saves if the target is recreated before a displaced edit can be restored', async () => {
    const file = `${TEMP_FOLDER}/a.patch`;
    FileSystem.writeFile(file, 'old');
    const rename = fs.renameSync;
    let backup: string | undefined;
    const spy = jest.spyOn(fs, 'renameSync').mockImplementationOnce((from, to) => {
      FileSystem.writeFile(file, 'first');
      rename(from, to);
      backup = String(to);
      FileSystem.writeFile(file, 'second');
    });
    try {
      await expect(writeFileAtomicallyAsync(file, 'new', () => true)).rejects.toThrow(
        'kept the displaced file'
      );
    } finally {
      spy.mockRestore();
    }
    expect(FileSystem.readFile(file)).toBe('second');
    expect(FileSystem.readFile(backup!)).toBe('first');
    await expect(
      recoverInterruptedPatchFilesAsync(
        new Terminal(new StringBufferTerminalProvider()),
        `${TEMP_FOLDER}/temp`,
        TEMP_FOLDER,
        { files: {}, publishingPatchFiles: ['a.patch'] },
        undefined,
        false
      )
    ).rejects.toThrow(/interrupted.*rush-pnpm-backup/);
    expect(FileSystem.readFile(file)).toBe('second');
    expect(FileSystem.readFile(backup!)).toBe('first');
  });

  it('never replaces an existing file that an editor saves after the early check', async () => {
    await FileSystem.writeFileAsync(`${TEMP_FOLDER}/changed.patch`, 'old');
    const writeFileAsync: typeof FileSystem.writeFileAsync = FileSystem.writeFileAsync.bind(FileSystem);
    // The editor saves the file while Rush publishes an earlier one.
    jest.spyOn(FileSystem, 'writeFileAsync').mockImplementation(async (file, contents, options) => {
      if (file.includes('added.patch.')) await writeFileAsync(`${TEMP_FOLDER}/changed.patch`, 'USER');
      await writeFileAsync(file, contents, options);
    });
    try {
      await expect(
        writePatchFilesAsync(
          TEMP_FOLDER,
          {},
          { 'added.patch': 'RUSH', 'changed.patch': 'new' },
          { 'changed.patch': 'old' }
        )
      ).rejects.toThrow(`"changed.patch" changed in ${TEMP_FOLDER} while "rush-pnpm" was running`);
    } finally {
      jest.restoreAllMocks();
    }
    expect(await FileSystem.readFileAsync(`${TEMP_FOLDER}/changed.patch`)).toBe('USER');
    // A retry finds the file already published.
    await writePatchFilesAsync(TEMP_FOLDER, {}, { 'changed.patch': 'USER' }, { 'changed.patch': 'old' });
  });
});

describe(deletePatchFilesAsync.name, () => {
  beforeEach(async () => {
    await FileSystem.ensureEmptyFolderAsync(TEMP_FOLDER);
  });

  afterAll(async () => {
    await FileSystem.deleteFolderAsync(TEMP_FOLDER);
  });

  it('keeps a removed file that an editor saved after the command started', async () => {
    await FileSystem.writeFileAsync(`${TEMP_FOLDER}/removed.patch`, 'R');
    await FileSystem.writeFileAsync(`${TEMP_FOLDER}/edited.patch`, 'USER');
    const before: Record<string, string> = { 'removed.patch': 'R', 'edited.patch': 'E', 'gone.patch': 'G' };
    expect(await deletePatchFilesAsync(TEMP_FOLDER, before, {}, undefined, before)).toEqual(['edited.patch']);
    expect(await FileSystem.readFolderItemNamesAsync(TEMP_FOLDER)).toEqual(['edited.patch']);
    expect(await FileSystem.readFileAsync(`${TEMP_FOLDER}/edited.patch`)).toBe('USER');
  });
});

describe(restorePendingBuildsBeforeInstallAsync.name, () => {
  beforeEach(async () => {
    await FileSystem.ensureEmptyFolderAsync(TEMP_FOLDER);
  });

  afterAll(async () => {
    await FileSystem.deleteFolderAsync(TEMP_FOLDER);
  });

  it('removes the patch subfolders that an interrupted command generated, which an install cannot copy', async () => {
    const committed: string = `${TEMP_FOLDER}/pnpm-patches`;
    await FileSystem.writeFileAsync(`${committed}/a.patch`, 'A', { ensureFolderExists: true });
    await FileSystem.writeFileAsync(`${TEMP_FOLDER}/patches/a.patch`, 'A', { ensureFolderExists: true });
    // For example, PNPM was interrupted after writing a patch for a "patches-dir" setting.
    await FileSystem.writeFileAsync(`${TEMP_FOLDER}/patches/nested/b.patch`, 'B', {
      ensureFolderExists: true
    });
    const record: IRushPnpmRollback = {
      files: { 'pnpm-workspace.yaml': '' },
      patchFiles: { 'a.patch': 'A' }
    };
    await JsonFile.saveAsync(record, `${TEMP_FOLDER}/rush-pnpm-rollback.json`);
    const subspace: Subspace = {
      getSubspaceTempFolderPath: () => TEMP_FOLDER,
      getSubspacePnpmPatchesFolderPath: () => committed
    } as unknown as Subspace;
    expect(
      await restorePendingBuildsBeforeInstallAsync(
        subspace,
        PnpmOptionsConfiguration.loadFromJsonObject({}, TEMP_FOLDER),
        undefined,
        [],
        new Terminal(new StringBufferTerminalProvider())
      )
    ).toBe(true);
    expect(await FileSystem.readFolderItemNamesAsync(`${TEMP_FOLDER}/patches`)).toEqual(['a.patch']);
    expect(await FileSystem.readFolderItemNamesAsync(committed)).toEqual(['a.patch']);
  });

  it('marks every variant for a patch refresh when PNPM rewrote a protected patch', async () => {
    const direct: string = path.resolve(TEMP_FOLDER, 'direct/a.patch');
    await FileSystem.writeFileAsync(direct, 'PNPM', { ensureFolderExists: true });
    const subspace: Subspace = {
      getSubspaceTempFolderPath: () => TEMP_FOLDER,
      getSubspacePnpmPatchesFolderPath: () => `${TEMP_FOLDER}/pnpm-patches`
    } as unknown as Subspace;
    const restore = (): Promise<boolean> =>
      restorePendingBuildsBeforeInstallAsync(
        subspace,
        PnpmOptionsConfiguration.loadFromJsonObject({}, TEMP_FOLDER),
        { 'a@1.0.0': 'direct/a.patch' },
        ['canary'],
        new Terminal(new StringBufferTerminalProvider())
      );
    expect(await restore()).toBe(false);
    const record: IRushPnpmRollback = {
      files: { 'pnpm-workspace.yaml': '' },
      protectedPatchFiles: { [direct]: 'COMMITTED' }
    };
    await JsonFile.saveAsync(record, `${TEMP_FOLDER}/rush-pnpm-rollback.json`);
    expect(await restore()).toBe(true);
    // The install keeps the rewritten patch, which a PNPM 8 lockfile cannot show to be outdated.
    expect(await FileSystem.readFileAsync(direct)).toBe('PNPM');
    expect(await FileSystem.existsAsync(`${TEMP_FOLDER}/.pnpm-patch-refresh.flag`)).toBe(true);
    expect(await FileSystem.existsAsync(`${TEMP_FOLDER}/.pnpm-patch-refresh-canary.flag`)).toBe(true);
  });

  it('discards PNPM metadata that a stopped command left unreadable, without restoring saved decisions', async () => {
    const modules: string = `${TEMP_FOLDER}/node_modules/.modules.yaml`;
    const record: IRushPnpmRollback = {
      files: { 'pnpm-workspace.yaml': '', 'node_modules/.modules.yaml': 'ignoredBuilds: [other]\n' },
      allowBuilds: { other: false }
    };
    await JsonFile.saveAsync(record, `${TEMP_FOLDER}/rush-pnpm-rollback.json`);
    const subspace: Subspace = {
      getSubspaceTempFolderPath: () => TEMP_FOLDER,
      getSubspacePnpmPatchesFolderPath: () => `${TEMP_FOLDER}/pnpm-patches`
    } as unknown as Subspace;
    const restore = (): Promise<boolean> =>
      restorePendingBuildsBeforeInstallAsync(
        subspace,
        // The decision was saved, so PNPM must not ask about the package again.
        PnpmOptionsConfiguration.loadFromJsonObject({ globalAllowBuilds: { other: false } }, TEMP_FOLDER),
        undefined,
        [],
        new Terminal(new StringBufferTerminalProvider())
      );
    await FileSystem.writeFileAsync(modules, 'ignoredBuilds: []\n', { ensureFolderExists: true });
    expect(await restore()).toBe(true);
    expect(await FileSystem.readFileAsync(modules)).toBe('ignoredBuilds: []\n');
    // PNPM was stopped while it rewrote the file. Reading the installed layout would stop the install.
    await FileSystem.writeFileAsync(modules, 'broken: [');
    expect(await restore()).toBe(true);
    expect(await FileSystem.existsAsync(modules)).toBe(false);
  });

  it.each([true, false])(
    'keeps and restores the committed patch files that an included configuration may use (%s)',
    async (includesPatches) => {
      const committed: string = `${TEMP_FOLDER}/pnpm-patches`;
      // The interrupted command was removing a.patch and adding b.patch, and PNPM deleted c.patch.
      await FileSystem.writeFileAsync(`${committed}/a.patch`, 'A', { ensureFolderExists: true });
      await FileSystem.writeFileAsync(`${committed}/b.patch`, 'B');
      const c: string = path.resolve(committed, 'c.patch');
      const record: IRushPnpmRollback = {
        files: { 'pnpm-workspace.yaml': '' },
        patchFiles: {},
        publishingPatchFiles: ['a.patch', 'b.patch'],
        publishingPatchFileHashes: { 'a.patch': getPatchFileHash('A'), 'b.patch': getPatchFileHash('B') },
        protectedPatchFiles: { [c]: 'C' },
        patchMappingsSaved: true
      };
      await JsonFile.saveAsync(record, `${TEMP_FOLDER}/rush-pnpm-rollback.json`);
      const subspace: Subspace = {
        getSubspaceTempFolderPath: () => TEMP_FOLDER,
        getSubspacePnpmPatchesFolderPath: () => committed
      } as unknown as Subspace;
      const provider: StringBufferTerminalProvider = new StringBufferTerminalProvider();
      // No saved mapping refers to the files.
      await restorePendingBuildsBeforeInstallAsync(
        subspace,
        PnpmOptionsConfiguration.loadFromJsonObject({}, TEMP_FOLDER),
        undefined,
        [],
        new Terminal(provider),
        includesPatches
      );
      const warnings: string = provider.getWarningOutput({ normalizeSpecialCharacters: false });
      if (includesPatches) {
        expect(await FileSystem.readFolderItemNamesAsync(committed)).toEqual([
          'a.patch',
          'b.patch',
          'c.patch'
        ]);
        expect(await FileSystem.readFileAsync(c)).toBe('C');
        expect(warnings).toContain(`"${path.resolve(committed, 'a.patch')}"`);
        expect(warnings).toContain(`"${c}", which PNPM settings that Rush does not read`);
      } else {
        expect(await FileSystem.readFolderItemNamesAsync(committed)).toEqual([]);
        expect(warnings).toBe('');
      }
    }
  );

  it('restores every protected patch file that a command deleted before it saved its mappings', async () => {
    const committed: string = `${TEMP_FOLDER}/pnpm-patches`;
    const used: string = path.resolve(committed, 'used.patch');
    const orphaned: string = path.resolve(committed, 'orphaned.patch');
    await FileSystem.ensureFolderAsync(committed);
    const record: IRushPnpmRollback = {
      files: { 'pnpm-workspace.yaml': '' },
      patchFiles: {},
      protectedPatchFiles: { [used]: 'USED', [orphaned]: 'ORPHANED' }
    };
    await JsonFile.saveAsync(record, `${TEMP_FOLDER}/rush-pnpm-rollback.json`);
    const subspace: Subspace = {
      getSubspaceTempFolderPath: () => TEMP_FOLDER,
      getSubspacePnpmPatchesFolderPath: () => committed
    } as unknown as Subspace;
    const provider: StringBufferTerminalProvider = new StringBufferTerminalProvider();
    // PNPM deleted both files, and another process has since changed the mapping of one of them.
    await restorePendingBuildsBeforeInstallAsync(
      subspace,
      PnpmOptionsConfiguration.loadFromJsonObject({}, TEMP_FOLDER),
      { 'a@1.0.0': 'pnpm-patches/used.patch' },
      [],
      new Terminal(provider)
    );
    expect(await FileSystem.readFileAsync(used)).toBe('USED');
    expect(await FileSystem.readFileAsync(orphaned)).toBe('ORPHANED');
    const warnings: string = provider.getWarningOutput({ normalizeSpecialCharacters: false });
    expect(warnings).toContain(`Rush restored "${orphaned}"`);
    expect(warnings).not.toContain(used);
  });
});

describe(recoverPendingBuildsBeforeInstallAsync.name, () => {
  beforeEach(async () => {
    await FileSystem.ensureEmptyFolderAsync(TEMP_FOLDER);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  afterAll(async () => {
    await FileSystem.deleteFolderAsync(TEMP_FOLDER);
  });

  it('invalidates the installation before it retires the record of the interrupted command', async () => {
    await JsonFile.saveAsync(
      { files: { 'pnpm-workspace.yaml': '' } },
      `${TEMP_FOLDER}/rush-pnpm-rollback.json`
    );
    for (const flag of ['last-install.flag', 'last-link.flag']) {
      await FileSystem.writeFileAsync(`${TEMP_FOLDER}/${flag}`, '{}');
    }
    const deleteFileAsync: jest.SpyInstance = jest.spyOn(FileSystem, 'deleteFileAsync');
    const subspace: Subspace = { getSubspaceTempFolderPath: () => TEMP_FOLDER } as unknown as Subspace;

    await recoverPendingBuildsBeforeInstallAsync(
      subspace,
      PnpmOptionsConfiguration.loadFromJsonObject({}, TEMP_FOLDER)
    );

    // Another process must not skip PNPM if this install stops before it runs PNPM
    expect(deleteFileAsync.mock.calls.map(([file]) => path.basename(file))).toEqual([
      'last-install.flag',
      'last-link.flag',
      'rush-pnpm-rollback.json'
    ]);
    expect(await FileSystem.readFolderItemNamesAsync(TEMP_FOLDER)).toEqual([]);
  });
});

describe(recordInstalledVariantAsync.name, () => {
  const flag: string = `${TEMP_FOLDER}/last-install.flag`;

  beforeEach(async () => {
    await FileSystem.ensureEmptyFolderAsync(TEMP_FOLDER);
  });

  afterAll(async () => {
    await FileSystem.deleteFolderAsync(TEMP_FOLDER);
  });

  it.each([
    ['a named variant', 'canary'],
    ['the default variant', null]
  ])('keeps %s after the installation is invalidated', async (name, variant) => {
    await JsonFile.saveAsync({ variant, node: '1.0.0' }, flag);
    await recordInstalledVariantAsync(TEMP_FOLDER);
    await invalidateInstallationAsync(TEMP_FOLDER);
    expect(await FileSystem.existsAsync(flag)).toBe(false);
    expect(await tryGetRecordedInstalledVariantAsync(TEMP_FOLDER)).toBe(variant);

    await clearRecordedInstalledVariantAsync(TEMP_FOLDER);
    expect(await tryGetRecordedInstalledVariantAsync(TEMP_FOLDER)).toBeUndefined();
    expect(await FileSystem.existsAsync(`${TEMP_FOLDER}/${RUSH_PNPM_INSTALLED_VARIANT_FILENAME}`)).toBe(
      false
    );
  });

  it.each([
    ['there is no flag', undefined],
    ['an older flag omits the variant', '{"node":"1.0.0"}'],
    ['the flag is corrupt', '{"variant":']
  ])('keeps the variant that it kept before when %s', async (name, contents) => {
    await JsonFile.saveAsync({ variant: 'canary' }, flag);
    await recordInstalledVariantAsync(TEMP_FOLDER);
    await FileSystem.deleteFileAsync(flag);
    if (contents !== undefined) await FileSystem.writeFileAsync(flag, contents);

    await recordInstalledVariantAsync(TEMP_FOLDER);
    expect(await tryGetRecordedInstalledVariantAsync(TEMP_FOLDER)).toBe('canary');
  });

  it('replaces the variant that it kept before with that of the installed flag', async () => {
    await JsonFile.saveAsync({ variant: 'canary' }, flag);
    await recordInstalledVariantAsync(TEMP_FOLDER);
    await JsonFile.saveAsync({ variant: null }, flag);
    await recordInstalledVariantAsync(TEMP_FOLDER);
    expect(await tryGetRecordedInstalledVariantAsync(TEMP_FOLDER)).toBeNull();
  });

  it.each(['', '{"variant":', '{"variant":1}', '{"variant":{}}', 'null', '[]'])(
    'identifies no variant from the record %j',
    async (contents) => {
      await FileSystem.writeFileAsync(`${TEMP_FOLDER}/${RUSH_PNPM_INSTALLED_VARIANT_FILENAME}`, contents);
      expect(await tryGetRecordedInstalledVariantAsync(TEMP_FOLDER)).toBeUndefined();
    }
  );
});

describe(isRushPnpmLockHeldByParent.name, () => {
  const repo: string = `${TEMP_FOLDER}/repo/common/temp`;
  const other: string = `${TEMP_FOLDER}/other/common/temp`;

  // How a process that this one starts sees the lock marker, as if `parent` were this process.
  function getChildEnvironment(parent: number = process.ppid): NodeJS.ProcessEnv {
    const owners: [number, ...string[]][] = JSON.parse(process.env._RUSH_PNPM_LOCK_OWNER ?? '[]');
    return {
      _RUSH_PNPM_LOCK_OWNER: JSON.stringify(
        owners.map(([pid, ...owner]) => [pid === process.pid ? parent : pid, ...owner])
      )
    };
  }

  beforeEach(async () => {
    await FileSystem.ensureEmptyFolderAsync(TEMP_FOLDER);
    await FileSystem.ensureFolderAsync(repo);
    await FileSystem.ensureFolderAsync(other);
  });

  afterAll(async () => {
    await FileSystem.deleteFolderAsync(TEMP_FOLDER);
  });

  it('recognizes only the current hold of a running parent process, for the same folder', async () => {
    expect(isRushPnpmLockHeldByParent(repo, {})).toBe(false);
    let started: NodeJS.ProcessEnv = {};
    await withRushPnpmLockAsync(repo, async () => {
      started = getChildEnvironment();
      expect(isRushPnpmLockHeldByParent(repo, started)).toBe(true);
      expect(isRushPnpmLockHeldByParent(other, started)).toBe(false);
      // Another operation in the same process releases the lock on its own.
      expect(isRushPnpmLockHeldByParent(repo, process.env)).toBe(false);
      // A process that outlived the command that started it inherits the variable.
      expect(isRushPnpmLockHeldByParent(repo, getChildEnvironment(2147483646))).toBe(false);
    });
    expect(isRushPnpmLockHeldByParent(repo, started)).toBe(false);
    await withRushPnpmLockAsync(repo, async () => {
      // The parent does not wait for processes that it started while it held the lock before.
      expect(isRushPnpmLockHeldByParent(repo, started)).toBe(false);
      expect(isRushPnpmLockHeldByParent(repo, getChildEnvironment())).toBe(true);
    });
  });

  it('keeps the locks of every ancestor, including in another repository', async () => {
    // Repository A holds its lock, and a Rush command that it starts in repository B holds B's lock.
    await FileSystem.writeFileAsync(`${repo}/${RUSH_PNPM_LOCK_OWNER_FILENAME}`, 'ancestor');
    const environment: NodeJS.ProcessEnv = {
      _RUSH_PNPM_LOCK_OWNER: JSON.stringify([[process.ppid, repo, 'ancestor']])
    };
    await withRushPnpmLockAsync(other, async () => {
      setRushPnpmLockOwner(environment, other);
      expect(isRushPnpmLockHeldByParent(repo, environment)).toBe(true);
    });
  });

  it('recognizes a folder that it reaches through a different path', async () => {
    const link: string = `${TEMP_FOLDER}/link`;
    await symlink(path.resolve(TEMP_FOLDER, 'repo'), link, 'junction');
    await FileSystem.writeFileAsync(`${repo}/${RUSH_PNPM_LOCK_OWNER_FILENAME}`, 'parent');
    const environment: NodeJS.ProcessEnv = {
      _RUSH_PNPM_LOCK_OWNER: JSON.stringify([[process.ppid, `${link}/common/temp`, 'parent']])
    };
    expect(isRushPnpmLockHeldByParent(repo, environment)).toBe(true);
  });
});

describe(withRushPnpmLockAsync.name, () => {
  const folder: string = `${TEMP_FOLDER}/common/temp`;
  const ownerFile: string = `${folder}/${RUSH_PNPM_LOCK_OWNER_FILENAME}`;
  let originalOwners: string | undefined;

  beforeEach(async () => {
    await FileSystem.ensureEmptyFolderAsync(folder);
    originalOwners = process.env._RUSH_PNPM_LOCK_OWNER;
  });

  afterEach(() => {
    if (originalOwners === undefined) {
      delete process.env._RUSH_PNPM_LOCK_OWNER;
    } else {
      process.env._RUSH_PNPM_LOCK_OWNER = originalOwners;
    }
  });

  afterAll(async () => {
    await FileSystem.deleteFolderAsync(TEMP_FOLDER);
  });

  it('identifies its hold to the processes that it starts until it releases the lock', async () => {
    const outer: string = JSON.stringify([[process.ppid, '/outer/common/temp', 'outer']]);
    process.env._RUSH_PNPM_LOCK_OWNER = outer;
    await withRushPnpmLockAsync(folder, async () => {
      expect(JSON.parse(process.env._RUSH_PNPM_LOCK_OWNER!)).toEqual([
        [process.ppid, '/outer/common/temp', 'outer'],
        [process.pid, expect.any(String), await FileSystem.readFileAsync(ownerFile)]
      ]);
    });
    expect(process.env._RUSH_PNPM_LOCK_OWNER).toBe(outer);
    expect(await FileSystem.existsAsync(ownerFile)).toBe(false);
  });

  it('releases a failed pack and rejects a nested install instead of waiting for its parent', async () => {
    const action = jest.fn(async () => {});
    const terminal = new Terminal(new StringBufferTerminalProvider());
    await expect(
      withPhasedPackLockAsync(folder, async (token) => {
        // Simulate a live parent. Unix lock file paths include its PID.
        const parent = LockFile.getLockFilePath(folder, token, process.ppid);
        if (process.platform !== 'win32') FileSystem.writeFile(parent, '');
        process.env._RUSH_PNPM_LOCK_OWNER = JSON.stringify([[process.ppid, folder, token]]);
        try {
          await expect(withRushPnpmLockAsync(folder, action, terminal)).rejects.toThrow('that started it');
        } finally {
          if (process.platform !== 'win32') FileSystem.deleteFile(parent);
        }
        throw new Error('pack failed');
      })
    ).rejects.toThrow('pack failed');
    expect(action).not.toHaveBeenCalled();
    expect(isRushPnpmLockHeldByParent(folder, process.env)).toBe(false);
    await withRushPnpmLockAsync(folder, action);
    expect(action).toHaveBeenCalledTimes(1);
  });

  // Acquiring the locks takes a few file system operations before the command reports that it waits.
  async function waitForAsync(condition: () => boolean): Promise<void> {
    for (let attempt: number = 0; !condition() && attempt < 300; ++attempt) {
      await Async.sleepAsync(10);
    }
    expect(condition()).toBe(true);
  }

  it('waits for the lock if its parent started it during an earlier hold', async () => {
    process.env._RUSH_PNPM_LOCK_OWNER = JSON.stringify([[process.ppid, folder, 'earlier']]);
    let held: LockFile | undefined = LockFile.tryAcquire(folder, RUSH_PNPM_LOCK_NAME)!;
    await FileSystem.writeFileAsync(ownerFile, 'current');
    const provider: StringBufferTerminalProvider = new StringBufferTerminalProvider();
    const action: jest.Mock = jest.fn(async () => {});
    try {
      const waiting: Promise<unknown> = withRushPnpmLockAsync(folder, action, new Terminal(provider)).catch(
        (error: Error) => error
      );
      await waitForAsync(() => provider.getOutput().includes('Waiting for another Rush command'));
      held.release();
      held = undefined;
      expect(await waiting).toBeUndefined();
      expect(action).toHaveBeenCalledTimes(1);
    } finally {
      held?.release();
    }
  });

  it('waits for the install lock without holding it outside the pack registration lock', async () => {
    const held: LockFile = LockFile.tryAcquire(folder, RUSH_PNPM_LOCK_NAME)!;
    const names: string[] = [];
    const acquireAsync: typeof LockFile.acquireAsync = LockFile.acquireAsync.bind(LockFile);
    jest.spyOn(LockFile, 'acquireAsync').mockImplementation((resourceFolder, name, maxWaitMs) => {
      names.push(name);
      return acquireAsync(resourceFolder, name, maxWaitMs);
    });
    const action: jest.Mock = jest.fn(async () => {});
    const provider: StringBufferTerminalProvider = new StringBufferTerminalProvider();
    try {
      const waiting: Promise<void> = withRushPnpmLockAsync(folder, action, new Terminal(provider));
      await waitForAsync(() => provider.getOutput().includes('Waiting for another Rush command'));
      held.release();
      await waiting;
    } finally {
      jest.restoreAllMocks();
      if (!held.isReleased) held.release();
    }
    expect(action).toHaveBeenCalledTimes(1);
    // A pack that registers while this holds the install lock, even briefly, fails instead of waiting.
    expect(names).not.toContain(RUSH_PNPM_LOCK_NAME);
  });

  it('removes only its own marker when the holds for different repositories end in another order', async () => {
    const other: string = `${TEMP_FOLDER}/other/common/temp`;
    const getOwners = (): [number, string, string][] => JSON.parse(process.env._RUSH_PNPM_LOCK_OWNER ?? '[]');
    const endings: (() => void)[] = [];
    const hold = (lockFolder: string): Promise<void> =>
      withRushPnpmLockAsync(lockFolder, () => new Promise<void>((resolve) => endings.push(resolve)));

    const first: Promise<void> = hold(folder);
    await waitForAsync(() => getOwners().length === 1);
    const second: Promise<void> = hold(other);
    await waitForAsync(() => getOwners().length === 2);
    const [, marker] = getOwners();

    endings[0]();
    await first;
    // The command that is still running keeps its marker, and the ended one leaves nothing behind.
    expect(getOwners()).toEqual([marker]);
    endings[1]();
    await second;
    expect(process.env._RUSH_PNPM_LOCK_OWNER).toBeUndefined();
  });

  it('holds the pack registration lock while it checks for running packs, so a pack waits instead of failing', async () => {
    const packName: string = `rush-pnpm-pack-${'a'.repeat(32)}`;
    const entryName: string = 'rush-pnpm-pack-entry';
    let reader: LockFile | undefined = LockFile.tryAcquire(folder, packName);
    const tryAcquire: typeof LockFile.tryAcquire = LockFile.tryAcquire.bind(LockFile);
    const registrationHeldDuringChecks: boolean[] = [];
    jest.spyOn(LockFile, 'tryAcquire').mockImplementation((resourceFolder, name) => {
      if (name === packName) {
        const registration: LockFile | undefined = tryAcquire(resourceFolder, entryName);
        registrationHeldDuringChecks.push(!registration);
        registration?.release();
      }
      return tryAcquire(resourceFolder, name);
    });
    const action: jest.Mock = jest.fn(async () => {});
    const provider: StringBufferTerminalProvider = new StringBufferTerminalProvider();
    try {
      const waiting: Promise<void> = withRushPnpmLockAsync(folder, action, new Terminal(provider));
      await waitForAsync(() => provider.getOutput().includes('Waiting for another Rush command'));
      expect(action).not.toHaveBeenCalled();
      reader?.release();
      reader = undefined;
      await waiting;
    } finally {
      jest.restoreAllMocks();
      reader?.release();
    }
    expect(action).toHaveBeenCalledTimes(1);
    expect(registrationHeldDuringChecks.length).toBeGreaterThan(0);
    expect(registrationHeldDuringChecks.every(Boolean)).toBe(true);
    // Neither lock outlives the install.
    for (const name of [entryName, RUSH_PNPM_LOCK_NAME]) {
      LockFile.tryAcquire(folder, name)!.release();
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

  it('stages nothing for an existing file, which a read-only folder could not hold', async () => {
    const file: string = `${TEMP_FOLDER}/x.patch`;
    await FileSystem.writeFileAsync(file, 'USER');
    const write: jest.SpyInstance = jest.spyOn(FileSystem, 'writeFileAsync');
    const open: jest.SpyInstance = jest.spyOn(fs.promises, 'open');
    try {
      expect(await writeFileIfAbsentAsync(file, 'RESTORED')).toBe(false);
      expect(write).not.toHaveBeenCalled();
      expect(open).not.toHaveBeenCalled();
    } finally {
      jest.restoreAllMocks();
    }
    expect(await FileSystem.readFileAsync(file)).toBe('USER');
  });

  it('fails without hard links instead of copying a file that an interruption could leave incomplete', async () => {
    const file: string = `${TEMP_FOLDER}/x.patch`;
    jest
      .spyOn(fs.promises, 'link')
      .mockRejectedValueOnce(Object.assign(new Error('EPERM: operation not permitted'), { code: 'EPERM' }));
    try {
      await expect(writeFileIfAbsentAsync(file, 'RESTORED')).rejects.toThrow(
        `Cannot restore "${file}": EPERM: operation not permitted.  Restore the file`
      );
    } finally {
      jest.restoreAllMocks();
    }
    expect(await FileSystem.readFolderItemNamesAsync(TEMP_FOLDER)).toEqual([]);
  });
});

describe(discardUnpublishedPatchFilesAsync.name, () => {
  beforeEach(async () => {
    await FileSystem.ensureEmptyFolderAsync(TEMP_FOLDER);
  });

  afterAll(async () => {
    await FileSystem.deleteFolderAsync(TEMP_FOLDER);
  });

  it('discards unreferenced files, but keeps referenced, rewritten and possibly unrelated ones', async () => {
    const names: string[] = [
      'added.patch',
      // An interrupted write can leave its temporary file, but another file can have the same name.
      'added.patch.0123456789abcdef.tmp',
      // A mapping can refer to a file with any name.
      'added.patch.fedcba9876543210.tmp',
      'saved.patch',
      'changed.patch',
      'edited.patch',
      'unrecorded.patch'
    ];
    for (const name of names) {
      await FileSystem.writeFileAsync(`${TEMP_FOLDER}/${name}`, name);
    }
    // An editor changed one file after the interruption. Another has no record of its published contents.
    await FileSystem.writeFileAsync(`${TEMP_FOLDER}/edited.patch`, 'USER');
    const kept: string[] = await discardUnpublishedPatchFilesAsync(
      TEMP_FOLDER,
      {
        files: {},
        publishingPatchFiles: [
          'added.patch',
          'saved.patch',
          'changed.patch',
          'edited.patch',
          'unrecorded.patch'
        ],
        publishingPatchFileHashes: {
          'added.patch': getPatchFileHash('added.patch'),
          'edited.patch': getPatchFileHash('edited.patch')
        },
        changedPatchFiles: ['changed.patch']
      },
      new Set(['saved.patch', 'added.patch.fedcba9876543210.tmp'])
    );
    expect(kept).toEqual(['edited.patch', 'unrecorded.patch']);
    expect((await FileSystem.readFolderItemNamesAsync(TEMP_FOLDER)).sort()).toEqual([
      'added.patch.0123456789abcdef.tmp',
      'added.patch.fedcba9876543210.tmp',
      'changed.patch',
      'edited.patch',
      'saved.patch',
      'unrecorded.patch'
    ]);
    expect(await FileSystem.readFileAsync(`${TEMP_FOLDER}/edited.patch`)).toBe('USER');
  });
});

describe(getReferencedPatchFiles.name, () => {
  beforeEach(async () => {
    await FileSystem.ensureEmptyFolderAsync(TEMP_FOLDER);
  });

  afterAll(async () => {
    await FileSystem.deleteFolderAsync(TEMP_FOLDER);
  });

  it('recognizes a deleted committed patch file that a mapping reaches through another path to its folder', async () => {
    const committed: string = path.resolve(TEMP_FOLDER, 'common/pnpm-patches');
    await FileSystem.ensureFolderAsync(committed);
    await symlink(committed, `${TEMP_FOLDER}/common/patch-alias`, 'junction');
    // PNPM deleted the file while it removed another mapping to it
    expect(
      getReferencedPatchFiles(`${TEMP_FOLDER}/common/temp`, committed, {
        'b@1.0.0': '../patch-alias/x.patch'
      })
    ).toEqual(new Set(['x.patch']));
  });
  it('recognizes a committed patch file that a mapping reaches through a symbolic link to the file', async () => {
    const committed: string = path.resolve(TEMP_FOLDER, 'common/pnpm-patches');
    await FileSystem.writeFileAsync(`${committed}/x.patch`, 'patch', { ensureFolderExists: true });
    await symlink(path.join(committed, 'x.patch'), path.resolve(TEMP_FOLDER, 'common/x-alias.patch'), 'file');
    const referenced = (mapping: string): Set<string> =>
      getReferencedPatchFiles(`${TEMP_FOLDER}/common/temp`, committed, { 'b@1.0.0': mapping });

    expect(referenced('../x-alias.patch')).toEqual(new Set(['x.patch']));
    // A deleted file is still recognized by its own path, and by a link that it leaves dangling.
    await FileSystem.deleteFileAsync(path.join(committed, 'x.patch'));
    expect(referenced('../pnpm-patches/x.patch')).toEqual(new Set(['x.patch']));
    expect(referenced('../x-alias.patch')).toEqual(new Set(['x.patch']));
  });
});

describe(applyWorkspaceCatalogChanges.name, () => {
  // PNPM upgrades ms from 2.1.2 to 2.1.3 and removes left-pad.
  const before: PnpmCatalogs = { default: { ms: '2.1.2', 'left-pad': '1.3.0' } };
  const after: PnpmCatalogs = { default: { ms: '2.1.3' } };

  it.each<[string, PnpmCatalogs, boolean, PnpmCatalogs | undefined]>([
    ['the unchanged settings', before, false, after],
    ['the same edit', { default: { ms: '2.1.3', 'left-pad': '1.3.0' } }, false, after],
    [
      'other additions',
      { default: { ...before.default, react: '^18.0.0' }, tools: { typescript: '~5.8.0' } },
      false,
      { default: { ms: '2.1.3', react: '^18.0.0' }, tools: { typescript: '~5.8.0' } }
    ],
    [
      'an edit of a removed entry shared by other subspaces',
      { default: { ms: '2.1.2', 'left-pad': '1.3.1' } },
      true,
      { default: { ms: '2.1.3', 'left-pad': '1.3.1' } }
    ]
  ])('applies the changes of PNPM to %s', (description, current, shared, expected) => {
    expect(applyWorkspaceCatalogChanges(current, before, after, shared)).toEqual(expected);
  });

  it.each<[string, PnpmCatalogs | undefined, string]>([
    ['an edit', { default: { ms: '2.1.1', 'left-pad': '1.3.0' } }, 'catalog: ms: 2.1.2 -> 2.1.3 (now 2.1.1)'],
    ['a removal', { default: { 'left-pad': '1.3.0' } }, 'catalog: ms: 2.1.2 -> 2.1.3 (now no entry)'],
    ['settings without catalogs', undefined, 'catalog: ms: 2.1.2 -> 2.1.3 (now no entry)'],
    [
      'an edit of an entry that PNPM removed',
      { default: { ms: '2.1.2', 'left-pad': '1.3.1' } },
      'catalog: left-pad: 1.3.0 -> (removed) (now 1.3.1)'
    ]
  ])('refuses to replace %s since PNPM read the settings', (description, current, conflict) => {
    expect(() => applyWorkspaceCatalogChanges(current, before, after, false)).toThrow(conflict);
  });

  it('adds a catalog whose name is an inherited property', () => {
    const constructorCatalog: PnpmCatalogs = JSON.parse('{ "constructor": { "ms": "2.1.3" } }');
    const result: PnpmCatalogs | undefined = applyWorkspaceCatalogChanges({}, {}, constructorCatalog, false);
    expect(result).toEqual(constructorCatalog);
    expect(Object.prototype.hasOwnProperty.call(Object, 'ms')).toBe(false);
  });

  it('preserves an existing constructor catalog and inserts reserved names as own keys', () => {
    const existing = JSON.parse('{"constructor":{"ms":"2.1.3"}}');
    const additions = JSON.parse('{"__proto__":{"__proto__":"1.0.0"}}');
    const result = applyWorkspaceCatalogChanges(
      { ...existing, ...before },
      before,
      { ...after, ...additions },
      false
    );
    expect(JSON.parse(JSON.stringify(result))).toEqual({ ...existing, ...after, ...additions });
    expect(Object.hasOwn(Object, 'ms')).toBe(false);
  });
});

describe(checkPatchOverrides.name, () => {
  const options: PnpmOptionsConfiguration = PnpmOptionsConfiguration.loadFromJsonObject(
    { unsupportedPackageJsonSettings: { pnpm: { patchedDependencies: { 'a@1.0.0': 'patches/a.patch' } } } },
    TEMP_FOLDER
  );

  it('refuses a change to a patch that the unsupported settings of PNPM 10 replace', () => {
    expect(() =>
      checkPatchOverrides(options, 10, TEMP_FOLDER, undefined, { 'a@1.0.0': 'patches/new.patch' })
    ).toThrow('the patches of "a@1.0.0"');
    expect(() =>
      checkPatchOverrides(options, 10, TEMP_FOLDER, { 'a@1.0.0': 'patches/a.patch' }, undefined)
    ).toThrow('the patches of "a@1.0.0"');
    expect(() =>
      checkPatchOverrides(options, 10, TEMP_FOLDER, undefined, { 'a@1.0.0': 'patches/a.patch' })
    ).not.toThrow();
    expect(() =>
      checkPatchOverrides(options, 11, TEMP_FOLDER, undefined, { 'a@1.0.0': 'patches/new.patch' })
    ).not.toThrow();
  });

  it('does not take a patch whose name is an inherited property for a replaced one', () => {
    const next: Record<string, string> = JSON.parse('{ "constructor": "patches/constructor.patch" }');

    expect(() => checkPatchOverrides(options, 10, TEMP_FOLDER, undefined, next)).not.toThrow();
    expect(() =>
      checkPatchOverrides(options, 9, TEMP_FOLDER, { constructor: 'patches/old.patch' }, next)
    ).not.toThrow();
  });
});
