// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import { FileSystem, JsonFile, LockFile } from '@rushstack/node-core-library';
import { StringBufferTerminalProvider, Terminal } from '@rushstack/terminal';

import { CommonVersionsConfiguration } from '../../api/CommonVersionsConfiguration';
import { RushConfiguration } from '../../api/RushConfiguration';
import type { RushGlobalFolder } from '../../api/RushGlobalFolder';
import type { Subspace } from '../../api/Subspace';
import type { BaseInstallManager } from '../base/BaseInstallManager';
import { doBasicInstallAsync } from '../installManager/doBasicInstallAsync';
import { InstallManagerFactory } from '../InstallManagerFactory';
import { NpmOptionsConfiguration } from '../npm/NpmOptionsConfiguration';
import { PurgeManager } from '../PurgeManager';
import { SetupChecks } from '../SetupChecks';
import { VersionMismatchFinder } from '../versionMismatch/VersionMismatchFinder';
import { YarnOptionsConfiguration } from '../yarn/YarnOptionsConfiguration';
import { type IPnpmOptionsJson, PnpmOptionsConfiguration } from '../pnpm/PnpmOptionsConfiguration';
import {
  isRushPnpmLockHeldByParent,
  RUSH_PNPM_LOCK_NAME,
  RUSH_PNPM_LOCK_OWNER_FILENAME
} from '../pnpm/RushPnpmSyncState';

