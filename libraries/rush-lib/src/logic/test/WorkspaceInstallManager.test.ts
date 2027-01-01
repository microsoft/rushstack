// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import { AlreadyReportedError, FileSystem, JsonFile, Path } from '@rushstack/node-core-library';
import { StringBufferTerminalProvider, Terminal } from '@rushstack/terminal';
import yaml from 'js-yaml';

import { EnvironmentConfiguration, EnvironmentVariableNames } from '../../api/EnvironmentConfiguration';
import { DependencyType } from '../../api/PackageJsonEditor';
import { RushConfiguration } from '../../api/RushConfiguration';
import type { RushConfigurationProject } from '../../api/RushConfigurationProject';
import { getCommonTempFlag } from '../../api/LastInstallFlag';
import { RushGlobalFolder } from '../../api/RushGlobalFolder';
import type { Subspace } from '../../api/Subspace';
import { InstallHelpers } from '../installManager/InstallHelpers';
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

    async function prepareWithBuildPolicyAsync(config: RushConfiguration, npmrc?: string): Promise<void> {
      const subspace = config.defaultSubspace;
      const manager = createInstallManager(config, subspace, undefined, { recheckShrinkwrap: true });
      await manager.prepareCommonTempForTestAsync(subspace, undefined, npmrc);
    }

    it('rejects a PNPM 12 environment grant overriding a subspace denial before querying PNPM', async () => {
      const config = await prepareFixtureRepoAsync({
        pnpmVersion: '12.24.0',
        environmentVariables: { PNPM_CONFIG_ALLOW_BUILDS: { value: '{"probe":true}', override: true } }
      });
      await config.defaultSubspace.getPnpmOptions()!.updateGlobalAllowBuildsAsync({ probe: false });
      await expect(prepareWithBuildPolicyAsync(config)).rejects.toThrow('PNPM_CONFIG_ALLOW_BUILDS');
      expect(configQuery).not.toHaveBeenCalled();
    });

    it('rejects PNPM 10 .npmrc grants that override subspace ignoredBuiltDependencies', async () => {
      const config = await prepareFixtureRepoAsync({
        pnpmVersion: '10.34.9',
        workspaceSettings: { ignoredBuiltDependencies: ['probe'] }
      });
      const npmrc = 'only-built-dependencies[]=probe@file:../../probe.tgz\n';
      FileSystem.writeFile(`${config.defaultSubspace.getSubspaceTempFolderPath()}/.npmrc`, npmrc);
      await expect(prepareWithBuildPolicyAsync(config, npmrc)).rejects.toThrow(
        /only-built-dependencies.*ignoredBuiltDependencies/
      );
      expect(configQuery).not.toHaveBeenCalled();
    });

    it.each([
      { globalNeverBuiltDependencies: ['probe'] },
      { unsupportedPackageJsonSettings: { pnpm: { onlyBuiltDependencies: ['other'] } } }
    ])('ignores shadowed PNPM 10 .npmrc grants with %j', async (buildSettings) => {
      const config = await prepareFixtureRepoAsync({
        pnpmVersion: '10.27.0',
        workspaceSettings: { ignoredBuiltDependencies: ['probe'] },
        buildSettings
      });
      FileSystem.writeFile(`${tempFolderPath}/.npmrc`, 'only-built-dependencies[]=probe\n');
      await prepareWithBuildPolicyAsync(config);
      expect(configQuery.mock.calls.map(([{ args }]) => args)).toEqual([
        getConfigListArgs(config.packageManagerToolVersion),
        getConfigListArgs(config.packageManagerToolVersion, '--ignore-workspace')
      ]);
    });

    it.each(['10.12.1', '10.13.0'])(
      'checks if an explicit false supersedes .npmrc grants in PNPM %s',
      async (pnpmVersion) => {
        const config = await prepareFixtureRepoAsync({
          pnpmVersion,
          workspaceSettings: { ignoredBuiltDependencies: ['probe'], dangerouslyAllowAllBuilds: false }
        });
        FileSystem.writeFile(`${tempFolderPath}/.npmrc`, 'only-built-dependencies[]=probe\n');
        const prepared = prepareWithBuildPolicyAsync(config);
        if (pnpmVersion === '10.12.1') {
          await expect(prepared).rejects.toThrow(/only-built-dependencies.*ignoredBuiltDependencies/);
          expect(configQuery).not.toHaveBeenCalled();
        } else {
          await prepared;
          expect(configQuery).toHaveBeenCalledTimes(2);
        }
      }
    );

    it.each(['11.0.6', '12.8.0', '12.29.0'])(
      'rejects an ambient blanket override only when it can bypass an explicit PNPM %s policy',
      async (pnpmVersion) => {
        const config = await prepareFixtureRepoAsync({ pnpmVersion });
        process.env.PNPM_CONFIG_DANGEROUSLY_ALLOW_ALL_BUILDS = 'true';
        await prepareWithBuildPolicyAsync(config);
        await config.defaultSubspace.getPnpmOptions()!.updateGlobalAllowBuildsAsync({ probe: false });
        await expect(prepareWithBuildPolicyAsync(config)).rejects.toThrow(
          'PNPM_CONFIG_DANGEROUSLY_ALLOW_ALL_BUILDS'
        );
        expect(configQuery).toHaveBeenCalledTimes(1);
      }
    );

    it.each([
      ['10.27.0', 'workspace'],
      ['11.0.5', 'workspace'],
      ['11.29.1', 'workspace'],
      ['11.29.1', 'interpolated'],
      ['11.29.1', 'global'],
      ['12.8.0', 'global'],
      ['12.11.2', 'workspace']
    ])('protects denials from the PNPM %s blanket switch in %s settings', async (pnpmVersion, source) => {
      // JS PNPM treats even the interpolated string "false" as truthy. Before 11.0.6 it ignores uppercase options.
      process.env.ALLOW_ALL = 'false';
      if (pnpmVersion === '11.0.5') process.env.PNPM_CONFIG_DANGEROUSLY_ALLOW_ALL_BUILDS = 'false';
      if (source === 'global') {
        JsonFile.save({ dangerouslyAllowAllBuilds: true }, `${tempFolderPath}/config/pnpm/config.yaml`, {
          ensureFolderExists: true
        });
      }
      const config = await prepareFixtureRepoAsync({
        pnpmVersion,
        workspaceSettings:
          source === 'global'
            ? {}
            : { dangerouslyAllowAllBuilds: source === 'interpolated' ? '${ALLOW_ALL}' : true }
      });
      await config.defaultSubspace.getPnpmOptions()!.updateGlobalAllowBuildsAsync({ probe: false });
      await expect(prepareWithBuildPolicyAsync(config)).rejects.toThrow(
        /dangerouslyAllowAllBuilds.*pnpm-config\.json/
      );
      expect(configQuery).not.toHaveBeenCalled();
    });

    it.each([
      ['10.27.0', 'never'],
      ['10.34.10', 'ignored'],
      ['10.12.1', 'npmrc'],
      ['10.27.0', 'npmrc']
    ])('protects PNPM %s legacy denials against a blanket grant (%s)', async (pnpmVersion, source) => {
      const config = await prepareFixtureRepoAsync({
        pnpmVersion,
        buildSettings: source === 'never' ? { globalNeverBuiltDependencies: ['probe'] } : undefined,
        workspaceSettings: {
          ...(source !== 'never' && { ignoredBuiltDependencies: ['probe'] }),
          ...(source !== 'npmrc' && { dangerouslyAllowAllBuilds: true })
        }
      });
      if (source === 'npmrc') {
        FileSystem.writeFile(`${tempFolderPath}/.npmrc`, 'dangerously-allow-all-builds=true\n');
      }
      await expect(prepareWithBuildPolicyAsync(config)).rejects.toThrow(/dangerouslyAllowAllBuilds/);
      expect(configQuery).not.toHaveBeenCalled();
    });

    it.each([
      ['10.27.0', 'npmrc'],
      ['11.0.6', 'environment'],
      ['11.29.1', 'workspace'],
      ['12.8.0', 'environment'],
      ['12.12.0', 'exceptions'],
      ['12.30.1', 'exceptions']
    ])('allows PNPM %s to enforce denials with %s precedence', async (pnpmVersion, source) => {
      if (source === 'npmrc') {
        FileSystem.writeFile(`${tempFolderPath}/.npmrc`, 'dangerously-allow-all-builds=true\n');
      }
      if (source === 'environment') process.env.npm_config_dangerously_allow_all_builds = 'false';
      if (source === 'workspace') {
        JsonFile.save({ dangerouslyAllowAllBuilds: true }, `${tempFolderPath}/config/pnpm/config.yaml`, {
          ensureFolderExists: true
        });
      }
      const config = await prepareFixtureRepoAsync({
        pnpmVersion,
        workspaceSettings: source === 'npmrc' ? {} : { dangerouslyAllowAllBuilds: source !== 'workspace' }
      });
      await config.defaultSubspace.getPnpmOptions()!.updateGlobalAllowBuildsAsync({ probe: false });
      await prepareWithBuildPolicyAsync(config);
      expect(configQuery).toHaveBeenCalled();
    });

    it.each([
      ['12.11.0', undefined],
      ['12.23.0', undefined],
      ['12.15.0', ['permissions']],
      ['12.24.0', ['allowBuilds']],
      ['12.30.1', '*']
    ] as const)(
      'rejects PNPM %s permissions overriding a denial (include: %j)',
      async (pnpmVersion, keys) => {
        const permissions = { probe: { build: true } };
        const allowBuilds = { probe: false };
        const config = await prepareFixtureRepoAsync({
          pnpmVersion,
          workspaceSettings: keys ? { include: { './shared.yaml': keys } } : { permissions }
        });
        const subspace = config.defaultSubspace;
        if (keys) {
          JsonFile.save({ permissions, allowBuilds }, `${subspace.getSubspaceTempFolderPath()}/shared.yaml`);
        } else {
          await subspace.getPnpmOptions()!.updateGlobalAllowBuildsAsync(allowBuilds);
        }
        await expect(prepareWithBuildPolicyAsync(config)).rejects.toThrow(/permissions.*probe.*allowBuilds/);
        expect(configQuery).not.toHaveBeenCalled();
      }
    );

    it.each([
      ['12.24.0', 'probe', { rules: { probe: { build: true } } }],
      ['12.31.0', 'build', { unused: 'ignore', rules: { build: { build: true } } }],
      ['12.31.0', 'rules', { rules: { build: true } }],
      ['12.31.0', 'probe', { rules: {}, probe: { build: true } }]
    ] as const)(
      'checks grouped and flat PNPM %s permissions for "%s" (%j)',
      async (pnpmVersion, selector, permissions) => {
        const config = await prepareFixtureRepoAsync({ pnpmVersion, workspaceSettings: { permissions } });
        await config.defaultSubspace.getPnpmOptions()!.updateGlobalAllowBuildsAsync({ [selector]: false });
        await expect(prepareWithBuildPolicyAsync(config)).rejects.toThrow(/permissions.*allowBuilds/);
        expect(configQuery).not.toHaveBeenCalled();
      }
    );

    it('does not interpret permissions.rules as a selector map before PNPM 12.24', async () => {
      const config = await prepareFixtureRepoAsync({
        pnpmVersion: '12.23.0',
        workspaceSettings: { permissions: { rules: { probe: { build: true } } } }
      });
      await config.defaultSubspace.getPnpmOptions()!.updateGlobalAllowBuildsAsync({ probe: false });
      await prepareWithBuildPolicyAsync(config);
      expect(configQuery).toHaveBeenCalledTimes(1);
    });

    it.each(['12.17.0', '12.24.0'])(
      'keeps a more specific denial with a distinct PNPM %s permissions grant',
      async (pnpmVersion) => {
        const config = await prepareFixtureRepoAsync({
          pnpmVersion,
          workspaceSettings: { permissions: { probe: { build: true } } }
        });
        await config.defaultSubspace.getPnpmOptions()!.updateGlobalAllowBuildsAsync({ 'probe@1.0.0': false });
        await prepareWithBuildPolicyAsync(config);
        expect(configQuery).toHaveBeenCalled();
      }
    );

    it.each([
      ['12.11.2', 'probe', 'permissions', true],
      ['12.12.0', 'probe', 'permissions', false],
      ['12.12.0', 'probe@1.0.0', 'allowBuilds', true],
      ['12.17.0', '@scope/probe@1.0.0 || 2.0.0', 'permissions', true],
      ['12.22.0', 'probe@1.0.0-beta.1', 'allowBuilds', true],
      ['12.22.0', 'probe@lab:1.0.0', 'permissions', false],
      ['12.22.0', 'probe@file:../../probe.tgz', 'allowBuilds', false],
      ['12.23.0', 'probe@1.0.0', 'allowBuilds', false],
      ['12.23.0', '@scope/probe@1.0.0', 'permissions', false]
    ] as const)(
      'checks PNPM %s blanket exceptions for %s via %s',
      async (pnpmVersion, selector, setting, reject) => {
        const config = await prepareFixtureRepoAsync({
          pnpmVersion,
          workspaceSettings: {
            dangerouslyAllowAllBuilds: true,
            ...(setting === 'permissions' && { permissions: { [selector]: { build: false } } })
          }
        });
        if (setting === 'allowBuilds') {
          await config.defaultSubspace.getPnpmOptions()!.updateGlobalAllowBuildsAsync({ [selector]: false });
        }
        const preparing = prepareWithBuildPolicyAsync(config);
        if (reject) {
          await expect(preparing).rejects.toThrow(/dangerouslyAllowAllBuilds/);
          expect(configQuery).not.toHaveBeenCalled();
        } else {
          await preparing;
          expect(configQuery).toHaveBeenCalled();
        }
      }
    );

    it.each([
      ['12.8.0', 'probe@lab:1.0.0', true],
      ['12.12.0', 'probe@tool:1.0.0', true],
      ['12.12.1', 'probe@tool:1.0.0', false],
      ['12.17.0', 'probe@lab:1.0.0', true],
      ['12.17.0', 'probe@aqua:1.0.0', true],
      ['12.17.0', 'probe@FILE:1.0.0', true],
      ['12.17.0', 'probe@PKG:1.0.0', false],
      ['12.17.0', 'probe@lab:3.0.0', false],
      ['12.17.0', 'probe@file:1.0.0', false],
      ['12.23.0', 'probe@lab:1.0.0', false]
    ] as const)(
      'checks whether PNPM %s can grant %s despite a version denial',
      async (pnpmVersion, grant, reject) => {
        const config = await prepareFixtureRepoAsync({ pnpmVersion });
        await config.defaultSubspace.getPnpmOptions()!.updateGlobalAllowBuildsAsync({
          'probe@1.0.0 || 2.0.0': false,
          [grant]: true
        });
        const preparing = prepareWithBuildPolicyAsync(config);
        if (reject) {
          await expect(preparing).rejects.toThrow(/despite the build denial for "probe@1\.0\.0.*12\.23/);
          expect(configQuery).not.toHaveBeenCalled();
        } else {
          await preparing;
        }
      }
    );

    it.each([
      [{ dangerouslyAllowAllBuilds: true }, ['dangerouslyAllowAllBuilds']],
      [{ allowBuilds: { 'probe@1.0.0': false } }, '*'],
      [{ permissions: { 'probe@1.0.0': { build: false } } }, ['permissions']]
    ] as const)('checks named registry decisions delegated via include: %j', async (included, selection) => {
      const grant = 'dangerouslyAllowAllBuilds' in included;
      const config = await prepareFixtureRepoAsync({
        pnpmVersion: '12.17.0',
        workspaceSettings: {
          include: { './shared.yaml': selection },
          ...(!grant && { dangerouslyAllowAllBuilds: true })
        }
      });
      const subspace = config.defaultSubspace;
      if (grant) await subspace.getPnpmOptions()!.updateGlobalAllowBuildsAsync({ 'probe@1.0.0': false });
      JsonFile.save(included, `${subspace.getSubspaceTempFolderPath()}/shared.yaml`);
      await expect(prepareWithBuildPolicyAsync(config)).rejects.toThrow(/dangerouslyAllowAllBuilds/);
      expect(configQuery).not.toHaveBeenCalled();
    });

    it.each([
      ['12.17.0', '*', undefined],
      ['12.17.0', ['allowBuilds'], undefined],
      ['12.17.0', ['permissions'], undefined],
      ['12.17.0', ['dangerouslyAllowAllBuilds'], 'probe'],
      ['12.24.0', ['allowBuilds'], undefined],
      ['12.30.1', ['permissions'], undefined],
      ['12.30.1', ['dangerouslyAllowAllBuilds'], 'probe']
    ] as const)(
      'checks PNPM %s config dependency selection %j without a vulnerable denial',
      async (pnpmVersion, selection, denied) => {
        const config = await prepareFixtureRepoAsync({
          pnpmVersion,
          workspaceSettings: {
            configDependencies: { 'shared-config': '1.0.0+sha512-YQ==' },
            include: { 'shared-config': selection }
          }
        });
        if (denied)
          await config.defaultSubspace.getPnpmOptions()!.updateGlobalAllowBuildsAsync({ [denied]: false });
        if (selection === '*') {
          await expect(prepareWithBuildPolicyAsync(config)).rejects.toThrow(
            'must be delegated a list of settings'
          );
          expect(configQuery).not.toHaveBeenCalled();
          return;
        }
        await prepareWithBuildPolicyAsync(config);
        expect(configQuery).toHaveBeenCalledTimes(1);
      }
    );

    it.each(['globalAllowBuilds', 'local include'])(
      'checks an unknown config dependency grant against a version denial from %s',
      async (source) => {
        const config = await prepareFixtureRepoAsync({
          pnpmVersion: '12.17.0',
          workspaceSettings: {
            configDependencies: { 'shared-config': '1.0.0+sha512-YQ==' },
            include: {
              'shared-config': ['dangerouslyAllowAllBuilds'],
              ...(source === 'local include' && { './settings.yaml': '*' })
            }
          }
        });
        const subspace = config.defaultSubspace;
        if (source === 'local include') {
          JsonFile.save(
            { permissions: { 'probe@1.0.0': { build: false } } },
            `${subspace.getSubspaceTempFolderPath()}/settings.yaml`
          );
        } else {
          await subspace.getPnpmOptions()!.updateGlobalAllowBuildsAsync({ 'probe@1.0.0': false });
        }
        await expect(prepareWithBuildPolicyAsync(config)).rejects.toThrow(
          /dangerouslyAllowAllBuilds.*include/
        );
        expect(configQuery).not.toHaveBeenCalled();

        process.env.PNPM_CONFIG_DANGEROUSLY_ALLOW_ALL_BUILDS = 'false';
        await prepareWithBuildPolicyAsync(config);
        expect(configQuery).toHaveBeenCalledTimes(1);
      }
    );

    it('preserves PNPM 10.12 denials already enforced by neverBuiltDependencies', async () => {
      const config = await prepareFixtureRepoAsync({
        pnpmVersion: '10.12.1',
        buildSettings: { globalNeverBuiltDependencies: ['probe'] },
        workspaceSettings: { ignoredBuiltDependencies: ['probe'], dangerouslyAllowAllBuilds: true }
      });
      await prepareWithBuildPolicyAsync(config);
      expect(configQuery).toHaveBeenCalledTimes(2);
    });

    // PNPM 11 and newer let an inherited environment variable override the workspace file, which a
    // "beforeInstall" hook can change after Rush loaded the settings.
    it.each([
      ['12.24.0', {}, true, 'false', 'true'],
      ['11.29.0', { ignoreScripts: true }, false, undefined, undefined]
    ] as const)(
      'applies the PNPM %s script suppression of the workspace after a beforeInstall hook (configured %j, hook %s)',
      async (pnpmVersion, workspaceSettings, ignoreScripts, override, expected) => {
        if (override !== undefined) process.env.PNPM_CONFIG_IGNORE_SCRIPTS = override;
        const config = await prepareFixtureRepoAsync({ pnpmVersion, workspaceSettings });
        const file = `${config.defaultSubspace.getSubspaceTempFolderPath()}/pnpm-workspace.yaml`;
        jest.spyOn(InstallHelpers, 'ensureLocalPackageManagerAsync').mockResolvedValue(undefined);
        const install = jest
          .spyOn(Utilities, 'executeCommandWithRetryAsync')
          .mockRejectedValue(new Error('PNPM ran'));
        const beforeInstallAsync = jest.fn(async () => {
          const settings = yaml.load(await FileSystem.readFileAsync(file)) as Record<string, unknown>;
          await FileSystem.writeFileAsync(file, yaml.dump({ ...settings, ignoreScripts }));
        });
        const manager = createInstallManager(config, config.defaultSubspace, undefined, {
          beforeInstallAsync
        });
        await expect(manager.doInstallAsync()).rejects.toThrow('PNPM ran');
        expect(beforeInstallAsync).toHaveBeenCalledTimes(1);
        expect(install).toHaveBeenCalledTimes(1);
        expect(install.mock.calls[0][0].environment?.PNPM_CONFIG_IGNORE_SCRIPTS).toBe(expected);
      }
    );

    async function validateAfterBuildHookAsync(
      config: RushConfiguration,
      beforeInstallAsync: () => Promise<void>
    ): Promise<void> {
      const subspace = config.defaultSubspace;
      const manager = createInstallManager(config, subspace, undefined, {
        recheckShrinkwrap: true,
        beforeInstallAsync
      });
      const { validateAfterHookAsync } = (await manager.prepareCommonTempForTestAsync(subspace)) as {
        validateAfterHookAsync?: () => Promise<void>;
      };
      await beforeInstallAsync();
      await validateAfterHookAsync!();
    }

    it.each([
      ['workspace', { allowBuilds: { probe: false, 'probe@1.0.0': true } }],
      ['workspace', { allowBuilds: { 'probe@1.0.0': true } }],
      ['workspace', { onlyBuiltDependencies: ['probe@1.0.0'] }],
      ['manifest', { allowBuilds: { 'probe@1.0.0': true } }],
      ['manifest', { onlyBuiltDependencies: ['probe@1.0.0'] }],
      ['workspace', { onlyBuiltDependenciesFile: './approved.json' }],
      ['configured file', { allowBuilds: { probe: false } }],
      ['legacy denial', { onlyBuiltDependencies: ['probe'] }],
      ['generated denial', { allowBuilds: { probe: false }, onlyBuiltDependencies: ['probe@1.0.0'] }],
      ['generated denial', { ignoredBuiltDependencies: ['probe'], onlyBuiltDependencies: ['probe@1.0.0'] }]
    ] as const)('rechecks PNPM 10 approvals after a beforeInstall hook (%s, %j)', async (source, changes) => {
      const config = await prepareFixtureRepoAsync({
        pnpmVersion: '10.27.0',
        workspaceSettings:
          source === 'configured file' ? { onlyBuiltDependenciesFile: './approved.json' } : undefined,
        buildSettings: source === 'legacy denial' ? { globalNeverBuiltDependencies: ['probe'] } : undefined
      });
      const subspace = config.defaultSubspace;
      if (source === 'workspace' || source === 'manifest') {
        await subspace.getPnpmOptions()!.updateGlobalAllowBuildsAsync({ probe: false });
      }
      const beforeInstallAsync = async (): Promise<void> => {
        const folder = subspace.getSubspaceTempFolderPath();
        if (source === 'manifest' || source === 'legacy denial') {
          const file = `${folder}/package.json`;
          const manifest = await JsonFile.loadAsync(file);
          if (source === 'legacy denial') delete manifest.pnpm.neverBuiltDependencies;
          await JsonFile.saveAsync({ ...manifest, pnpm: { ...manifest.pnpm, ...changes } }, file);
        } else {
          if ('onlyBuiltDependenciesFile' in changes || source === 'configured file') {
            await JsonFile.saveAsync(['probe'], `${folder}/approved.json`);
          }
          const file = `${folder}/pnpm-workspace.yaml`;
          const settings = yaml.load(await FileSystem.readFileAsync(file)) as Record<string, unknown>;
          await FileSystem.writeFileAsync(file, yaml.dump({ ...settings, ...changes }));
        }
      };
      await expect(validateAfterBuildHookAsync(config, beforeInstallAsync)).rejects.toThrow(
        'onlyBuiltDependenciesFile' in changes || source === 'configured file'
          ? /onlyBuiltDependenciesFile/
          : /probe(@1\.0\.0)?.*conflicts with "probe"/
      );
      expect(configQuery).toHaveBeenCalledTimes(2);
    });

    it.each([
      ['dangerously-allow-all-builds=true', /dangerouslyAllowAllBuilds/],
      ['only-built-dependencies[]=probe', /only-built-dependencies.*probe/]
    ] as const)(
      'checks PNPM 10 fallback %s after a hook removes the configured map',
      async (setting, error) => {
        const config = await prepareFixtureRepoAsync({ pnpmVersion: '10.27.0' });
        const subspace = config.defaultSubspace;
        await subspace.getPnpmOptions()!.updateGlobalAllowBuildsAsync({ probe: false });
        const file = `${subspace.getSubspaceTempFolderPath()}/pnpm-workspace.yaml`;
        FileSystem.writeFile(`${tempFolderPath}/.npmrc`, `${setting}\n`);
        await expect(
          validateAfterBuildHookAsync(config, async () => {
            const settings = yaml.load(await FileSystem.readFileAsync(file)) as Record<string, unknown>;
            delete settings.allowBuilds;
            await FileSystem.writeFileAsync(file, yaml.dump(settings));
          })
        ).rejects.toThrow(error);
        expect(configQuery).toHaveBeenCalledTimes(2);
      }
    );

    it.each([
      ['workspace', []],
      ['manifest', ['other']],
      ['generated denial', []],
      ['generated denial', ['other']]
    ] as const)(
      'checks PNPM 10 denylist mode in the %s after a hook (%j)',
      async (source, neverBuiltDependencies) => {
        const config = await prepareFixtureRepoAsync({ pnpmVersion: '10.27.0' });
        const subspace = config.defaultSubspace;
        if (source !== 'generated denial') {
          await subspace.getPnpmOptions()!.updateGlobalAllowBuildsAsync({ 'probe@1.0.0': false });
        }
        const folder = subspace.getSubspaceTempFolderPath();
        await expect(
          validateAfterBuildHookAsync(config, async () => {
            const file = `${folder}/pnpm-workspace.yaml`;
            const settings = yaml.load(await FileSystem.readFileAsync(file)) as Record<string, unknown>;
            delete settings.allowBuilds;
            if (source === 'manifest') {
              const pkg = `${folder}/package.json`;
              await JsonFile.saveAsync({ ...JsonFile.load(pkg), pnpm: { neverBuiltDependencies } }, pkg);
            } else {
              settings.neverBuiltDependencies = neverBuiltDependencies;
              if (source === 'generated denial') settings.ignoredBuiltDependencies = ['probe'];
            }
            await FileSystem.writeFileAsync(file, yaml.dump(settings));
          })
        ).rejects.toThrow(/neverBuiltDependencies.*probe/);
      }
    );

    it.each([
      ['10.12.1', 'workspace'],
      ['10.19.0', 'workspace'],
      ['10.12.1', '.npmrc'],
      ['10.19.0', '.npmrc']
    ])(
      'checks versioned legacy approvals only when PNPM %s supports them (%s)',
      async (pnpmVersion, source) => {
        const config = await prepareFixtureRepoAsync({
          pnpmVersion,
          workspaceSettings: { ignoredBuiltDependencies: ['probe'] }
        });
        const file = `${config.defaultSubspace.getSubspaceTempFolderPath()}/pnpm-workspace.yaml`;
        if (source === '.npmrc') {
          FileSystem.writeFile(`${tempFolderPath}/.npmrc`, 'only-built-dependencies[]=probe@1.0.0\n');
        }
        const validated = validateAfterBuildHookAsync(config, async () => {
          if (source === 'workspace') {
            await FileSystem.appendToFileAsync(file, 'onlyBuiltDependencies: [probe@1.0.0]\n');
          }
        });
        if (pnpmVersion === '10.12.1') {
          await validated;
        } else {
          await expect(validated).rejects.toThrow(
            /probe@1\.0\.0.*conflicts with "probe"|only-built-dependencies.*overrides the denial for "probe"/
          );
        }
      }
    );

    it.each(['10.27.0', '11.29.1'])(
      'rechecks the generated PNPM %s blanket setting after a beforeInstall hook',
      async (pnpmVersion) => {
        const legacy = pnpmVersion.startsWith('10.');
        const config = await prepareFixtureRepoAsync({
          pnpmVersion,
          workspaceSettings: legacy
            ? { ignoredBuiltDependencies: ['probe'], dangerouslyAllowAllBuilds: false }
            : {}
        });
        const subspace = config.defaultSubspace;
        if (legacy) {
          FileSystem.writeFile(`${tempFolderPath}/.npmrc`, 'dangerously-allow-all-builds=true\n');
        } else {
          await subspace.getPnpmOptions()!.updateGlobalAllowBuildsAsync({ probe: false });
        }
        const filename = `${subspace.getSubspaceTempFolderPath()}/pnpm-workspace.yaml`;
        const beforeInstallAsync = async (): Promise<void> => {
          if (legacy) {
            // Remove just the explicit false so the .npmrc grant applies without changing catalogs.
            const text = await FileSystem.readFileAsync(filename);
            await FileSystem.writeFileAsync(
              filename,
              text.replace(/^dangerouslyAllowAllBuilds: false$/m, '')
            );
          } else {
            await FileSystem.appendToFileAsync(filename, 'dangerouslyAllowAllBuilds: true\n');
          }
        };
        await expect(validateAfterBuildHookAsync(config, beforeInstallAsync)).rejects.toThrow(
          /dangerouslyAllowAllBuilds/
        );
        expect(configQuery).toHaveBeenCalledTimes(legacy ? 2 : 1);
      }
    );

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
      await updateAsync(1);
      expect(install.mock.calls[0][0].args).toContain('--prefer-frozen-lockfile');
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
