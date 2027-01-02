// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import * as fs from 'node:fs';
import * as path from 'node:path';

import { FileSystem, LockFile } from '@rushstack/node-core-library';

import { EnvironmentConfiguration } from '../../api/EnvironmentConfiguration';
import { Rush } from '../../api/Rush';
import { RushConfiguration } from '../../api/RushConfiguration';
import type { RushGlobalFolder } from '../../api/RushGlobalFolder';
import type { AsyncRecycler } from '../../utilities/AsyncRecycler';
import { PurgeManager } from '../PurgeManager';
import { RushConstants } from '../RushConstants';
import { takePhasedCommandTurnAsync } from '../operations/PhasedCommandLock';
import {
  PACK_ENTRY_LOCK_NAME,
  RUSH_PNPM_INSTALLED_VARIANT_FILENAME,
  RUSH_PNPM_LOCK_NAME,
  RUSH_PNPM_LOCK_OWNER_FILENAME
} from '../pnpm/RushPnpmSyncState';

interface IPurgeFixture {
  folder: string;
  commonTempFolder: string;
  createManager: () => PurgeManager;
}

// A PNPM repository whose common temp folder has the recycler folder that an install creates.
async function withPurgeFixtureAsync(
  test: (fixture: IPurgeFixture) => Promise<void>,
  projectNames: string[] = [],
  pnpmConfig?: Record<string, unknown>
): Promise<void> {
  const folder: string = fs.realpathSync.native(fs.mkdtempSync(path.join(__dirname, 'rush-purge-')));
  const commonTempFolder: string = path.join(folder, 'common/temp');
  const originalTemp: string | undefined = process.env.RUSH_TEMP_FOLDER;
  try {
    fs.mkdirSync(path.join(commonTempFolder, RushConstants.rushRecyclerFolderName), { recursive: true });
    process.env.RUSH_TEMP_FOLDER = commonTempFolder;
    EnvironmentConfiguration.reset();
    const rushJsonFile: string = path.join(folder, 'rush.json');
    for (const name of projectNames) {
      fs.mkdirSync(path.join(folder, 'projects', name), { recursive: true });
      fs.writeFileSync(
        path.join(folder, 'projects', name, 'package.json'),
        JSON.stringify({ name, version: '1.0.0' })
      );
    }
    fs.writeFileSync(
      rushJsonFile,
      JSON.stringify({
        rushVersion: Rush.version,
        pnpmVersion: '10.27.0',
        projects: projectNames.map((name) => ({ packageName: name, projectFolder: `projects/${name}` }))
      })
    );
    if (pnpmConfig) {
      fs.mkdirSync(path.join(folder, 'common/config/rush'), { recursive: true });
      fs.writeFileSync(path.join(folder, 'common/config/rush/pnpm-config.json'), JSON.stringify(pnpmConfig));
    }
    const configuration: RushConfiguration = RushConfiguration.loadFromConfigurationFile(rushJsonFile);
    const globalFolder: RushGlobalFolder = {
      path: path.join(folder, 'global'),
      nodeSpecificPath: path.join(folder, 'global/node')
    };
    await test({
      folder,
      commonTempFolder,
      createManager: () => new PurgeManager(configuration, globalFolder)
    });
  } finally {
    if (originalTemp === undefined) delete process.env.RUSH_TEMP_FOLDER;
    else process.env.RUSH_TEMP_FOLDER = originalTemp;
    EnvironmentConfiguration.reset();
    fs.rmSync(folder, { recursive: true, force: true });
  }
}

function writeFiles(files: string[]): void {
  for (const file of files) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, 'contents');
  }
}