describe(doBasicInstallAsync.name, () => {
  const folder: string = `${__dirname}/temp/doBasicInstallAsync`;

  function createConfiguration(
    catalogVersion: string,
    pnpmVersion: string = '11.29.0',
    settings: IPnpmOptionsJson = {}
  ): RushConfiguration {
    let commonVersions: CommonVersionsConfiguration | undefined;
    const subspace: Subspace = {
      subspaceName: 'default',
      getPnpmOptions: () => undefined,
      getProjects: () => [],
      // Like a subspace, keep the file of the first variant that is requested.
      getCommonVersions: (variant?: string) =>
        (commonVersions ??= CommonVersionsConfiguration.loadFromFile(
          `${folder}/${variant ? `${variant}/` : ''}common-versions.json`
        ))
    } as unknown as Subspace;
    return {
      commonTempFolder: folder,
      rushJsonFile: `${folder}/rush.json`,
      isPnpm: true,
      packageManager: 'pnpm',
      packageManagerToolVersion: pnpmVersion,
      pnpmOptions: PnpmOptionsConfiguration.loadFromJsonObject(
        { globalCatalogs: { default: { one: catalogVersion } }, ...settings },
        folder
      ),
      subspaces: [subspace],
      variants: new Set<string>(),
      projects: [
        {
          packageName: 'consumer',
          projectRelativeFolder: 'consumer',
          subspace,
          decoupledLocalDependencies: new Set(),
          tags: new Set<string>(),
          versionPolicyName: undefined,
          packageJson: { name: 'consumer', version: '1.0.0', dependencies: { one: 'catalog:' } }
        }
      ]
    } as unknown as RushConfiguration;
  }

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
    const loaded: RushConfiguration = createConfiguration('workspace:one@*');
    const subspace: Subspace = loaded.subspaces[0];
    // rush-pnpm may save settings while this command waits, so the install checks the saved configuration.
    const load: jest.SpyInstance = jest
      .spyOn(RushConfiguration, 'loadFromConfigurationFile')
      .mockReturnValue(createConfiguration('workspace:one@*'));
    const provider: StringBufferTerminalProvider = new StringBufferTerminalProvider();
    const install = (isUnlocked: boolean): Promise<void> =>
      doBasicInstallAsync({
        rushConfiguration: loaded,
        rushGlobalFolder: { path: folder } as RushGlobalFolder,
        isDebug: false,
        isUnlocked,
        terminal: new Terminal(provider),
        variant: undefined,
        subspaces: new Set([subspace])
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
    expect(getInstallManagerAsync.mock.calls[0][0]).toBe(loaded);
    expect(getInstallManagerAsync.mock.calls[0][3].subspace).toBe(subspace);
    LockFile.tryAcquire(folder, RUSH_PNPM_LOCK_NAME)!.release();

    // A catalog can change the projects that a command selects, which it did before waiting.
    load.mockReturnValue(createConfiguration('workspace:two@*'));
    await expect(install(true)).rejects.toThrow('The Rush configuration changed after this command started');
    expect(doInstallAsync).toHaveBeenCalledTimes(1);
    LockFile.tryAcquire(folder, RUSH_PNPM_LOCK_NAME)!.release();

    // The command also loaded the package manager version before waiting.
    load.mockReturnValue(createConfiguration('workspace:one@*', '12.29.0'));
    await expect(install(true)).rejects.toThrow('The Rush configuration changed after this command started');
    expect(doInstallAsync).toHaveBeenCalledTimes(1);
    LockFile.tryAcquire(folder, RUSH_PNPM_LOCK_NAME)!.release();

    // A waiting install must not regenerate PNPM's inputs with the old build policy.
    load.mockReturnValue(
      createConfiguration('workspace:one@*', '11.29.0', { globalAllowBuilds: { a: false } })
    );
    await expect(install(true)).rejects.toThrow('The Rush configuration changed after this command started');
    expect(doInstallAsync).toHaveBeenCalledTimes(1);
    LockFile.tryAcquire(folder, RUSH_PNPM_LOCK_NAME)!.release();

    // Subspaces move the folders of the default subspace, whose settings may be the same.
    load.mockReturnValue({
      ...createConfiguration('workspace:one@*'),
      subspacesFeatureEnabled: true
    } as unknown as RushConfiguration);
    await expect(install(true)).rejects.toThrow('The Rush configuration changed after this command started');
    expect(doInstallAsync).toHaveBeenCalledTimes(1);

    // Holding the repository lock does not by itself exclude a simultaneous automatic install.
    const automatic = LockFile.tryAcquire(folder, RUSH_PNPM_LOCK_NAME)!;
    try {
      await expect(install(false)).rejects.toThrow('installing dependencies');
      expect(doInstallAsync).toHaveBeenCalledTimes(1);
    } finally {
      automatic.release();
    }
    await install(false);
    expect(doInstallAsync).toHaveBeenCalledTimes(2);
    expect(getInstallManagerAsync.mock.calls[1][0]).toBe(loaded);
  });

  it('refuses an installed variant that another command replaced while it waited', async () => {
    await FileSystem.ensureEmptyFolderAsync(folder);
    jest.spyOn(VersionMismatchFinder, 'ensureConsistentVersions').mockImplementation(() => undefined);
    jest.spyOn(SetupChecks, 'validate').mockImplementation(() => undefined);
    jest.spyOn(PurgeManager.prototype, 'startDeleteAllAsync').mockResolvedValue(undefined);
    const doInstallAsync: jest.Mock = jest.fn();
    jest
      .spyOn(InstallManagerFactory, 'getInstallManagerAsync')
      .mockResolvedValue({ doInstallAsync } as unknown as BaseInstallManager);
    const loaded: RushConfiguration = createConfiguration('1.0.0');
    // For example, "rush install --variant canary" finished while this command waited for the lock.
    jest.spyOn(RushConfiguration, 'loadFromConfigurationFile').mockReturnValue({
      ...createConfiguration('1.0.0'),
      getCurrentlyInstalledVariantAsync: async () => 'canary'
    } as unknown as RushConfiguration);
    const install = (usesInstalledVariant: boolean, variant: string | undefined): Promise<void> =>
      doBasicInstallAsync({
        rushConfiguration: loaded,
        rushGlobalFolder: { path: folder } as RushGlobalFolder,
        isDebug: false,
        isUnlocked: true,
        terminal: new Terminal(new StringBufferTerminalProvider()),
        variant,
        usesInstalledVariant,
        subspaces: new Set([loaded.subspaces[0]])
      });
    await expect(install(true, undefined)).rejects.toThrow('installed a different variant');
    expect(doInstallAsync).not.toHaveBeenCalled();
    // A variant that the command requested, or the same installed one, is installed.
    await install(false, undefined);
    await install(true, 'canary');
    expect(doInstallAsync).toHaveBeenCalledTimes(2);
  });

  it('refuses an installed variant that an automatic install replaced before a locked command took the lock', async () => {
    await FileSystem.ensureEmptyFolderAsync(folder);
    jest.spyOn(VersionMismatchFinder, 'ensureConsistentVersions').mockImplementation(() => undefined);
    jest.spyOn(SetupChecks, 'validate').mockImplementation(() => undefined);
    jest.spyOn(PurgeManager.prototype, 'startDeleteAllAsync').mockResolvedValue(undefined);
    const doInstallAsync: jest.Mock = jest.fn();
    jest
      .spyOn(InstallManagerFactory, 'getInstallManagerAsync')
      .mockResolvedValue({ doInstallAsync } as unknown as BaseInstallManager);
    // The command read the variant that was installed when it started, which its loaded configuration keeps.
    const loaded: RushConfiguration = {
      ...createConfiguration('1.0.0'),
      getCurrentlyInstalledVariantAsync: async () => undefined
    } as unknown as RushConfiguration;
    // A simultaneous command that holds no repository lock, such as "rush build --install --variant canary",
    // installed a different variant after that, and has finished.
    jest.spyOn(RushConfiguration, 'loadFromConfigurationFile').mockReturnValue({
      ...createConfiguration('1.0.0'),
      getCurrentlyInstalledVariantAsync: async () => 'canary'
    } as unknown as RushConfiguration);
    const install = (usesInstalledVariant: boolean, variant: string | undefined): Promise<void> =>
      doBasicInstallAsync({
        rushConfiguration: loaded,
        rushGlobalFolder: { path: folder } as RushGlobalFolder,
        isDebug: false,
        isUnlocked: false,
        terminal: new Terminal(new StringBufferTerminalProvider()),
        variant,
        usesInstalledVariant,
        subspaces: new Set([loaded.subspaces[0]])
      });

    await expect(install(true, undefined)).rejects.toThrow('installed a different variant');
    expect(doInstallAsync).not.toHaveBeenCalled();
    // The lock is not left behind.
    LockFile.tryAcquire(folder, RUSH_PNPM_LOCK_NAME)!.release();
    // A variant that the command requested, or the same installed one, is installed.
    await install(false, undefined);
    await install(true, 'canary');
    expect(doInstallAsync).toHaveBeenCalledTimes(2);
  });

  it('refuses package manager options and version policies that changed while it waited', async () => {
    await FileSystem.ensureEmptyFolderAsync(folder);
    jest.spyOn(VersionMismatchFinder, 'ensureConsistentVersions').mockImplementation(() => undefined);
    jest.spyOn(SetupChecks, 'validate').mockImplementation(() => undefined);
    jest.spyOn(PurgeManager.prototype, 'startDeleteAllAsync').mockResolvedValue(undefined);
    const doInstallAsync: jest.Mock = jest.fn();
    jest
      .spyOn(InstallManagerFactory, 'getInstallManagerAsync')
      .mockResolvedValue({ doInstallAsync } as unknown as BaseInstallManager);
    const load: jest.SpyInstance = jest.spyOn(RushConfiguration, 'loadFromConfigurationFile');
    const install = (loaded: RushConfiguration, saved: object, variant?: string): Promise<void> => {
      load.mockReturnValue({ ...loaded, ...saved });
      return doBasicInstallAsync({
        rushConfiguration: loaded,
        rushGlobalFolder: { path: folder } as RushGlobalFolder,
        isDebug: false,
        isUnlocked: true,
        terminal: new Terminal(new StringBufferTerminalProvider()),
        variant,
        subspaces: new Set([loaded.subspaces[0]])
      });
    };
    const changed: string = 'The Rush configuration changed after this command started';

    const yarn: RushConfiguration = {
      ...createConfiguration('1.0.0'),
      isPnpm: false,
      packageManager: 'yarn',
      packageManagerOptions: new YarnOptionsConfiguration({})
    } as unknown as RushConfiguration;
    await expect(
      install(yarn, { packageManagerOptions: new YarnOptionsConfiguration({ ignoreEngines: true }) })
    ).rejects.toThrow(changed);
    const npm: RushConfiguration = {
      ...createConfiguration('1.0.0'),
      isPnpm: false,
      packageManager: 'npm',
      packageManagerOptions: new NpmOptionsConfiguration({})
    } as unknown as RushConfiguration;
    const environmentVariables: NpmOptionsConfiguration['environmentVariables'] = { A: { value: 'b' } };
    await expect(
      install(npm, { packageManagerOptions: new NpmOptionsConfiguration({ environmentVariables }) })
    ).rejects.toThrow(changed);
    // Without subspaces, rush.json usually enables the consistency checks.
    await expect(
      install(createConfiguration('1.0.0'), { _ensureConsistentVersionsJsonValue: true })
    ).rejects.toThrow(changed);
    // The install applies the exemption of each project from those checks, which rush.json can also change.
    const withExemption = (skipRushCheck: boolean): RushConfiguration =>
      Object.assign(createConfiguration('1.0.0'), {
        projects: createConfiguration('1.0.0').projects.map((project) => ({ ...project, skipRushCheck }))
      });
    await expect(install(withExemption(true), { projects: withExemption(false).projects })).rejects.toThrow(
      changed
    );
    await expect(install(withExemption(false), { projects: withExemption(true).projects })).rejects.toThrow(
      changed
    );
    // A command selects projects by their tags and version policies, and can request a variant that rush.json
    // removes or adds while it waits.
    const withProject = (settings: object): RushConfiguration =>
      Object.assign(createConfiguration('1.0.0'), {
        projects: createConfiguration('1.0.0').projects.map((project) => ({ ...project, ...settings }))
      });
    const tagged = (...tags: string[]): RushConfiguration => withProject({ tags: new Set(tags) });
    await expect(install(tagged('a'), { projects: tagged('a', 'b').projects })).rejects.toThrow(changed);
    await expect(install(tagged('a'), { projects: tagged().projects })).rejects.toThrow(changed);
    const policy = (versionPolicyName?: string): RushConfiguration => withProject({ versionPolicyName });
    await expect(install(policy('x'), { projects: policy('y').projects })).rejects.toThrow(changed);
    await expect(install(policy(), { projects: policy('y').projects })).rejects.toThrow(changed);
    const variants = (...names: string[]): object => ({ variants: new Set(names) });
    await expect(
      install({ ...createConfiguration('1.0.0'), ...variants('canary') } as RushConfiguration, variants())
    ).rejects.toThrow(changed);
    await expect(
      install(
        { ...createConfiguration('1.0.0'), ...variants('canary') } as RushConfiguration,
        variants(),
        'canary'
      )
    ).rejects.toThrow(changed);
    await expect(install(createConfiguration('1.0.0'), variants('canary'))).rejects.toThrow(changed);
    expect(doInstallAsync).not.toHaveBeenCalled();

    const filePath: string = `${folder}/common-versions.json`;
    await JsonFile.saveAsync({ preferredVersions: { one: '1.0.0' } }, filePath);
    const loaded: RushConfiguration = createConfiguration('1.0.0');
    // The command read the file when it checked the versions of the projects that it selected.
    loaded.subspaces[0].getCommonVersions();
    await JsonFile.saveAsync({ preferredVersions: { one: '2.0.0' } }, filePath);
    await expect(install(loaded, {})).rejects.toThrow(changed);
    await JsonFile.saveAsync(
      { preferredVersions: { one: '1.0.0' }, ensureConsistentVersions: true },
      filePath
    );
    await expect(install(loaded, {})).rejects.toThrow(changed);
    expect(doInstallAsync).not.toHaveBeenCalled();
    await JsonFile.saveAsync({ preferredVersions: { one: '1.0.0' } }, filePath);
    await install(loaded, {});
    expect(doInstallAsync).toHaveBeenCalledTimes(1);

    // A subspace keeps the file that it loaded first, possibly for another variant, which the install then uses.
    await JsonFile.saveAsync(
      { preferredVersions: { one: '3.0.0' } },
      `${folder}/canary/common-versions.json`,
      {
        ensureFolderExists: true
      }
    );
    const other: RushConfiguration = createConfiguration('1.0.0');
    other.subspaces[0].getCommonVersions();
    await install(other, {}, 'canary');
    expect(doInstallAsync).toHaveBeenCalledTimes(2);
  });

  it.each([true, false])('marks the lock for children (unlocked: %s)', async (isUnlocked) => {
    await FileSystem.ensureEmptyFolderAsync(folder);
    jest.spyOn(VersionMismatchFinder, 'ensureConsistentVersions').mockImplementation(() => undefined);
    jest.spyOn(SetupChecks, 'validate').mockImplementation(() => undefined);
    jest.spyOn(PurgeManager.prototype, 'startDeleteAllAsync').mockResolvedValue(undefined);
    const configuration: RushConfiguration = createConfiguration('1.0.0');
    jest.spyOn(RushConfiguration, 'loadFromConfigurationFile').mockReturnValue(createConfiguration('1.0.0'));
    const original: string | undefined = process.env._RUSH_PNPM_LOCK_OWNER;
    const doInstallAsync: jest.Mock = jest.fn(async () => {
      // For example, a lifecycle script can run another Rush command that installs dependencies.
      const owners: [number, ...string[]][] = JSON.parse(process.env._RUSH_PNPM_LOCK_OWNER!);
      const child: NodeJS.ProcessEnv = {
        _RUSH_PNPM_LOCK_OWNER: JSON.stringify(
          owners.map(([pid, ...owner]) => [pid === process.pid ? process.ppid : pid, ...owner])
        )
      };
      expect(isRushPnpmLockHeldByParent(folder, child)).toBe(true);
    });
    jest
      .spyOn(InstallManagerFactory, 'getInstallManagerAsync')
      .mockResolvedValue({ doInstallAsync } as unknown as BaseInstallManager);
    await doBasicInstallAsync({
      rushConfiguration: configuration,
      rushGlobalFolder: { path: folder } as RushGlobalFolder,
      isDebug: false,
      isUnlocked,
      terminal: new Terminal(new StringBufferTerminalProvider()),
      variant: undefined,
      subspaces: new Set([configuration.subspaces[0]])
    });
    expect(doInstallAsync).toHaveBeenCalledTimes(1);
    expect(process.env._RUSH_PNPM_LOCK_OWNER).toBe(original);
  });

  it('refuses instead of waiting for the Rush command that started it', async () => {
    await FileSystem.ensureEmptyFolderAsync(folder);
    const getInstallManagerAsync: jest.SpyInstance = jest.spyOn(
      InstallManagerFactory,
      'getInstallManagerAsync'
    );
    const originalEnvironment: NodeJS.ProcessEnv = process.env;
    process.env = {
      ...originalEnvironment,
      _RUSH_PNPM_LOCK_OWNER: JSON.stringify([[process.ppid, folder, 'parent']])
    };
    const held: LockFile = LockFile.tryAcquire(folder, RUSH_PNPM_LOCK_NAME)!;
    await FileSystem.writeFileAsync(`${folder}/${RUSH_PNPM_LOCK_OWNER_FILENAME}`, 'parent');
    try {
      await expect(
        doBasicInstallAsync({
          rushConfiguration: { commonTempFolder: folder, projects: [] } as unknown as RushConfiguration,
          rushGlobalFolder: { path: folder } as RushGlobalFolder,
          isDebug: false,
          isUnlocked: true,
          terminal: new Terminal(new StringBufferTerminalProvider()),
          variant: undefined,
          subspaces: new Set([{ subspaceName: 'default' } as Subspace])
        })
      ).rejects.toThrow('while the Rush command that started it is running');
      expect(getInstallManagerAsync).not.toHaveBeenCalled();
    } finally {
      held.release();
      process.env = originalEnvironment;
    }
  });
});
