// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import * as fs from 'node:fs';
import * as path from 'node:path';

import { LockFile } from '@rushstack/node-core-library';

import { EnvironmentConfiguration } from '../../api/EnvironmentConfiguration';
import { Rush } from '../../api/Rush';
import { RushConfiguration } from '../../api/RushConfiguration';
import type { RushGlobalFolder } from '../../api/RushGlobalFolder';
import { PurgeManager } from '../PurgeManager';
import { RushConstants } from '../RushConstants';
import { RUSH_PNPM_LOCK_NAME } from '../pnpm/RushPnpmSyncState';

describe(PurgeManager.name, () => {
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
      lock = LockFile.tryAcquire(commonTempFolder, 'rush');
      expect(lock).toBeDefined();
      if (!lock) throw new Error('The purge fixture could not acquire its native lock.');
      installLock = LockFile.tryAcquire(commonTempFolder, RUSH_PNPM_LOCK_NAME);
      if (!installLock) throw new Error('The purge fixture could not acquire its install lock.');
      const manager: PurgeManager = new PurgeManager(configuration, globalFolder);

      manager.purgeNormal();
      await manager.startDeleteAllAsync();

      expect(fs.existsSync(obsoleteFile)).toBe(false);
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
});
