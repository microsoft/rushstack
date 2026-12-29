// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

/* eslint max-lines: off */

import * as path from 'node:path';

import { AlreadyReportedError, Async, FileSystem, JsonFile, Path } from '@rushstack/node-core-library';
import { StringBufferTerminalProvider, Terminal } from '@rushstack/terminal';

import { EnvironmentConfiguration, EnvironmentVariableNames } from '../../api/EnvironmentConfiguration';
import { getCommonTempFlag, LastInstallFlag } from '../../api/LastInstallFlag';
import { DependencyType } from '../../api/PackageJsonEditor';
import { RushConfiguration } from '../../api/RushConfiguration';
import { RushGlobalFolder } from '../../api/RushGlobalFolder';
import type { Subspace } from '../../api/Subspace';
import { InstallHelpers } from '../installManager/InstallHelpers';
import {
  WorkspaceInstallManager,
  validateGlobalVirtualStoreOptionsAndGetWarning
} from '../installManager/WorkspaceInstallManager';
import { PurgeManager } from '../PurgeManager';
import type { IInstallManagerOptions } from '../base/BaseInstallManagerTypes';
import type { IConfigurationEnvironment } from '../base/BasePackageManagerOptionsConfiguration';
import type { PnpmStoreLocation } from '../pnpm/PnpmOptionsConfiguration';
import { PnpmDirectLinks } from '../pnpm/PnpmDirectLinks';
import { PnpmShrinkwrapFile } from '../pnpm/PnpmShrinkwrapFile';
import { ProjectImpactGraphGenerator } from '../ProjectImpactGraphGenerator';
import { HotlinkManager } from '../../utilities/HotlinkManager';
import { Utilities } from '../../utilities/Utilities';

class TestWorkspaceInstallManager extends WorkspaceInstallManager {
  public async prepareCommonTempForTestAsync(
    subspace: Subspace,
    shrinkwrapFile?: PnpmShrinkwrapFile,
    npmrcText?: string
  ): Promise<{ shrinkwrapIsUpToDate: boolean; shrinkwrapWarnings: string[] }> {
    const { shrinkwrapIsUpToDate, shrinkwrapWarnings } = await super.prepareCommonTempAsync(
      subspace,
      shrinkwrapFile,
      npmrcText
    );
    return { shrinkwrapIsUpToDate, shrinkwrapWarnings };
  }

  public async restoreInterruptedCommandStateForTestAsync(subspace: Subspace): Promise<void> {
    await this.restoreInterruptedCommandStateAsync(subspace);
  }

  public async canSkipInstallForTestAsync(subspace: Subspace): Promise<boolean> {
    return await this.canSkipInstallAsync(new Date(), subspace, undefined);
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

      if (options.workspaceSettings || options.excludeLinksFromLockfile !== undefined) {
        await JsonFile.saveAsync(
          {
            pnpmWorkspaceSettings: options.workspaceSettings ?? {
              excludeLinksFromLockfile: options.excludeLinksFromLockfile
            }
          },
          `${repoPath}/common/config/subspaces/default/pnpm-config.json`,
          { updateExistingFile: true }
        );
      }
      if (options.globalOverrides) {
        const subspacePnpmConfigPath: string = `${repoPath}/common/config/subspaces/default/pnpm-config.json`;
        const subspacePnpmConfig: Record<string, unknown> = await JsonFile.loadAsync(subspacePnpmConfigPath);
        subspacePnpmConfig.globalOverrides = options.globalOverrides;
        await JsonFile.saveAsync(subspacePnpmConfig, subspacePnpmConfigPath, { updateExistingFile: true });
      }

      const rushConfiguration: RushConfiguration = RushConfiguration.loadFromConfigurationFile(rushJsonPath);
      await FileSystem.ensureFolderAsync(rushConfiguration.defaultSubspace.getSubspaceTempFolderPath());
      return rushConfiguration;
    }

    function createInstallManager(
      rushConfiguration: RushConfiguration,
      subspace: Subspace = rushConfiguration.defaultSubspace,
      variant?: string,
      overrides: Partial<IInstallManagerOptions> = {}
    ): TestWorkspaceInstallManager {
      const terminal: Terminal = new Terminal(new StringBufferTerminalProvider());
      const options: IInstallManagerOptions = {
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
        variant,
        maxInstallAttempts: 1,
        pnpmFilterArgumentValues: [],
        selectedProjects: new Set(rushConfiguration.projects),
        subspace,
        terminal,
        ...overrides
      };
      const rushGlobalFolder: RushGlobalFolder = new RushGlobalFolder();

      return new TestWorkspaceInstallManager(
        rushConfiguration,
        rushGlobalFolder,
        new PurgeManager(rushConfiguration, rushGlobalFolder),
        options
      );
    }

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

    function getShrinkwrapFile(reactSpecifier: string): PnpmShrinkwrapFile {
      return PnpmShrinkwrapFile.loadFromString(getShrinkwrapText(reactSpecifier), {
        subspaceHasNoProjects: false
      });
    }

