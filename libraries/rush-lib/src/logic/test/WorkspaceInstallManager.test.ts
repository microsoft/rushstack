// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import { AlreadyReportedError, FileSystem, JsonFile, Path } from '@rushstack/node-core-library';
import { StringBufferTerminalProvider, Terminal } from '@rushstack/terminal';

import { EnvironmentConfiguration, EnvironmentVariableNames } from '../../api/EnvironmentConfiguration';
import { DependencyType } from '../../api/PackageJsonEditor';
import { RushConfiguration } from '../../api/RushConfiguration';
import type { RushConfigurationProject } from '../../api/RushConfigurationProject';
import { getCommonTempFlag } from '../../api/LastInstallFlag';
import { RushGlobalFolder } from '../../api/RushGlobalFolder';
import type { Subspace } from '../../api/Subspace';
import { InstallHelpers } from '../installManager/InstallHelpers';
import type { IInstallManagerOptions } from '../base/BaseInstallManagerTypes';
import { RushInstallManager } from '../installManager/RushInstallManager';
import {
  WorkspaceInstallManager,
  validateGlobalVirtualStoreOptionsAndGetWarning
} from '../installManager/WorkspaceInstallManager';
import { PurgeManager } from '../PurgeManager';
import { PnpmDirectLinks } from '../pnpm/PnpmDirectLinks';
import { PnpmShrinkwrapFile } from '../pnpm/PnpmShrinkwrapFile';
import { Utilities } from '../../utilities/Utilities';
import {
  type IFixtureRepoOptions,
  type TestWorkspaceInstallManager,
  createFixtureRepoAsync,
  createInstallManager,
  getInstallOptions,
  isolatePnpmSettings
} from './WorkspaceInstallManagerTestUtilities';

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
    // PNPM 9 to 11 would otherwise load the pnpmfiles, and PNPM 10 and 11 would install config dependencies,
    // while Rush reads the settings.
    const getConfigListArgs = (pnpmVersion: string, ...args: string[]): string[] => [
      'config',
      'list',
      '--json',
      ...args,
      '--config.ignore-pnpmfile=true',
      ...(/^1[01]\./.test(pnpmVersion) ? ['--config.config-dependencies='] : [])
    ];

    beforeEach(async () => {
      jest.replaceProperty(process, 'env', { ...process.env });
      isolatePnpmSettings(tempFolderPath);
      delete process.env[EnvironmentVariableNames.RUSH_PNPM_STORE_PATH];
      delete process.env[EnvironmentVariableNames.RUSH_PNPM_ENABLE_GLOBAL_VIRTUAL_STORE];
      EnvironmentConfiguration.reset();
      EnvironmentConfiguration.validate({ doNotNormalizePaths: true });
      await FileSystem.ensureEmptyFolderAsync(tempFolderPath);
      // A cached lockfile would keep the pnpmfile settings of an earlier test's repo.
      PnpmShrinkwrapFile.clearCache();
      configQuery = jest
        .spyOn(Utilities, 'executeCommandAndCaptureOutputAsync')
        .mockResolvedValue(configResult({}));
    });

    afterEach(async () => {
      jest.restoreAllMocks();
      EnvironmentConfiguration.reset();
      await FileSystem.deleteFolderAsync(tempFolderPath);
    });

    const prepareFixtureRepoAsync = (options: IFixtureRepoOptions): Promise<RushConfiguration> =>
      createFixtureRepoAsync(tempFolderPath, options);

    it.each([
      ['pnpmVersion', 'dependencies', 'link:../b'],
      ['pnpmVersion', 'devDependencies', 'link:../vendor/b'],
      ['pnpmVersion', 'optionalDependencies', 'link:../vendor/b'],
      ['pnpmVersion', 'peerDependencies', 'link:../b'],
      // Yarn resolves an absolute link the same way from the temporary package.
      ['yarnVersion', 'dependencies', `link:${tempFolderPath}/b`]
    ])(
      'with %s, checks %s links before packing non-workspace projects',
      async (packageManager, field, link) => {
        const projects = ['a', 'b'].map((packageName) => ({ packageName, projectFolder: packageName }));
        const rushJson = `${tempFolderPath}/rush.json`;
        const version: string = packageManager === 'pnpmVersion' ? '10.27.0' : '1.9.4';
        await JsonFile.saveAsync({ rushVersion: '5.0.0', [packageManager]: version, projects }, rushJson);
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
        const result = manager.prepareCommonTempAsync(config.defaultSubspace, undefined);
        if (config.isPnpm) {
          await expect(result).rejects.toThrow(/link:.*PNPM workspaces/);
        } else {
          await expect(result).resolves.toBeDefined();
        }
        expect(FileSystem.exists(`${config.commonTempFolder}/projects/a.tgz`)).toBe(!config.isPnpm);
      }
    );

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

    it.each([
      {
        pnpmVersion: '10.27.0',
        react: '^18.0.0',
        selected: 'b',
        error: 'remove that entry from the lockfile'
      },
      {
        pnpmVersion: '11.28.5',
        react: '^18.0.0',
        selected: 'b',
        error: 'remove that entry from the lockfile'
      },
      { pnpmVersion: '11.28.6', react: '^18.0.0', selected: 'b', error: undefined },
      { pnpmVersion: '10.27.0', react: '^18.0.0', selected: 'a', error: undefined },
      { pnpmVersion: '11.29.0', react: '^19.0.0', selected: 'b', error: 'leave that project out of date' },
      { pnpmVersion: '11.29.0', react: '^19.0.0', selected: 'a', error: 'leave that project out of date' },
      { pnpmVersion: '12.24.0', react: '^19.0.0', selected: 'a', error: undefined }
    ])(
      'checks the catalog entries of unselected projects before "rush update --to $selected" with PNPM $pnpmVersion and react $react',
      async ({ pnpmVersion, react, selected, error }) => {
        const config: RushConfiguration = await prepareFixtureRepoAsync({ pnpmVersion });
        const subspace: Subspace = config.defaultSubspace;
        // Projects a and c use the "react" entry, and b doesn't use catalogs.
        config
          .getProjectByName('c')!
          .packageJsonEditor.addOrUpdateDependency('react', 'catalog:', DependencyType.Regular);
        await subspace.getPnpmOptions()!.updateGlobalCatalogsAsync({ default: { react } });
        const lockfile: PnpmShrinkwrapFile = await PnpmShrinkwrapFile.loadFromStringAsync(
          `${getShrinkwrapText('catalog:')}      react: { specifier: 'catalog:', version: 18.3.1 }\n`,
          { subspaceHasNoProjects: false }
        );
        const installManager: TestWorkspaceInstallManager = createInstallManager(
          config,
          subspace,
          undefined,
          {
            pnpmFilterArgumentValues: [selected],
            selectedProjects: new Set([config.getProjectByName(selected)!])
          }
        );

        const preparation: Promise<unknown> = installManager.prepareCommonTempForTestAsync(
          subspace,
          lockfile
        );
        if (error) {
          await expect(preparation).rejects.toThrow(error);
          await expect(preparation).rejects.toThrow('Run "rush update --subspace default"');
          // Rush refuses before it runs PNPM, even to read its settings.
          expect(configQuery).not.toHaveBeenCalled();
        } else {
          await expect(preparation).resolves.toMatchObject({ shrinkwrapIsUpToDate: false });
        }
      }
    );

    it.each([
      // b only has a peer dependency on react, which PNPM installed with "autoInstallPeers".
      { scenario: 'unselected peer', pnpmVersion: '10.27.0', autoInstallPeers: true, error: 'out of date' },
      { scenario: 'unselected peer', pnpmVersion: '11.29.0', autoInstallPeers: true, error: 'out of date' },
      { scenario: 'selected peer', pnpmVersion: '10.27.0', autoInstallPeers: true, error: undefined },
      {
        scenario: 'selected peer',
        pnpmVersion: '10.27.0',
        autoInstallPeers: false,
        error: 'remove that entry'
      },
      // PNPM uses b's regular dependency on react instead of its dev dependency, so only a uses the entry.
      {
        scenario: 'selected shadowed dev',
        pnpmVersion: '10.27.0',
        autoInstallPeers: false,
        error: 'remove that entry'
      },
      // PNPM reads b's manifest after the readPackage hook replaces its catalog reference with a version.
      {
        scenario: 'selected hook-pinned',
        pnpmVersion: '10.27.0',
        autoInstallPeers: false,
        error: 'remove that entry'
      },
      // The readPackage hook replaces b's version with a catalog reference, so the entry stays.
      {
        scenario: 'selected hook-cataloged',
        pnpmVersion: '10.27.0',
        autoInstallPeers: false,
        error: undefined
      },
      // An older filtered update removed the catalog entry that only b uses.
      {
        scenario: 'unrecorded',
        pnpmVersion: '11.29.0',
        autoInstallPeers: false,
        error: 'run "rush update --full --subspace default", which records that entry again'
      },
      // Without a catalog change, the entry is still current, and a full update might not add it again.
      { scenario: 'unrecorded unchanged', pnpmVersion: '11.29.0', autoInstallPeers: false, error: undefined }
    ])(
      'checks the $scenario catalog reference before a filtered "rush update" with PNPM $pnpmVersion and autoInstallPeers=$autoInstallPeers',
      async ({ scenario, pnpmVersion, autoInstallPeers, error }) => {
        const config: RushConfiguration = await prepareFixtureRepoAsync({ pnpmVersion });
        const subspace: Subspace = config.defaultSubspace;
        Object.defineProperty(config.pnpmOptions, 'autoInstallPeers', { value: autoInstallPeers });
        const b: RushConfigurationProject = config.getProjectByName('b')!;
        let lockfileText: string = getShrinkwrapText('catalog:');
        if (scenario.startsWith('unrecorded')) {
          b.packageJsonEditor.addOrUpdateDependency('foo', 'catalog:tools', DependencyType.Regular);
          await subspace
            .getPnpmOptions()!
            .updateGlobalCatalogsAsync({ default: { react: '^18.0.0' }, tools: { foo: '~1.0.0' } });
          lockfileText = lockfileText.replace(
            'foo: { specifier: ~1.0.0',
            "foo: { specifier: 'catalog:tools'"
          );
          if (scenario === 'unrecorded unchanged') {
            await subspace.getRepoState().refreshStateAsync(config, subspace);
            // The selected project changed, so "rush update" runs PNPM.
            config
              .getProjectByName('a')!
              .packageJsonEditor.addOrUpdateDependency('is-number', '7.0.0', DependencyType.Regular);
          }
        } else if (scenario.startsWith('selected hook')) {
          b.packageJsonEditor.addOrUpdateDependency(
            'react',
            scenario === 'selected hook-pinned' ? 'catalog:' : '18.3.1',
            DependencyType.Regular
          );
          // Jest caches a module's source by path, so both rows use the same hook.
          await FileSystem.writeFileAsync(
            subspace.getPnpmfilePath(),
            'module.exports = { hooks: { readPackage: (pkg) => {\n' +
              "  if (pkg.name === 'b') {\n" +
              "    pkg.dependencies.react = pkg.dependencies.react === 'catalog:' ? '18.3.1' : 'catalog:';\n" +
              '  }\n' +
              '  return pkg;\n' +
              '} } };\n'
          );
        } else if (scenario === 'selected shadowed dev') {
          b.packageJsonEditor.addOrUpdateDependency('react', 'catalog:', DependencyType.Dev);
          b.packageJsonEditor.addOrUpdateDependency('react', '18.3.1', DependencyType.Regular);
          await subspace.getPnpmOptions()!.updateGlobalCatalogsAsync({ default: { react: '^18.0.0' } });
        } else {
          b.packageJsonEditor.addOrUpdateDependency('react', 'catalog:', DependencyType.Peer);
          await subspace.getPnpmOptions()!.updateGlobalCatalogsAsync({
            default: { react: scenario === 'unselected peer' ? '^19.0.0' : '^18.0.0' }
          });
          lockfileText = lockfileText.replace(
            'foo: { specifier: ~1.0.0, version: 1.0.0 }',
            "foo: { specifier: ~1.0.0, version: 1.0.0 }\n      react: { specifier: 'catalog:', version: 18.3.1 }"
          );
        }
        const lockfile: PnpmShrinkwrapFile = await PnpmShrinkwrapFile.loadFromStringAsync(lockfileText, {
          subspaceHasNoProjects: false
        });
        const selected: RushConfigurationProject = config.getProjectByName(
          scenario.startsWith('selected') ? 'b' : 'a'
        )!;
        const installManager: TestWorkspaceInstallManager = createInstallManager(
          config,
          subspace,
          undefined,
          {
            pnpmFilterArgumentValues: [selected.packageName],
            selectedProjects: new Set([selected])
          }
        );

        const preparation: Promise<unknown> = installManager.prepareCommonTempForTestAsync(
          subspace,
          lockfile
        );
        if (error) {
          await expect(preparation).rejects.toThrow(error);
          expect(configQuery).not.toHaveBeenCalled();
        } else {
          await expect(preparation).resolves.toMatchObject({ shrinkwrapIsUpToDate: false });
        }
      }
    );

    it.each([
      { pnpmVersion: '11.28.6', change: 'catalog', selected: 'sibling', variant: undefined, error: true },
      { pnpmVersion: '11.29.0', change: 'manifest', selected: 'sibling', variant: undefined, error: true },
      {
        pnpmVersion: '11.29.0',
        change: 'catalog',
        selected: 'catalog-consumer',
        variant: undefined,
        error: false
      },
      { pnpmVersion: '12.24.0', change: 'catalog', selected: 'sibling', variant: undefined, error: false },
      { pnpmVersion: '11.29.0', change: 'sibling', selected: 'sibling', variant: undefined, error: false },
      // The canary variant has no recorded injected dependencies hash.
      { pnpmVersion: '11.29.0', change: 'sibling', selected: 'sibling', variant: 'canary', error: true }
    ])(
      'checks the injected dependencies of unselected projects before "rush update --to $selected" with PNPM $pnpmVersion after a $change change for variant $variant',
      async ({ pnpmVersion, change, selected, variant, error }) => {
        const initialConfig: RushConfiguration = await prepareFixtureRepoAsync({
          injected: true,
          pnpmVersion
        });
        // Add a project without injected dependencies to the subspace of catalog-consumer
        const rushJson: { projects: object[] } = await JsonFile.loadAsync(initialConfig.rushJsonFile);
        rushJson.projects.push({
          packageName: 'sibling',
          projectFolder: 'sibling',
          subspaceName: 'consumer-subspace'
        });
        await JsonFile.saveAsync(rushJson, initialConfig.rushJsonFile, { updateExistingFile: true });
        const siblingPackageJsonPath: string = `${initialConfig.rushJsonFolder}/sibling/package.json`;
        await JsonFile.saveAsync({ name: 'sibling', version: '1.0.0' }, siblingPackageJsonPath, {
          ensureFolderExists: true
        });
        const config: RushConfiguration = RushConfiguration.loadFromConfigurationFile(
          initialConfig.rushJsonFile
        );
        const consumer: Subspace = config.getSubspace('consumer-subspace');
        await FileSystem.ensureFolderAsync(consumer.getSubspaceTempFolderPath());
        await consumer.getRepoState().refreshStateAsync(config, consumer);
        // catalog-consumer injects catalog-provider
        if (change === 'catalog') {
          config.pnpmOptions.globalCatalogs!.default.semver = '~7.6.0';
          await config.pnpmOptions.updateGlobalCatalogsAsync(config.pnpmOptions.globalCatalogs);
        } else if (change === 'manifest') {
          const providerPackageJsonPath: string = `${config.rushJsonFolder}/catalog-provider/package.json`;
          const providerPackageJson: { dependencies: Record<string, string> } =
            await JsonFile.loadAsync(providerPackageJsonPath);
          providerPackageJson.dependencies['left-pad'] = '^1.2.0';
          await JsonFile.saveAsync(providerPackageJson, providerPackageJsonPath);
        } else {
          await JsonFile.saveAsync(
            { name: 'sibling', version: '1.0.0', dependencies: { 'left-pad': '^1.3.0' } },
            siblingPackageJsonPath
          );
        }

        const reloaded: RushConfiguration = RushConfiguration.loadFromConfigurationFile(config.rushJsonFile);
        const subspace: Subspace = reloaded.getSubspace('consumer-subspace');
        const installManager: TestWorkspaceInstallManager = createInstallManager(
          reloaded,
          subspace,
          variant,
          {
            pnpmFilterArgumentValues: [selected],
            selectedProjects: new Set([reloaded.getProjectByName(selected)!])
          }
        );
        const preparation: Promise<unknown> = installManager.prepareCommonTempForTestAsync(
          subspace,
          await getInjectedLockfileAsync()
        );
        if (error) {
          await expect(preparation).rejects.toThrow(
            'project "catalog-consumer", which has injected dependencies, is not selected'
          );
          const variantParameter: string = variant ? ` --variant ${variant}` : '';
          await expect(preparation).rejects.toThrow(
            `Run "rush update --subspace consumer-subspace${variantParameter}", or run ` +
              `"rush update${variantParameter}" without selecting projects.`
          );
          // Rush refuses before it runs PNPM, even to read its settings.
          expect(configQuery).not.toHaveBeenCalled();
        } else {
          await expect(preparation).resolves.toMatchObject({ shrinkwrapIsUpToDate: false });
        }
      }
    );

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

    it('preserves the previous variant and both temporary lockfiles when a frozen install hook fails validation', async () => {
      const { config, subspace, installedLockfile } = await prepareInstalledSubspaceAsync();
      await subspace.getRepoState().refreshStateAsync(config, subspace, 'canary');
      await FileSystem.writeFileAsync(
        subspace.getCommittedShrinkwrapFilePath('canary'),
        installedInjectedLockfile
      );
      const backup = subspace.getTempShrinkwrapPreinstallFilename();
      await FileSystem.writeFileAsync(backup, 'previous backup');
      const install = jest.spyOn(Utilities, 'executeCommandWithRetryAsync').mockResolvedValue(undefined);
      const manager = createInstallManager(config, subspace, 'canary', {
        allowShrinkwrapUpdates: false,
        beforeInstallAsync: async () => {
          await FileSystem.writeFileAsync(`${subspace.getSubspaceTempFolderPath()}/.pnpmfile.cjs`, 'changed');
        }
      });

      await expect(manager.doInstallAsync()).rejects.toThrow('PNPM settings or pnpmfiles changed');
      expect(install).not.toHaveBeenCalled();
      expect(await JsonFile.loadAsync(config.currentVariantJsonFilePath)).toEqual({ variant: null });
      expect(await FileSystem.readFileAsync(subspace.getTempShrinkwrapFilename())).toBe('wanted');
      expect(await FileSystem.readFileAsync(backup)).toBe('previous backup');
      expect(await FileSystem.readFileAsync(installedLockfile)).toBe('installed');
    });

    it('runs the frozen install hook only when installing and still restores the lockfile on a skip', async () => {
      const config = await prepareRepoWithoutCatalogsAsync('12.24.0');
      const subspace = config.defaultSubspace;
      const lockfile = getShrinkwrapText('18.3.1');
      await FileSystem.writeFileAsync(subspace.getCommittedShrinkwrapFilePath(), lockfile);
      jest.spyOn(InstallHelpers, 'ensureLocalPackageManagerAsync').mockResolvedValue(undefined);
      jest.spyOn(Utilities, 'isFileTimestampCurrentAsync').mockResolvedValue(true);
      const install = jest.spyOn(Utilities, 'executeCommandWithRetryAsync').mockResolvedValue(undefined);
      const beforeInstallAsync = jest.fn(async () => {});
      const runAsync = (): Promise<void> =>
        createInstallManager(config, subspace, undefined, {
          allowShrinkwrapUpdates: false,
          beforeInstallAsync
        }).doInstallAsync();
      await runAsync();
      await FileSystem.deleteFileAsync(subspace.getTempShrinkwrapFilename());
      await runAsync();
      expect(beforeInstallAsync).toHaveBeenCalledTimes(1);
      expect(install).toHaveBeenCalledTimes(1);
      expect(await FileSystem.readFileAsync(subspace.getTempShrinkwrapFilename())).toBe(lockfile);
    });

    it.each([
      ['env', DependencyType.Regular, 'd', 'workspace:*', true],
      ['ignore', DependencyType.Optional, 'alias', 'workspace:d@*', true],
      ['env', DependencyType.Dev, 'alias', 'workspace:../d', true],
      ['ignore', DependencyType.Regular, 'react', 'catalog:', true],
      ['npmrc', DependencyType.Dev, 'alias', 'npm:d@*', true],
      ['empty', DependencyType.Regular, 'd', 'workspace:*', true],
      ['project', DependencyType.Regular, 'd', 'workspace:*', true],
      ['generated', DependencyType.Regular, 'd', 'workspace:*', false],
      ['ignore', DependencyType.Regular, 'alias', 'workspace:b@*', false],
      ['env', DependencyType.Peer, 'd', 'workspace:*', false],
      ['env', DependencyType.Optional, 'alias', 'npm:d@*', false],
      ['env', DependencyType.Dev, 'react', 'workspace:d@*', false],
      ['removed', DependencyType.Regular, 'd', 'workspace:*', false]
    ] as const)(
      'checks if the subspace shim displaced by %s is needed for %s %s@%s',
      async (source, type, name, version, requiresShim) => {
        const config = await prepareFixtureRepoAsync({
          pnpmVersion: source === 'npmrc' || source === 'empty' ? '10.27.0' : '12.24.0',
          globalOverrides: source === 'removed' ? { d: '-' } : undefined
        });
        const subspace = config.defaultSubspace;
        if (version === 'catalog:') {
          await subspace.getPnpmOptions()!.updateGlobalCatalogsAsync({ default: { react: 'workspace:d@*' } });
        }
        config.getProjectByName('a')!.packageJsonEditor.addOrUpdateDependency(name, version, type);
        const hook = `${tempFolderPath}/custom.cjs`;
        await FileSystem.writeFileAsync(hook, 'exports.hooks = { readPackage: p => p };');
        if (source === 'ignore') {
          process.env.PNPM_CONFIG_IGNORE_PNPMFILE = 'true';
        } else if (source === 'npmrc' || source === 'empty') {
          await FileSystem.writeFileAsync(
            `${subspace.getSubspaceConfigFolderPath()}/.npmrc`,
            `global-pnpmfile=${source === 'empty' ? '' : hook}`
          );
        } else if (source === 'project') {
          process.env.PNPM_CONFIG_GLOBAL_PNPMFILE = './.pnpmfile.cjs';
        } else if (source !== 'generated') {
          process.env.PNPM_CONFIG_GLOBAL_PNPMFILE = hook;
        }
        jest.spyOn(InstallHelpers, 'ensureLocalPackageManagerAsync').mockResolvedValue(undefined);
        const preparation = createInstallManager(config).prepareForTestAsync(subspace);
        if (requiresShim) {
          await expect(preparation).rejects.toThrow(/subspace shim.*"a".*"d"/);
          expect(configQuery).not.toHaveBeenCalledWith(
            expect.objectContaining({ args: expect.arrayContaining(['list']) })
          );
        } else {
          await expect(preparation).resolves.toBeDefined();
        }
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

    it('reruns PNPM when only the active global pnpmfile path or contents change', async () => {
      const config = await prepareRepoWithoutCatalogsAsync('11.29.1');
      jest.replaceProperty(config.experimentsConfiguration, 'configuration', {
        usePnpmFrozenLockfileForRushInstall: true,
        usePnpmPreferFrozenLockfileForRushUpdate: true
      });
      const subspace = config.defaultSubspace;
      await FileSystem.writeFileAsync(subspace.getCommittedShrinkwrapFilePath(), getShrinkwrapText('18.3.1'));
      const hook = `${tempFolderPath}/global.cjs`;
      const other = `${tempFolderPath}/other.cjs`;
      const source = (version: string): string =>
        `exports.hooks = {readPackage(p) { if (p.name === 'transitive') p.dependencies.x = '${version}'; return p; }};`;
      await FileSystem.writeFileAsync(hook, source('1.0.1'));
      await FileSystem.writeFileAsync(other, source('1.0.2'));
      jest.spyOn(InstallHelpers, 'ensureLocalPackageManagerAsync').mockResolvedValue(undefined);
      jest.spyOn(Utilities, 'isFileTimestampCurrentAsync').mockResolvedValue(true);
      const install = jest.spyOn(Utilities, 'executeCommandWithRetryAsync').mockResolvedValue(undefined);
      const updateAsync = async (expectedCalls: number): Promise<void> => {
        await createInstallManager(config).doInstallAsync();
        expect(install).toHaveBeenCalledTimes(expectedCalls);
      };
      process.env.PNPM_CONFIG_GLOBAL_PNPMFILE = hook;
      // Without an earlier install, the committed lockfile might not reflect the active global pnpmfile.
      await updateAsync(1);
      expect(install.mock.calls[0][0].args).toContain('--no-prefer-frozen-lockfile');
      await updateAsync(1);
      await FileSystem.writeFileAsync(hook, source('1.0.2'));
      await createInstallManager(config, subspace, undefined, {
        allowShrinkwrapUpdates: false
      }).doInstallAsync();
      expect(install).toHaveBeenCalledTimes(2);
      expect(install.mock.calls[1][0].args).toContain('--frozen-lockfile');
      await updateAsync(3);
      expect(install.mock.calls[2][0].args).toEqual(
        expect.arrayContaining(['--no-prefer-frozen-lockfile', '--config.optimistic-repeat-install=false'])
      );
      await updateAsync(3);
      process.env.PNPM_CONFIG_GLOBAL_PNPMFILE = other;
      await updateAsync(4);
      process.env.PNPM_CONFIG_IGNORE_PNPMFILE = 'true';
      await updateAsync(5);
      await FileSystem.writeFileAsync(other, source('1.0.3'));
      await updateAsync(5);
      delete process.env.PNPM_CONFIG_IGNORE_PNPMFILE;
      await updateAsync(6);
      delete process.env.PNPM_CONFIG_GLOBAL_PNPMFILE;
      await updateAsync(7);
      await updateAsync(7);
    });

    async function preparePnpmfileLifecycleAsync(pnpmVersion: string): Promise<{
      config: RushConfiguration;
      hook: string;
      install: jest.SpyInstance;
      runAsync: (options?: Partial<IInstallManagerOptions>) => Promise<void>;
      recordedAsync: () => Promise<string | undefined>;
    }> {
      const config = await prepareRepoWithoutCatalogsAsync(pnpmVersion);
      jest.replaceProperty(config.experimentsConfiguration, 'configuration', {
        usePnpmFrozenLockfileForRushInstall: true,
        usePnpmPreferFrozenLockfileForRushUpdate: true
      });
      const subspace = config.defaultSubspace;
      await FileSystem.writeFileAsync(subspace.getCommittedShrinkwrapFilePath(), getShrinkwrapText('18.3.1'));
      const hook = `${tempFolderPath}/global.cjs`;
      await FileSystem.writeFileAsync(hook, 'exports.hooks = { readPackage: (p) => p };');
      jest.spyOn(InstallHelpers, 'ensureLocalPackageManagerAsync').mockResolvedValue(undefined);
      jest.spyOn(Utilities, 'isFileTimestampCurrentAsync').mockResolvedValue(true);
      return {
        config,
        hook,
        install: jest.spyOn(Utilities, 'executeCommandWithRetryAsync').mockResolvedValue(undefined),
        runAsync: (options: Partial<IInstallManagerOptions> = {}): Promise<void> =>
          createInstallManager(config, subspace, undefined, options).doInstallAsync(),
        recordedAsync: async (): Promise<string | undefined> =>
          (await getCommonTempFlag(config, subspace).tryLoadStateAsync())?.pnpmfileHash
      };
    }

    it.each(['another variant', 'another branch'])(
      'resolves a lockfile from %s on update even after check-only succeeds',
      async (source) => {
        const { config, hook, install, runAsync } = await preparePnpmfileLifecycleAsync('11.29.1');
        process.env.PNPM_CONFIG_GLOBAL_PNPMFILE = hook;
        jest.replaceProperty(config, 'variants', new Set(['canary']));
        const subspace = config.defaultSubspace;
        const variant = source === 'another variant' ? 'canary' : undefined;
        const path = subspace.getCommittedShrinkwrapFilePath(variant);
        const original = getShrinkwrapText('18.3.1');
        await FileSystem.writeFileAsync(path, original, { ensureFolderExists: true });
        await runAsync({ variant });
        await FileSystem.appendToFileAsync(hook, '\n// changed transitive dependencies');
        install.mockImplementationOnce(() =>
          FileSystem.writeFileAsync(
            subspace.getTempShrinkwrapFilename(),
            original.replace('version: 1.0.0', 'version: 1.0.1')
          )
        );
        await runAsync();
        const check = { allowShrinkwrapUpdates: false, checkOnly: true };
        await runAsync(check);
        if (!variant) {
          await FileSystem.writeFileAsync(path, original);
        }
        await runAsync({ ...check, variant });
        await runAsync({ variant });
        expect(install).toHaveBeenCalledTimes(3);
        expect(install.mock.lastCall![0].args).toContain('--no-prefer-frozen-lockfile');
        await runAsync({ ...check, variant });
        await runAsync(check);
      }
    );

    it.each([undefined, 'canary'])(
      'checks a new lockfile without installing it when the global pnpmfile is unchanged (variant: %s)',
      async (variant) => {
        const { config, hook, install, runAsync } = await preparePnpmfileLifecycleAsync('12.24.0');
        process.env.PNPM_CONFIG_GLOBAL_PNPMFILE = hook;
        jest.replaceProperty(config, 'variants', new Set(['canary']));
        await runAsync();
        const path = config.defaultSubspace.getCommittedShrinkwrapFilePath(variant);
        const original = getShrinkwrapText('18.3.1');
        await FileSystem.writeFileAsync(path, original.replace('version: 1.0.0', 'version: 1.0.1'), {
          ensureFolderExists: true
        });
        const check = { allowShrinkwrapUpdates: false, checkOnly: true, variant };
        const flag = getCommonTempFlag(config, config.defaultSubspace);
        const previous = await flag.tryLoadStateAsync();
        await runAsync(check);
        expect(await flag.tryLoadStateAsync()).toEqual(previous);
        expect(install).toHaveBeenCalledTimes(1);
        await runAsync({ allowShrinkwrapUpdates: false, variant });
        expect(install.mock.lastCall![0].args).toContain('--frozen-lockfile');
        await runAsync(check);
        await runAsync({ variant });
        // The default variant can adopt a pulled lockfile, but canary has never resolved with the hook.
        expect(install).toHaveBeenCalledTimes(variant ? 3 : 2);

        await FileSystem.appendToFileAsync(hook, '\n// changed hook');
        await FileSystem.writeFileAsync(path, original);
        await runAsync({ allowShrinkwrapUpdates: false, variant });
        await expect(runAsync(check)).rejects.toThrow(AlreadyReportedError);
        await runAsync({ variant });
        expect(install.mock.lastCall![0].args).toContain('--no-prefer-frozen-lockfile');
      }
    );

    it.each(['fresh', 'changed before', 'changed during'])(
      'keeps a frozen variant pending after updating the default variant (global pnpmfile: %s)',
      async (when) => {
        const { config, hook, install, runAsync } = await preparePnpmfileLifecycleAsync('12.24.0');
        process.env.PNPM_CONFIG_GLOBAL_PNPMFILE = hook;
        const variant = 'canary';
        jest.replaceProperty(config, 'variants', new Set([variant]));
        await FileSystem.writeFileAsync(
          config.defaultSubspace.getCommittedShrinkwrapFilePath(variant),
          getShrinkwrapText('18.3.1'),
          { ensureFolderExists: true }
        );
        if (when !== 'fresh') {
          await runAsync({ variant });
          const changeHookAsync = (): Promise<void> =>
            FileSystem.appendToFileAsync(hook, '\n// changed transitive dependencies');
          if (when === 'changed before') {
            await changeHookAsync();
          } else {
            install.mockImplementationOnce(changeHookAsync);
          }
        }
        await runAsync();
        install.mockClear();
        await runAsync({ variant, allowShrinkwrapUpdates: false });
        await runAsync({ variant, allowShrinkwrapUpdates: false });
        expect(install).toHaveBeenCalledTimes(1);
        expect(install.mock.lastCall![0].args).toContain('--frozen-lockfile');
        await runAsync({ variant });
        expect(install).toHaveBeenCalledTimes(2);
        expect(install.mock.lastCall![0].args).toEqual(
          expect.arrayContaining(['--no-prefer-frozen-lockfile', '--config.optimistic-repeat-install=false'])
        );
        await runAsync({ variant });
        expect(install).toHaveBeenCalledTimes(2);
      }
    );

    it.each(['readPackage', 'updateConfig'])(
      'checks link exclusion with a global %s hook without running PNPM',
      async (hookName) => {
        const { config, hook, install, runAsync } = await preparePnpmfileLifecycleAsync('12.24.0');
        process.env.PNPM_CONFIG_GLOBAL_PNPMFILE = hook;
        const body = hookName === 'readPackage' ? 'p' : '({ ...p, excludeLinksFromLockfile: false })';
        await FileSystem.writeFileAsync(hook, `exports.hooks = { ${hookName}: (p) => ${body} };`);
        const subspace = config.defaultSubspace;
        const lockfile = getShrinkwrapText('18.3.1').replace(
          'importers:',
          'settings: { excludeLinksFromLockfile: false }\nimporters:'
        );
        await FileSystem.writeFileAsync(subspace.getCommittedShrinkwrapFilePath(), lockfile);
        const checkAsync = (): Promise<void> => runAsync({ allowShrinkwrapUpdates: false, checkOnly: true });
        await checkAsync();
        process.env.PNPM_CONFIG_EXCLUDE_LINKS_FROM_LOCKFILE = 'true';
        if (hookName === 'readPackage') {
          await expect(checkAsync()).rejects.toThrow(AlreadyReportedError);
        } else {
          // Only PNPM can tell whether updateConfig overrides the environment setting.
          await checkAsync();
        }
        expect(install).not.toHaveBeenCalled();
        expect(configQuery).not.toHaveBeenCalledWith(
          expect.objectContaining({ args: expect.arrayContaining(['list']) })
        );
      }
    );

    it.each([
      ['10.27.0', false, false],
      ['11.29.1', false, true],
      ['12.24.0', false, true],
      ['12.14.0', true, false],
      ['12.15.0', true, true]
    ] as const)(
      'checks for a missing configDependencies document on PNPM %s (included: %s)',
      async (pnpmVersion, included, stale) => {
        const { config, runAsync } = await preparePnpmfileLifecycleAsync(pnpmVersion);
        const subspace = config.defaultSubspace;
        const settings = { configDependencies: { shared: '1.0.0+sha512-YQ==' } };
        if (included) {
          await JsonFile.saveAsync(settings, `${subspace.getSubspaceTempFolderPath()}/shared.yml`);
        }
        Object.defineProperty(subspace.getPnpmOptions(), 'pnpmWorkspaceSettings', {
          value: included ? { include: { './shared.yml': ['configDependencies'] } } : settings
        });
        const check = runAsync({ allowShrinkwrapUpdates: false, checkOnly: true });
        if (stale) {
          await expect(check).rejects.toThrow(AlreadyReportedError);
        } else {
          await check;
        }
        expect(configQuery).not.toHaveBeenCalledWith(
          expect.objectContaining({ args: expect.arrayContaining(['list']) })
        );
      }
    );

    it('does not certify a lockfile when PNPM retains a previous config dependency pin', async () => {
      const { config, runAsync, recordedAsync } = await preparePnpmfileLifecycleAsync('12.8.0');
      const subspace = config.defaultSubspace;
      Object.defineProperty(subspace.getPnpmOptions(), 'pnpmWorkspaceSettings', {
        value: { configDependencies: { shared: '1.0.1+sha512-Yg==' } }
      });
      const lockfile = `---
lockfileVersion: '9.0'
importers:
  .:
    configDependencies:
      shared: {specifier: 1.0.0, version: 1.0.0}
packages:
  shared@1.0.0: {resolution: {integrity: sha512-YQ==}}
---
${getShrinkwrapText('18.3.1')}`;
      await FileSystem.writeFileAsync(subspace.getCommittedShrinkwrapFilePath(), lockfile);
      await expect(runAsync()).rejects.toThrow(/outdated configDependencies.*rush update --full/);
      expect(await recordedAsync()).toBeUndefined();
    });

    it.each([
      ['12.24.0', '.npmrc', 'shared'],
      ['12.24.0', 'trusted .npmrc', 'shared'],
      ['12.24.0', 'include', 'shared'],
      ['12.15.0', 'included dependency', 'shared'],
      ['12.24.0', 'wildcard', 'shared'],
      ['11.28.6', 'artifactory', 'shared'],
      ['11.29.1', 'artifactory', '@team/shared'],
      ['12.17.0', 'artifactory', 'shared'],
      ['12.24.0', 'artifactory', '@team/shared']
    ])(
      'checks an implicit scoped config tarball on PNPM %s (%s) before and after updating',
      async (pnpmVersion, source, filename) => {
        const { config, runAsync, recordedAsync } = await preparePnpmfileLifecycleAsync(pnpmVersion);
        const subspace = config.defaultSubspace;
        const registry = 'https://example.invalid/feed/';
        const mirror = 'https://example.invalid/mirror/';
        const dependency = {
          integrity: '1.0.0+sha512-YQ==',
          tarball: `${registry}@team/shared/-/${filename}-1.0.0.tgz`
        };
        const included = source === 'included dependency' || source === 'wildcard';
        const configDependencies = { '@team/shared': dependency };
        const settings: Record<string, unknown> = included ? {} : { configDependencies };
        Object.defineProperty(subspace.getPnpmOptions(), 'pnpmWorkspaceSettings', { value: settings });
        process.env.PNPM_CONFIG_REGISTRY = mirror;
        process.env.PNPM_CONFIG_NPMRC_AUTH_FILE = `${tempFolderPath}/.npmrc`;
        const folder = subspace.getSubspaceTempFolderPath();
        let scoped = registry;
        const saveIncludedAsync = (): Promise<boolean> =>
          JsonFile.saveAsync(
            { configDependencies, registries: { '@team': registry } },
            `${folder}/shared.yaml`
          );
        if (source === 'include') {
          settings.include = { './shared.yaml': ['registries'] };
          await FileSystem.writeFileAsync(`${folder}/shared.yaml`, `registries:\n  '@team': ${registry}`);
          scoped = mirror;
        } else if (included) {
          settings.include = {
            './shared.yaml': source === 'wildcard' ? '*' : ['configDependencies', 'registries']
          };
          await saveIncludedAsync();
          scoped = mirror;
        } else if (source === 'artifactory') {
          settings.registries = { [registry]: { scopes: ['@team'], serverType: source } };
          scoped = mirror;
        } else if (source === 'trusted .npmrc') {
          process.env.PNPM_CONFIG_NPMRC_AUTH_FILE = `${folder}/.npmrc`;
          process.env.TEAM_REGISTRY = registry;
          scoped = '${TEAM_REGISTRY}';
        }
        await FileSystem.writeFileAsync(
          `${subspace.getSubspaceConfigFolderPath()}/.npmrc`,
          `@team:registry=${scoped}`
        );
        const lockfile = `---
lockfileVersion: '9.0'
importers:
  .:
    configDependencies:
      '@team/shared': {specifier: 1.0.0, version: 1.0.0}
packages:
  '@team/shared@1.0.0': {resolution: {integrity: sha512-YQ==}}
---
${getShrinkwrapText('18.3.1')}`;
        await FileSystem.writeFileAsync(subspace.getCommittedShrinkwrapFilePath(), lockfile);
        const check = { allowShrinkwrapUpdates: false, checkOnly: true };
        await runAsync(check);
        await runAsync({ recheckShrinkwrap: true });
        dependency.tarball = dependency.tarball.replace(registry, mirror);
        if (included) {
          await saveIncludedAsync();
        }
        await expect(runAsync(check)).rejects.toThrow(AlreadyReportedError);
        await expect(runAsync()).rejects.toThrow(/outdated configDependencies.*rush update --full/);
        expect(await recordedAsync()).toBeUndefined();
      }
    );

    it.each([false, true])(
      'accepts check-only after a fresh frozen install with a global pnpmfile (bootstrapped: %s)',
      async (bootstrapped) => {
        const { hook, install, runAsync } = await preparePnpmfileLifecycleAsync('12.24.0');
        process.env.PNPM_CONFIG_GLOBAL_PNPMFILE = hook;
        if (bootstrapped) {
          await FileSystem.deleteFileAsync(hook);
          install.mockImplementationOnce(() =>
            FileSystem.writeFileAsync(hook, 'exports.hooks = { readPackage: (p) => p };')
          );
        }
        const checkAsync = (): Promise<void> => runAsync({ allowShrinkwrapUpdates: false, checkOnly: true });
        await checkAsync();
        expect(install).not.toHaveBeenCalled();
        await runAsync({ allowShrinkwrapUpdates: false });
        await checkAsync();
        await FileSystem.writeFileAsync(hook, 'exports.hooks = { readPackage: (p) => ({ ...p }) };');
        await expect(checkAsync()).rejects.toThrow(AlreadyReportedError);
      }
    );

    it('reuses a fresh frozen install with a global pnpmfile but resolves on the first update', async () => {
      const { hook, install, runAsync } = await preparePnpmfileLifecycleAsync('11.29.1');
      process.env.PNPM_CONFIG_GLOBAL_PNPMFILE = hook;
      await runAsync({ allowShrinkwrapUpdates: false });
      expect(install.mock.calls[0][0].args).toContain('--frozen-lockfile');
      await runAsync({ allowShrinkwrapUpdates: false });
      expect(install).toHaveBeenCalledTimes(1);
      await runAsync();
      expect(install.mock.calls[1][0].args).toContain('--no-prefer-frozen-lockfile');
      await runAsync();
      expect(install).toHaveBeenCalledTimes(2);
    });

    it.each(['11.29.1', '12.24.0'])(
      'records the hook and lockfile installed by a config dependency update on PNPM %s',
      async (pnpmVersion) => {
        const { config, hook, install, runAsync } = await preparePnpmfileLifecycleAsync(pnpmVersion);
        const subspace = config.defaultSubspace;
        process.env.PNPM_CONFIG_GLOBAL_PNPMFILE = hook;
        await runAsync();
        // The changed workspace YAML triggers PNPM, but the old hook still matches during preparation.
        jest.mocked(Utilities.isFileTimestampCurrentAsync).mockResolvedValueOnce(false);
        const updated = getShrinkwrapText('18.3.1').replace('version: 1.0.0', 'version: 1.0.1');
        install.mockImplementationOnce(async () => {
          await FileSystem.writeFileAsync(hook, 'exports.hooks = { readPackage: (p) => ({ ...p }) };');
          await FileSystem.writeFileAsync(subspace.getTempShrinkwrapFilename(), updated);
        });
        await runAsync();
        expect(install).toHaveBeenCalledTimes(2);
        expect(await FileSystem.readFileAsync(subspace.getCommittedShrinkwrapFilePath())).toBe(updated);
        await runAsync({ allowShrinkwrapUpdates: false });
        expect(install).toHaveBeenCalledTimes(2);
        await runAsync({ allowShrinkwrapUpdates: false, checkOnly: true });
      }
    );

    it('recognizes the generated subspace shim through a common temp junction', async () => {
      const { config, runAsync, recordedAsync } = await preparePnpmfileLifecycleAsync('12.24.0');
      const logical = `${config.rushJsonFolder}/common/temp`;
      const physical = `${config.rushJsonFolder}/physical/temp`;
      await FileSystem.ensureFolderAsync(`${physical}/default`);
      await FileSystem.deleteFolderAsync(logical);
      await FileSystem.createSymbolicLinkJunctionAsync({ linkTargetPath: physical, newLinkPath: logical });
      await runAsync();
      expect(await recordedAsync()).toBe('none');
      process.env.PNPM_CONFIG_GLOBAL_PNPMFILE = './global-pnpmfile.cjs';
      await runAsync({ allowShrinkwrapUpdates: false, checkOnly: true });
    });

    it.each([
      ['11.29.1', false],
      ['12.24.0', true]
    ])(
      'with PNPM %s, keeps a changed global pnpmfile pending until an update resolves every project: %s',
      async (pnpmVersion, filteredUpdateResolvesAll) => {
        const { config, hook, install, runAsync, recordedAsync } =
          await preparePnpmfileLifecycleAsync(pnpmVersion);
        process.env.PNPM_CONFIG_GLOBAL_PNPMFILE = hook;
        const checkAsync = (): Promise<void> => runAsync({ allowShrinkwrapUpdates: false, checkOnly: true });

        await runAsync();
        const previous = await recordedAsync();
        await FileSystem.writeFileAsync(hook, 'exports.hooks = { readPackage: (p) => ({ ...p }) };');
        await expect(checkAsync()).rejects.toThrow(AlreadyReportedError);
        const projectA = config.getProjectByName('a')!;
        await runAsync({ pnpmFilterArgumentValues: ['a'], selectedProjects: new Set([projectA]) });
        expect(install.mock.calls[1][0].args).toContain('--no-prefer-frozen-lockfile');
        expect((await recordedAsync()) !== previous).toBe(filteredUpdateResolvesAll);
        if (!filteredUpdateResolvesAll) {
          await expect(checkAsync()).rejects.toThrow(AlreadyReportedError);
          await runAsync();
          expect(install.mock.calls[2][0].args).toContain('--no-prefer-frozen-lockfile');
        }
        expect(await recordedAsync()).not.toBe(previous);
        await checkAsync();
      }
    );

    it('adopts the global pnpmfile if an older Rush version wrote the last-install flag', async () => {
      const { config, hook, install, runAsync, recordedAsync } =
        await preparePnpmfileLifecycleAsync('11.29.1');
      await runAsync({ allowShrinkwrapUpdates: false });
      const flag = getCommonTempFlag(config, config.defaultSubspace);
      const olderState = (await flag.tryLoadStateAsync())!;
      delete olderState.pnpmfileHash;
      await JsonFile.saveAsync(olderState, flag.path);
      process.env.PNPM_CONFIG_GLOBAL_PNPMFILE = hook;
      await runAsync({ allowShrinkwrapUpdates: false });
      await runAsync({ allowShrinkwrapUpdates: false, checkOnly: true });
      expect(install).toHaveBeenCalledTimes(1);
      const adopted: string | undefined = await recordedAsync();
      expect(adopted).toEqual(expect.any(String));
      expect(adopted).not.toBe('none');
      // A later change is still pending until an update resolves it.
      await FileSystem.writeFileAsync(hook, 'exports.hooks = { readPackage: (p) => ({ ...p }) };');
      await runAsync({ allowShrinkwrapUpdates: false });
      expect(install).toHaveBeenCalledTimes(2);
      expect(await recordedAsync()).toBe(adopted);
      await runAsync();
      expect(install.mock.calls[2][0].args).toContain('--no-prefer-frozen-lockfile');
    });

    it.each([{ checkOnly: false }, { checkOnly: true }])(
      'makes every subspace install again before a single-subspace install resets the variant (checkOnly: $checkOnly)',
      async ({ checkOnly }) => {
        const config: RushConfiguration = await prepareRepoWithoutCatalogsAsync('10.27.0');
        const subspace: Subspace = config.defaultSubspace;
        await FileSystem.writeFileAsync(
          subspace.getCommittedShrinkwrapFilePath(),
          getShrinkwrapText('18.3.1')
        );
        for (const s of config.subspaces) {
          await FileSystem.ensureFolderAsync(s.getSubspaceTempFolderPath());
          // Older Rush versions wrote subspace flags without the variant.
          await getCommonTempFlag(config, s).createAsync();
        }
        // The last named variant was installed, then removed from rush.json.
        await JsonFile.saveAsync({ variant: 'canary' }, config.currentVariantJsonFilePath);
        jest.spyOn(InstallHelpers, 'ensureLocalPackageManagerAsync').mockResolvedValue(undefined);

        // Like "rush add" or "rush build --install", which install one subspace and update current-variants.json.
        const manager: TestWorkspaceInstallManager = createInstallManager(config, subspace, undefined, {
          allowShrinkwrapUpdates: false,
          checkOnly
        });
        const { variantIsUpToDate } = await manager.prepareForTestAsync(subspace);

        expect(config.subspaces.length).toBeGreaterThan(1);
        for (const s of config.subspaces) {
          expect(FileSystem.exists(getCommonTempFlag(config, s).path)).toBe(checkOnly);
        }
        expect(await JsonFile.loadAsync(config.currentVariantJsonFilePath)).toEqual({
          variant: checkOnly ? 'canary' : null
        });
        expect(variantIsUpToDate).toBe(false);
      }
    );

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
        // Rush rejects the hooks before PNPM runs them, since they could change the installation.
        expect(configQuery).toHaveBeenCalled();
        for (const [{ args }] of configQuery.mock.calls) {
          expect(args).toContain('--config.ignore-pnpmfile=true');
        }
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

    it.each(['throws', 'is refused'])(
      'invalidates the previous install and link flags when a beforeInstall hook %s',
      async (outcome) => {
        const config: RushConfiguration = await prepareRepoWithoutCatalogsAsync('12.24.0');
        const subspace: Subspace = config.defaultSubspace;
        await FileSystem.writeFileAsync(
          subspace.getCommittedShrinkwrapFilePath(),
          getShrinkwrapText('18.2.0')
        );
        jest.spyOn(InstallHelpers, 'ensureLocalPackageManagerAsync').mockResolvedValue(undefined);
        const install = jest.spyOn(Utilities, 'executeCommandWithRetryAsync').mockResolvedValue(undefined);
        const flags: string[] = ['last-install.flag', 'last-link.flag'].map(
          (name) => `${subspace.getSubspaceTempFolderPath()}/${name}`
        );
        for (const flag of flags) {
          await FileSystem.writeFileAsync(flag, '{}');
        }
        // The hook may have changed the installed packages before it failed.
        const beforeInstallAsync = jest.fn(async () => {
          if (outcome === 'throws') {
            throw new Error('The hook failed');
          }
          configQuery.mockResolvedValue(configResult({ lockfile: false }));
        });

        await expect(
          createInstallManager(config, subspace, undefined, { beforeInstallAsync }).doInstallAsync()
        ).rejects.toThrow(
          outcome === 'throws' ? 'The hook failed' : 'cannot disable the shared PNPM lockfile'
        );

        expect(install).not.toHaveBeenCalled();
        for (const flag of flags) {
          expect(await FileSystem.existsAsync(flag)).toBe(false);
        }
      }
    );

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
