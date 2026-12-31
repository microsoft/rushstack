// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import * as path from 'node:path';

import { AlreadyReportedError, FileSystem, JsonFile, Path } from '@rushstack/node-core-library';
import { StringBufferTerminalProvider, Terminal } from '@rushstack/terminal';

import { EnvironmentConfiguration, EnvironmentVariableNames } from '../../api/EnvironmentConfiguration';
import { DependencyType } from '../../api/PackageJsonEditor';
import { RushConfiguration } from '../../api/RushConfiguration';
import { RushGlobalFolder } from '../../api/RushGlobalFolder';
import type { Subspace } from '../../api/Subspace';
import { InstallHelpers } from '../installManager/InstallHelpers';
import { RushInstallManager } from '../installManager/RushInstallManager';
import {
  WorkspaceInstallManager,
  validateGlobalVirtualStoreOptionsAndGetWarning
} from '../installManager/WorkspaceInstallManager';
import { PurgeManager } from '../PurgeManager';
import type { IInstallManagerOptions } from '../base/BaseInstallManagerTypes';
import type { IConfigurationEnvironment } from '../base/BasePackageManagerOptionsConfiguration';
import type { PnpmStoreLocation } from '../pnpm/PnpmOptionsConfiguration';
import { PnpmDirectLinks } from '../pnpm/PnpmDirectLinks';
import { PnpmfileConfiguration } from '../pnpm/PnpmfileConfiguration';
import { PnpmShrinkwrapFile } from '../pnpm/PnpmShrinkwrapFile';
import { Utilities } from '../../utilities/Utilities';

class TestWorkspaceInstallManager extends WorkspaceInstallManager {
  public prepareCommonTempForTestAsync(
    subspace: Subspace,
    shrinkwrapFile?: PnpmShrinkwrapFile,
    npmrcText?: string
  ): Promise<{ shrinkwrapIsUpToDate: boolean; shrinkwrapWarnings: string[] }> {
    return super.prepareCommonTempAsync(subspace, shrinkwrapFile, npmrcText);
  }
}