    it('detects an outdated catalog in the selected lockfile after another variant refreshed repo state', async () => {
      const rushConfiguration: RushConfiguration = await prepareFixtureRepoAsync({});
      const subspace: Subspace = rushConfiguration.defaultSubspace;
      const installManager: TestWorkspaceInstallManager = createInstallManager(rushConfiguration);
      const shrinkwrapFile: PnpmShrinkwrapFile = getShrinkwrapFile('catalog:');
      await subspace.getPnpmOptions()!.updateGlobalCatalogsAsync({ default: { react: '^19.0.0' } });
      subspace.getRepoState().refreshState(rushConfiguration, subspace, 'canary');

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

    function getInjectedLockfile(): PnpmShrinkwrapFile {
      return PnpmShrinkwrapFile.loadFromString(injectedLockfile, { subspaceHasNoProjects: false });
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
      consumer.getRepoState().refreshState(legacy, consumer);
      const lockfile: PnpmShrinkwrapFile = getInjectedLockfile();
      const isCurrentAsync = async (repo: RushConfiguration, space: Subspace): Promise<boolean> =>
        (await createInstallManager(repo, space).prepareCommonTempForTestAsync(space, lockfile))
          .shrinkwrapIsUpToDate;
      expect(await isCurrentAsync(legacy, consumer)).toBe(true);
      expect(await isCurrentAsync(config, subspace)).toBe(false);
      subspace.getRepoState().refreshState(config, subspace, 'canary');
      expect(await isCurrentAsync(config, subspace)).toBe(false);
      // Removing the variants must not restore trust in the legacy default hash.
      expect(await isCurrentAsync(legacy, consumer)).toBe(false);
      subspace.getRepoState().refreshState(config, subspace);
      expect(await isCurrentAsync(config, subspace)).toBe(true);
      // After the variants are removed, one default update records the hash without the variant prefix.
      expect(await isCurrentAsync(legacy, consumer)).toBe(false);
      consumer.getRepoState().refreshState(legacy, consumer);
      expect(await isCurrentAsync(legacy, consumer)).toBe(true);
    });

    it.each([
      {
        pnpmVersion: '9.15.9',
        updated: 'canary',
        stale: undefined,
        settings: { 'shared-workspace-lockfile': false }
      },
      { pnpmVersion: '10.27.0', updated: undefined, stale: 'canary', settings: { 'save-lockfile': false } },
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
        const lockfile: PnpmShrinkwrapFile = getInjectedLockfile();
        consumer.getRepoState().refreshState(config, consumer);
        consumer.getRepoState().refreshState(config, consumer, 'canary');
        config.pnpmOptions.globalCatalogs!.default.semver = '~7.6.0';
        await config.pnpmOptions.updateGlobalCatalogsAsync(config.pnpmOptions.globalCatalogs);
        consumer.getRepoState().refreshState(config, consumer, updated);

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
            args: ['config', 'list', '--json'],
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
      subspace.getRepoState().refreshState(config, subspace);
      await subspace.getPnpmOptions()!.updateGlobalCatalogsAsync({ default: { react: '^19.0.0' } });
      configQuery.mockResolvedValue(configResult({ lockfile: false }));
      await expect(
        createInstallManager(config).prepareCommonTempForTestAsync(subspace, getShrinkwrapFile('catalog:'))
      ).rejects.toThrow('cannot disable the shared PNPM lockfile');
    });

    async function prepareInstalledSubspaceAsync(pnpmVersion?: string): Promise<{
      config: RushConfiguration;
      subspace: Subspace;
      installedLockfile: string;
    }> {
      const config: RushConfiguration = await prepareFixtureRepoAsync({ injected: true, pnpmVersion });
      const subspace: Subspace = config.getSubspace('consumer-subspace');
      const installedLockfile: string = `${subspace.getSubspaceTempFolderPath()}/node_modules/.pnpm/lock.yaml`;
      await FileSystem.writeFileAsync(installedLockfile, 'installed', { ensureFolderExists: true });
      await FileSystem.writeFileAsync(subspace.getTempShrinkwrapFilename(), 'wanted');
      await JsonFile.saveAsync({ variant: null }, config.currentVariantJsonFilePath);
      jest.spyOn(InstallHelpers, 'ensureLocalPackageManagerAsync').mockResolvedValue(undefined);
      return { config, subspace, installedLockfile };
    }

    it.each(['missing lockfile', 'outdated lockfile', 'successful check-only', 'store path mismatch'])(
      'preserves the installed variant, lockfiles and PNPM hook settings on a %s',
      async (scenario) => {
        const { config, subspace, installedLockfile } = await prepareInstalledSubspaceAsync();
        if (scenario !== 'outdated lockfile') {
          subspace.getRepoState().refreshState(config, subspace, 'canary');
        }
        // rush-pnpm loads these settings, so they must keep describing the installed variant.
        const pnpmfileSettings: string = `${subspace.getSubspaceTempFolderPath()}/pnpmfileSettings.json`;
        await FileSystem.writeFileAsync(pnpmfileSettings, '{ "installed": "default" }');
        const checkOnly: boolean = scenario === 'successful check-only';
        const manager: TestWorkspaceInstallManager = createInstallManager(config, subspace, 'canary', {
          allowShrinkwrapUpdates: false,
          checkOnly
        });
        if (scenario === 'missing lockfile') {
          await expect(manager.doInstallAsync()).rejects.toThrow(AlreadyReportedError);
        } else {
          await FileSystem.writeFileAsync(
            subspace.getCommittedShrinkwrapFilePath('canary'),
            installedInjectedLockfile
          );
          if (scenario === 'outdated lockfile') {
            await expect(manager.doInstallAsync()).rejects.toThrow(AlreadyReportedError);
          } else if (checkOnly) {
            await manager.doInstallAsync();
          } else {
            // The previous installation used another store, so its success marker is kept.
            const flag: string = `${subspace.getSubspaceTempFolderPath()}/last-install.flag`;
            await JsonFile.saveAsync(
              { packageManager: 'pnpm', storePath: `${config.rushJsonFolder}/store` },
              flag
            );
            await expect(manager.doInstallAsync()).rejects.toThrow('store path does not match');
            expect(await FileSystem.existsAsync(flag)).toBe(true);
          }
        }
        expect(await JsonFile.loadAsync(config.currentVariantJsonFilePath)).toEqual({ variant: null });
        expect(await FileSystem.readFileAsync(subspace.getTempShrinkwrapFilename())).toBe('wanted');
        expect(await FileSystem.readFileAsync(installedLockfile)).toBe('installed');
        expect(await FileSystem.readFileAsync(pnpmfileSettings)).toBe('{ "installed": "default" }');
      }
    );

    async function prepareVariantSwitchAsync(pnpmVersion: string = '12.24.0'): Promise<{
      config: RushConfiguration;
      subspace: Subspace;
      installedLockfile: string;
      flag: LastInstallFlag;
    }> {
      const fixture = await prepareInstalledSubspaceAsync(pnpmVersion);
      const { config, subspace } = fixture;
      subspace.getRepoState().refreshState(config, subspace, 'canary');
      await FileSystem.writeFileAsync(
        subspace.getCommittedShrinkwrapFilePath('canary'),
        installedInjectedLockfile
      );
      await FileSystem.writeFileAsync(subspace.getTempShrinkwrapPreinstallFilePath(), 'previous');
      const flag: LastInstallFlag = getCommonTempFlag(config, subspace);
      flag.mergeFromObject({ variant: null });
      await flag.createAsync();
      return { ...fixture, flag };
    }

    const patchHash = '44a465bcb3b0dca03df75f910d58d2e86889315cce0946e7454d39b6d61632b0';
    it.each([
      ['9.15.9', '{ hash: 46lhja5dudj25ymuv7xmv4h4by, path: patches/a.patch }'],
      ['10.27.0', `{ hash: ${patchHash}, path: patches/a.patch }`],
      ['11.29.0', patchHash],
      ['12.24.0', patchHash]
    ])(
      'checks the selected PNPM %s lockfile against shared patches, not local flags',
      async (version, record) => {
        const { config, subspace } = await prepareVariantSwitchAsync(version);
        const temp = subspace.getSubspaceTempFolderPath();
        const file = `${subspace.getSubspacePnpmPatchesFolderPath()}/a.patch`;
        subspace.getPnpmOptions()!.updateGlobalPatchedDependencies({ 'a@1.0.0': './patches/a.patch' });
        await FileSystem.writeFileAsync(
          subspace.getCommittedShrinkwrapFilePath('canary'),
          `${installedInjectedLockfile}\npatchedDependencies:\n  a@1.0.0: ${record}\n`
        );
        const check = (): Promise<void> =>
          createInstallManager(config, subspace, 'canary', {
            checkOnly: true,
            allowShrinkwrapUpdates: false
          }).doInstallAsync();
        await FileSystem.writeFileAsync(file, 'V2\n', { ensureFolderExists: true });
        await expect(check()).rejects.toThrow(AlreadyReportedError);
        await FileSystem.writeFileAsync(file, 'V1\r\n');
        await FileSystem.writeFileAsync(`${temp}/.pnpm-patch-refresh-canary.flag`, '{}');
        await check();
        subspace.getPnpmOptions()!.updateGlobalPatchedDependencies(undefined);
        await FileSystem.deleteFileAsync(`${temp}/.pnpm-patch-refresh-canary.flag`);
        await expect(check()).rejects.toThrow(AlreadyReportedError);
      }
    );

    it.each([
      ['9.15.9', '46lhja5dudj25ymuv7xmv4h4by'],
      ['10.27.0', patchHash]
    ])(
      'validates patches from the merged PNPM %s package.json before and after update',
      async (version, hash) => {
        const fixture = await prepareVariantSwitchAsync(version);
        const filename = fixture.subspace.getPnpmConfigFilePath();
        await JsonFile.saveAsync(
          {
            ...(await JsonFile.loadAsync(filename)),
            globalPatchedDependencies: { a: 'patches/a.patch', b: 'patches/overridden.patch' },
            unsupportedPackageJsonSettings: { pnpm: { patchedDependencies: { b: 'patches/b.patch' } } }
          },
          filename
        );
        const config = RushConfiguration.loadFromConfigurationFile(fixture.config.rushJsonFile);
        const subspace = config.getSubspace('consumer-subspace');
        const patches = subspace.getSubspacePnpmPatchesFolderPath();
        const lockfile = `${installedInjectedLockfile}\npatchedDependencies:
  a: { hash: ${hash}, path: patches/a.patch }
  b: { hash: ${hash}, path: patches/b.patch }
`;
        await FileSystem.writeFileAsync(subspace.getCommittedShrinkwrapFilePath('canary'), lockfile);
        for (const name of ['a', 'b']) {
          await FileSystem.writeFileAsync(`${patches}/${name}.patch`, 'V1\n', { ensureFolderExists: true });
        }
        const check = (): Promise<void> =>
          createInstallManager(config, subspace, 'canary', {
            checkOnly: true,
            allowShrinkwrapUpdates: false
          }).doInstallAsync();
        await check();
        const result = PnpmShrinkwrapFile.loadFromString(lockfile, { subspaceHasNoProjects: false });
        const terminal = new Terminal(new StringBufferTerminalProvider());
        result.validateShrinkwrapAfterUpdate(config, subspace, terminal);
        expect(subspace.getPnpmOptions()!.globalPatchedDependencies!.b).toBe('patches/overridden.patch');
        await FileSystem.writeFileAsync(`${patches}/b.patch`, 'V2\n');
        await expect(check()).rejects.toThrow(AlreadyReportedError);
        expect(() => result.validateShrinkwrapAfterUpdate(config, subspace, terminal)).toThrow(
          'outdated patches'
        );
      }
    );

    it('runs PNPM instead of skipping an install after recovering an interrupted command', async () => {
      const config: RushConfiguration = await prepareFixtureRepoAsync({ pnpmVersion: '10.27.0' });
      const subspace: Subspace = config.defaultSubspace;
      // Every file that a skip compares is older than the last install.
      jest.spyOn(Utilities, 'isFileTimestampCurrentAsync').mockResolvedValue(true);
      const manager: TestWorkspaceInstallManager = createInstallManager(config);
      await manager.restoreInterruptedCommandStateForTestAsync(subspace);
      expect(await manager.canSkipInstallForTestAsync(subspace)).toBe(true);
      // An interrupted approval can change the installation without changing any of those files.
      await JsonFile.saveAsync(
        { files: { 'pnpm-workspace.yaml': 'packages: []' } },
        `${subspace.getSubspaceTempFolderPath()}/rush-pnpm-rollback.json`
      );
      const recovering: TestWorkspaceInstallManager = createInstallManager(config);
      await recovering.restoreInterruptedCommandStateForTestAsync(subspace);
      expect(await recovering.canSkipInstallForTestAsync(subspace)).toBe(false);
    });

    it.each([false, true])(
      'recovers pending approvals before a real install (update: %s)',
      async (update) => {
        const { config, subspace } = await prepareVariantSwitchAsync('11.29.0');
        const temp = subspace.getSubspaceTempFolderPath();
        const journal = `${temp}/rush-pnpm-rollback.json`;
        const modules = 'node_modules/.modules.yaml';
        await JsonFile.saveAsync(
          { files: { 'pnpm-workspace.yaml': 'packages: []', [modules]: 'ignoredBuilds: [a]' } },
          journal
        );
        await FileSystem.writeFileAsync(`${temp}/${modules}`, 'ignoredBuilds: []');
        const install = (checkOnly: boolean): Promise<void> =>
          createInstallManager(config, subspace, 'canary', {
            checkOnly,
            allowShrinkwrapUpdates: !checkOnly && update
          }).doInstallAsync();
        await install(true);
        expect(await FileSystem.existsAsync(journal)).toBe(true);
        expect(await FileSystem.readFileAsync(`${temp}/${modules}`)).toBe('ignoredBuilds: []');
        // A later retry must not restore the older inputs over the regenerated ones.
        expect((await JsonFile.loadAsync(journal)).files).toEqual({
          'pnpm-workspace.yaml': await FileSystem.readFileAsync(`${temp}/pnpm-workspace.yaml`),
          [modules]: 'ignoredBuilds: [a]'
        });
        await expect(
          createInstallManager(config, subspace, 'canary', { rushPnpmContext: 'unlocked' }).doInstallAsync()
        ).rejects.toThrow('rush-pnpm command is running or was interrupted');
        expect(await FileSystem.existsAsync(journal)).toBe(true);
        jest.spyOn(Utilities, 'executeCommandWithRetryAsync').mockImplementation(async () => {
          expect(await FileSystem.existsAsync(journal)).toBe(false);
          await FileSystem.writeFileAsync(`${temp}/${modules}`, 'ignoredBuilds: [b]', {
            ensureFolderExists: true
          });
        });
        await install(false);
        expect(await FileSystem.existsAsync(journal)).toBe(false);
        expect(await FileSystem.readFileAsync(`${temp}/${modules}`)).toBe('ignoredBuilds: [b]');
      }
    );

    it.each([
      { name: 'the follow-up of the command', options: { rushPnpmContext: 'follow-up' as const } },
      { name: 'a check-only install', options: {} }
    ])(
      'records the regenerated settings with the previous catalogs of a catalog command for $name',
      async ({ options }) => {
        const { config, subspace } = await prepareVariantSwitchAsync('11.29.0');
        const temp = subspace.getSubspaceTempFolderPath();
        const journal = `${temp}/rush-pnpm-rollback.json`;
        await JsonFile.saveAsync(
          { files: { 'pnpm-workspace.yaml': 'catalog: { react: ^18.0.0 }\n' } },
          journal
        );
        await createInstallManager(config, subspace, 'canary', {
          checkOnly: true,
          ...options
        }).doInstallAsync();
        const yaml: typeof import('js-yaml') = await import('js-yaml');
        const settings = yaml.load(await FileSystem.readFileAsync(`${temp}/pnpm-workspace.yaml`)) as Record<
          string,
          unknown
        >;
        delete settings.catalog;
        delete settings.catalogs;
        // A failed follow-up keeps settings saved meanwhile, and a retry still synchronizes the catalogs.
        expect(yaml.load((await JsonFile.loadAsync(journal)).files['pnpm-workspace.yaml'])).toEqual({
          ...settings,
          catalog: { react: '^18.0.0' }
        });
      }
    );

    it.each([
      ['11.29.0', ['consumer']],
      ['12.24.0', []]
    ])(
      'restores pending approvals before reading the PNPM %s layout of a real install (filter: %j)',
      async (version, filter) => {
        const { config, subspace } = await prepareVariantSwitchAsync(version);
        const temp = subspace.getSubspaceTempFolderPath();
        const journal = `${temp}/rush-pnpm-rollback.json`;
        const modules = `${temp}/node_modules/.modules.yaml`;
        await JsonFile.saveAsync(
          {
            files: {
              'pnpm-workspace.yaml': 'packages: []',
              'node_modules/.modules.yaml': 'ignoredBuilds: [a]'
            }
          },
          journal
        );
        // An interrupted PNPM write.
        await FileSystem.writeFileAsync(modules, '{"layoutVersion": [', { ensureFolderExists: true });
        jest.spyOn(Utilities, 'executeCommandWithRetryAsync').mockImplementation(async () => {
          expect(await FileSystem.existsAsync(journal)).toBe(false);
        });
        // Without the restore, reading the installed layout fails to parse the interrupted write.
        await createInstallManager(config, subspace, 'canary', {
          pnpmFilterArgumentValues: filter
        }).doInstallAsync();
        expect(await FileSystem.existsAsync(journal)).toBe(false);
      }
    );

    it('recovers committed patch files before copying them for a real install', async () => {
      const { config, subspace } = await prepareVariantSwitchAsync('10.27.0');
      const temp = subspace.getSubspaceTempFolderPath();
      const journal = `${temp}/rush-pnpm-rollback.json`;
      const committed = subspace.getSubspacePnpmPatchesFolderPath();
      const shared = path.resolve(committed, 'x.patch');
      // One mapping refers to the committed file directly, and another to its generated copy.
      subspace.getPnpmOptions()!.updateGlobalPatchedDependencies({
        'a@1.0.0': path.relative(temp, shared).split(path.sep).join('/'),
        'a@1.0.1': 'patches/x.patch'
      });
      // PNPM deleted the shared file while removing a patch, and Rush was interrupted while publishing another.
      // An older Rush recorded the publication of z.patch without its contents, which changed since.
      await JsonFile.saveAsync(
        {
          files: { 'pnpm-workspace.yaml': 'packages: []' },
          protectedPatchFiles: { [shared]: 'shared' },
          publishingPatchFiles: ['y.patch', 'z.patch']
        },
        journal
      );
      // An interrupted write can leave its temporary file, which Rush keeps because another file can have its name.
      await FileSystem.writeFileAsync(`${committed}/y.patch.0123456789abcdef.tmp`, 'partial', {
        ensureFolderExists: true
      });
      await FileSystem.writeFileAsync(`${committed}/z.patch`, 'edited');
      jest.spyOn(Utilities, 'executeCommandWithRetryAsync').mockImplementation(async () => {
        expect(await FileSystem.readFolderItemNamesAsync(`${temp}/patches`)).toEqual([
          'x.patch',
          'y.patch.0123456789abcdef.tmp',
          'z.patch'
        ]);
        expect(await FileSystem.readFileAsync(`${temp}/patches/x.patch`)).toBe('shared');
        throw new Error('installed');
      });
      await expect(createInstallManager(config, subspace, 'canary').doInstallAsync()).rejects.toThrow(
        'installed'
      );
      expect(await FileSystem.readFolderItemNamesAsync(committed)).toEqual([
        'x.patch',
        'y.patch.0123456789abcdef.tmp',
        'z.patch'
      ]);
      expect(await FileSystem.readFileAsync(`${committed}/y.patch.0123456789abcdef.tmp`)).toBe('partial');
      expect(await FileSystem.existsAsync(journal)).toBe(false);
    });

    it('keeps patch edits through a clean update and clears only a published patch refresh', async () => {
      const { config, subspace, flag } = await prepareVariantSwitchAsync('11.29.0');
      const temp = subspace.getSubspaceTempFolderPath();
      const edits = `${temp}/node_modules/.pnpm_patches`;
      const installed = `${temp}/node_modules/b/index.js`;
      const rollback = `${temp}/rush-pnpm-rollback.json`;
      const marker = `${temp}/.pnpm-patch-refresh-canary.flag`;
      const defaultMarker = `${temp}/.pnpm-patch-refresh.flag`;
      await FileSystem.deleteFileAsync(flag.path);
      await FileSystem.writeFileAsync(marker, '');
      await FileSystem.writeFileAsync(defaultMarker, '');
      await FileSystem.writeFileAsync(`${edits}/state.json`, '{}', { ensureFolderExists: true });
      await FileSystem.writeFileAsync(`${edits}/b/index.js`, 'edit', { ensureFolderExists: true });
      await FileSystem.writeFileAsync(installed, 'installed', { ensureFolderExists: true });
      await JsonFile.saveAsync({ files: { 'pnpm-workspace.yaml': 'packages: []' } }, rollback);
      await FileSystem.writeFileAsync(
        subspace.getCommittedShrinkwrapFilePath('canary'),
        `${installedInjectedLockfile}\npatchedDependencies: { removed: obsolete }\n`
      );
      const command = jest
        .spyOn(Utilities, 'executeCommandWithRetryAsync')
        .mockRejectedValueOnce(new Error('install failed'))
        .mockResolvedValueOnce(undefined)
        .mockImplementation(async () =>
          FileSystem.writeFileAsync(subspace.getTempShrinkwrapFilename(), installedInjectedLockfile)
        );
      const update = (): Promise<void> => createInstallManager(config, subspace, 'canary').doInstallAsync();
      await expect(
        createInstallManager(config, subspace, 'canary', {
          checkOnly: true,
          allowShrinkwrapUpdates: false
        }).doInstallAsync()
      ).rejects.toThrow(AlreadyReportedError);
      // Regeneration doesn't restore pending approvals and can race a live rush-pnpm command.
      expect(await FileSystem.existsAsync(rollback)).toBe(true);
      configQuery.mockResolvedValue(configResult({ lockfile: false }));
      await expect(update()).rejects.toThrow('cannot disable the shared PNPM lockfile');
      configQuery.mockResolvedValue(configResult({}));
      expect(await FileSystem.existsAsync(marker)).toBe(true);
      expect(command).not.toHaveBeenCalled();
      await expect(update()).rejects.toThrow('install failed');
      expect(await FileSystem.existsAsync(marker)).toBe(true);
      expect(await FileSystem.existsAsync(installed)).toBe(false);
      expect(await FileSystem.readFileAsync(`${edits}/b/index.js`)).toBe('edit');
      const sync = jest.spyOn(Utilities, 'syncFile');
      await expect(update()).rejects.toThrow('PNPM left outdated patches');
      expect(await FileSystem.existsAsync(marker)).toBe(true);
      await update();
      expect(sync).toHaveBeenCalledWith(
        subspace.getTempShrinkwrapFilename(),
        subspace.getCommittedShrinkwrapFilePath('canary')
      );
      expect(await FileSystem.existsAsync(marker)).toBe(false);
      expect(await FileSystem.existsAsync(defaultMarker)).toBe(true);
      expect(await FileSystem.existsAsync(rollback)).toBe(false);
      expect(await FileSystem.readFileAsync(`${edits}/state.json`)).toBe('{}');
      expect(await FileSystem.readFileAsync(`${edits}/b/index.js`)).toBe('edit');
    });

    it.each(['fresh install', 'variant switch'])(
      'exposes the requested lockfiles to beforeInstall on a PNPM 12 %s',
      async (scenario) => {
        const { config, subspace } = await prepareVariantSwitchAsync();
        const wanted: string = subspace.getTempShrinkwrapFilename();
        const preinstall: string = subspace.getTempShrinkwrapPreinstallFilePath();
        if (scenario === 'fresh install') {
          await FileSystem.deleteFileAsync(wanted);
          await FileSystem.deleteFileAsync(preinstall);
        } else {
          await JsonFile.saveAsync(
            { nodeLinker: 'isolated', virtualStoreDir: '.pnpm', virtualStoreDirMaxLength: 60 },
            `${subspace.getSubspaceTempFolderPath()}/node_modules/.modules.yaml`
          );
        }
        const beforeInstallAsync = jest.fn(async () => {
          expect(await FileSystem.readFileAsync(wanted)).toBe(installedInjectedLockfile);
          expect(await FileSystem.readFileAsync(preinstall)).toBe(installedInjectedLockfile);
          expect(await JsonFile.loadAsync(config.currentVariantJsonFilePath)).toEqual({ variant: null });
        });
        const afterInstallAsync = jest.fn();
        jest.spyOn(Utilities, 'executeCommandWithRetryAsync').mockResolvedValue(undefined);
        await createInstallManager(config, subspace, 'canary', {
          allowShrinkwrapUpdates: false,
          beforeInstallAsync,
          afterInstallAsync
        }).doInstallAsync();
        expect(beforeInstallAsync).toHaveBeenCalledTimes(1);
        expect(afterInstallAsync).toHaveBeenCalledTimes(1);
        expect(configQuery).not.toHaveBeenCalledWith(
          expect.objectContaining({ command: config.packageManagerToolFilename })
        );
        expect(await FileSystem.readFileAsync(wanted)).toBe(installedInjectedLockfile);
        expect(await JsonFile.loadAsync(config.currentVariantJsonFilePath)).toEqual({ variant: 'canary' });
      }
    );

    it.each(['10.27.0', '12.24.0'])(
      'invalidates cached success flags restored by beforeInstall if PNPM %s fails',
      async (version) => {
        const { config, subspace, flag } = await prepareVariantSwitchAsync(version);
        const linkFlag: string = `${subspace.getSubspaceTempFolderPath()}/last-link.flag`;
        jest.spyOn(Utilities, 'executeCommandWithRetryAsync').mockRejectedValue(new Error('install failed'));
        const manager = createInstallManager(config, subspace, 'canary', {
          allowShrinkwrapUpdates: false,
          beforeInstallAsync: async () => {
            await flag.createAsync();
            await JsonFile.saveAsync({}, linkFlag);
          }
        });
        await expect(manager.doInstallAsync()).rejects.toThrow('install failed');
        expect(await FileSystem.existsAsync(flag.path)).toBe(false);
        expect(await FileSystem.existsAsync(linkFlag)).toBe(false);
      }
    );

    it.each([false, true])(
      'removes hard-linked bridges before a preflight cache restore (resolutionOnly=%s)',
      async (resolutionOnly) => {
        const { config, subspace, flag } = await prepareVariantSwitchAsync();
        flag.mergeFromObject({ variant: 'canary', pnpmLockfileTrackingVersion: '1' });
        await flag.createAsync();
        const bridge: string = `${subspace.getSubspaceTempFolderPath()}/node_modules/.pnpm/lib@1.0.0/node_modules/lib`;
        const source: string = `${tempFolderPath}/lib`;
        const sourceFile: string = `${source}/index.js`;
        const bridgeFile: string = `${bridge}/index.js`;
        await FileSystem.ensureFolderAsync(`${source}/node_modules`);
        await FileSystem.writeFileAsync(sourceFile, 'developer source');
        // pnpm-sync bridges each file with a hard link to the linked project's file.
        await FileSystem.createHardLinkAsync({ linkTargetPath: sourceFile, newLinkPath: bridgeFile });
        const link = { linkType: 'BridgePackage', linkedPackageName: 'lib', linkedPackagePath: source };
        const links: object[] = [{ ...link, affectedPnpmVirtualStoreFolderPaths: [bridge] }];
        await JsonFile.saveAsync(
          { fileVersion: 0, linksBySubspace: { [subspace.subspaceName]: links } },
          `${config.commonTempFolder}/rush-hotlink-state.json`
        );
        const install = jest.spyOn(Utilities, 'executeCommandWithRetryAsync').mockImplementation(async () => {
          expect(await FileSystem.readFileAsync(bridgeFile)).toBe('restored');
        });
        await createInstallManager(config, subspace, 'canary', {
          allowShrinkwrapUpdates: false,
          resolutionOnly,
          beforeInstallAsync: async () => {
            expect(await FileSystem.existsAsync(bridge)).toBe(false);
            // Restore the cached package at the same path, as Node's file APIs would.
            await FileSystem.writeFileAsync(bridgeFile, 'restored', { ensureFolderExists: true });
          }
        }).doInstallAsync();
        expect(install).toHaveBeenCalledTimes(1);
        expect(await FileSystem.readFileAsync(sourceFile)).toBe('developer source');
        expect(await FileSystem.readFileAsync(bridgeFile)).toBe('restored');
        expect(await FileSystem.existsAsync(flag.path)).toBe(!resolutionOnly);
        expect(
          HotlinkManager.loadFromRushConfiguration(config).hasAnyHotlinksInSubspace(subspace.subspaceName)
        ).toBe(false);
      }
    );

    it('purges hotlinks before beforeInstall when the installation has no preflight', async () => {
      const { config, subspace } = await prepareVariantSwitchAsync('10.27.0');
      const order: string[] = [];
      jest.spyOn(HotlinkManager.prototype, 'hasAnyHotlinksInSubspace').mockReturnValue(true);
      jest.spyOn(HotlinkManager.prototype, 'purgeLinksAsync').mockImplementation(async () => {
        order.push('purge');
        return true;
      });
      jest.spyOn(Utilities, 'executeCommandWithRetryAsync').mockImplementation(async () => {
        order.push('install');
      });
      await createInstallManager(config, subspace, 'canary', {
        allowShrinkwrapUpdates: false,
        beforeInstallAsync: async () => {
          order.push('hook');
        }
      }).doInstallAsync();
      expect(order).toEqual(['purge', 'hook', 'install']);
    });

    it.each(['throwing hook', 'resolution-only', 'resolution-only without cached flags'])(
      'does not restore old success flags over modules restored by a hook: %s',
      async (scenario) => {
        const resolutionOnly: boolean = scenario !== 'throwing hook';
        const { config, subspace, flag } = await prepareVariantSwitchAsync(
          resolutionOnly ? '10.27.0' : '12.24.0'
        );
        const temp: string = subspace.getSubspaceTempFolderPath();
        const linkFlag: string = `${temp}/last-link.flag`;
        await JsonFile.saveAsync({}, linkFlag);
        const install = jest.spyOn(Utilities, 'executeCommandWithRetryAsync').mockResolvedValue(undefined);
        const result: Promise<void> = createInstallManager(config, subspace, 'canary', {
          allowShrinkwrapUpdates: false,
          resolutionOnly,
          beforeInstallAsync: async () => {
            if (scenario === 'resolution-only without cached flags') {
              await FileSystem.moveAsync({
                sourcePath: `${temp}/node_modules`,
                destinationPath: `${temp}/previous-modules`
              });
              await FileSystem.ensureFolderAsync(`${temp}/node_modules`);
            } else {
              await flag.createAsync();
              await JsonFile.saveAsync({}, linkFlag);
            }
            if (!resolutionOnly) {
              throw new Error('hook failed');
            }
          }
        }).doInstallAsync();
        await (resolutionOnly ? result : expect(result).rejects.toThrow('hook failed'));
        expect(install).toHaveBeenCalledTimes(resolutionOnly ? 1 : 0);
        expect(await FileSystem.readFileAsync(subspace.getTempShrinkwrapFilename())).toBe('wanted');
        expect(await FileSystem.existsAsync(flag.path)).toBe(false);
        expect(await FileSystem.existsAsync(linkFlag)).toBe(false);
      }
    );

    it.each([true, false])(
      'invalidates both flags when a hook overwrites a nested package file (throws=%s)',
      async (throws) => {
        const { config, subspace, flag } = await prepareVariantSwitchAsync('10.27.0');
        const temp = subspace.getSubspaceTempFolderPath();
        const linkFlag = `${temp}/last-link.flag`;
        await JsonFile.saveAsync({}, linkFlag);
        const nestedFile = `${temp}/node_modules/.pnpm/foo@1.0.0/node_modules/foo/index.js`;
        await FileSystem.writeFileAsync(nestedFile, 'previous', { ensureFolderExists: true });
        jest.spyOn(Utilities, 'executeCommandWithRetryAsync').mockResolvedValue(undefined);
        const result: Promise<void> = createInstallManager(config, subspace, 'canary', {
          allowShrinkwrapUpdates: false,
          resolutionOnly: true,
          beforeInstallAsync: async () => {
            await FileSystem.writeFileAsync(nestedFile, 'modified');
            if (throws) {
              throw new Error('cache restore failed');
            }
          }
        }).doInstallAsync();
        await (throws ? expect(result).rejects.toThrow('cache restore failed') : result);
        expect(await FileSystem.readFileAsync(subspace.getTempShrinkwrapFilename())).toBe('wanted');
        expect(await FileSystem.existsAsync(flag.path)).toBe(false);
        expect(await FileSystem.existsAsync(linkFlag)).toBe(false);
      }
    );

    it.each(['rejected', 'changed', 'accepted'])(
      'validates a filtered PNPM 12.15 lockfile before publishing or cleaning the install: %s',
      async (outcome) => {
        const config = await prepareFixtureRepoAsync({ pnpmVersion: '12.15.0' });
        const subspace = config.defaultSubspace;
        const temp = subspace.getSubspaceTempFolderPath();
        const wanted = subspace.getTempShrinkwrapFilename();
        const preinstall = subspace.getTempShrinkwrapPreinstallFilePath();
        const installed = `${temp}/node_modules/.pnpm/lock.yaml`;
        const linkFlag = `${temp}/last-link.flag`;
        const requested = getShrinkwrapText('catalog:');
        subspace.getRepoState().refreshState(config, subspace);
        await FileSystem.writeFileAsync(subspace.getCommittedShrinkwrapFilePath(), requested);
        await FileSystem.writeFileAsync(wanted, 'wanted');
        await FileSystem.writeFileAsync(preinstall, 'previous');
        await FileSystem.writeFileAsync(installed, 'installed', { ensureFolderExists: true });
        await JsonFile.saveAsync({ variant: 'canary' }, config.currentVariantJsonFilePath);
        const flag = getCommonTempFlag(config, subspace);
        flag.mergeFromObject({ variant: 'canary' });
        await flag.createAsync();
        await JsonFile.saveAsync({}, linkFlag);
        jest.spyOn(InstallHelpers, 'ensureLocalPackageManagerAsync').mockResolvedValue(undefined);
        jest.spyOn(HotlinkManager.prototype, 'hasAnyHotlinksInSubspace').mockReturnValue(true);
        const purge = jest.spyOn(HotlinkManager.prototype, 'purgeLinksAsync').mockResolvedValue(true);
        const run = jest
          .spyOn(Utilities, 'executeCommandWithRetryAsync')
          .mockImplementation(async ({ args }) => {
            if (args.includes('--lockfile-only')) {
              expect(args).not.toContain('--filter');
              expect(await FileSystem.readFileAsync(wanted)).toBe(requested);
              expect(await FileSystem.readFileAsync(installed)).toBe('installed');
              expect(await JsonFile.loadAsync(config.currentVariantJsonFilePath)).toEqual({
                variant: 'canary'
              });
              expect(purge).not.toHaveBeenCalled();
              if (outcome === 'rejected') {
                throw new Error('stale manifest');
              } else if (outcome === 'changed') {
                await FileSystem.writeFileAsync(wanted, `${requested}\n`);
              }
            } else {
              expect(args).toContain('--ignore-manifest-check');
              expect(args.slice(-2)).toEqual(['--filter', 'c']);
              expect(purge).toHaveBeenCalledTimes(1);
              expect(await FileSystem.existsAsync(installed)).toBe(false);
            }
          });
        const result = createInstallManager(config, subspace, undefined, {
          allowShrinkwrapUpdates: false,
          pnpmFilterArgumentValues: ['c'],
          selectedProjects: new Set([config.getProjectByName('c')!])
        }).doInstallAsync();
        if (outcome === 'accepted') {
          await result;
          expect(run).toHaveBeenCalledTimes(2);
          expect(await JsonFile.loadAsync(config.currentVariantJsonFilePath)).toEqual({ variant: null });
        } else {
          await expect(result).rejects.toThrow(
            outcome === 'rejected' ? 'stale manifest' : 'lockfile changed'
          );
          expect(run).toHaveBeenCalledTimes(1);
          expect(purge).not.toHaveBeenCalled();
          expect(await FileSystem.readFileAsync(wanted)).toBe('wanted');
          expect(await FileSystem.readFileAsync(preinstall)).toBe('previous');
          expect(await FileSystem.readFileAsync(installed)).toBe('installed');
          expect(await flag.isValidAsync()).toBe(true);
          expect(await JsonFile.loadAsync(linkFlag)).toEqual({});
          expect(await JsonFile.loadAsync(config.currentVariantJsonFilePath)).toEqual({ variant: 'canary' });
        }
      }
    );

    it('waits for the running installation before reporting a project impact graph failure', async () => {
      const { config, subspace, flag } = await prepareVariantSwitchAsync();
      jest.replaceProperty(config.experimentsConfiguration, 'configuration', {
        ...config.experimentsConfiguration.configuration,
        generateProjectImpactGraphDuringRushUpdate: true
      });
      const [installStarted, markStarted] = Async.getSignal();
      let installFinished: boolean = false;
      jest.spyOn(Utilities, 'executeCommandWithRetryAsync').mockImplementation(async () => {
        markStarted();
        await new Promise<void>((resolve) => setImmediate(resolve));
        installFinished = true;
      });
      jest.spyOn(ProjectImpactGraphGenerator.prototype, 'generateAsync').mockImplementation(async () => {
        await installStarted;
        throw new Error('graph write failed');
      });
      await expect(createInstallManager(config, subspace, 'canary').doInstallAsync()).rejects.toThrow(
        'graph write failed'
      );
      expect(installFinished).toBe(true);
      expect(await FileSystem.existsAsync(flag.path)).toBe(false);
    });

    it('does not publish the new variant or replace lockfiles if the success flag cannot be cleared', async () => {
      const { config, subspace, installedLockfile, flag } = await prepareVariantSwitchAsync();
      jest.spyOn(LastInstallFlag.prototype, 'clearAsync').mockRejectedValueOnce(new Error('flag locked'));
      const manager: TestWorkspaceInstallManager = createInstallManager(config, subspace, 'canary', {
        allowShrinkwrapUpdates: false
      });

      await expect(manager.doInstallAsync()).rejects.toThrow('flag locked');
      expect(await flag.isValidAsync()).toBe(true);
      expect(await JsonFile.loadAsync(config.currentVariantJsonFilePath)).toEqual({ variant: null });
      expect(await FileSystem.readFileAsync(subspace.getTempShrinkwrapFilename())).toBe('wanted');
      expect(await FileSystem.readFileAsync(subspace.getTempShrinkwrapPreinstallFilePath())).toBe('previous');
      expect(await FileSystem.readFileAsync(installedLockfile)).toBe('installed');
    });

    it('invalidates the previous installation before a full update can fail saving the variant', async () => {
      const { config, subspace, flag } = await prepareVariantSwitchAsync();
      const saveAsync = JsonFile.saveAsync.bind(JsonFile);
      jest.spyOn(JsonFile, 'saveAsync').mockImplementation(async (data, filename, options) => {
        if (filename === config.currentVariantJsonFilePath) {
          throw new Error('variant locked');
        }
        return saveAsync(data, filename, options);
      });
      const manager: TestWorkspaceInstallManager = createInstallManager(config, subspace, 'canary', {
        fullUpgrade: true
      });

      await expect(manager.doInstallAsync()).rejects.toThrow('variant locked');
      expect(await FileSystem.existsAsync(flag.path)).toBe(false);
    });

    it.each([
      'install',
      'update --full',
      'install with cached modules restored by a hook',
      'PNPM 10 private links',
      'missing marker with PNPM 10 private links',
      'restored PNPM 10 private links',
      'restored PNPM 10 private links with a stale global flag'
    ])(
      'preserves the previous installation when PNPM 12 refuses an external store resize during %s',
      async (command) => {
        const { config, subspace, installedLockfile, flag } = await prepareVariantSwitchAsync();
        const temp: string = subspace.getSubspaceTempFolderPath();
        const privateLinks = command.includes('private links');
        const missingMarker = command.startsWith('missing marker');
        const store: string = privateLinks ? `${temp}/store/links` : `${temp}/external`;
        await FileSystem.ensureFolderAsync(`${store}/old-package`);
        const restoreModules: boolean = command.includes('restored');
        const writeManifestAsync = async (): Promise<void> => {
          await JsonFile.saveAsync(
            {
              nodeLinker: 'isolated',
              virtualStoreDir: store,
              virtualStoreDirMaxLength: 60,
              ...(privateLinks && { packageManager: 'pnpm@10.27.0', storeDir: `${temp}/store` })
            },
            `${temp}/node_modules/.modules.yaml`
          );
        };
        if (privateLinks) {
          flag.mergeFromObject({ packageManagerVersion: '10.27.0' });
          await flag.createAsync();
        }
        if (!restoreModules) {
          await writeManifestAsync();
        }
        const previousFlag: string = await FileSystem.readFileAsync(flag.path);
        if (missingMarker) {
          await FileSystem.deleteFileAsync(flag.path);
        }
        const install = jest.spyOn(Utilities, 'executeCommandWithRetryAsync').mockResolvedValue(undefined);
        const fullUpgrade: boolean = command === 'update --full' || (privateLinks && !restoreModules);
        const settings: Record<string, unknown> = {
          virtualStoreDir: store,
          virtualStoreDirMaxLength: fullUpgrade ? 120 : 60,
          enableGlobalVirtualStore: false
        };
        configQuery.mockImplementation(async ({ args }) =>
          args[1] === 'get' ? JSON.stringify(settings[args[3]]) : configResult({})
        );
        const manager: TestWorkspaceInstallManager = createInstallManager(config, subspace, 'canary', {
          allowShrinkwrapUpdates: fullUpgrade,
          fullUpgrade,
          beforeInstallAsync: fullUpgrade
            ? undefined
            : async () => {
                if (restoreModules) {
                  await writeManifestAsync();
                }
                if (command.endsWith('stale global flag')) {
                  // A flag from another PNPM version doesn't describe the restored layout.
                  await JsonFile.saveAsync(
                    {
                      packageManager: 'pnpm',
                      packageManagerVersion: '10.26.0',
                      pnpmGlobalVirtualStore: true
                    },
                    flag.path
                  );
                }
                expect(await JsonFile.loadAsync(config.currentVariantJsonFilePath)).toEqual({
                  variant: null
                });
                expect(await FileSystem.readFileAsync(subspace.getTempShrinkwrapFilename())).toBe(
                  installedInjectedLockfile
                );
                settings.virtualStoreDirMaxLength = 120;
              }
        });

        await expect(manager.doInstallAsync()).rejects.toThrow('virtualStoreDirMaxLength from 60 to 120');
        expect(install).not.toHaveBeenCalled();
        expect(await JsonFile.loadAsync(config.currentVariantJsonFilePath)).toEqual({ variant: null });
        if (!fullUpgrade || missingMarker) {
          expect(await FileSystem.existsAsync(flag.path)).toBe(false);
        } else {
          expect(await FileSystem.readFileAsync(flag.path)).toBe(previousFlag);
        }
        expect(await FileSystem.readFileAsync(subspace.getTempShrinkwrapFilename())).toBe('wanted');
        expect(await FileSystem.readFileAsync(subspace.getTempShrinkwrapPreinstallFilePath())).toBe(
          'previous'
        );
        expect(await FileSystem.readFileAsync(installedLockfile)).toBe('installed');
      }
    );

    it.each([
      { replace: true, restoredLength: 120, allowed: true },
      { replace: true, restoredLength: 60, allowed: false },
      { replace: false, restoredLength: 120, allowed: false }
    ])(
      'validates the directory still at the external store path after a hook: %j',
      async ({ replace, restoredLength, allowed }) => {
        const { config, subspace } = await prepareVariantSwitchAsync();
        const temp = subspace.getSubspaceTempFolderPath();
        const store = `${temp}/external`;
        const writeManifestAsync = async (virtualStoreDirMaxLength: number): Promise<void> => {
          await JsonFile.saveAsync(
            { nodeLinker: 'isolated', virtualStoreDir: store, virtualStoreDirMaxLength },
            `${temp}/node_modules/.modules.yaml`
          );
        };
        await FileSystem.ensureFolderAsync(`${store}/old-package`);
        await writeManifestAsync(60);
        const settings: Record<string, unknown> = {
          virtualStoreDir: store,
          virtualStoreDirMaxLength: 120,
          enableGlobalVirtualStore: false
        };
        configQuery.mockImplementation(async ({ args }) => JSON.stringify(settings[args[3]]));
        const install = jest.spyOn(Utilities, 'executeCommandWithRetryAsync').mockResolvedValue(undefined);
        const result = createInstallManager(config, subspace, 'canary', {
          allowShrinkwrapUpdates: false,
          beforeInstallAsync: async () => {
            if (replace) {
              await FileSystem.moveAsync({ sourcePath: store, destinationPath: `${store}.old` });
            }
            await FileSystem.ensureFolderAsync(`${store}/cached-package`);
            await writeManifestAsync(restoredLength);
          }
        }).doInstallAsync();
        await (allowed ? result : expect(result).rejects.toThrow('virtualStoreDirMaxLength from 60 to 120'));
        expect(install).toHaveBeenCalledTimes(allowed ? 1 : 0);
      }
    );

    it('uses the PNPM 10 global store flag restored by a hook without leaving it on disk', async () => {
      const { config, subspace, flag } = await prepareVariantSwitchAsync();
      const temp = subspace.getSubspaceTempFolderPath();
      const store = `${temp}/store/links`;
      await FileSystem.ensureFolderAsync(`${store}/cached-package`);
      const settings: Record<string, unknown> = {
        virtualStoreDir: store,
        virtualStoreDirMaxLength: 120,
        enableGlobalVirtualStore: false
      };
      configQuery.mockImplementation(async ({ args }) => JSON.stringify(settings[args[3]]));
      const install = jest.spyOn(Utilities, 'executeCommandWithRetryAsync').mockImplementation(async () => {
        expect(await FileSystem.existsAsync(flag.path)).toBe(false);
      });
      await createInstallManager(config, subspace, 'canary', {
        allowShrinkwrapUpdates: false,
        beforeInstallAsync: async () => {
          await JsonFile.saveAsync(
            {
              packageManager: 'pnpm@10.27.0',
              nodeLinker: 'isolated',
              storeDir: `${temp}/store`,
              virtualStoreDir: store,
              virtualStoreDirMaxLength: 60
            },
            `${temp}/node_modules/.modules.yaml`
          );
          flag.mergeFromObject({ packageManagerVersion: '10.27.0', pnpmGlobalVirtualStore: true });
          await flag.createAsync();
        }
      }).doInstallAsync();
      expect(install).toHaveBeenCalledTimes(1);
      expect(await flag.tryLoadStateAsync()).toMatchObject({ packageManagerVersion: '12.24.0' });
    });

    it('keeps the installed packages, variant and build inputs after resolving another variant', async () => {
      const { config, subspace, installedLockfile } = await prepareInstalledSubspaceAsync();
      const project = config.getProjectByName('catalog-consumer')!;
      const fingerprint: string = `${project.projectRushTempFolder}/shrinkwrap-deps.json`;
      const syncFile: string = `${project.projectFolder}/node_modules/.pnpm-sync.json`;
      await FileSystem.writeFileAsync(fingerprint, 'default dependencies', { ensureFolderExists: true });
      await JsonFile.saveAsync({ version: 'previous' }, syncFile, { ensureFolderExists: true });
      jest.replaceProperty(config.experimentsConfiguration, 'configuration', {
        ...config.experimentsConfiguration.configuration,
        usePnpmSyncForInjectedDependencies: true
      });
      subspace.getRepoState().refreshState(config, subspace, 'canary');
      await FileSystem.writeFileAsync(
        subspace.getCommittedShrinkwrapFilePath('canary'),
        installedInjectedLockfile
      );
      const install = jest.spyOn(Utilities, 'executeCommandWithRetryAsync').mockResolvedValue(undefined);
      const afterInstallAsync = jest.fn();

      // Without a success marker, a real installation would start from a clean node_modules folder.
      await createInstallManager(config, subspace, 'canary', {
        allowShrinkwrapUpdates: false,
        resolutionOnly: true,
        afterInstallAsync
      }).doInstallAsync();

      expect(install).toHaveBeenCalledTimes(1);
      expect(install.mock.calls[0][0].args).toContain('--resolution-only');
      expect(afterInstallAsync).not.toHaveBeenCalled();
      expect(await FileSystem.readFileAsync(subspace.getTempShrinkwrapFilename())).toBe('wanted');
      expect(await FileSystem.existsAsync(subspace.getTempShrinkwrapPreinstallFilePath())).toBe(false);
      expect(await FileSystem.readFileAsync(installedLockfile)).toBe('installed');
      expect(await FileSystem.readFileAsync(fingerprint)).toBe('default dependencies');
      expect(await JsonFile.loadAsync(syncFile)).toEqual({ version: 'previous' });
      const temp: string = subspace.getSubspaceTempFolderPath();
      expect(await FileSystem.existsAsync(`${temp}/last-link.flag`)).toBe(false);
      expect(await JsonFile.loadAsync(config.currentVariantJsonFilePath)).toEqual({ variant: null });
      expect(await FileSystem.existsAsync(`${temp}/last-install.flag`)).toBe(false);
    });

    it.each(['success', 'failure'])(
      'restores the installed lockfiles after resolution-only %s for a different variant',
      async (outcome) => {
        const { config, subspace, flag } = await prepareVariantSwitchAsync('10.27.0');
        const wanted: string = subspace.getTempShrinkwrapFilename();
        const preinstall: string = subspace.getTempShrinkwrapPreinstallFilePath();
        const linkFlag: string = `${subspace.getSubspaceTempFolderPath()}/last-link.flag`;
        const pnpmfileSettings: string = `${subspace.getSubspaceTempFolderPath()}/pnpmfileSettings.json`;
        await JsonFile.saveAsync({}, linkFlag);
        await FileSystem.writeFileAsync(pnpmfileSettings, '{ "installed": "default" }');
        jest.spyOn(Utilities, 'executeCommandWithRetryAsync').mockImplementation(async () => {
          expect(await FileSystem.existsAsync(flag.path)).toBe(false);
          expect(await FileSystem.existsAsync(linkFlag)).toBe(false);
          expect(await FileSystem.readFileAsync(wanted)).toBe(installedInjectedLockfile);
          expect(await FileSystem.readFileAsync(preinstall)).toBe(installedInjectedLockfile);
          expect(await JsonFile.loadAsync(pnpmfileSettings)).not.toHaveProperty('installed');
          await FileSystem.writeFileAsync(wanted, 'diagnostic resolution');
          if (outcome === 'failure') {
            throw new Error('resolution failed');
          }
        });
        const resolution: Promise<void> = createInstallManager(config, subspace, 'canary', {
          allowShrinkwrapUpdates: false,
          resolutionOnly: true
        }).doInstallAsync();
        await (outcome === 'failure' ? expect(resolution).rejects.toThrow('resolution failed') : resolution);
        expect(await FileSystem.readFileAsync(wanted)).toBe('wanted');
        expect(await FileSystem.readFileAsync(preinstall)).toBe('previous');
        expect(await FileSystem.readFileAsync(pnpmfileSettings)).toBe('{ "installed": "default" }');
        expect(await flag.isValidAsync()).toBe(true);
        expect(await JsonFile.loadAsync(linkFlag)).toEqual({});
      }
    );

    it.each(['failed', 'succeeded'])(
      'reports an incomplete rollback without restoring success flags after the hook %s',
      async (outcome) => {
        const { config, subspace, flag } = await prepareVariantSwitchAsync('10.27.0');
        const wanted: string = subspace.getTempShrinkwrapFilename();
        const linkFlag: string = `${subspace.getSubspaceTempFolderPath()}/last-link.flag`;
        await JsonFile.saveAsync({}, linkFlag);
        const install = jest.spyOn(Utilities, 'executeCommandWithRetryAsync').mockResolvedValue(undefined);
        const terminalProvider: StringBufferTerminalProvider = new StringBufferTerminalProvider();
        const resolution: Promise<void> = createInstallManager(config, subspace, 'canary', {
          allowShrinkwrapUpdates: false,
          resolutionOnly: true,
          terminal: new Terminal(terminalProvider),
          beforeInstallAsync: async () => {
            // A directory at the destination prevents rollback on Windows and POSIX.
            await FileSystem.deleteFileAsync(wanted);
            await FileSystem.ensureFolderAsync(wanted);
            if (outcome === 'failed') {
              throw new Error('hook failed');
            }
          }
        }).doInstallAsync();
        await expect(resolution).rejects.toThrow(outcome === 'failed' ? 'hook failed' : AlreadyReportedError);
        expect(terminalProvider.getErrorOutput()).toContain(path.resolve(wanted));
        expect(terminalProvider.getErrorOutput()).toContain('Run "rush install --purge"');
        expect(await FileSystem.existsAsync(flag.path)).toBe(false);
        expect(await FileSystem.existsAsync(linkFlag)).toBe(false);
        await FileSystem.deleteFolderAsync(wanted);
        await createInstallManager(config, subspace, 'canary', {
          allowShrinkwrapUpdates: false
        }).doInstallAsync();
        expect(install).toHaveBeenCalledTimes(outcome === 'failed' ? 1 : 2);
        expect(await FileSystem.existsAsync(flag.path)).toBe(true);
        expect(await FileSystem.readFileAsync(wanted)).toBe(installedInjectedLockfile);
      }
    );

    it.each(['before', 'during'])(
      'preserves the installed variant and lockfiles when writes are disabled %s the full update hook',
      async (when) => {
        const { config, subspace, installedLockfile } = await prepareInstalledSubspaceAsync();
        const preinstall: string = subspace.getTempShrinkwrapPreinstallFilePath();
        await FileSystem.writeFileAsync(preinstall, 'previous');
        jest.spyOn(HotlinkManager.prototype, 'hasAnyHotlinksInSubspace').mockReturnValue(true);
        const purge = jest.spyOn(HotlinkManager.prototype, 'purgeLinksAsync').mockResolvedValue(true);
        if (when === 'before') {
          configQuery.mockResolvedValue(configResult({ lockfile: false }));
        }
        const beforeInstallAsync = jest.fn(async () => {
          const wanted: string = subspace.getTempShrinkwrapFilename();
          expect(await FileSystem.existsAsync(wanted)).toBe(false);
          expect(await FileSystem.readFileAsync(preinstall)).toBe('previous');
          // A cache restore can bring back both lockfiles, but the update must still resolve from scratch.
          await FileSystem.writeFileAsync(wanted, 'cached wanted');
          await FileSystem.writeFileAsync(preinstall, 'cached preinstall');
          configQuery.mockImplementation(async () => {
            expect(await FileSystem.existsAsync(wanted)).toBe(false);
            return configResult({ lockfile: false });
          });
        });

        await expect(
          createInstallManager(config, subspace, 'canary', {
            fullUpgrade: true,
            beforeInstallAsync
          }).doInstallAsync()
        ).rejects.toThrow('cannot disable the shared PNPM lockfile');

        expect(beforeInstallAsync).toHaveBeenCalledTimes(when === 'before' ? 0 : 1);
        expect(purge).toHaveBeenCalledTimes(when === 'before' ? 0 : 1);
        expect(await config.getCurrentlyInstalledVariantAsync()).toBeUndefined();
        expect(await JsonFile.loadAsync(config.currentVariantJsonFilePath)).toEqual({ variant: null });
        expect(await FileSystem.readFileAsync(subspace.getTempShrinkwrapFilename())).toBe('wanted');
        expect(await FileSystem.readFileAsync(preinstall)).toBe('previous');
        expect(await FileSystem.readFileAsync(installedLockfile)).toBe('installed');
      }
    );

    it.each([
      ['with', '10.12.1'],
      ['without', '8.15.9']
    ])(
      'resolves a full update from scratch after beforeInstall restores cached lockfiles %s a preflight',
      async (description, pnpmVersion) => {
        const { config, subspace, installedLockfile } = await prepareInstalledSubspaceAsync(pnpmVersion);
        const wanted: string = subspace.getTempShrinkwrapFilename();
        const preinstall: string = subspace.getTempShrinkwrapPreinstallFilePath();
        await FileSystem.writeFileAsync(preinstall, 'previous');
        const install = jest.spyOn(Utilities, 'executeCommandWithRetryAsync').mockImplementation(async () => {
          expect(await FileSystem.existsAsync(wanted)).toBe(false);
          expect(await FileSystem.existsAsync(installedLockfile)).toBe(false);
          expect(await FileSystem.readFileAsync(preinstall)).toBe('cached preinstall');
          await FileSystem.writeFileAsync(wanted, installedInjectedLockfile);
        });
        await createInstallManager(config, subspace, 'canary', {
          fullUpgrade: true,
          beforeInstallAsync: async () => {
            expect(await FileSystem.readFileAsync(preinstall)).toBe('previous');
            await FileSystem.writeFileAsync(wanted, 'cached wanted');
            await FileSystem.writeFileAsync(preinstall, 'cached preinstall');
            await FileSystem.writeFileAsync(installedLockfile, 'cached installed');
          }
        }).doInstallAsync();
        expect(install).toHaveBeenCalledTimes(1);
        expect(await FileSystem.existsAsync(`${wanted}.rush-backup`)).toBe(false);
        expect(await FileSystem.existsAsync(`${preinstall}.rush-backup`)).toBe(false);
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
      consumer.getRepoState().refreshState(config, consumer);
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
      subspace.getRepoState().refreshState(config, subspace);
      return config;
    }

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
          createInstallManager(config).prepareCommonTempForTestAsync(subspace, getShrinkwrapFile('18.3.1'))
        ).resolves.toEqual({ shrinkwrapIsUpToDate: true, shrinkwrapWarnings: [] });
        expect(configQuery).not.toHaveBeenCalled();

        configQuery.mockResolvedValue(configResult({ lockfile: false }));
        // An ordinary dependency edit with an existing lockfile
        await expect(
          createInstallManager(config).prepareCommonTempForTestAsync(subspace, getShrinkwrapFile('18.2.0'))
        ).rejects.toThrow('cannot disable the shared PNPM lockfile');
        await expect(
          createInstallManager(config, subspace, undefined, {
            fullUpgrade: full
          }).prepareCommonTempForTestAsync(subspace)
        ).rejects.toThrow('cannot disable the shared PNPM lockfile');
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
        const prepareAsync = (
          selected: string | undefined
        ): Promise<{ shrinkwrapIsUpToDate: boolean; shrinkwrapWarnings: string[] }> =>
          createInstallManager(reloaded, subspace, selected).prepareCommonTempForTestAsync(
            subspace,
            getShrinkwrapFile('18.3.1')
          );
        const current: object = { shrinkwrapIsUpToDate: true, shrinkwrapWarnings: [] };
        await expect(prepareAsync(sibling)).resolves.toEqual(current);
        await expect(prepareAsync(variant)).resolves.toEqual({
          shrinkwrapIsUpToDate: false,
          shrinkwrapWarnings: [expect.stringContaining('still tracks injected dependencies')]
        });
        subspace.getRepoState().refreshState(reloaded, subspace, variant);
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

      const shrinkwrapFile: PnpmShrinkwrapFile = getShrinkwrapFile(reactSpecifier);
      const setCatalogAsync = async (react: string | undefined): Promise<void> => {
        await subspace
          .getPnpmOptions()!
          .updateGlobalCatalogsAsync(react ? { default: { react } } : undefined);
      };

      await setCatalogAsync(before);
      subspace.getRepoState().refreshState(rushConfiguration, subspace);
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
          const lockfile = PnpmShrinkwrapFile.loadFromString(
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
      subspace.getRepoState().refreshState(configuration, subspace);
      const manager = createInstallManager(configuration, subspace, undefined, {
        allowShrinkwrapUpdates: false
      });
      const recordedSettings = new Set([expected, false, true, undefined]);
      for (const recorded of recordedSettings) {
        const lockfile = PnpmShrinkwrapFile.loadFromString(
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
        configuration.defaultSubspace
          .getRepoState()
          .refreshState(configuration, configuration.defaultSubspace);
        const lockfile = PnpmShrinkwrapFile.loadFromString(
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
      configuration.defaultSubspace.getRepoState().refreshState(configuration, configuration.defaultSubspace);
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
        const lockfile = PnpmShrinkwrapFile.loadFromString(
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
        subspace.getRepoState().refreshState(configuration, subspace);
        const manager = createInstallManager(configuration, subspace, undefined, {
          allowShrinkwrapUpdates: false
        });
        for (const specifier of [expected, last]) {
          // PNPM applies the first rule, but records the last value under the trimmed key.
          const lockfile = PnpmShrinkwrapFile.loadFromString(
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
      subspace.getRepoState().refreshState(configuration, subspace);
      const manager = createInstallManager(configuration, subspace, undefined, {
        allowShrinkwrapUpdates: false
      });
      for (const recorded of [true, false]) {
        const lockfile = PnpmShrinkwrapFile.loadFromString(
          JSON.stringify({
            lockfileVersion: '9.0',
            settings: { excludeLinksFromLockfile: recorded },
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

    it('reads a PNPM 12 include relative to the canonical workspace folder', async () => {
      const configuration = await prepareFixtureRepoAsync({
        pnpmVersion: '12.24.0',
        workspaceSettings: { include: { '../settings.yaml': ['excludeLinksFromLockfile'] } }
      });
      const workingDirectory: string = configuration.defaultSubspace.getSubspaceTempFolderPath();
      const physicalFolder: string = `${tempFolderPath}/physical`;
      await FileSystem.ensureFolderAsync(`${physicalFolder}/workspace`);
      await FileSystem.deleteFolderAsync(workingDirectory);
      await FileSystem.createSymbolicLinkJunctionAsync({
        linkTargetPath: `${physicalFolder}/workspace`,
        newLinkPath: workingDirectory
      });
      await FileSystem.writeFileAsync(`${physicalFolder}/settings.yaml`, 'excludeLinksFromLockfile: true');
      await FileSystem.writeFileAsync(
        `${path.dirname(workingDirectory)}/settings.yaml`,
        'excludeLinksFromLockfile: false'
      );
      await expectLinkExclusionAsync(configuration, true);
    });

    it.each([
      ['link:../b', undefined, true],
      ['link:../alias', undefined, true],
      ['link:~/b', undefined, true],
      ['link:../vendor/b', undefined, false],
      // PNPM resolves a catalog link from its workspace root, here common/temp/default.
      ['catalog:', 'link:../../../b', true],
      ['catalog:', 'link:~/b', true],
      ['catalog:', 'link:../b', false]
    ])(
      'requires a workspace reference instead of %s (%s) to a Rush project',
      async (version, catalogEntry, rejected) => {
        const repoPath: string = `${tempFolderPath}/repo`;
        const homeVariable: string = process.platform === 'win32' ? 'USERPROFILE' : 'HOME';
        // PNPM expands "~/" from the home folder in the environment that Rush passes to it.
        const fixture = await prepareFixtureRepoAsync({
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
        const log = jest.spyOn(console, 'log').mockImplementation(() => undefined);
        const result = createInstallManager(configuration).prepareCommonTempForTestAsync(
          configuration.defaultSubspace
        );
        if (rejected) {
          await expect(result).rejects.toBeInstanceOf(AlreadyReportedError);
          expect(log).toHaveBeenCalledWith(expect.stringContaining('Use the "workspace:" protocol'));
        } else {
          await expect(result).resolves.toBeDefined();
        }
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
        const lockfile = PnpmShrinkwrapFile.loadFromString(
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
      ['12.24.0', '${MISSING_LINK_SETTING?}', /requires a boolean/]
    ] as const)(
      'rejects invalid PNPM %s workspace interpolation even without links',
      async (pnpmVersion, setting, error) => {
        delete process.env.MISSING_LINK_SETTING;
        const configuration = await prepareFixtureRepoAsync({
          pnpmVersion,
          excludeLinksFromLockfile: setting
        });
        const lockfile = PnpmShrinkwrapFile.loadFromString(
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
