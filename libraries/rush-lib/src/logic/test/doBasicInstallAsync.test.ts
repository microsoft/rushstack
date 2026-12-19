// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import { FileSystem, LockFile } from '@rushstack/node-core-library';
import { StringBufferTerminalProvider, Terminal } from '@rushstack/terminal';

import { RushConfiguration } from '../../api/RushConfiguration';
import type { RushGlobalFolder } from '../../api/RushGlobalFolder';
import type { Subspace } from '../../api/Subspace';
import type { BaseInstallManager } from '../base/BaseInstallManager';
import { doBasicInstallAsync } from '../installManager/doBasicInstallAsync';
import { InstallManagerFactory } from '../InstallManagerFactory';
import { PurgeManager } from '../PurgeManager';
import { SetupChecks } from '../SetupChecks';
import { VersionMismatchFinder } from '../versionMismatch/VersionMismatchFinder';
import { RUSH_PNPM_LOCK_NAME, setRushPnpmLockOwner } from '../pnpm/RushPnpmSyncState';

describe(doBasicInstallAsync.name, () => {
  const folder: string = `${__dirname}/temp/doBasicInstallAsync`;

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('serializes automatic installs of commands that run alongside others with rush-pnpm', async () => {
    await FileSystem.ensureEmptyFolderAsync(folder);
    jest.spyOn(VersionMismatchFinder, 'ensureConsistentVersions').mockImplementation(() => undefined);
    jest.spyOn(SetupChecks, 'validate').mockImplementation(() => undefined);
    jest.spyOn(PurgeManager.prototype, 'startDeleteAllAsync').mockResolvedValue(undefined);
    const doInstallAsync: jest.Mock = jest.fn(async () => {
      expect(LockFile.tryAcquire(folder, RUSH_PNPM_LOCK_NAME)).toBeUndefined();
    });
    const getInstallManagerAsync: jest.SpyInstance = jest
      .spyOn(InstallManagerFactory, 'getInstallManagerAsync')
      .mockResolvedValue({ doInstallAsync } as unknown as BaseInstallManager);
    const subspace: Subspace = { subspaceName: 'default' } as Subspace;
    const loaded: RushConfiguration = {
      commonTempFolder: folder,
      rushJsonFile: `${folder}/rush.json`,
      projects: []
    } as unknown as RushConfiguration;
    // rush-pnpm may save settings while this command waits, so the install reloads the configuration.
    const reloadedSubspace: Subspace = { subspaceName: 'default' } as Subspace;
    const reloaded: RushConfiguration = {
      ...loaded,
      getSubspace: (name: string) => (name === 'default' ? reloadedSubspace : undefined)
    } as unknown as RushConfiguration;
    const load: jest.SpyInstance = jest
      .spyOn(RushConfiguration, 'loadFromConfigurationFile')
      .mockReturnValue(reloaded);
    const provider: StringBufferTerminalProvider = new StringBufferTerminalProvider();
    const install = (isUnlocked: boolean): Promise<void> =>
      doBasicInstallAsync({
        rushConfiguration: loaded,
        rushGlobalFolder: { path: folder } as RushGlobalFolder,
        isDebug: false,
        isUnlocked,
        terminal: new Terminal(provider),
        variant: undefined,
        subspace
      });

    const held: LockFile = LockFile.tryAcquire(folder, RUSH_PNPM_LOCK_NAME)!;
    const pending: Promise<void> = install(true);
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(doInstallAsync).not.toHaveBeenCalled();
    expect(provider.getOutput()).toContain('Waiting for another Rush command to finish installing');
    held.release();
    await pending;
    expect(doInstallAsync).toHaveBeenCalledTimes(1);
    expect(load).toHaveBeenCalledWith(`${folder}/rush.json`);
    expect(getInstallManagerAsync.mock.calls[0][0]).toBe(reloaded);
    expect(getInstallManagerAsync.mock.calls[0][3].subspace).toBe(reloadedSubspace);
    LockFile.tryAcquire(folder, RUSH_PNPM_LOCK_NAME)!.release();

    // Commands holding the repository lock already exclude rush-pnpm.
    doInstallAsync.mockImplementationOnce(async () => {
      LockFile.tryAcquire(folder, RUSH_PNPM_LOCK_NAME)!.release();
    });
    await install(false);
    expect(doInstallAsync).toHaveBeenCalledTimes(2);
    expect(getInstallManagerAsync.mock.calls[1][0]).toBe(loaded);
  });

  it('refuses instead of waiting for the rush-pnpm command that started it', async () => {
    await FileSystem.ensureEmptyFolderAsync(folder);
    const getInstallManagerAsync: jest.SpyInstance = jest.spyOn(
      InstallManagerFactory,
      'getInstallManagerAsync'
    );
    const originalEnvironment: NodeJS.ProcessEnv = process.env;
    process.env = { ...originalEnvironment };
    setRushPnpmLockOwner(process.env, folder);
    const held: LockFile = LockFile.tryAcquire(folder, RUSH_PNPM_LOCK_NAME)!;
    try {
      await expect(
        doBasicInstallAsync({
          rushConfiguration: { commonTempFolder: folder, projects: [] } as unknown as RushConfiguration,
          rushGlobalFolder: { path: folder } as RushGlobalFolder,
          isDebug: false,
          isUnlocked: true,
          terminal: new Terminal(new StringBufferTerminalProvider()),
          variant: undefined,
          subspace: { subspaceName: 'default' } as Subspace
        })
      ).rejects.toThrow('while the "rush-pnpm" command that started it is running');
      expect(getInstallManagerAsync).not.toHaveBeenCalled();
    } finally {
      held.release();
      process.env = originalEnvironment;
    }
  });
});