describe(PurgeManager.name, () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });
  it('purges temporary files without deleting the repository or install mutex', async () => {
    const folder: string = fs.realpathSync.native(fs.mkdtempSync(path.join(__dirname, 'rush-purge-lock-')));
    const commonTempFolder: string = path.join(folder, 'common/temp');
    const originalTemp: string | undefined = process.env.RUSH_TEMP_FOLDER;
    let lock: LockFile | undefined;
    let installLock: LockFile | undefined;
    try {
      fs.mkdirSync(commonTempFolder, { recursive: true });
      process.env.RUSH_TEMP_FOLDER = commonTempFolder;
      EnvironmentConfiguration.reset();
      const rushJsonFile: string = path.join(folder, 'rush.json');
      fs.writeFileSync(
        rushJsonFile,
        JSON.stringify({
          rushVersion: Rush.version,
          npmVersion: '10.0.0',
          projects: []
        })
      );
      const configuration: RushConfiguration = RushConfiguration.loadFromConfigurationFile(rushJsonFile);
      expect(configuration.commonTempFolder).toBe(commonTempFolder);
      const globalFolder: RushGlobalFolder = {
        path: path.join(folder, 'global'),
        nodeSpecificPath: path.join(folder, 'global/node')
      };
      const obsoleteFile: string = path.join(commonTempFolder, 'obsolete.txt');
      fs.writeFileSync(obsoleteFile, 'temporary contents');
      // The processes that a holder of the install lock starts use this file to recognize it.
      const ownerFile: string = path.join(commonTempFolder, RUSH_PNPM_LOCK_OWNER_FILENAME);
      fs.writeFileSync(ownerFile, 'token');
      lock = LockFile.tryAcquire(commonTempFolder, 'rush');
      expect(lock).toBeDefined();
      if (!lock) throw new Error('The purge fixture could not acquire its native lock.');
      installLock = LockFile.tryAcquire(commonTempFolder, RUSH_PNPM_LOCK_NAME);
      if (!installLock) throw new Error('The purge fixture could not acquire its install lock.');
      const manager: PurgeManager = new PurgeManager(configuration, globalFolder);

      manager.purgeNormal();
      await manager.startDeleteAllAsync();

      expect(fs.existsSync(obsoleteFile)).toBe(false);
      expect(fs.readFileSync(ownerFile, 'utf8')).toBe('token');
      const lockPaths = ['rush', RUSH_PNPM_LOCK_NAME].flatMap((name) =>
        LockFile.getLockFilePaths(commonTempFolder, name)
      );
      for (const lockPath of lockPaths) {
        expect(fs.existsSync(lockPath)).toBe(true);
      }
      expect(lock.isReleased).toBe(false);
      expect(LockFile.tryAcquire(commonTempFolder, 'rush')).toBeUndefined();
      expect(LockFile.tryAcquire(commonTempFolder, RUSH_PNPM_LOCK_NAME)).toBeUndefined();
      installLock.release();
      lock.release();
      for (const lockPath of lockPaths) {
        expect(fs.existsSync(lockPath)).toBe(false);
      }
    } finally {
      try {
        if (installLock && !installLock.isReleased) installLock.release();
        if (lock && !lock.isReleased) lock.release();
      } finally {
        if (originalTemp === undefined) delete process.env.RUSH_TEMP_FOLDER;
        else process.env.RUSH_TEMP_FOLDER = originalTemp;
        EnvironmentConfiguration.reset();
        fs.rmSync(folder, { recursive: true, force: true });
      }
    }
  });

  it('keeps the entry lock of the install and pack locks, also the files of other processes', async () => {
    await withPurgeFixtureAsync(async ({ commonTempFolder, createManager }) => {
      // An automatic install that waits for the install lock, or a pack that registers, holds the entry
      // lock meanwhile. Linux and macOS give each process its own file.
      const entry: LockFile | undefined = LockFile.tryAcquire(commonTempFolder, PACK_ENTRY_LOCK_NAME);
      if (!entry) throw new Error('The purge fixture could not acquire the entry lock.');
      try {
        const otherProcess: string = path.join(commonTempFolder, `${PACK_ENTRY_LOCK_NAME}#4242.lock`);
        const obsolete: string = path.join(commonTempFolder, 'obsolete.txt');
        writeFiles([obsolete, ...(process.platform === 'win32' ? [] : [otherProcess])]);
        const manager: PurgeManager = createManager();

        manager.purgeNormal();
        await manager.startDeleteAllAsync();

        expect(fs.existsSync(obsolete)).toBe(false);
        expect(fs.existsSync(otherProcess)).toBe(process.platform !== 'win32');
        for (const file of LockFile.getLockFilePaths(commonTempFolder, PACK_ENTRY_LOCK_NAME)) {
          expect(fs.existsSync(file)).toBe(true);
        }
        expect(entry.isReleased).toBe(false);
        expect(LockFile.tryAcquire(commonTempFolder, PACK_ENTRY_LOCK_NAME)).toBeUndefined();
      } finally {
        entry.release();
      }
    });
  });

  it('keeps the files that other processes create when they wait for an install lock', async () => {
    await withPurgeFixtureAsync(async ({ commonTempFolder, createManager }) => {
      // Linux and macOS give each process its own file, and a process creates it before it finds out whether
      // it must wait. One can appear at any time, also after purge has chosen what to keep.
      const lockNames: string[] = ['rush', RUSH_PNPM_LOCK_NAME, PACK_ENTRY_LOCK_NAME];
      const present: string[] = lockNames.map((name) => path.join(commonTempFolder, `${name}#4242.lock`));
      const appearing: string[] = lockNames.map((name) => path.join(commonTempFolder, `${name}#4343.lock`));
      const obsolete: string = path.join(commonTempFolder, 'obsolete.txt');
      const unrelated: string = path.join(commonTempFolder, 'build#4242.lock');
      writeFiles([obsolete, unrelated, ...present]);
      const manager: PurgeManager = createManager();
      const recycler: AsyncRecycler = manager.commonTempFolderRecycler;
      const moveAllItemsInFolder: AsyncRecycler['moveAllItemsInFolder'] =
        recycler.moveAllItemsInFolder.bind(recycler);
      jest.spyOn(recycler, 'moveAllItemsInFolder').mockImplementation((folder, members) => {
        writeFiles(appearing);
        moveAllItemsInFolder(folder, members);
      });

      manager.purgeNormal();
      await manager.startDeleteAllAsync();

      expect(fs.existsSync(obsolete)).toBe(false);
      expect(fs.existsSync(unrelated)).toBe(false);
      for (const file of [...present, ...appearing]) {
        expect(fs.existsSync(file)).toBe(true);
      }
    });
  });

  it('keeps the turn locks of the packs that run alongside this command, also the files of other processes', async () => {
    await withPurgeFixtureAsync(async ({ commonTempFolder, createManager }) => {
      // A pack takes its turn before it tries the repository lock, so it can hold or wait for the turn
      // while purge runs. Each command has its own turn, named after its operation graph.
      const turnId: string = `${process.pid}-867d3311-0602-46df-8acc-bc2a53dc00a9`;
      const lockName: string = `rush-pack-turn-${turnId}`;
      const otherProcess: string = path.join(
        commonTempFolder,
        'rush-pack-turn-4242-1f0e6d5a-8f0c-4c1b-9d0e-3d2f4a5b6c7d#4242.lock'
      );
      const obsolete: string = path.join(commonTempFolder, 'obsolete.txt');
      const unrelated: string = path.join(commonTempFolder, 'rush-pack-turn-notes.lock');
      writeFiles([obsolete, unrelated, otherProcess]);
      const originalTurnId: string | undefined = process.env._RUSH_PHASED_COMMAND_TURN_ID;
      process.env._RUSH_PHASED_COMMAND_TURN_ID = turnId;
      const endTurn: (() => void) | undefined = await takePhasedCommandTurnAsync(commonTempFolder);
      try {
        const manager: PurgeManager = createManager();

        manager.purgeNormal();
        await manager.startDeleteAllAsync();

        expect(fs.existsSync(obsolete)).toBe(false);
        expect(fs.existsSync(unrelated)).toBe(false);
        expect(fs.existsSync(otherProcess)).toBe(true);
        for (const file of LockFile.getLockFilePaths(commonTempFolder, lockName)) {
          expect(fs.existsSync(file)).toBe(true);
        }
        // Whoever takes the turn next still has to wait for this one.
        expect(LockFile.tryAcquire(commonTempFolder, lockName)).toBeUndefined();
      } finally {
        endTurn?.();
        if (originalTurnId === undefined) delete process.env._RUSH_PHASED_COMMAND_TURN_ID;
        else process.env._RUSH_PHASED_COMMAND_TURN_ID = originalTurnId;
      }
    });
  });

  it('keeps the pending patch refreshes of every subspace and variant', async () => {
    const folder: string = fs.realpathSync.native(
      fs.mkdtempSync(path.join(__dirname, 'rush-purge-refresh-'))
    );
    const commonTempFolder: string = path.join(folder, 'common/temp');
    const originalTemp: string | undefined = process.env.RUSH_TEMP_FOLDER;
    try {
      fs.mkdirSync(path.join(commonTempFolder, 'other'), { recursive: true });
      // An install creates the recycler folder, without which purge keeps subfolders.
      fs.mkdirSync(path.join(commonTempFolder, RushConstants.rushRecyclerFolderName));
      process.env.RUSH_TEMP_FOLDER = commonTempFolder;
      EnvironmentConfiguration.reset();
      const rushJsonFile: string = path.join(folder, 'rush.json');
      fs.writeFileSync(
        rushJsonFile,
        JSON.stringify({ rushVersion: Rush.version, pnpmVersion: '10.27.0', projects: [] })
      );
      const configuration: RushConfiguration = RushConfiguration.loadFromConfigurationFile(rushJsonFile);
      const globalFolder: RushGlobalFolder = {
        path: path.join(folder, 'global'),
        nodeSpecificPath: path.join(folder, 'global/node')
      };
      // For example, "rush update" refreshed only the lockfile of the default variant after a patch change.
      const flags: string[] = [
        path.join(commonTempFolder, '.pnpm-patch-refresh-canary.flag'),
        path.join(commonTempFolder, 'other', '.pnpm-patch-refresh.flag')
      ];
      for (const flag of flags) fs.writeFileSync(flag, '{}');
      const obsoleteFile: string = path.join(commonTempFolder, 'other', 'obsolete.txt');
      fs.writeFileSync(obsoleteFile, 'temporary contents');
      const manager: PurgeManager = new PurgeManager(configuration, globalFolder);

      manager.purgeNormal();
      await manager.startDeleteAllAsync();

      expect(fs.existsSync(obsoleteFile)).toBe(false);
      for (const flag of flags) expect(fs.readFileSync(flag, 'utf8')).toBe('{}');
    } finally {
      if (originalTemp === undefined) delete process.env.RUSH_TEMP_FOLDER;
      else process.env.RUSH_TEMP_FOLDER = originalTemp;
      EnvironmentConfiguration.reset();
      fs.rmSync(folder, { recursive: true, force: true });
    }
  });

  it('keeps the recovery file of an interrupted rush-pnpm command', async () => {
    const folder: string = fs.realpathSync.native(
      fs.mkdtempSync(path.join(__dirname, 'rush-purge-rollback-'))
    );
    const commonTempFolder: string = path.join(folder, 'common/temp');
    const originalTemp: string | undefined = process.env.RUSH_TEMP_FOLDER;
    try {
      fs.mkdirSync(commonTempFolder, { recursive: true });
      process.env.RUSH_TEMP_FOLDER = commonTempFolder;
      EnvironmentConfiguration.reset();
      const rushJsonFile: string = path.join(folder, 'rush.json');
      fs.writeFileSync(
        rushJsonFile,
        JSON.stringify({ rushVersion: Rush.version, pnpmVersion: '10.27.0', projects: [] })
      );
      const configuration: RushConfiguration = RushConfiguration.loadFromConfigurationFile(rushJsonFile);
      const globalFolder: RushGlobalFolder = {
        path: path.join(folder, 'global'),
        nodeSpecificPath: path.join(folder, 'global/node')
      };
      // For example, PNPM deleted a patch file that a saved mapping still refers to.
      const rollback: string = path.join(commonTempFolder, 'rush-pnpm-rollback.json');
      fs.writeFileSync(rollback, '{"files":{}}');

      expect(() => new PurgeManager(configuration, globalFolder).purgeNormal()).toThrow(
        'Run "rush install" or "rush update" without "--purge"'
      );
      expect(fs.readFileSync(rollback, 'utf8')).toBe('{"files":{}}');

      fs.rmSync(rollback);
      // For example, a subspace was removed, or subspaces were disabled, after the command was interrupted.
      const removed: string = path.join(commonTempFolder, 'removed-subspace', 'rush-pnpm-rollback.json');
      fs.mkdirSync(path.dirname(removed));
      fs.writeFileSync(removed, '{"files":{}}');
      expect(() => new PurgeManager(configuration, globalFolder).purgeNormal()).toThrow(
        'No subspace in the current configuration uses that folder'
      );
      expect(fs.existsSync(removed)).toBe(true);

      fs.rmSync(removed);
      const manager: PurgeManager = new PurgeManager(configuration, globalFolder);
      manager.purgeNormal();
      await manager.startDeleteAllAsync();
    } finally {
      if (originalTemp === undefined) delete process.env.RUSH_TEMP_FOLDER;
      else process.env.RUSH_TEMP_FOLDER = originalTemp;
      EnvironmentConfiguration.reset();
      fs.rmSync(folder, { recursive: true, force: true });
    }
  });

  it.each([
    [{ variant: 'canary' }, ' --variant canary'],
    [{ variant: null }, ''],
    [{ variant: 'removed' }, '']
  ])('names the subspace of an interrupted command, and the variant that it recorded: %j', (record, args) => {
    const folder: string = fs.realpathSync.native(
      fs.mkdtempSync(path.join(__dirname, 'rush-purge-subspace-'))
    );
    const originalTemp: string | undefined = process.env.RUSH_TEMP_FOLDER;
    try {
      process.env.RUSH_TEMP_FOLDER = path.join(folder, 'common/temp');
      EnvironmentConfiguration.reset();
      fs.mkdirSync(path.join(folder, 'projects/a'), { recursive: true });
      fs.writeFileSync(path.join(folder, 'projects/a/package.json'), '{"name":"a","version":"1.0.0"}');
      for (const name of ['rush', 'subspaces/default', 'subspaces/team']) {
        fs.mkdirSync(path.join(folder, 'common/config', name), { recursive: true });
      }
      fs.writeFileSync(path.join(folder, 'common/config/rush/pnpm-config.json'), '{"useWorkspaces":true}');
      // A bare "rush install" or "rush update" is rejected.
      fs.writeFileSync(
        path.join(folder, 'common/config/rush/subspaces.json'),
        JSON.stringify({
          subspacesEnabled: true,
          preventSelectingAllSubspaces: true,
          subspaceNames: ['team']
        })
      );
      const rushJsonFile: string = path.join(folder, 'rush.json');
      fs.writeFileSync(
        rushJsonFile,
        JSON.stringify({
          rushVersion: Rush.version,
          pnpmVersion: '10.27.0',
          variants: [{ variantName: 'canary', description: 'Canary' }],
          projects: [{ packageName: 'a', projectFolder: 'projects/a', subspaceName: 'team' }]
        })
      );
      const configuration: RushConfiguration = RushConfiguration.loadFromConfigurationFile(rushJsonFile);
      const temp: string = configuration.getSubspace('team').getSubspaceTempFolderPath();
      fs.mkdirSync(temp, { recursive: true });
      fs.writeFileSync(path.join(temp, 'rush-pnpm-rollback.json'), '{"files":{}}');
      fs.writeFileSync(path.join(temp, RUSH_PNPM_INSTALLED_VARIANT_FILENAME), JSON.stringify(record));
      const globalFolder: RushGlobalFolder = {
        path: path.join(folder, 'global'),
        nodeSpecificPath: path.join(folder, 'global/node')
      };

      expect(() => new PurgeManager(configuration, globalFolder).purgeNormal()).toThrow(
        `Run "rush install --subspace team${args}" or "rush update --subspace team${args}" without "--purge" first.`
      );
    } finally {
      if (originalTemp === undefined) delete process.env.RUSH_TEMP_FOLDER;
      else process.env.RUSH_TEMP_FOLDER = originalTemp;
      EnvironmentConfiguration.reset();
      fs.rmSync(folder, { recursive: true, force: true });
    }
  });

  it('never removes the markers of pending patch refreshes, also if it fails', async () => {
    await withPurgeFixtureAsync(async ({ commonTempFolder, createManager }) => {
      const flags: string[] = [
        path.join(commonTempFolder, '.pnpm-patch-refresh-canary.flag'),
        path.join(commonTempFolder, 'other', '.pnpm-patch-refresh.flag')
      ];
      writeFiles([...flags, path.join(commonTempFolder, 'zz-locked.txt')]);
      const deleteFile: typeof FileSystem.deleteFile = FileSystem.deleteFile.bind(FileSystem);
      jest.spyOn(FileSystem, 'deleteFile').mockImplementation((filePath, options) => {
        // For example, a virus scanner opened the file.
        if (path.basename(filePath) === 'zz-locked.txt') throw new Error('EBUSY: resource busy or locked');
        deleteFile(filePath, options);
      });

      expect(() => createManager().purgeNormal()).toThrow('EBUSY');
      for (const flag of flags) expect(fs.readFileSync(flag, 'utf8')).toBe('contents');
    });
  });

  it('keeps unfinished "pnpm patch" edits, but not the rest of their node_modules folder', async () => {
    await withPurgeFixtureAsync(async ({ commonTempFolder, createManager }) => {
      const folders: string[] = [commonTempFolder, path.join(commonTempFolder, 'other')];
      const edits: string[] = folders.map((folder) =>
        path.join(folder, 'node_modules/.pnpm_patches/a@1.0.0/index.js')
      );
      const obsoleteFiles: string[] = folders.flatMap((folder) => [
        path.join(folder, 'node_modules/.modules.yaml'),
        path.join(folder, 'node_modules/.pnpm/a@1.0.0/node_modules/a/index.js'),
        path.join(folder, 'pnpm-lock.yaml')
      ]);
      writeFiles([...edits, ...obsoleteFiles]);

      createManager().purgeNormal();

      for (const file of edits) expect(fs.readFileSync(file, 'utf8')).toBe('contents');
      for (const file of obsoleteFiles) expect(fs.existsSync(file)).toBe(false);
    });
  });

  it('keeps a link to edits outside the temp folder and the projects', async () => {
    await withPurgeFixtureAsync(
      async ({ folder, commonTempFolder, createManager }) => {
        const nodeModules: string = path.join(commonTempFolder, 'node_modules');
        const target: string = path.join(folder, 'outside-edits');
        const edit: string = path.join(target, 'a@1.0.0/index.js');
        const obsolete: string = path.join(nodeModules, '.modules.yaml');
        writeFiles([edit, obsolete]);
        fs.symlinkSync(target, path.join(nodeModules, '.pnpm_patches'), 'junction');

        createManager().checkNoInterruptedCommands();
        createManager().purgeNormal();

        expect(fs.readFileSync(path.join(nodeModules, '.pnpm_patches/a@1.0.0/index.js'), 'utf8')).toBe(
          'contents'
        );
        expect(fs.readFileSync(edit, 'utf8')).toBe('contents');
        expect(fs.existsSync(obsolete)).toBe(false);
      },
      ['a']
    );
  });

  it.each([
    { where: 'inside node_modules', targetPath: 'common/temp/node_modules/saved-edits', purges: true },
    { where: 'deep inside node_modules', targetPath: 'common/temp/node_modules/saved/edits', purges: true },
    {
      where: 'behind a link inside node_modules',
      targetPath: 'common/temp/node_modules/saved-edits',
      alias: 'common/temp/node_modules/alias',
      purges: true
    },
    { where: 'beside node_modules', targetPath: 'common/temp/saved-edits', purges: true },
    { where: 'in another temp folder', targetPath: 'common/temp/other/saved-edits', purges: true },
    // Only "rush purge" deletes the projects' node_modules folders.
    { where: 'in a project node_modules', targetPath: 'projects/a/node_modules/saved-edits', purges: false },
    {
      where: 'behind a link that purge also deletes',
      targetPath: 'outside-edits',
      alias: 'common/temp/alias',
      purges: true,
      message: 'would delete the link'
    }
  ])(
    'refuses to delete what a link to edits $where points to',
    async ({ targetPath, alias, purges, message = 'would delete the unfinished "pnpm patch" edits' }) => {
      await withPurgeFixtureAsync(
        async ({ folder, commonTempFolder, createManager }) => {
          const nodeModules: string = path.join(commonTempFolder, 'node_modules');
          const target: string = path.join(folder, targetPath);
          const obsolete: string = path.join(commonTempFolder, 'obsolete.txt');
          writeFiles([path.join(target, 'a@1.0.0/index.js'), obsolete]);
          let linkTarget: string = target;
          if (alias) {
            linkTarget = path.join(folder, alias);
            fs.symlinkSync(target, linkTarget, 'junction');
          }
          fs.mkdirSync(nodeModules, { recursive: true });
          fs.symlinkSync(linkTarget, path.join(nodeModules, '.pnpm_patches'), 'junction');

          expect(() => createManager().checkNoInterruptedCommands()).toThrow(message);
          if (purges) {
            expect(() => createManager().purgeNormal()).toThrow(message);
          }
          expect(fs.existsSync(obsolete)).toBe(true);
          expect(fs.readFileSync(path.join(target, 'a@1.0.0/index.js'), 'utf8')).toBe('contents');
        },
        ['a']
      );
    }
  );

  // A backslash is part of a name on Linux and macOS, so a link whose name has one is a single step to the edits.
  (process.platform === 'win32' ? it.skip : it)(
    'refuses to delete a link with a backslash in its name that leads to edits',
    async () => {
      await withPurgeFixtureAsync(
        async ({ folder, commonTempFolder, createManager }) => {
          const nodeModules: string = path.join(commonTempFolder, 'node_modules');
          const target: string = path.join(folder, 'outside-edits');
          const alias: string = path.join(nodeModules, 'odd\\alias');
          writeFiles([path.join(target, 'a@1.0.0/index.js')]);
          fs.mkdirSync(nodeModules, { recursive: true });
          fs.symlinkSync(target, alias);
          fs.symlinkSync(alias, path.join(nodeModules, '.pnpm_patches'));

          expect(() => createManager().checkNoInterruptedCommands()).toThrow('would delete the link');
          expect(() => createManager().purgeNormal()).toThrow('would delete the link');
          expect(fs.lstatSync(alias).isSymbolicLink()).toBe(true);
          expect(fs.readFileSync(path.join(nodeModules, '.pnpm_patches/a@1.0.0/index.js'), 'utf8')).toBe(
            'contents'
          );
        },
        ['a']
      );
    }
  );

  it.each([
    { where: 'the global Rush folder', pnpmConfig: undefined, store: false },
    { where: 'the global PNPM store', pnpmConfig: { pnpmStore: 'global' }, store: true }
  ])('refuses to delete edits in $where only during an unsafe purge', async ({ pnpmConfig, store }) => {
    const originalStore: string | undefined = process.env.RUSH_PNPM_STORE_PATH;
    // The store path must be known before the repository is loaded.
    const storeFolder: string = path.join(__dirname, 'rush-purge-store');
    if (store) process.env.RUSH_PNPM_STORE_PATH = storeFolder;
    try {
      await withPurgeFixtureAsync(
        async ({ folder, commonTempFolder, createManager }) => {
          const nodeModules: string = path.join(commonTempFolder, 'node_modules');
          const edits: string = path.join(store ? storeFolder : path.join(folder, 'global'), 'saved-edits');
          writeFiles([path.join(edits, 'a@1.0.0/index.js')]);
          fs.mkdirSync(nodeModules, { recursive: true });
          fs.symlinkSync(edits, path.join(nodeModules, '.pnpm_patches'), 'junction');

          createManager().checkNoInterruptedCommands();
          expect(() => createManager().checkNoInterruptedCommands(/* unsafe */ true)).toThrow(
            'would delete the unfinished "pnpm patch" edits'
          );
          expect(fs.readFileSync(path.join(edits, 'a@1.0.0/index.js'), 'utf8')).toBe('contents');
        },
        [],
        pnpmConfig
      );
    } finally {
      fs.rmSync(storeFolder, { recursive: true, force: true });
      if (originalStore === undefined) delete process.env.RUSH_PNPM_STORE_PATH;
      else process.env.RUSH_PNPM_STORE_PATH = originalStore;
    }
  });

  it('rejects edits that are a link to their node_modules folder before purging anything', async () => {
    await withPurgeFixtureAsync(async ({ commonTempFolder, createManager }) => {
      const nodeModules: string = path.join(commonTempFolder, 'node_modules');
      const obsolete: string = path.join(commonTempFolder, 'obsolete.txt');
      const installed: string = path.join(nodeModules, 'installed.txt');
      writeFiles([obsolete, installed]);
      fs.symlinkSync(nodeModules, path.join(nodeModules, '.pnpm_patches'), 'junction');

      expect(() => createManager().checkNoInterruptedCommands()).toThrow('unfinished "pnpm patch" edits');
      expect(() => createManager().purgeNormal()).toThrow('unfinished "pnpm patch" edits');
      expect(fs.existsSync(obsolete)).toBe(true);
      expect(fs.existsSync(installed)).toBe(true);
    });
  });

  it.each([
    ['linked', 'rush-pnpm-rollback.json', 'was interrupted before saving its changes'],
    ['linked', '.pnpm-patch-refresh.flag', 'has not been applied to: .pnpm-patch-refresh.flag'],
    ['linked', 'node_modules/.pnpm_patches/a@1.0.0/index.js', 'unfinished "pnpm patch" edits'],
    ['node_modules', '.pnpm_patches/a@1.0.0/index.js', 'unfinished "pnpm patch" edits']
  ])('refuses to remove the link %s to %s', async (link, file, message) => {
    await withPurgeFixtureAsync(async ({ folder, commonTempFolder, createManager }) => {
      const target: string = path.join(folder, 'outside');
      writeFiles([path.join(target, file)]);
      fs.symlinkSync(target, path.join(commonTempFolder, link), 'junction');

      expect(() => createManager().purgeNormal()).toThrow(message);
      expect(fs.readFileSync(path.join(commonTempFolder, link, file), 'utf8')).toBe('contents');
    });
  });

  it.each(['linked', 'node_modules'])('removes the link %s, but not what it points to', async (link) => {
    await withPurgeFixtureAsync(async ({ folder, commonTempFolder, createManager }) => {
      const target: string = path.join(folder, 'outside');
      const files: string[] = ['obsolete.txt', '.pnpm/a@1.0.0/node_modules/a/index.js'].map((file) =>
        path.join(target, file)
      );
      writeFiles(files);
      fs.symlinkSync(target, path.join(commonTempFolder, link), 'junction');

      createManager().purgeNormal();

      expect(fs.existsSync(path.join(commonTempFolder, link))).toBe(false);
      for (const file of files) expect(fs.readFileSync(file, 'utf8')).toBe('contents');
    });
  });
});