describe(WorkspaceInstallManager.name, () => {
  describe('enableGlobalVirtualStore validation', () => {
    it('throws if the configured PNPM version does not support global virtual store', () => {
      expect(() =>
        validateGlobalVirtualStoreOptionsAndGetWarning({
          pnpmVersion: '10.12.0',
          rushJsonFolder: '/repo',
          pnpmStore: 'global',
          pnpmStorePath: '',
          pnpmStorePathOverride: undefined,
          usePnpmSyncForInjectedDependencies: undefined
        })
      ).toThrow(
        `Your version of PNPM (10.12.0) doesn't support the ` +
          `${EnvironmentVariableNames.RUSH_PNPM_ENABLE_GLOBAL_VIRTUAL_STORE} environment variable`
      );
    });

    it('throws if global virtual store is enabled with a worktree-local PNPM store', () => {
      expect(() =>
        validateGlobalVirtualStoreOptionsAndGetWarning({
          pnpmVersion: '10.12.1',
          rushJsonFolder: '/repo',
          pnpmStore: 'local',
          pnpmStorePath: '/repo/common/temp/pnpm-store',
          pnpmStorePathOverride: undefined,
          usePnpmSyncForInjectedDependencies: undefined
        })
      ).toThrow(`Set "pnpmStore" to "global" or use ${EnvironmentVariableNames.RUSH_PNPM_STORE_PATH}.`);
    });

    it('throws if global virtual store is enabled with pnpm-sync for injected dependencies', () => {
      expect(() =>
        validateGlobalVirtualStoreOptionsAndGetWarning({
          pnpmVersion: '10.12.1',
          rushJsonFolder: '/repo',
          pnpmStore: 'global',
          pnpmStorePath: '',
          pnpmStorePathOverride: undefined,
          usePnpmSyncForInjectedDependencies: true
        })
      ).toThrow(
        `The ${EnvironmentVariableNames.RUSH_PNPM_ENABLE_GLOBAL_VIRTUAL_STORE} environment ` +
          `variable is not compatible with the ` +
          '"usePnpmSyncForInjectedDependencies" experiment'
      );
    });

    it('warns if the PNPM store path override points inside the Rush repo', () => {
      expect(
        validateGlobalVirtualStoreOptionsAndGetWarning({
          pnpmVersion: '10.12.1',
          rushJsonFolder: '/repo',
          pnpmStore: 'local',
          pnpmStorePath: '/repo/common/temp/pnpm-store',
          pnpmStorePathOverride: '/repo/common/temp/shared-pnpm-store',
          usePnpmSyncForInjectedDependencies: undefined
        })
      ).toContain(
        `The ${EnvironmentVariableNames.RUSH_PNPM_STORE_PATH} environment variable points inside ` +
          `the Rush repo`
      );
    });

    it('allows global virtual store with a PNPM store path override', () => {
      expect(
        validateGlobalVirtualStoreOptionsAndGetWarning({
          pnpmVersion: '10.12.1',
          rushJsonFolder: '/repo',
          pnpmStore: 'local',
          pnpmStorePath: '/repo/common/temp/pnpm-store',
          pnpmStorePathOverride: '/shared/pnpm-store',
          usePnpmSyncForInjectedDependencies: undefined
        })
      ).toBeUndefined();
    });
  });

  describe('prepareCommonTempAsync', () => {
    const fixtureRepoPath: string = `${__dirname}/repoWithSubspacesCatalogs`;
    const tempFolderPath: string = `${__dirname}/temp/${WorkspaceInstallManager.name}`;

    let configQuery: jest.SpyInstance;
    const configResult = (
      settings: object
    ): { stdout: string; stderr: string; exitCode: number; signal: null } => ({
      stdout: JSON.stringify(settings),
      stderr: '',
      exitCode: 0,
      signal: null
    });
    // PNPM 10 and 11 would otherwise install config dependencies while Rush reads the settings.
    const getConfigListArgs = (pnpmVersion: string, ...args: string[]): string[] => [
      'config',
      'list',
      '--json',
      ...args,
      ...(/^1[01]\./.test(pnpmVersion) ? ['--config.config-dependencies='] : [])
    ];

    beforeEach(async () => {
      jest.replaceProperty(process, 'env', { ...process.env });
      delete process.env.PNPM_CONFIG_EXCLUDE_LINKS_FROM_LOCKFILE;
      delete process.env.pnpm_config_exclude_links_from_lockfile;
      delete process.env.NPM_CONFIG_EXCLUDE_LINKS_FROM_LOCKFILE;
      delete process.env.npm_config_exclude_links_from_lockfile;
      delete process.env.npm_config_userconfig;
      delete process.env.NPM_CONFIG_USERCONFIG;
      delete process.env.PNPM_CONFIG_HOME;
      delete process.env.PNPM_CONFIG_GLOBAL_PNPMFILE;
      delete process.env.PNPM_CONFIG_PNPMFILE;
      delete process.env.npm_config_global_pnpmfile;
      delete process.env.npm_config_pnpmfile;
      for (const name of ['ignore_pnpmfile', 'auto_install_peers']) {
        for (const prefix of ['npm_config_', 'NPM_CONFIG_', 'pnpm_config_', 'PNPM_CONFIG_']) {
          delete process.env[prefix + name];
          delete process.env[prefix + name.toUpperCase()];
        }
      }
      delete process.env.npm_config_globalconfig;
      delete process.env.npm_config_prefix;
      delete process.env.npm_config_workspace_prefix;
      delete process.env.MISSING_SCOPE;
      delete process.env.MISSING_ROOT;
      delete process.env.NOT_SET;
      delete process.env.UNSET_GLOB;
      delete process.env.DESTDIR;
      process.env.PREFIX = tempFolderPath;
      process.env.HOME = tempFolderPath;
      process.env.USERPROFILE = tempFolderPath;
      process.env.XDG_CONFIG_HOME = `${tempFolderPath}/config`;
      delete process.env[EnvironmentVariableNames.RUSH_PNPM_STORE_PATH];
      delete process.env[EnvironmentVariableNames.RUSH_PNPM_ENABLE_GLOBAL_VIRTUAL_STORE];
      EnvironmentConfiguration.reset();
      EnvironmentConfiguration.validate({ doNotNormalizePaths: true });
      await FileSystem.ensureEmptyFolderAsync(tempFolderPath);
      configQuery = jest
        .spyOn(Utilities, 'executeCommandAndCaptureOutputAsync')
        .mockResolvedValue(configResult({}));
    });

    afterEach(async () => {
      jest.restoreAllMocks();
      EnvironmentConfiguration.reset();
      await FileSystem.deleteFolderAsync(tempFolderPath);
    });

    async function prepareFixtureRepoAsync(options: {
      pnpmStore?: PnpmStoreLocation;
      pnpmVersion?: string;
      injected?: boolean;
      excludeLinksFromLockfile?: boolean | string | number | null;
      workspaceSettings?: Record<string, unknown>;
      environmentVariables?: IConfigurationEnvironment;
      globalOverrides?: Record<string, string>;
    }): Promise<RushConfiguration> {
      const repoPath: string = `${tempFolderPath}/repo`;
      await FileSystem.copyFilesAsync({
        sourcePath: options.injected
          ? `${__dirname}/../pnpm/test/repoWithInjectedSubspaceCatalogs`
          : fixtureRepoPath,
        destinationPath: repoPath
      });

      const rushJsonPath: string = `${repoPath}/rush.json`;
      const rushJson: Record<string, unknown> = await JsonFile.loadAsync(rushJsonPath);
      rushJson.pnpmVersion = options.pnpmVersion ?? '10.12.1';
      rushJson.suppressRushIsPublicVersionCheck = true;
      if (options.injected) {
        rushJson.variants = [{ variantName: 'canary', description: 'Canary' }];
        await FileSystem.ensureFolderAsync(
          `${repoPath}/common/config/subspaces/consumer-subspace/variants/canary`
        );
      }
      await JsonFile.saveAsync(rushJson, rushJsonPath, { updateExistingFile: true });

      const commonPnpmConfigPath: string = `${repoPath}/common/config/rush/pnpm-config.json`;
      const commonPnpmConfigJson: Record<string, unknown> = await JsonFile.loadAsync(commonPnpmConfigPath);
      if (options.pnpmStore) {
        commonPnpmConfigJson.pnpmStore = options.pnpmStore;
      } else {
        delete commonPnpmConfigJson.pnpmStore;
      }
      if (options.environmentVariables) {
        commonPnpmConfigJson.environmentVariables = options.environmentVariables;
      }
      await JsonFile.saveAsync(commonPnpmConfigJson, commonPnpmConfigPath, { updateExistingFile: true });

      const { workspaceSettings, excludeLinksFromLockfile, globalOverrides } = options;
      if (workspaceSettings || excludeLinksFromLockfile !== undefined || globalOverrides) {
        const subspacePnpmConfigPath: string = `${repoPath}/common/config/subspaces/default/pnpm-config.json`;
        const subspacePnpmConfig: Record<string, unknown> = await JsonFile.loadAsync(subspacePnpmConfigPath);
        if (workspaceSettings || excludeLinksFromLockfile !== undefined) {
          subspacePnpmConfig.pnpmWorkspaceSettings = workspaceSettings ?? { excludeLinksFromLockfile };
        }
        if (globalOverrides) {
          subspacePnpmConfig.globalOverrides = globalOverrides;
        }
        await JsonFile.saveAsync(subspacePnpmConfig, subspacePnpmConfigPath, { updateExistingFile: true });
      }

      const rushConfiguration: RushConfiguration = RushConfiguration.loadFromConfigurationFile(rushJsonPath);
      await FileSystem.ensureFolderAsync(rushConfiguration.defaultSubspace.getSubspaceTempFolderPath());
      return rushConfiguration;
    }

    function getInstallOptions(rushConfiguration: RushConfiguration): IInstallManagerOptions {
      return {
        debug: false,
        allowShrinkwrapUpdates: true,
        checkOnly: false,
        bypassPolicy: false,
        noLink: false,
        fullUpgrade: false,
        recheckShrinkwrap: false,
        offline: false,
        networkConcurrency: undefined,
        collectLogFile: false,
        variant: undefined,
        maxInstallAttempts: 1,
        pnpmFilterArgumentValues: [],
        selectedProjects: new Set(rushConfiguration.projects),
        subspace: rushConfiguration.defaultSubspace,
        terminal: new Terminal(new StringBufferTerminalProvider())
      };
    }

    function createInstallManager(
      rushConfiguration: RushConfiguration,
      subspace: Subspace = rushConfiguration.defaultSubspace,
      variant?: string,
      overrides: Partial<IInstallManagerOptions> = {}
    ): TestWorkspaceInstallManager {
      const rushGlobalFolder: RushGlobalFolder = new RushGlobalFolder();

      return new TestWorkspaceInstallManager(
        rushConfiguration,
        rushGlobalFolder,
        new PurgeManager(rushConfiguration, rushGlobalFolder),
        { ...getInstallOptions(rushConfiguration), subspace, variant, ...overrides }
      );
    }

    it.each([
      ['dependencies', 'link:../b'],
      ['devDependencies', 'link:../vendor/b'],
      ['optionalDependencies', 'link:../vendor/b'],
      ['peerDependencies', 'link:../b']
    ])('rejects %s links before packing non-workspace projects', async (field, link) => {
      const projects = ['a', 'b'].map((packageName) => ({ packageName, projectFolder: packageName }));
      const rushJson = `${tempFolderPath}/rush.json`;
      await JsonFile.saveAsync({ rushVersion: '5.0.0', pnpmVersion: '10.27.0', projects }, rushJson);
      await JsonFile.saveAsync(
        { useWorkspaces: false },
        `${tempFolderPath}/common/config/rush/pnpm-config.json`,
        {
          ensureFolderExists: true
        }
      );
      for (const { packageName: name } of projects) {
        await JsonFile.saveAsync(
          { name, version: '1.0.0', ...(name === 'a' && { [field]: { alias: link } }) },
          `${tempFolderPath}/${name}/package.json`,
          { ensureFolderExists: true }
        );
      }
      const config = RushConfiguration.loadFromConfigurationFile(rushJson);
      const globalFolder = new RushGlobalFolder();
      const manager = new RushInstallManager(
        config,
        globalFolder,
        new PurgeManager(config, globalFolder),
        getInstallOptions(config)
      );
      await expect(manager.prepareCommonTempAsync(config.defaultSubspace, undefined)).rejects.toThrow(
        /link:.*PNPM workspaces/
      );
      expect(FileSystem.exists(`${config.commonTempFolder}/projects/a.tgz`)).toBe(false);
    });

    function getShrinkwrapText(reactSpecifier: string): string {
      const catalogs: string =
        reactSpecifier === 'catalog:'
          ? 'catalogs: { default: { react: { specifier: ^18.0.0, version: 18.3.1 } } }'
          : '';
      return `lockfileVersion: '9.0'
${catalogs}
importers:
  .: {}
  ../../../a:
    dependencies:
      react: { specifier: '${reactSpecifier}', version: 18.3.1 }
  ../../../b:
    dependencies:
      foo: { specifier: ~1.0.0, version: 1.0.0 }
  ../../../c:
    dependencies:
      b: { specifier: 'workspace:*', version: 'link:../b' }
`;
    }

    async function getShrinkwrapFileAsync(reactSpecifier: string): Promise<PnpmShrinkwrapFile> {
      return await PnpmShrinkwrapFile.loadFromStringAsync(getShrinkwrapText(reactSpecifier), {
        subspaceHasNoProjects: false
      });
    }

    it('detects an outdated catalog in the selected lockfile after another variant refreshed repo state', async () => {
      const rushConfiguration: RushConfiguration = await prepareFixtureRepoAsync({});
      const subspace: Subspace = rushConfiguration.defaultSubspace;
      const installManager: TestWorkspaceInstallManager = createInstallManager(rushConfiguration);
      const shrinkwrapFile: PnpmShrinkwrapFile = await getShrinkwrapFileAsync('catalog:');
      await subspace.getPnpmOptions()!.updateGlobalCatalogsAsync({ default: { react: '^19.0.0' } });
      await subspace.getRepoState().refreshStateAsync(rushConfiguration, subspace, 'canary');

      await expect(installManager.prepareCommonTempForTestAsync(subspace, shrinkwrapFile)).resolves.toEqual({
        shrinkwrapIsUpToDate: false,
        shrinkwrapWarnings: ['PNPM catalogs from pnpm-config.json have been modified.']
      });
    });

    // Only the consumer's catalog appears in the lockfile. The global shim rewrites workspace:* to file:.
    const injectedLockfile: string = `lockfileVersion: '9.0'
catalogs: { default: { lodash: { specifier: ^3.10.1, version: 3.10.1 } } }
importers:
  .: {}
  ../../../catalog-consumer:
    dependencies:
      catalog-provider: { specifier: 'workspace:*', version: 'file:../../../catalog-provider' }
      lodash: { specifier: 'catalog:', version: 3.10.1 }
    dependenciesMeta:
      catalog-provider: { injected: true }
`;

    const installedInjectedLockfile: string = injectedLockfile.replace(
      'workspace:*',
      'file:../catalog-provider'
    );

    async function getInjectedLockfileAsync(): Promise<PnpmShrinkwrapFile> {
      return await PnpmShrinkwrapFile.loadFromStringAsync(injectedLockfile, { subspaceHasNoProjects: false });
    }

    it('does not certify the default lockfile with a legacy hash, even after updating canary', async () => {
      const config: RushConfiguration = await prepareFixtureRepoAsync({ injected: true });
      const subspace: Subspace = config.getSubspace('consumer-subspace');
      await FileSystem.ensureFolderAsync(subspace.getSubspaceTempFolderPath());
      // Recreate the unscoped hash written by older Rush, using the same fixture without variants.
      const rushJson: Record<string, unknown> = await JsonFile.loadAsync(config.rushJsonFile);
      delete rushJson.variants;
      await JsonFile.saveAsync(rushJson, config.rushJsonFile);
      const legacy: RushConfiguration = RushConfiguration.loadFromConfigurationFile(config.rushJsonFile);
      const consumer: Subspace = legacy.getSubspace('consumer-subspace');
      await consumer.getRepoState().refreshStateAsync(legacy, consumer);
      const lockfile: PnpmShrinkwrapFile = await getInjectedLockfileAsync();
      const isCurrentAsync = async (repo: RushConfiguration, space: Subspace): Promise<boolean> =>
        (await createInstallManager(repo, space).prepareCommonTempForTestAsync(space, lockfile))
          .shrinkwrapIsUpToDate;
      expect(await isCurrentAsync(legacy, consumer)).toBe(true);
      expect(await isCurrentAsync(config, subspace)).toBe(false);
      await subspace.getRepoState().refreshStateAsync(config, subspace, 'canary');
      expect(await isCurrentAsync(config, subspace)).toBe(false);
      // Removing the variants must not restore trust in the legacy default hash.
      expect(await isCurrentAsync(legacy, consumer)).toBe(false);
      await subspace.getRepoState().refreshStateAsync(config, subspace);
      expect(await isCurrentAsync(config, subspace)).toBe(true);
      // After the variants are removed, one default update records the hash without the variant prefix.
      expect(await isCurrentAsync(legacy, consumer)).toBe(false);
      await consumer.getRepoState().refreshStateAsync(legacy, consumer);
      expect(await isCurrentAsync(legacy, consumer)).toBe(true);
    });

    it.each([
      {
        pnpmVersion: '9.15.9',
        updated: 'canary',
        stale: undefined,
        settings: { 'shared-workspace-lockfile': false }
      },
      { pnpmVersion: '10.27.0', updated: undefined, stale: 'canary', settings: { 'package-lock': false } },
      { pnpmVersion: '11.29.0', updated: 'canary', stale: undefined, settings: { lockfile: false } },
      {
        pnpmVersion: '12.24.0',
        updated: undefined,
        stale: 'canary',
        settings: { sharedWorkspaceLockfile: false }
      }
    ])(
      'checks injected catalog inputs independently for %j',
      async ({ pnpmVersion, updated, stale, settings }) => {
        const config: RushConfiguration = await prepareFixtureRepoAsync({ injected: true, pnpmVersion });
        const consumer: Subspace = config.getSubspace('consumer-subspace');
        await FileSystem.ensureFolderAsync(consumer.getSubspaceTempFolderPath());
        const lockfile: PnpmShrinkwrapFile = await getInjectedLockfileAsync();
        await consumer.getRepoState().refreshStateAsync(config, consumer);
        await consumer.getRepoState().refreshStateAsync(config, consumer, 'canary');
        config.pnpmOptions.globalCatalogs!.default.semver = '~7.6.0';
        await config.pnpmOptions.updateGlobalCatalogsAsync(config.pnpmOptions.globalCatalogs);
        await consumer.getRepoState().refreshStateAsync(config, consumer, updated);

        const reloaded: RushConfiguration = RushConfiguration.loadFromConfigurationFile(config.rushJsonFile);
        const subspace: Subspace = reloaded.getSubspace('consumer-subspace');
        const currentManager: TestWorkspaceInstallManager = createInstallManager(reloaded, subspace, updated);
        await expect(currentManager.prepareCommonTempForTestAsync(subspace, lockfile)).resolves.toEqual({
          shrinkwrapIsUpToDate: true,
          shrinkwrapWarnings: []
        });
        expect(configQuery).not.toHaveBeenCalled();
        const staleManager: TestWorkspaceInstallManager = createInstallManager(reloaded, subspace, stale);
        await expect(staleManager.prepareCommonTempForTestAsync(subspace, lockfile)).resolves.toEqual({
          shrinkwrapIsUpToDate: false,
          shrinkwrapWarnings: [expect.stringContaining('injected dependencies')]
        });
        expect(configQuery).toHaveBeenCalledWith(
          expect.objectContaining({
            args: getConfigListArgs(pnpmVersion),
            workingDirectory: subspace.getSubspaceTempFolderPath()
          })
        );
        configQuery.mockResolvedValue(configResult(settings));
        await expect(staleManager.prepareCommonTempForTestAsync(subspace, lockfile)).rejects.toThrow(
          'cannot disable the shared PNPM lockfile'
        );
      }
    );

    it.each([
      { pnpmVersion: '10.27.0', setting: 'saveLockfile' },
      { pnpmVersion: '10.27.0', setting: 'useLockfile' },
      { pnpmVersion: '11.29.0', setting: 'saveLockfile' }
    ])(
      'rejects $setting disabling workspace lockfile writes on PNPM $pnpmVersion',
      async ({ pnpmVersion, setting }) => {
        const config: RushConfiguration = await prepareFixtureRepoAsync({ pnpmVersion });
        const subspace: Subspace = config.defaultSubspace;
        Object.defineProperty(subspace.getPnpmOptions(), 'pnpmWorkspaceSettings', {
          value: { [setting]: false }
        });
        await expect(createInstallManager(config).prepareCommonTempForTestAsync(subspace)).rejects.toThrow(
          `The "${setting}" setting`
        );
      }
    );

    it('preflights direct catalog updates while preparing', async () => {
      const config: RushConfiguration = await prepareFixtureRepoAsync({ pnpmVersion: '12.24.0' });
      const subspace: Subspace = config.defaultSubspace;
      await subspace.getRepoState().refreshStateAsync(config, subspace);
      await subspace.getPnpmOptions()!.updateGlobalCatalogsAsync({ default: { react: '^19.0.0' } });
      configQuery.mockResolvedValue(configResult({ lockfile: false }));
      await expect(
        createInstallManager(config).prepareCommonTempForTestAsync(
          subspace,
          await getShrinkwrapFileAsync('catalog:')
        )
      ).rejects.toThrow('cannot disable the shared PNPM lockfile');
    });

    async function prepareInstalledSubspaceAsync(): Promise<{
      config: RushConfiguration;
      subspace: Subspace;
      installedLockfile: string;
    }> {
      const config: RushConfiguration = await prepareFixtureRepoAsync({ injected: true });
      const subspace: Subspace = config.getSubspace('consumer-subspace');
      const installedLockfile: string = `${subspace.getSubspaceTempFolderPath()}/node_modules/.pnpm/lock.yaml`;
      await FileSystem.writeFileAsync(installedLockfile, 'installed', { ensureFolderExists: true });
      await FileSystem.writeFileAsync(subspace.getTempShrinkwrapFilename(), 'wanted');
      await JsonFile.saveAsync({ variant: null }, config.currentVariantJsonFilePath);
      jest.spyOn(InstallHelpers, 'ensureLocalPackageManagerAsync').mockResolvedValue(undefined);
      return { config, subspace, installedLockfile };
    }

    it.each(['missing lockfile', 'successful check-only'])(
      'preserves the installed variant and lockfiles on a %s',
      async (scenario) => {
        const { config, subspace, installedLockfile } = await prepareInstalledSubspaceAsync();
        await subspace.getRepoState().refreshStateAsync(config, subspace, 'canary');
        const checkOnly: boolean = scenario === 'successful check-only';
        const manager: TestWorkspaceInstallManager = createInstallManager(config, subspace, 'canary', {
          allowShrinkwrapUpdates: false,
          checkOnly
        });
        if (checkOnly) {
          await FileSystem.writeFileAsync(
            subspace.getCommittedShrinkwrapFilePath('canary'),
            installedInjectedLockfile
          );
          await manager.doInstallAsync();
        } else {
          await expect(manager.doInstallAsync()).rejects.toThrow(AlreadyReportedError);
        }
        expect(await JsonFile.loadAsync(config.currentVariantJsonFilePath)).toEqual({ variant: null });
        expect(await FileSystem.readFileAsync(subspace.getTempShrinkwrapFilename())).toBe('wanted');
        expect(await FileSystem.readFileAsync(installedLockfile)).toBe('installed');
      }
    );

    it.each(['before', 'during'])(
      'preserves the installed variant and lockfiles when writes are disabled %s the full update hook',
      async (when) => {
        const { config, subspace, installedLockfile } = await prepareInstalledSubspaceAsync();
        if (when === 'before') {
          configQuery.mockResolvedValue(configResult({ lockfile: false }));
        }
        const beforeInstallAsync = jest.fn(async () => {
          configQuery.mockResolvedValue(configResult({ lockfile: false }));
        });

        await expect(
          createInstallManager(config, subspace, 'canary', {
            fullUpgrade: true,
            beforeInstallAsync
          }).doInstallAsync()
        ).rejects.toThrow('cannot disable the shared PNPM lockfile');

        expect(beforeInstallAsync).toHaveBeenCalledTimes(when === 'before' ? 0 : 1);
        expect(await config.getCurrentlyInstalledVariantAsync()).toBeUndefined();
        expect(await JsonFile.loadAsync(config.currentVariantJsonFilePath)).toEqual({ variant: null });
        expect(await FileSystem.readFileAsync(subspace.getTempShrinkwrapFilename())).toBe('wanted');
        expect(await FileSystem.readFileAsync(installedLockfile)).toBe('installed');
      }
    );

    it('rejects a beforeInstall hook disabling lockfile writes after an injected catalog edit', async () => {
      const config: RushConfiguration = await prepareFixtureRepoAsync({
        injected: true,
        pnpmVersion: '12.24.0'
      });
      const consumer: Subspace = config.getSubspace('consumer-subspace');
      await FileSystem.ensureFolderAsync(consumer.getSubspaceTempFolderPath());
      await FileSystem.writeFileAsync(consumer.getCommittedShrinkwrapFilePath(), installedInjectedLockfile);
      await consumer.getRepoState().refreshStateAsync(config, consumer);
      const originalState: string = await FileSystem.readFileAsync(consumer.getRepoStateFilePath());
      config.pnpmOptions.globalCatalogs!.default.semver = '~7.6.0';
      await config.pnpmOptions.updateGlobalCatalogsAsync(config.pnpmOptions.globalCatalogs);

      jest.spyOn(InstallHelpers, 'ensureLocalPackageManagerAsync').mockResolvedValue(undefined);
      const install = jest.spyOn(Utilities, 'executeCommandWithRetryAsync').mockResolvedValue(undefined);
      const reloaded: RushConfiguration = RushConfiguration.loadFromConfigurationFile(config.rushJsonFile);
      const manager: TestWorkspaceInstallManager = createInstallManager(
        reloaded,
        reloaded.getSubspace('consumer-subspace'),
        undefined,
        {
          beforeInstallAsync: async () => {
            process.env.PNPM_CONFIG_LOCKFILE = 'false';
            configQuery.mockResolvedValue(configResult({ lockfile: false }));
          }
        }
      );

      await expect(manager.doInstallAsync()).rejects.toThrow('cannot disable the shared PNPM lockfile');
      expect(configQuery).toHaveBeenLastCalledWith(
        expect.objectContaining({
          environment: expect.objectContaining({ PNPM_CONFIG_LOCKFILE: 'false' })
        })
      );
      expect(install).not.toHaveBeenCalled();
      expect(await FileSystem.readFileAsync(consumer.getRepoStateFilePath())).toBe(originalState);
      expect(await FileSystem.readFileAsync(consumer.getCommittedShrinkwrapFilePath())).toBe(
        installedInjectedLockfile
      );
    });

    async function prepareRepoWithoutCatalogsAsync(pnpmVersion: string): Promise<RushConfiguration> {
      const config: RushConfiguration = await prepareFixtureRepoAsync({ pnpmVersion });
      const subspace: Subspace = config.defaultSubspace;
      const { packageJsonEditor } = config.getProjectByName('a')!;
      packageJsonEditor.addOrUpdateDependency('react', '18.3.1', DependencyType.Regular);
      await packageJsonEditor.saveIfModifiedAsync();
      await subspace.getPnpmOptions()!.updateGlobalCatalogsAsync(undefined);
      await subspace.getRepoState().refreshStateAsync(config, subspace);
      return config;
    }

    it.each([
      ['10.27.0', 'link:../vendor/react', true],
      ['11.29.0', 'link:../vendor/react', true],
      ['12.24.0', 'link:../vendor/react', true],
      ['12.24.0', '18.3.1', false]
    ] as const)(
      'diagnoses a registry resolution for PNPM %s specifier %s',
      async (pnpmVersion, specifier, full) => {
        const config = await prepareRepoWithoutCatalogsAsync(pnpmVersion);
        const subspace = config.defaultSubspace;
        const { packageJsonEditor } = config.getProjectByName('a')!;
        packageJsonEditor.addOrUpdateDependency('react', 'link:../vendor/react', DependencyType.Regular);
        await packageJsonEditor.saveIfModifiedAsync();
        await FileSystem.writeFileAsync(
          subspace.getCommittedShrinkwrapFilePath(),
          getShrinkwrapText(specifier)
        );
        jest.spyOn(InstallHelpers, 'ensureLocalPackageManagerAsync').mockResolvedValue(undefined);
        const output = new StringBufferTerminalProvider();
        const manager = createInstallManager(config, subspace, undefined, {
          allowShrinkwrapUpdates: false,
          checkOnly: true,
          terminal: new Terminal(output)
        });
        await expect(manager.doInstallAsync()).rejects.toThrow(AlreadyReportedError);
        if (full) {
          expect(output.getOutput()).toContain('"link:" dependency "react" of project "a"');
          expect(output.getErrorOutput()).toContain('run "rush update --full"');
        } else {
          expect(output.getErrorOutput()).toContain('run "rush update"');
          expect(output.getOutput()).not.toContain('--full');
        }
      }
    );

    it.each([
      { pnpmVersion: '9.15.9', full: true },
      { pnpmVersion: '10.27.0', full: false },
      { pnpmVersion: '11.29.0', full: true },
      { pnpmVersion: '12.24.0', full: true }
    ])(
      'preflights stale PNPM $pnpmVersion updates without catalogs or injected dependencies (full=$full)',
      async ({ pnpmVersion, full }) => {
        const config: RushConfiguration = await prepareRepoWithoutCatalogsAsync(pnpmVersion);
        const subspace: Subspace = config.defaultSubspace;
        await expect(
          createInstallManager(config).prepareCommonTempForTestAsync(
            subspace,
            await getShrinkwrapFileAsync('18.3.1')
          )
        ).resolves.toEqual({ shrinkwrapIsUpToDate: true, shrinkwrapWarnings: [] });
        expect(configQuery).not.toHaveBeenCalled();

        configQuery.mockResolvedValue(configResult({ lockfile: false }));
        // An ordinary dependency edit with an existing lockfile
        await expect(
          createInstallManager(config).prepareCommonTempForTestAsync(
            subspace,
            await getShrinkwrapFileAsync('18.2.0')
          )
        ).rejects.toThrow('cannot disable the shared PNPM lockfile');
        await expect(
          createInstallManager(config, subspace, undefined, {
            fullUpgrade: full
          }).prepareCommonTempForTestAsync(subspace)
        ).rejects.toThrow('cannot disable the shared PNPM lockfile');
      }
    );

    it.each([
      { pnpmVersion: '9.15.9', packageLock: 'package-lock', lockfile: true },
      { pnpmVersion: '10.27.0', packageLock: 'package-lock', lockfile: true },
      { pnpmVersion: '11.29.0', packageLock: 'packageLock', lockfile: true },
      { pnpmVersion: '12.24.0', packageLock: 'packageLock', lockfile: true },
      {
        pnpmVersion: '12.24.0',
        packageLock: 'packageLock',
        lockfile: { includeResolutionSettings: null, integrityTarget: null, format: 'v9' }
      }
    ])(
      'allows lockfile=$lockfile to override $packageLock=false on PNPM $pnpmVersion',
      async ({ pnpmVersion, packageLock, lockfile }) => {
        const config: RushConfiguration = await prepareRepoWithoutCatalogsAsync(pnpmVersion);
        const subspace: Subspace = config.defaultSubspace;
        configQuery.mockResolvedValue(configResult({ lockfile, [packageLock]: false }));
        await expect(
          createInstallManager(config).prepareCommonTempForTestAsync(
            subspace,
            await getShrinkwrapFileAsync('18.2.0')
          )
        ).resolves.toMatchObject({ shrinkwrapIsUpToDate: false });
        expect(configQuery).toHaveBeenCalledWith(
          expect.objectContaining({ args: getConfigListArgs(pnpmVersion) })
        );
        if (/^(9|10)\./.test(pnpmVersion)) {
          expect(configQuery).toHaveBeenCalledWith(
            expect.objectContaining({ args: getConfigListArgs(pnpmVersion, '--ignore-workspace') })
          );
        }

        configQuery.mockResolvedValue(configResult({ [packageLock]: false }));
        await expect(
          createInstallManager(config).prepareCommonTempForTestAsync(
            subspace,
            await getShrinkwrapFileAsync('18.2.0')
          )
        ).rejects.toThrow('The "packageLock" setting');
      }
    );

    // "pnpm config list" reports settings from pnpm-workspace.yaml in place of .npmrc and environment settings.
    function mockPnpmConfig(reported: object, npmrc: object): void {
      configQuery.mockImplementation(async ({ args }: { args: string[] }) =>
        configResult(args.includes('--ignore-workspace') ? npmrc : reported)
      );
    }

    it.each([
      {
        pnpmVersion: '9.15.9',
        settings: 'internal options in .npmrc',
        npmrc: { 'save-lockfile': false, 'use-lockfile': false },
        reported: { 'save-lockfile': false, 'use-lockfile': false },
        error: undefined
      },
      {
        pnpmVersion: '10.27.0',
        settings: 'internal options in .npmrc',
        npmrc: { 'save-lockfile': false, 'use-lockfile': false },
        reported: { 'save-lockfile': false, 'use-lockfile': false },
        error: undefined
      },
      {
        pnpmVersion: '10.27.0',
        settings: 'sharedWorkspaceLockfile=true in pnpm-workspace.yaml over .npmrc',
        npmrc: { 'shared-workspace-lockfile': false },
        reported: { 'shared-workspace-lockfile': true },
        error: undefined
      },
      {
        pnpmVersion: '10.27.0',
        settings: 'lockfile=true in pnpm-workspace.yaml with package-lock=false in .npmrc',
        npmrc: { 'package-lock': false },
        reported: { lockfile: true, 'package-lock': false },
        error: 'The "packageLock" setting'
      }
    ])(
      'checks $settings on PNPM $pnpmVersion where PNPM reads them',
      async ({ pnpmVersion, npmrc, reported, error }) => {
        const config: RushConfiguration = await prepareRepoWithoutCatalogsAsync(pnpmVersion);
        const subspace: Subspace = config.defaultSubspace;
        mockPnpmConfig(reported, npmrc);
        const result: Promise<unknown> = createInstallManager(config).prepareCommonTempForTestAsync(
          subspace,
          await getShrinkwrapFileAsync('18.2.0')
        );
        if (error) {
          await expect(result).rejects.toThrow(error);
        } else {
          await expect(result).resolves.toMatchObject({ shrinkwrapIsUpToDate: false });
        }
      }
    );

    it.each([
      { pnpmVersion: '10.13.0', configDependencies: { 'pnpm-plugin-a': '1.0.0' }, reported: {} },
      { pnpmVersion: '11.29.0', configDependencies: { '@pnpm/plugin-a': '1.0.0' }, reported: {} },
      { pnpmVersion: '12.24.0', configDependencies: { '@scope/pnpm-plugin-a': '1.0.0' }, reported: {} },
      { pnpmVersion: '10.27.0', configDependencies: {}, reported: { pnpmfile: 'hooks.cjs' } },
      { pnpmVersion: '12.24.0', configDependencies: {}, reported: { globalPnpmfile: ['/hooks.cjs'] } }
    ])(
      'rejects updateConfig hooks from $configDependencies $reported on PNPM $pnpmVersion',
      async ({ pnpmVersion, configDependencies, reported }) => {
        const config: RushConfiguration = await prepareRepoWithoutCatalogsAsync(pnpmVersion);
        const subspace: Subspace = config.defaultSubspace;
        Object.defineProperty(subspace.getPnpmOptions(), 'pnpmWorkspaceSettings', {
          value: { configDependencies }
        });
        mockPnpmConfig(reported, {});
        const hookSource: string = Object.keys(reported).length
          ? `the "${Object.keys(reported)[0]}" setting`
          : `the "${Object.keys(configDependencies)[0]}" config dependency`;
        await expect(
          createInstallManager(config).prepareCommonTempForTestAsync(
            subspace,
            await getShrinkwrapFileAsync('18.2.0')
          )
        ).rejects.toThrow(`"updateConfig" hooks from ${hookSource} can change the lockfile settings`);
      }
    );

    it.each([
      // PNPM applies config dependency plugins since 10.13, and runs "updateConfig" hooks since 10.8.
      { pnpmVersion: '10.12.4', configDependencies: { 'pnpm-plugin-a': '1.0.0' }, reported: {} },
      { pnpmVersion: '10.7.1', configDependencies: {}, reported: { pnpmfile: 'hooks.cjs' } },
      { pnpmVersion: '12.24.0', configDependencies: { 'config-files': '1.0.0' }, reported: {} },
      // Rush's generated pnpmfiles
      {
        pnpmVersion: '10.27.0',
        configDependencies: {},
        reported: { pnpmfile: '.pnpmfile.cjs', 'global-pnpmfile': 'global-pnpmfile.cjs' }
      }
    ])(
      'allows $configDependencies $reported without updateConfig hooks on PNPM $pnpmVersion',
      async ({ pnpmVersion, configDependencies, reported }) => {
        const config: RushConfiguration = await prepareRepoWithoutCatalogsAsync(pnpmVersion);
        const subspace: Subspace = config.defaultSubspace;
        Object.defineProperty(subspace.getPnpmOptions(), 'pnpmWorkspaceSettings', {
          value: { configDependencies }
        });
        mockPnpmConfig(reported, {});
        await expect(
          createInstallManager(config).prepareCommonTempForTestAsync(
            subspace,
            await getShrinkwrapFileAsync('18.2.0')
          )
        ).resolves.toMatchObject({ shrinkwrapIsUpToDate: false });
      }
    );

    it.each([
      { pnpmVersion: '10.27.0', rejected: true },
      // PNPM 11 ignores the "pnpm" field of package.json.
      { pnpmVersion: '11.29.0', rejected: false }
    ])(
      'checks config dependencies in package.json before querying PNPM $pnpmVersion',
      async ({ pnpmVersion, rejected }) => {
        const config: RushConfiguration = await prepareRepoWithoutCatalogsAsync(pnpmVersion);
        const subspace: Subspace = config.defaultSubspace;
        Object.defineProperty(subspace.getPnpmOptions(), 'unsupportedPackageJsonSettings', {
          value: { pnpm: { configDependencies: { 'config-files': '1.0.0' } } }
        });
        const result: Promise<unknown> = createInstallManager(config).prepareCommonTempForTestAsync(
          subspace,
          await getShrinkwrapFileAsync('18.2.0')
        );
        if (rejected) {
          await expect(result).rejects.toThrow('Specify them in "pnpmWorkspaceSettings"');
          expect(configQuery).not.toHaveBeenCalled();
        } else {
          await expect(result).resolves.toMatchObject({ shrinkwrapIsUpToDate: false });
        }
      }
    );

    it.each([
      { setting: 'saveLockfile', npmrc: {} },
      { setting: 'useLockfile', npmrc: {} },
      { setting: 'sharedWorkspaceLockfile', npmrc: {} },
      // PNPM 10 ignores this .npmrc setting, but not the same setting in pnpm-workspace.yaml.
      { setting: 'saveLockfile', npmrc: { 'save-lockfile': false } }
    ])(
      'rejects a beforeInstall hook adding $setting=false to pnpm-workspace.yaml on PNPM 10 (.npmrc: $npmrc)',
      async ({ setting, npmrc }) => {
        const config: RushConfiguration = await prepareRepoWithoutCatalogsAsync('10.27.0');
        const subspace: Subspace = config.defaultSubspace;
        const staleLockfile: string = getShrinkwrapText('18.2.0');
        await FileSystem.writeFileAsync(subspace.getCommittedShrinkwrapFilePath(), staleLockfile);
        jest.spyOn(InstallHelpers, 'ensureLocalPackageManagerAsync').mockResolvedValue(undefined);
        const install = jest.spyOn(Utilities, 'executeCommandWithRetryAsync').mockResolvedValue(undefined);
        mockPnpmConfig(npmrc, npmrc);
        const beforeInstallAsync = jest.fn(async () => {
          await FileSystem.appendToFileAsync(
            `${subspace.getSubspaceTempFolderPath()}/pnpm-workspace.yaml`,
            `\n${setting}: false\n`
          );
          const reportedSetting: string = setting.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);
          mockPnpmConfig({ ...npmrc, [reportedSetting]: false }, npmrc);
        });

        await expect(
          createInstallManager(config, subspace, undefined, { beforeInstallAsync }).doInstallAsync()
        ).rejects.toThrow(`The "${setting}" setting`);

        expect(beforeInstallAsync).toHaveBeenCalledTimes(1);
        expect(install).not.toHaveBeenCalled();
        expect(await FileSystem.readFileAsync(subspace.getCommittedShrinkwrapFilePath())).toBe(staleLockfile);
      }
    );

    it('rejects a beforeInstall hook disabling lockfile writes after an ordinary dependency edit', async () => {
      const config: RushConfiguration = await prepareRepoWithoutCatalogsAsync('12.24.0');
      const subspace: Subspace = config.defaultSubspace;
      const staleLockfile: string = getShrinkwrapText('18.2.0');
      await FileSystem.writeFileAsync(subspace.getCommittedShrinkwrapFilePath(), staleLockfile);
      jest.spyOn(InstallHelpers, 'ensureLocalPackageManagerAsync').mockResolvedValue(undefined);
      const install = jest.spyOn(Utilities, 'executeCommandWithRetryAsync').mockResolvedValue(undefined);
      const beforeInstallAsync = jest.fn(async () => {
        configQuery.mockResolvedValue(configResult({ lockfile: false }));
      });

      await expect(
        createInstallManager(config, subspace, undefined, { beforeInstallAsync }).doInstallAsync()
      ).rejects.toThrow('cannot disable the shared PNPM lockfile');

      expect(beforeInstallAsync).toHaveBeenCalledTimes(1);
      expect(install).not.toHaveBeenCalled();
      expect(await FileSystem.readFileAsync(subspace.getCommittedShrinkwrapFilePath())).toBe(staleLockfile);
    });

    it.each([
      { variant: undefined, sibling: 'canary' },
      { variant: 'canary', sibling: undefined }
    ])(
      'requires an update to remove an obsolete injected dependencies hash for variant $variant',
      async ({ variant, sibling }) => {
        const config: RushConfiguration = await prepareRepoWithoutCatalogsAsync('10.27.0');
        const rushJson: Record<string, unknown> = await JsonFile.loadAsync(config.rushJsonFile);
        rushJson.variants = [{ variantName: 'canary', description: 'Canary' }];
        await JsonFile.saveAsync(rushJson, config.rushJsonFile, { updateExistingFile: true });
        // Recorded before the injected dependencies were removed
        const repoStatePath: string = config.defaultSubspace.getRepoStateFilePath();
        const repoState: Record<string, unknown> = await JsonFile.loadAsync(repoStatePath);
        await JsonFile.saveAsync(
          variant
            ? { ...repoState, packageJsonInjectedDependenciesHashByVariant: { [variant]: 'obsolete' } }
            : { ...repoState, packageJsonInjectedDependenciesHash: 'obsolete' },
          repoStatePath
        );

        const reloaded: RushConfiguration = RushConfiguration.loadFromConfigurationFile(config.rushJsonFile);
        const subspace: Subspace = reloaded.defaultSubspace;
        const lockfile: PnpmShrinkwrapFile = await getShrinkwrapFileAsync('18.3.1');
        const prepareAsync = (
          selected: string | undefined
        ): Promise<{ shrinkwrapIsUpToDate: boolean; shrinkwrapWarnings: string[] }> =>
          createInstallManager(reloaded, subspace, selected).prepareCommonTempForTestAsync(
            subspace,
            lockfile
          );
        const current: object = { shrinkwrapIsUpToDate: true, shrinkwrapWarnings: [] };
        await expect(prepareAsync(sibling)).resolves.toEqual(current);
        await expect(prepareAsync(variant)).resolves.toEqual({
          shrinkwrapIsUpToDate: false,
          shrinkwrapWarnings: [expect.stringContaining('still tracks injected dependencies')]
        });
        await subspace.getRepoState().refreshStateAsync(reloaded, subspace, variant);
        await expect(prepareAsync(variant)).resolves.toEqual(current);
      }
    );

    it.each([
      { change: 'changed', before: '^18.0.0', after: '^19.0.0' },
      { change: 'added', before: undefined, after: '^18.0.0' },
      { change: 'removed', before: '^18.0.0', after: undefined }
    ])('detects $change PNPM catalogs with unchanged workspace importers', async ({ before, after }) => {
      const rushConfiguration: RushConfiguration = await prepareFixtureRepoAsync({});
      const subspace: Subspace = rushConfiguration.defaultSubspace;
      const installManager: TestWorkspaceInstallManager = createInstallManager(rushConfiguration);
      // Adding or removing the entire catalog must not leave a dangling catalog: reference.
      const reactSpecifier: string = before && after ? 'catalog:' : '18.3.1';
      const { packageJsonEditor } = rushConfiguration.getProjectByName('a')!;
      packageJsonEditor.addOrUpdateDependency('react', reactSpecifier, DependencyType.Regular);
      await packageJsonEditor.saveIfModifiedAsync();

      const shrinkwrapFile: PnpmShrinkwrapFile = await getShrinkwrapFileAsync(reactSpecifier);
      const setCatalogAsync = async (react: string | undefined): Promise<void> => {
        await subspace
          .getPnpmOptions()!
          .updateGlobalCatalogsAsync(react ? { default: { react } } : undefined);
      };

      await setCatalogAsync(before);
      await subspace.getRepoState().refreshStateAsync(rushConfiguration, subspace);
      await expect(installManager.prepareCommonTempForTestAsync(subspace, shrinkwrapFile)).resolves.toEqual({
        shrinkwrapIsUpToDate: true,
        shrinkwrapWarnings: []
      });

      await setCatalogAsync(after);
      await expect(installManager.prepareCommonTempForTestAsync(subspace, shrinkwrapFile)).resolves.toEqual({
        shrinkwrapIsUpToDate: false,
        shrinkwrapWarnings: ['PNPM catalogs from pnpm-config.json have been modified.']
      });
    });

    it.each([
      ['10.27.0', 1, {}, 1],
      ['10.34.9', 0, {}, 0],
      ['11.29.0', 1, {}, 1],
      ['11.29.0', 0, {}, 0],
      ['10.27.0', null, {}, null],
      ['10.34.9', null, {}, null],
      ['11.29.0', null, {}, null],
      ['12.24.0', null, {}, false],
      ['10.27.0', '${CHECK_EXCLUDE:-false}', {}, 'true'],
      ['10.27.0', '${CHECK_EXCLUDE:-false}', { CHECK_EXCLUDE: 'false' }, 'false'],
      ['10.27.0', '${CHECK_EXCLUDE:-false}', { NPM_CONFIG_EXCLUDE_LINKS_FROM_LOCKFILE: 'false' }, 'true'],
      ['11.0.5', false, { ['npm_config_exclude_links_from_lockfile']: 'true' }, false],
      ['11.0.6', false, { ['npm_config_exclude_links_from_lockfile']: 'true' }, true],
      ['11.29.0', '${CHECK_EXCLUDE}', { CHECK_EXCLUDE: 'false' }, 'false'],
      ['11.29.0', true, { PNPM_CONFIG_EXCLUDE_LINKS_FROM_LOCKFILE: 'false' }, false],
      ['11.29.0', false, { ['npm_config_exclude_links_from_lockfile']: 'true' }, true],
      ['11.29.0', true, { PNPM_CONFIG_EXCLUDE_LINKS_FROM_LOCKFILE: '0' }, true],
      ['12.8.0', 'false', {}, false],
      ['12.8.0', '${CHECK_EXCLUDE?}', { CHECK_EXCLUDE: 'false' }, false],
      ['12.8.0', '${CHECK_EXCLUDE-}', { CHECK_EXCLUDE: 'false' }, false],
      ['12.24.0', '${CHECK_EXCLUDE:-}', { CHECK_EXCLUDE: 'true' }, true],
      ['12.24.0', '${CHECK_EXCLUDE?}', { CHECK_EXCLUDE: 'true' }, true],
      ['12.24.0', '${CHECK_EXCLUDE}', { CHECK_EXCLUDE: 'false' }, false],
      ['12.24.0', false, { PNPM_CONFIG_EXCLUDE_LINKS_FROM_LOCKFILE: 'true' }, true]
    ] as const)(
      'checks PNPM %s link exclusion %s with environment %j and recorded setting %s',
      async (pnpmVersion, workspaceSetting, environment, expected) => {
        delete process.env.CHECK_EXCLUDE;
        Object.assign(process.env, environment);
        const configuration = await prepareFixtureRepoAsync({
          pnpmVersion,
          excludeLinksFromLockfile: workspaceSetting,
          environmentVariables: { CHECK_EXCLUDE: { value: 'true' } }
        });
        const subspace = configuration.defaultSubspace;
        const project = configuration.projectsByName.get('a')!;
        const link = 'link:../new';
        jest.spyOn(project.packageJsonEditor, 'saveToObject').mockReturnValue({
          name: 'a',
          version: '1.0.0',
          dependencies: { ms: link }
        });
        const manager = createInstallManager(configuration);
        const alternate = typeof expected === 'boolean' ? !expected : !!expected;
        for (const recorded of [expected, alternate]) {
          const importer = expected ? {} : { dependencies: { ms: { specifier: link, version: link } } };
          const lockfile = await PnpmShrinkwrapFile.loadFromStringAsync(
            JSON.stringify({
              lockfileVersion: '9.0',
              settings: { excludeLinksFromLockfile: recorded },
              importers: { '.': {}, '../../../a': importer }
            }),
            { subspaceHasNoProjects: false }
          );
          const { shrinkwrapWarnings: warnings } = await manager.prepareCommonTempForTestAsync(
            subspace,
            lockfile
          );
          expect(warnings.some((warning) => warning.includes('excludeLinksFromLockfile'))).toBe(
            recorded !== expected
          );
          if (recorded === expected) {
            expect(warnings).not.toContain(
              'Dependencies of project "a" do not match the current shrinkwrap.'
            );
          }
        }
      }
    );

    it.each([
      ['9.15.9', 'profile', true],
      ['10.27.0', 'default', false],
      ['11.29.0', 'default', false],
      ['12.24.0', 'default', false],
      ['9.15.9', 'global', true],
      ['10.27.0', 'global', true],
      ['10.34.9', 'global', true],
      ['11.29.0', 'global', true],
      ['12.15.0', 'global', false],
      ['12.24.0', 'global', true],
      ['10.27.0', 'redirect', false],
      ['10.34.9', 'redirect', true],
      ['9.15.9', 'project', 'false'],
      ['10.27.0', 'project', 'true'],
      ['9.15.9', 'key', false],
      ['10.27.0', 'array', true],
      ['9.15.9', 'workspace-prefix', true],
      ['10.27.0', 'workspace-prefix', true],
      ['10.34.9', 'environment-prefix', true],
      ['10.27.0', 'interpolated', true],
      ['10.34.9', 'interpolated', true],
      ['11.29.0', 'interpolated', true],
      ['12.24.0', 'interpolated', false],
      ['10.27.0', 'kebab', false],
      ['10.27.0', 'plugin', undefined],
      ['10.27.0', 'ignored-plugin', undefined],
      ['10.34.9', 'object-plugin', undefined],
      ['10.27.0', 'pnpmfile-array', undefined],
      ['10.27.0', 'global-pnpmfile', undefined],
      ['10.27.0', 'rush-pnpmfile', false],
      ['11.29.0', 'environment-pnpmfile', undefined],
      ['12.24.0', 'environment-pnpmfile', undefined],
      ['10.27.0', 'bootstrap', false],
      ['9.15.9', 'quoted-false', false],
      ['10.27.0', 'quoted-false', false],
      ['10.27.0', 'quoted-true', true],
      ['11.29.0', 'padded', false],
      ['12.8.0', 'padded', true],
      ['12.24.0', 'padded', true],
      ['12.14.0', 'include', false],
      ['12.15.0', 'include', true],
      ['12.24.0', 'wildcard', true],
      ['12.24.0', 'include-env', false],
      ['12.24.0', 'config-include', undefined],
      ['12.24.0', 'config-include-env', false]
    ] as const)('checks PNPM %s %s exclusion even without links', async (pnpmVersion, source, expected) => {
      process.env.NPM_CONFIG_CHECK_EXCLUDE = 'true';
      process.env.CHECK_EXCLUDE = 'false';
      const legacy = parseInt(pnpmVersion, 10) < 11;
      const ini = 'exclude-links-from-lockfile=true';
      let npmrcText = '';
      const workspaceSettings: Record<string, unknown> = {};
      const plugin = 'pnpm-plugin-settings';
      if (source === 'global') {
        await FileSystem.writeFileAsync(
          `${tempFolderPath}/config/pnpm/${legacy ? 'rc' : 'config.yaml'}`,
          legacy ? ini : 'excludeLinksFromLockfile: true',
          { ensureFolderExists: true }
        );
      } else if (source === 'project') {
        process.env.CHECK_EXCLUDE = String(expected);
        npmrcText = 'exclude-links-from-lockfile=${CHECK_EXCLUDE}';
      } else if (source === 'workspace-prefix' || source === 'environment-prefix') {
        await FileSystem.writeFileAsync(`${tempFolderPath}/shared/.npmrc`, ini, { ensureFolderExists: true });
        const prefix = Path.convertToSlashes(`${tempFolderPath}/shared`);
        if (source === 'environment-prefix') {
          process.env.npm_config_workspace_prefix = prefix;
        } else {
          npmrcText = `workspace-prefix=${prefix}`;
        }
      } else if (source === 'interpolated') {
        process.env.FLAG = 'excludeLinksFromLockfile';
        workspaceSettings['${FLAG}'] = true;
      } else if (source === 'kebab') {
        await FileSystem.writeFileAsync(`${tempFolderPath}/.npmrc`, 'fetch-retries=0');
        workspaceSettings['exclude-links-from-lockfile'] = true;
      } else if (source === 'bootstrap') {
        npmrcText = 'exclude-links-from-lockfile=false\nuse-node-version=20.19.0';
        workspaceSettings.configDependencies = { 'other-config': '1.0.0+sha512-YQ==' };
      } else if (source === 'plugin' || source === 'ignored-plugin' || source === 'object-plugin') {
        // The plugin is not installed. Validation must not install it or assume its setting.
        npmrcText = 'exclude-links-from-lockfile=false';
        workspaceSettings.configDependencies = {
          [plugin]:
            source === 'object-plugin'
              ? { tarball: 'https://example.invalid/plugin.tgz', integrity: '1.0.0+sha512-YQ==' }
              : '1.0.0+sha512-YQ=='
        };
        workspaceSettings.ignorePnpmfile = source === 'ignored-plugin';
      } else if (source === 'pnpmfile-array' || source === 'global-pnpmfile' || source === 'rush-pnpmfile') {
        npmrcText = {
          'pnpmfile-array': 'exclude-links-from-lockfile=false\npnpmfile[]=../../settings.cjs',
          'global-pnpmfile': 'exclude-links-from-lockfile=false\nglobal-pnpmfile=../../settings.cjs',
          'rush-pnpmfile': 'pnpmfile=.pnpmfile.cjs\nglobal-pnpmfile=./global-pnpmfile.cjs'
        }[source];
      } else if (source === 'environment-pnpmfile') {
        process.env.PNPM_CONFIG_GLOBAL_PNPMFILE = `${tempFolderPath}/settings.cjs`;
      } else if (source === 'quoted-false' || source === 'quoted-true') {
        npmrcText = `exclude-links-from-lockfile="${expected}" ${source === 'quoted-false' ? '#' : ';'} keep`;
      } else if (source === 'padded') {
        process.env.PNPM_CONFIG_EXCLUDE_LINKS_FROM_LOCKFILE = ' true\r\n';
      } else if (source === 'config-include' || source === 'config-include-env') {
        workspaceSettings.configDependencies = { 'shared-config': '1.0.0+sha512-YQ==' };
        workspaceSettings.include = { 'shared-config': ['excludeLinksFromLockfile'] };
        if (source === 'config-include-env') {
          process.env.PNPM_CONFIG_EXCLUDE_LINKS_FROM_LOCKFILE = 'false';
        }
      } else if (source === 'include' || source === 'wildcard' || source === 'include-env') {
        workspaceSettings.include = {
          './settings.yaml': source === 'wildcard' ? '*' : ['excludeLinksFromLockfile']
        };
        if (source === 'include-env') {
          process.env.PNPM_CONFIG_EXCLUDE_LINKS_FROM_LOCKFILE = 'false';
        }
      } else if (source !== 'default') {
        const extra =
          source === 'key'
            ? '\n@${MISSING_SCOPE}:registry=https://example.invalid/'
            : source === 'array'
              ? '\npublic-hoist-pattern[]=${UNSET_GLOB}'
              : '';
        await FileSystem.writeFileAsync(`${tempFolderPath}/.npmrc`, ini + extra);
        if (source === 'redirect') {
          npmrcText = `userconfig=${Path.convertToSlashes(tempFolderPath)}/alt.ini`;
          await FileSystem.writeFileAsync(`${tempFolderPath}/alt.ini`, 'exclude-links-from-lockfile=false');
        } else if (source === 'profile') {
          npmrcText = 'exclude-links-from-lockfile=${NPM_CONFIG_CHECK_EXCLUDE}';
        }
      }
      const configuration = await prepareFixtureRepoAsync({
        pnpmVersion,
        workspaceSettings,
        environmentVariables: {
          HOME: { value: tempFolderPath, override: true },
          USERPROFILE: { value: tempFolderPath, override: true },
          XDG_CONFIG_HOME: { value: `${tempFolderPath}/config`, override: true }
        }
      });
      const subspace = configuration.defaultSubspace;
      const workingDirectory = subspace.getSubspaceTempFolderPath();
      if (source === 'environment-prefix') {
        jest.replaceProperty(configuration.experimentsConfiguration, 'configuration', {
          provideNpmrcCredentialsViaEnvironment: true
        });
      }
      if (workspaceSettings.include) {
        await FileSystem.writeFileAsync(
          `${workingDirectory}/settings.yaml`,
          'excludeLinksFromLockfile: true'
        );
      }
      if (npmrcText) {
        await FileSystem.writeFileAsync(`${workingDirectory}/.npmrc`, npmrcText);
      }
      const query = jest
        .spyOn(Utilities, 'executeCommandAndCaptureOutputAsync')
        .mockRejectedValue(new Error('Checking link exclusion must not bootstrap PNPM.'));
      await subspace.getRepoState().refreshStateAsync(configuration, subspace);
      const manager = createInstallManager(configuration, subspace, undefined, {
        allowShrinkwrapUpdates: false
      });
      const recordedSettings = new Set([expected, false, true, undefined]);
      for (const recorded of recordedSettings) {
        const lockfile = await PnpmShrinkwrapFile.loadFromStringAsync(
          JSON.stringify({
            lockfileVersion: '9.0',
            settings: { excludeLinksFromLockfile: recorded },
            importers: {
              '.': {},
              '../../../a': { dependencies: { react: { specifier: 'catalog:', version: '18.0.0' } } },
              '../../../b': { dependencies: { foo: { specifier: '~1.0.0', version: '1.0.1' } } },
              '../../../c': { dependencies: { b: { specifier: 'workspace:*', version: 'link:../b' } } }
            }
          }),
          { subspaceHasNoProjects: false }
        );
        const { shrinkwrapIsUpToDate, shrinkwrapWarnings } = await manager.prepareCommonTempForTestAsync(
          subspace,
          lockfile,
          npmrcText
        );
        // Rush leaves settings that hooks or config dependencies may change to PNPM's own check.
        const stale = expected !== undefined && recorded !== undefined && recorded !== expected;
        expect(shrinkwrapWarnings).toEqual(
          stale ? [expect.stringContaining('excludeLinksFromLockfile')] : []
        );
        expect(shrinkwrapIsUpToDate).toBe(!stale);
      }
      expect(query).not.toHaveBeenCalled();
    });

    (process.platform === 'win32' ? it.each : it.skip.each)([
      ['11.0.6', '%ROOT%', false],
      ['11.29.0', '%ROOT%', true],
      ['11.29.0', '%ROOTDIR%', true],
      ['12.24.0', '%ROOTDIR%', true],
      [
        '11.29.0',
        '%MISSING_ROOT%',
        'XDG_CONFIG_HOME contains an unexpanded environment variable: %MISSING_ROOT%'
      ],
      ['12.24.0', '%ROOTDIR%-%MISSING_ROOT%', 'unexpanded environment variable: %MISSING_ROOT%']
    ] as const)(
      'expands PNPM %s Windows config directory %s as PNPM does',
      async (pnpmVersion, configHome, expected) => {
        await FileSystem.writeFileAsync(
          `${tempFolderPath}/config/pnpm/config.yaml`,
          'excludeLinksFromLockfile: true',
          { ensureFolderExists: true }
        );
        const configuration = await prepareFixtureRepoAsync({
          pnpmVersion,
          environmentVariables: {
            XDG_CONFIG_HOME: { value: configHome, override: true },
            ROOTDIR: { value: '%ROOT%', override: true },
            ROOT: { value: `${tempFolderPath}/config`, override: true }
          }
        });
        await configuration.defaultSubspace
          .getRepoState()
          .refreshStateAsync(configuration, configuration.defaultSubspace);
        const lockfile = await PnpmShrinkwrapFile.loadFromStringAsync(
          JSON.stringify({
            lockfileVersion: '9.0',
            settings: { excludeLinksFromLockfile: true },
            importers: {
              '.': {},
              '../../../a': { dependencies: { react: { specifier: 'catalog:', version: '18.0.0' } } },
              '../../../b': { dependencies: { foo: { specifier: '~1.0.0', version: '1.0.1' } } },
              '../../../c': { dependencies: { b: { specifier: 'workspace:*', version: 'link:../b' } } }
            }
          }),
          { subspaceHasNoProjects: false }
        );
        const result = createInstallManager(configuration, configuration.defaultSubspace, undefined, {
          allowShrinkwrapUpdates: false
        }).prepareCommonTempForTestAsync(configuration.defaultSubspace, lockfile, '');
        if (typeof expected === 'string') {
          await expect(result).rejects.toThrow(expected);
        } else {
          await expect(result).resolves.toEqual({
            shrinkwrapIsUpToDate: expected,
            shrinkwrapWarnings: expected ? [] : [expect.stringContaining('excludeLinksFromLockfile')]
          });
        }
      }
    );

    it('checks links using the recorded setting when an updateConfig hook may change it', async () => {
      process.env.PNPM_CONFIG_GLOBAL_PNPMFILE = `${tempFolderPath}/settings.cjs`;
      const configuration = await prepareFixtureRepoAsync({ pnpmVersion: '12.24.0' });
      await configuration.defaultSubspace
        .getRepoState()
        .refreshStateAsync(configuration, configuration.defaultSubspace);
      const project = configuration.projectsByName.get('a')!;
      const link = 'link:../new';
      jest.spyOn(project.packageJsonEditor, 'saveToObject').mockReturnValue({
        name: 'a',
        version: '1.0.0',
        dependencies: { ms: link }
      });
      const manager = createInstallManager(configuration, configuration.defaultSubspace, undefined, {
        allowShrinkwrapUpdates: false
      });
      const retained = { dependencies: { ms: { specifier: link, version: link } } };
      for (const [recorded, importer, upToDate] of [
        [true, {}, true],
        [false, retained, true],
        [false, {}, false]
      ] as const) {
        const lockfile = await PnpmShrinkwrapFile.loadFromStringAsync(
          JSON.stringify({
            lockfileVersion: '9.0',
            settings: { excludeLinksFromLockfile: recorded },
            importers: {
              '.': {},
              '../../../a': importer,
              '../../../b': { dependencies: { foo: { specifier: '~1.0.0', version: '1.0.1' } } },
              '../../../c': { dependencies: { b: { specifier: 'workspace:*', version: 'link:../b' } } }
            }
          }),
          { subspaceHasNoProjects: false }
        );
        const { shrinkwrapIsUpToDate, shrinkwrapWarnings } = await manager.prepareCommonTempForTestAsync(
          configuration.defaultSubspace,
          lockfile,
          ''
        );
        expect(shrinkwrapIsUpToDate).toBe(upToDate);
        expect(shrinkwrapWarnings).toEqual(
          upToDate ? [] : ['Dependencies of project "a" do not match the current shrinkwrap.']
        );
      }
    });

    const otherImporters = {
      '../../../a': { dependencies: { react: { specifier: 'catalog:', version: '18.0.0' } } },
      '../../../c': { dependencies: { b: { specifier: 'workspace:*', version: 'link:../b' } } }
    };

    it.each([
      [{ foo: '1.0.1', ' foo ': '1.0.2' }, '1.0.1', '1.0.2'],
      [{ ' foo ': '1.0.2', foo: '1.0.1' }, '1.0.2', '1.0.1']
    ])(
      'matches PNPM 11.29.0 overrides %j that trim to one key in declaration order',
      async (globalOverrides, expected, last) => {
        const configuration = await prepareFixtureRepoAsync({ pnpmVersion: '11.29.0', globalOverrides });
        const subspace = configuration.defaultSubspace;
        await subspace.getRepoState().refreshStateAsync(configuration, subspace);
        const manager = createInstallManager(configuration, subspace, undefined, {
          allowShrinkwrapUpdates: false
        });
        for (const specifier of [expected, last]) {
          // PNPM applies the first rule, but records the last value under the trimmed key.
          const lockfile = await PnpmShrinkwrapFile.loadFromStringAsync(
            JSON.stringify({
              lockfileVersion: '9.0',
              overrides: { foo: last },
              importers: {
                '.': {},
                ...otherImporters,
                '../../../b': { dependencies: { foo: { specifier, version: specifier } } }
              }
            }),
            { subspaceHasNoProjects: false }
          );
          const { shrinkwrapWarnings } = await manager.prepareCommonTempForTestAsync(subspace, lockfile, '');
          expect(shrinkwrapWarnings).toEqual(
            specifier === expected ? [] : ['Dependencies of project "b" do not match the current shrinkwrap.']
          );
        }
      }
    );

    async function expectLinkExclusionAsync(
      configuration: RushConfiguration,
      expected: boolean
    ): Promise<void> {
      const subspace = configuration.defaultSubspace;
      await subspace.getRepoState().refreshStateAsync(configuration, subspace);
      const manager = createInstallManager(configuration, subspace, undefined, {
        allowShrinkwrapUpdates: false
      });
      for (const recorded of [true, false]) {
        const lockfile = await PnpmShrinkwrapFile.loadFromStringAsync(
          JSON.stringify({
            lockfileVersion: '9.0',
            settings: { excludeLinksFromLockfile: recorded },
            catalogs: { default: { react: { specifier: '^18.0.0', version: '18.0.0' } } },
            importers: {
              '.': {},
              ...otherImporters,
              '../../../b': { dependencies: { foo: { specifier: '~1.0.0', version: '1.0.1' } } }
            }
          }),
          { subspaceHasNoProjects: false }
        );
        const { shrinkwrapWarnings } = await manager.prepareCommonTempForTestAsync(subspace, lockfile, '');
        expect(shrinkwrapWarnings).toEqual(
          recorded === expected ? [] : [expect.stringContaining('excludeLinksFromLockfile')]
        );
      }
    }

    (process.platform === 'win32' ? it.each : it.skip.each)([
      ['UserProfile', '.npmrc'],
      ['Xdg_Config_Home', 'pnpm/rc']
    ])('reads PNPM 10.34.9 settings through a mixed-case %s variable', async (variable, file) => {
      const folder: string = `${tempFolderPath}/mixed-case`;
      await FileSystem.writeFileAsync(`${folder}/${file}`, 'exclude-links-from-lockfile=true', {
        ensureFolderExists: true
      });
      const configuration = await prepareFixtureRepoAsync({
        pnpmVersion: '10.34.9',
        environmentVariables: { [variable]: { value: folder, override: true } }
      });
      // PNPM 10.34 then receives Rush's environment with its original variable names.
      jest.replaceProperty(configuration.experimentsConfiguration, 'configuration', {
        provideNpmrcCredentialsViaEnvironment: true
      });
      await expectLinkExclusionAsync(configuration, true);
    });

    it.each(['include', 'PNPM_CONFIG_HOME', 'XDG_CONFIG_HOME'])(
      'resolves PNPM 12 %s relative to a symlinked workspace',
      async (source) => {
        const include = source === 'include';
        const configuration = await prepareFixtureRepoAsync({
          pnpmVersion: '12.24.0',
          workspaceSettings: include ? { include: { '../settings.yaml': ['excludeLinksFromLockfile'] } } : {},
          environmentVariables: include ? undefined : { [source]: { value: '../settings', override: true } }
        });
        const workingDirectory = configuration.defaultSubspace.getSubspaceTempFolderPath();
        const physicalFolder = `${tempFolderPath}/physical`;
        await FileSystem.ensureFolderAsync(`${physicalFolder}/workspace`);
        await FileSystem.deleteFolderAsync(workingDirectory);
        await FileSystem.createSymbolicLinkJunctionAsync({
          linkTargetPath: `${physicalFolder}/workspace`,
          newLinkPath: workingDirectory
        });
        const file = include
          ? 'settings.yaml'
          : source === 'PNPM_CONFIG_HOME'
            ? 'settings/config.yaml'
            : 'settings/pnpm/config.yaml';
        const physical = include || process.platform !== 'win32';
        for (const folder of [physicalFolder, path.dirname(workingDirectory)]) {
          await FileSystem.writeFileAsync(
            `${folder}/${file}`,
            `excludeLinksFromLockfile: ${(folder === physicalFolder) === physical}`,
            { ensureFolderExists: true }
          );
        }
        await expectLinkExclusionAsync(configuration, true);
      }
    );

    it('preserves the older PNPM interpolation rules for empty defaults', async () => {
      process.env.CHECK_EXCLUDE = 'true';
      const configuration = await prepareFixtureRepoAsync({
        pnpmVersion: '11.29.0',
        excludeLinksFromLockfile: '${CHECK_EXCLUDE:-}'
      });
      await expect(expectLinkExclusionAsync(configuration, true)).rejects.toThrow(
        /Unable to resolve an environment variable/
      );
    });

    async function expectProjectLinkGuardAsync(
      config: RushConfiguration,
      rejected: boolean,
      npmrcText?: string,
      lockfile?: PnpmShrinkwrapFile
    ): Promise<void> {
      const log = jest.spyOn(console, 'log').mockImplementation(() => undefined);
      const result = createInstallManager(config).prepareCommonTempForTestAsync(
        config.defaultSubspace,
        lockfile,
        npmrcText
      );
      if (rejected) {
        await expect(result).rejects.toThrow(AlreadyReportedError);
        expect(log).toHaveBeenCalledWith(expect.stringContaining('links to the Rush project "b"'));
        expect(log).toHaveBeenCalledWith(expect.stringContaining('Use the "workspace:" protocol'));
      } else {
        await expect(result).resolves.toBeDefined();
      }
    }

    it('resolves a catalog link against the physical workspace before following ".."', async () => {
      const config = await prepareFixtureRepoAsync({ pnpmVersion: '12.24.0' });
      const subspace = config.defaultSubspace;
      const workspace = subspace.getSubspaceTempFolderPath();
      const physical = `${config.rushJsonFolder}/workspace`;
      await FileSystem.ensureFolderAsync(physical);
      await FileSystem.deleteFolderAsync(workspace);
      await FileSystem.createSymbolicLinkJunctionAsync({ linkTargetPath: physical, newLinkPath: workspace });
      await subspace.getPnpmOptions()!.updateGlobalCatalogsAsync({ default: { react: 'link:../b' } });
      await expectProjectLinkGuardAsync(config, true);
    });

    it.each([
      ['a>react@18:prod', true],
      ['a>react@19:prod', false],
      ['a>react@18:optional', false]
    ] as const)('checks only the selected link override for %s', async (selector, rejected) => {
      const config = await prepareFixtureRepoAsync({
        pnpmVersion: '12.24.0',
        globalOverrides: { [selector]: 'link:/../../../b', react: 'link:../vendor/react' },
        workspaceSettings: { excludeLinksFromLockfile: true }
      });
      await expectProjectLinkGuardAsync(config, rejected);
    });

    it.each([
      ['2.1.1', '2.1.2', true],
      ['file:../vendor', 'link:../b', true],
      ['link:../b', 'file:../vendor', false]
    ] as const)(
      'checks the transformed dependency %s -> %s without a lockfile',
      async (before, after, rejected) => {
        const config = await prepareFixtureRepoAsync({
          pnpmVersion: '12.24.0',
          globalOverrides: { 'a>alias@2.1.2': 'link:../../../b' }
        });
        const { packageJsonEditor } = config.getProjectByName('a')!;
        packageJsonEditor.addOrUpdateDependency('alias', before, DependencyType.Regular);
        jest.spyOn(PnpmfileConfiguration.prototype, 'transform').mockImplementation((pkg) => {
          if (pkg.name === 'a') {
            pkg.dependencies!.alias = after;
          }
          return pkg;
        });
        await expectProjectLinkGuardAsync(config, rejected);
        expect(packageJsonEditor.tryGetDependency('alias')!.version).toBe(before);
      }
    );

    it('uses the same narrowed range for link selection and importer comparison', async () => {
      const globalOverrides = { 'b>foo@1.0.2': 'link:../../../b' };
      const config = await prepareFixtureRepoAsync({ pnpmVersion: '12.24.0', globalOverrides });
      const subspace = config.defaultSubspace;
      subspace.getCommonVersions().preferredVersions.set('foo', '1.0.1');
      await subspace.getRepoState().refreshStateAsync(config, subspace);
      const transform = jest.spyOn(PnpmfileConfiguration.prototype, 'transform');
      const lockfile = await PnpmShrinkwrapFile.loadFromStringAsync(
        JSON.stringify({
          lockfileVersion: '9.0',
          overrides: globalOverrides,
          importers: {
            '.': {},
            ...otherImporters,
            '../../../b': { dependencies: { foo: { specifier: '1.0.1', version: '1.0.1' } } }
          }
        }),
        { subspaceHasNoProjects: false }
      );
      const { shrinkwrapWarnings } = await createInstallManager(config).prepareCommonTempForTestAsync(
        subspace,
        lockfile
      );
      expect(shrinkwrapWarnings).toEqual([]);
      expect(transform).toHaveBeenCalledTimes(subspace.getProjects().length);
    });

    it('skips an ignored pnpmfile for both link selection and importer comparison', async () => {
      const config = await prepareFixtureRepoAsync({
        pnpmVersion: '12.24.0',
        workspaceSettings: { ignorePnpmfile: true }
      });
      jest.spyOn(PnpmfileConfiguration.prototype, 'transform').mockImplementation((pkg) => ({
        ...pkg,
        dependencies: { alias: 'link:../b' }
      }));
      await expectLinkExclusionAsync(config, false);
    });

    async function expectIgnoredPnpmfileAsync(
      config: RushConfiguration,
      ignored: boolean,
      npmrcText?: string
    ): Promise<void> {
      const initialize = jest.spyOn(PnpmfileConfiguration, 'initializeAsync');
      jest.spyOn(PnpmfileConfiguration.prototype, 'transform').mockImplementation((pkg) => ({
        ...pkg,
        dependencies: { ...pkg.dependencies, ...(pkg.name === 'a' && { alias: 'link:../b' }) }
      }));
      await expectProjectLinkGuardAsync(config, !ignored, npmrcText);
      // An ignored pnpmfile might require a config dependency that is not installed yet.
      expect(initialize).toHaveBeenCalledTimes(ignored ? 0 : 1);
    }

    it.each([
      ['9.15.9', 'ignore-pnpmfile=true', undefined, true],
      ['10.27.0', 'ignore-pnpmfile=', undefined, true],
      ['11.29.0', '', 'true', true],
      ['12.24.0', '', ' true ', true],
      ['9.15.9', '', undefined, false],
      ['9.15.9', '', 'true', false],
      ['11.29.0', 'ignore-pnpmfile=true', undefined, false],
      ['12.24.0', 'ignore-pnpmfile=true', 'false', false]
    ] as const)(
      'honors PNPM %s ignore-pnpmfile from .npmrc "%s" or PNPM_CONFIG_IGNORE_PNPMFILE=%s',
      async (pnpmVersion, npmrcText, environment, ignored) => {
        const config = await prepareFixtureRepoAsync({ pnpmVersion });
        if (environment !== undefined) {
          process.env.PNPM_CONFIG_IGNORE_PNPMFILE = environment;
        }
        await expectIgnoredPnpmfileAsync(config, ignored, npmrcText);
      }
    );

    it.each([
      ['12.14.0', ['ignorePnpmfile'], true, undefined, false],
      ['12.15.0', ['ignorePnpmfile'], true, undefined, true],
      ['12.24.0', '*', true, undefined, true],
      ['12.24.0', '*', false, undefined, false],
      ['12.24.0', ['ignorePnpmfile'], false, 'true', true],
      ['12.24.0', '*', true, 'false', false]
    ] as const)(
      'honors PNPM %s include %j with ignorePnpmfile=%s and pnpm_config_ignore_pnpmfile=%s',
      async (pnpmVersion, keys, included, environment, ignored) => {
        const config = await prepareFixtureRepoAsync({
          pnpmVersion,
          workspaceSettings: { include: { './shared.yaml': keys } }
        });
        await FileSystem.writeFileAsync(
          `${config.defaultSubspace.getSubspaceTempFolderPath()}/shared.yaml`,
          `ignorePnpmfile: ${included}`
        );
        if (environment !== undefined) {
          process.env.pnpm_config_ignore_pnpmfile = environment;
        }
        await expectIgnoredPnpmfileAsync(config, ignored);
      }
    );

    it.each([
      ['10.27.0', 'false', true],
      ['11.29.0', 'false', true],
      ['12.29.0', 'false', false],
      ['12.29.0', 'true', true]
    ] as const)(
      'expands PNPM %s workspace ignorePnpmfile with IGNORE_FILE=%s',
      async (pnpmVersion, value, ignored) => {
        process.env.IGNORE_FILE = value;
        const config = await prepareFixtureRepoAsync({
          pnpmVersion,
          workspaceSettings: { ignorePnpmfile: '${IGNORE_FILE}' }
        });
        await expectIgnoredPnpmfileAsync(config, ignored);
      }
    );

    const globalSettings: Record<string, Record<string, unknown>> = {
      include: { include: { './global.yaml': ['globalPnpmfile'] } },
      ignored: { ignorePnpmfile: true }
    };
    it.each([
      ['9.15.9', 'npmrc', true],
      ['10.27.0', 'npmrc', true],
      ['11.29.0', 'npmrc', false],
      ['11.29.0', 'env', true],
      ['12.24.0', 'env', true],
      ['12.24.0', 'ignored', false],
      ['12.14.0', 'include', false],
      ['12.24.0', 'include', true],
      ['11.29.0', 'config', true],
      ['12.30.1', 'config', true],
      // With subspaces, Rush sets globalPnpmfile in pnpm-workspace.yaml.
      ['12.24.0', 'rush-env', true],
      ['12.30.1', 'rush-config', false],
      ['12.24.0', 'rush-include', 'Multiple sources own "globalPnpmfile"']
    ] as const)('applies the PNPM %s global pnpmfile from %s: %s', async (pnpmVersion, source, expected) => {
      const kind = source.replace('rush-', '');
      const hook = `${tempFolderPath}/hook-${pnpmVersion}-${source}.cjs`;
      await FileSystem.writeFileAsync(
        hook,
        "exports.hooks = { readPackage: async (p) => p.name === 'a' ? { ...p, dependencies: { x: 'link:../b' } } : p };"
      );
      if (kind === 'env' || kind === 'ignored') {
        process.env.PNPM_CONFIG_GLOBAL_PNPMFILE = hook;
      }
      const config = await prepareFixtureRepoAsync({ pnpmVersion, workspaceSettings: globalSettings[kind] });
      Object.defineProperty(config, 'subspacesFeatureEnabled', { value: kind !== source });
      const file = kind === 'config' ? `${tempFolderPath}/config/pnpm/config.yaml` : 'global.yaml';
      await FileSystem.writeFileAsync(
        path.resolve(config.defaultSubspace.getSubspaceTempFolderPath(), file),
        `globalPnpmfile: '${hook}'`,
        { ensureFolderExists: true }
      );
      const npmrcText = kind === 'npmrc' ? `global-pnpmfile=${hook}` : '';
      if (typeof expected === 'string') {
        const manager = createInstallManager(config);
        await expect(manager.prepareCommonTempForTestAsync(config.defaultSubspace)).rejects.toThrow(expected);
      } else {
        await expectProjectLinkGuardAsync(config, expected, npmrcText);
      }
    });

    it('compares importers after the global pnpmfile', async () => {
      const hook = `${tempFolderPath}/hook-foo.cjs`;
      await FileSystem.writeFileAsync(
        hook,
        "exports.hooks = { readPackage: (p) => p.name === 'b' ? { ...p, dependencies: { foo: '2.0.0' } } : p };"
      );
      process.env.PNPM_CONFIG_GLOBAL_PNPMFILE = hook;
      const config = await prepareFixtureRepoAsync({ pnpmVersion: '12.24.0' });
      const project = config.getProjectByName('b')!;
      for (const specifier of ['2.0.0', '~1.0.0']) {
        const lockfile = await PnpmShrinkwrapFile.loadFromStringAsync(
          JSON.stringify({
            lockfileVersion: '9.0',
            importers: { '../../../b': { dependencies: { foo: { specifier, version: '2.0.0' } } } }
          }),
          { subspaceHasNoProjects: false }
        );
        await expect(
          lockfile.isWorkspaceProjectModifiedAsync(project, config.defaultSubspace, undefined)
        ).resolves.toBe(specifier !== '2.0.0');
      }
    });

    it('does not cache ignorePnpmfile across standalone comparisons of the same lockfile', async () => {
      const config = await prepareFixtureRepoAsync({
        pnpmVersion: '12.24.0',
        workspaceSettings: { include: { './shared.yaml': ['ignorePnpmfile'] } }
      });
      const project = config.getProjectByName('b')!;
      const file = `${config.defaultSubspace.getSubspaceTempFolderPath()}/shared.yaml`;
      const lockfile = await PnpmShrinkwrapFile.loadFromStringAsync(
        JSON.stringify({
          lockfileVersion: '9.0',
          importers: { '../../../b': { dependencies: { foo: { specifier: '~1.0.0', version: '1.0.1' } } } }
        }),
        { subspaceHasNoProjects: false }
      );
      jest.spyOn(PnpmfileConfiguration.prototype, 'transform').mockImplementation((pkg) => ({
        ...pkg,
        dependencies: { foo: '2.0.0' }
      }));
      for (const ignored of [true, false, true]) {
        await FileSystem.writeFileAsync(file, `ignorePnpmfile: ${ignored}`);
        await expect(
          lockfile.isWorkspaceProjectModifiedAsync(project, config.defaultSubspace, undefined)
        ).resolves.toBe(!ignored);
      }
      expect(configQuery).not.toHaveBeenCalled();
    });

    it.each([false, true])('awaits an async pnpmfile that adds a link=%s', async (addsLink) => {
      const config = await prepareFixtureRepoAsync({ pnpmVersion: '12.24.0' });
      jest.spyOn(PnpmfileConfiguration.prototype, 'transform').mockImplementation(async (pkg) => ({
        ...pkg,
        dependencies: { ...pkg.dependencies, ...(addsLink && pkg.name === 'a' && { alias: 'link:../b' }) }
      }));
      if (addsLink) {
        await expectProjectLinkGuardAsync(config, true);
      } else {
        await expectLinkExclusionAsync(config, false);
      }
    });

    it.each(['catalog:', 'npm:d@*'])('allows the subspace shim to rewrite %s to a link', async (version) => {
      const config = await prepareFixtureRepoAsync({ pnpmVersion: '12.24.0' });
      await config.defaultSubspace.getPnpmOptions()!.updateGlobalCatalogsAsync({
        default: { react: 'workspace:d@*' }
      });
      config
        .getProjectByName('a')!
        .packageJsonEditor.addOrUpdateDependency('react', version, DependencyType.Regular);
      jest.spyOn(PnpmfileConfiguration.prototype, 'transform').mockImplementation((pkg) => {
        if (pkg.name === 'a') {
          pkg.dependencies!.react = 'link:../d';
        }
        return pkg;
      });
      await expectProjectLinkGuardAsync(config, false);
    });

    it.each([
      ['12.24.0', DependencyType.Regular, 'file:../vendor', 'link:../b', false, false],
      ['12.24.0', DependencyType.Optional, 'file:../vendor', 'catalog:', false, false],
      ['12.24.0', DependencyType.Regular, 'link:../vendor', 'link:../b', false, false],
      ['12.24.0', DependencyType.Regular, 'link:../vendor', 'link:../b', true, true],
      ['12.24.0', DependencyType.Optional, 'link:../vendor', 'link:../b', true, false],
      ['11.29.0', DependencyType.Regular, 'link:../vendor', 'link:../b', true, false],
      ['12.24.0', DependencyType.Regular, '^3', 'catalog:', false, true],
      ['12.24.0', DependencyType.Optional, '^3', 'link:../b', false, true]
    ] as const)(
      'checks the active PNPM %s %s %s versus dev %s with exclusion=%s',
      async (pnpmVersion, type, primary, dev, excludeLinksFromLockfile, rejected) => {
        const config = await prepareFixtureRepoAsync({
          pnpmVersion,
          excludeLinksFromLockfile,
          globalOverrides: { 'alias@3': '-' }
        });
        if (dev === 'catalog:') {
          await config.defaultSubspace.getPnpmOptions()!.updateGlobalCatalogsAsync({
            default: { react: '^18.0.0', alias: 'link:../../../b' }
          });
        }
        const { packageJsonEditor } = config.getProjectByName('a')!;
        packageJsonEditor.addOrUpdateDependency('alias', primary, type);
        packageJsonEditor.addOrUpdateDependency('alias', dev, DependencyType.Dev);
        await expectProjectLinkGuardAsync(config, rejected);
      }
    );

    it.each([
      [DependencyType.Regular, 'file:../../../vendor', false],
      [DependencyType.Regular, '-', true],
      [DependencyType.Peer, '-', false]
    ] as const)(
      'checks the remaining PNPM 12 %s link after a %s override',
      async (type, replacement, rejected) => {
        const config = await prepareFixtureRepoAsync({
          pnpmVersion: '12.24.0',
          globalOverrides: { alias: replacement }
        });
        jest.replaceProperty(config.pnpmOptions, 'autoInstallPeers', true);
        config.getProjectByName('a')!.packageJsonEditor.addOrUpdateDependency('alias', 'link:../b', type);
        await expectProjectLinkGuardAsync(config, rejected);
      }
    );

    it.each([
      ['9.15.9', false],
      ['10.27.0', true],
      ['11.29.0', true],
      ['12.15.0', true],
      ['12.24.0', false]
    ] as const)(
      'checks a promoted PNPM %s peer link even with a dev provider',
      async (pnpmVersion, rejected) => {
        const config = await prepareFixtureRepoAsync({
          pnpmVersion,
          globalOverrides: { 'alias@2': 'link:../../../b' }
        });
        const { packageJsonEditor } = config.getProjectByName('a')!;
        packageJsonEditor.addOrUpdateDependency('alias', '^2', DependencyType.Peer);
        packageJsonEditor.addOrUpdateDependency('alias', 'link:../vendor', DependencyType.Dev);
        await expectProjectLinkGuardAsync(config, rejected);
      }
    );

    it.each([
      ['file:../vendor', false],
      ['^3', true]
    ] as const)('checks a dev link override unless %s takes precedence', async (primary, rejected) => {
      const config = await prepareFixtureRepoAsync({
        pnpmVersion: '12.24.0',
        globalOverrides: { 'alias@2': 'link:../../../b', 'alias@3': '-' }
      });
      const { packageJsonEditor } = config.getProjectByName('a')!;
      packageJsonEditor.addOrUpdateDependency('alias', primary, DependencyType.Regular);
      packageJsonEditor.addOrUpdateDependency('alias', '^2', DependencyType.Dev);
      await expectProjectLinkGuardAsync(config, rejected);
    });

    it.each([
      [false, undefined, false],
      [true, undefined, true],
      [true, 'link:../vendor', false],
      [true, '^3', true]
    ] as const)(
      'checks a peer link with autoInstallPeers=%s and dev provider %s',
      async (auto, dev, rejected) => {
        const config = await prepareFixtureRepoAsync({
          pnpmVersion: '12.24.0',
          globalOverrides: { 'alias@3': '-' }
        });
        jest.replaceProperty(config.pnpmOptions, 'autoInstallPeers', auto);
        const { packageJsonEditor } = config.getProjectByName('a')!;
        packageJsonEditor.addOrUpdateDependency('alias', 'link:../b', DependencyType.Peer);
        if (dev) {
          packageJsonEditor.addOrUpdateDependency('alias', dev, DependencyType.Dev);
        }
        await expectProjectLinkGuardAsync(config, rejected);
      }
    );

    it.each([
      ['9.15.9', 'auto-install-peers=true', undefined, true, undefined],
      ['9.15.9', 'auto-install-peers=false', undefined, false, undefined],
      ['9.15.9', 'auto-install-peers=true', false, false, undefined],
      ['9.15.9', 'auto-install-peers=${ENABLE_PEERS}', undefined, true, 'true'],
      ['9.15.9', 'auto-install-peers=${ENABLE_PEERS}', undefined, true, 'false'],
      ['9.15.9', 'auto-install-peers=${ENABLE_PEERS}', undefined, false, ''],
      ['11.29.0', 'auto-install-peers=true', undefined, false, undefined]
    ] as const)(
      'checks a PNPM %s peer link with .npmrc "%s", autoInstallPeers=%s, rejected=%s, ENABLE_PEERS=%s',
      async (pnpmVersion, npmrcText, configured, rejected, value) => {
        if (value !== undefined) {
          process.env.ENABLE_PEERS = value;
        }
        const config = await prepareFixtureRepoAsync({ pnpmVersion });
        jest.replaceProperty(config.pnpmOptions, 'autoInstallPeers', configured);
        await FileSystem.writeFileAsync(
          `${config.defaultSubspace.getSubspaceConfigFolderPath()}/.npmrc`,
          npmrcText
        );
        config
          .getProjectByName('a')!
          .packageJsonEditor.addOrUpdateDependency('alias', 'link:../b', DependencyType.Peer);
        // A stale recorded setting must not take precedence over the current configuration.
        const lockfile = await PnpmShrinkwrapFile.loadFromStringAsync(
          `${getShrinkwrapText('catalog:')}settings: { autoInstallPeers: ${!rejected} }\n`,
          { subspaceHasNoProjects: false }
        );
        await expectProjectLinkGuardAsync(config, rejected, npmrcText, lockfile);
      }
    );

    it('preserves a workspace reference when the override links to the same project', async () => {
      const config = await prepareFixtureRepoAsync({
        pnpmVersion: '12.24.0',
        globalOverrides: { 'c>b': 'link:../../../b' }
      });
      await expectProjectLinkGuardAsync(config, false);
    });

    it.each([
      ['link:../b', undefined, true],
      ['link:../alias', undefined, true],
      ['link:~/b', undefined, true],
      ['link:../vendor/b', undefined, false],
      // PNPM resolves a catalog link from its workspace root, here common/temp/default.
      ['catalog:', 'link:../../../b', true],
      ['catalog:', 'link:///../../../b', true],
      ['catalog:', 'link:~/b', true],
      ['catalog:', 'link:../b', false]
    ])(
      'requires a workspace reference instead of %s (%s) to a Rush project',
      async (version, catalogEntry, rejected) => {
        const repoPath: string = `${tempFolderPath}/repo`;
        const homeVariable: string = process.platform === 'win32' ? 'USERPROFILE' : 'HOME';
        // PNPM expands "~/" from the home folder in the environment that Rush passes to it.
        const fixture = await prepareFixtureRepoAsync({
          pnpmVersion: '12.24.0',
          environmentVariables: { [homeVariable]: { value: repoPath, override: true } }
        });
        await FileSystem.createSymbolicLinkJunctionAsync({
          linkTargetPath: `${repoPath}/b`,
          newLinkPath: `${repoPath}/alias`
        });
        if (catalogEntry) {
          await fixture.defaultSubspace.getPnpmOptions()!.updateGlobalCatalogsAsync({
            default: { react: '^18.0.0', b: catalogEntry }
          });
        }
        await JsonFile.saveAsync(
          { name: 'a', version: '1.0.0', dependencies: { b: version } },
          `${fixture.projectsByName.get('a')!.projectFolder}/package.json`,
          { updateExistingFile: true }
        );
        const configuration = RushConfiguration.loadFromConfigurationFile(fixture.rushJsonFile);
        await expectProjectLinkGuardAsync(configuration, rejected);
      }
    );

    it.each(['npm_config_userconfig', 'npm_config_exclude_links_from_lockfile'])(
      'rejects unresolved %s before reading project settings without exposing the value',
      async (key) => {
        const configuration = await prepareFixtureRepoAsync({ pnpmVersion: '10.34.9' });
        process.env[key] = 'private-${NOT_SET}';
        jest.replaceProperty(configuration.experimentsConfiguration, 'configuration', {
          provideNpmrcCredentialsViaEnvironment: true
        });
        const subspace = configuration.defaultSubspace;
        const lockfile = await PnpmShrinkwrapFile.loadFromStringAsync(
          JSON.stringify({
            lockfileVersion: '9.0',
            settings: { excludeLinksFromLockfile: true },
            importers: { '.': {}, '../../../b': {} }
          }),
          { subspaceHasNoProjects: false }
        );
        const query = jest
          .spyOn(Utilities, 'executeCommandAndCaptureOutputAsync')
          .mockRejectedValue(new Error('Checking link exclusion must not bootstrap PNPM.'));
        const result = createInstallManager(configuration, subspace, undefined, {
          allowShrinkwrapUpdates: false
        }).prepareCommonTempForTestAsync(subspace, lockfile, 'exclude-links-from-lockfile=true');
        await expect(result).rejects.toThrow(/Unable to resolve an environment variable/);
        await expect(result).rejects.not.toThrow(/private/);
        expect(query).not.toHaveBeenCalled();
      }
    );

    it.each([
      ['12.24.0', 1, /requires a boolean/],
      ['11.29.0', '${MISSING_LINK_SETTING}', /Unable to resolve an environment variable/],
      ['12.24.0', '${MISSING_LINK_SETTING:-}', /requires a boolean/],
      ['12.24.0', '${MISSING_LINK_SETTING?}', /requires a boolean/]
    ] as const)(
      'rejects invalid PNPM %s workspace interpolation even without links',
      async (pnpmVersion, setting, error) => {
        delete process.env.MISSING_LINK_SETTING;
        const configuration = await prepareFixtureRepoAsync({
          pnpmVersion,
          excludeLinksFromLockfile: setting
        });
        const lockfile = await PnpmShrinkwrapFile.loadFromStringAsync(
          JSON.stringify({ lockfileVersion: '9.0', importers: { '.': {}, '../../../b': {} } }),
          { subspaceHasNoProjects: false }
        );
        await expect(
          createInstallManager(configuration).prepareCommonTempForTestAsync(
            configuration.defaultSubspace,
            lockfile
          )
        ).rejects.toThrow(error);
      }
    );

    it('writes enableGlobalVirtualStore through the workspace install prepare path', async () => {
      process.env[EnvironmentVariableNames.RUSH_PNPM_ENABLE_GLOBAL_VIRTUAL_STORE] = '1';
      EnvironmentConfiguration.reset();
      const rushConfiguration: RushConfiguration = await prepareFixtureRepoAsync({ pnpmStore: 'global' });
      const installManager: TestWorkspaceInstallManager = createInstallManager(rushConfiguration);

      await installManager.prepareCommonTempForTestAsync(rushConfiguration.defaultSubspace);

      const workspaceYaml: string = await FileSystem.readFileAsync(
        `${rushConfiguration.defaultSubspace.getSubspaceTempFolderPath()}/pnpm-workspace.yaml`
      );
      expect(workspaceYaml).toContain('enableGlobalVirtualStore: true');
      expect(Path.convertToSlashes(workspaceYaml)).toContain('../../../a');
    });

    it.each([false, true])(
      'tracks direct links for PNPM 12 only without the global virtual store (enabled=%s)',
      async (enabled) => {
        if (enabled) {
          process.env[EnvironmentVariableNames.RUSH_PNPM_ENABLE_GLOBAL_VIRTUAL_STORE] = '1';
          EnvironmentConfiguration.reset();
        }
        const rushConfiguration: RushConfiguration = await prepareFixtureRepoAsync({
          pnpmStore: 'global',
          pnpmVersion: '12.24.0'
        });
        const capture: jest.SpyInstance = jest
          .spyOn(PnpmDirectLinks.prototype, 'capturePreviousInstallAsync')
          .mockResolvedValue(undefined);

        await createInstallManager(rushConfiguration).prepareCommonTempForTestAsync(
          rushConfiguration.defaultSubspace
        );

        expect(capture).toHaveBeenCalledTimes(enabled ? 0 : 1);
      }
    );

    it('throws from the workspace install prepare path when using a worktree-local PNPM store', async () => {
      process.env[EnvironmentVariableNames.RUSH_PNPM_ENABLE_GLOBAL_VIRTUAL_STORE] = '1';
      EnvironmentConfiguration.reset();
      const rushConfiguration: RushConfiguration = await prepareFixtureRepoAsync({});
      const installManager: TestWorkspaceInstallManager = createInstallManager(rushConfiguration);

      expect(rushConfiguration.pnpmOptions.pnpmStore).toEqual('local');
      expect(rushConfiguration.pnpmOptions.pnpmStorePath).not.toEqual('');

      await expect(
        installManager.prepareCommonTempForTestAsync(rushConfiguration.defaultSubspace)
      ).rejects.toThrow(
        `Set "pnpmStore" to "global" or use ${EnvironmentVariableNames.RUSH_PNPM_STORE_PATH}.`
      );
    });
  });
});
