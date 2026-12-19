// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import { FileSystem, JsonFile, Path } from '@rushstack/node-core-library';
import { StringBufferTerminalProvider, Terminal } from '@rushstack/terminal';

import { EnvironmentConfiguration, EnvironmentVariableNames } from '../../api/EnvironmentConfiguration';
import { RushConfiguration } from '../../api/RushConfiguration';
import { RushGlobalFolder } from '../../api/RushGlobalFolder';
import type { Subspace } from '../../api/Subspace';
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

    beforeEach(async () => {
      jest.replaceProperty(process, 'env', { ...process.env });
      delete process.env.PNPM_CONFIG_EXCLUDE_LINKS_FROM_LOCKFILE;
      delete process.env.pnpm_config_exclude_links_from_lockfile;
      delete process.env.NPM_CONFIG_EXCLUDE_LINKS_FROM_LOCKFILE;
      delete process.env.npm_config_exclude_links_from_lockfile;
      delete process.env.npm_config_userconfig;
      delete process.env[EnvironmentVariableNames.RUSH_PNPM_STORE_PATH];
      delete process.env[EnvironmentVariableNames.RUSH_PNPM_ENABLE_GLOBAL_VIRTUAL_STORE];
      EnvironmentConfiguration.reset();
      EnvironmentConfiguration.validate({ doNotNormalizePaths: true });
      await FileSystem.ensureEmptyFolderAsync(tempFolderPath);
    });

    afterEach(async () => {
      jest.restoreAllMocks();
      EnvironmentConfiguration.reset();
      await FileSystem.deleteFolderAsync(tempFolderPath);
    });

    async function prepareFixtureRepoAsync(options: {
      pnpmStore?: PnpmStoreLocation;
      pnpmVersion?: string;
      excludeLinksFromLockfile?: boolean | string;
      environmentVariables?: IConfigurationEnvironment;
    }): Promise<RushConfiguration> {
      const repoPath: string = `${tempFolderPath}/repo`;
      await FileSystem.copyFilesAsync({
        sourcePath: fixtureRepoPath,
        destinationPath: repoPath
      });

      const rushJsonPath: string = `${repoPath}/rush.json`;
      const rushJson: Record<string, unknown> = await JsonFile.loadAsync(rushJsonPath);
      rushJson.pnpmVersion = options.pnpmVersion ?? '10.12.1';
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

      if (options.excludeLinksFromLockfile !== undefined) {
        await JsonFile.saveAsync(
          { pnpmWorkspaceSettings: { excludeLinksFromLockfile: options.excludeLinksFromLockfile } },
          `${repoPath}/common/config/subspaces/default/pnpm-config.json`,
          { updateExistingFile: true }
        );
      }

      const rushConfiguration: RushConfiguration = RushConfiguration.loadFromConfigurationFile(rushJsonPath);
      await FileSystem.ensureFolderAsync(rushConfiguration.defaultSubspace.getSubspaceTempFolderPath());
      return rushConfiguration;
    }

    function createInstallManager(rushConfiguration: RushConfiguration): TestWorkspaceInstallManager {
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
        variant: undefined,
        maxInstallAttempts: 1,
        pnpmFilterArgumentValues: [],
        selectedProjects: new Set(rushConfiguration.projects),
        subspace: rushConfiguration.defaultSubspace,
        terminal
      };
      const rushGlobalFolder: RushGlobalFolder = new RushGlobalFolder();

      return new TestWorkspaceInstallManager(
        rushConfiguration,
        rushGlobalFolder,
        new PurgeManager(rushConfiguration, rushGlobalFolder),
        options
      );
    }

    it.each([
      ['10.27.0', undefined, {}, 'true'],
      ['10.27.0', undefined, { CHECK_EXCLUDE: 'false' }, 'false'],
      ['10.27.0', undefined, { NPM_CONFIG_EXCLUDE_LINKS_FROM_LOCKFILE: 'false' }, 'true'],
      ['10.27.0', true, { ['npm_config_exclude_links_from_lockfile']: 'false' }, true],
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
        const alternate = typeof expected === 'string' ? (expected === 'true' ? 'false' : 'true') : !expected;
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
            lockfile,
            'exclude-links-from-lockfile=${CHECK_EXCLUDE:-false}'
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
      ['9.15.9', undefined, true],
      ['10.27.0', undefined, false],
      ['11.29.0', false, false],
      ['12.24.0', '${CHECK_EXCLUDE?}', false]
    ] as const)(
      'checks the recorded PNPM %s exclusion setting even without links',
      async (pnpmVersion, setting, useUserConfig) => {
        process.env.NPM_CONFIG_CHECK_EXCLUDE = 'true';
        process.env.CHECK_EXCLUDE = 'false';
        if (useUserConfig) {
          await FileSystem.writeFileAsync(`${tempFolderPath}/.npmrc`, 'exclude-links-from-lockfile=true');
        }
        const configuration = await prepareFixtureRepoAsync({
          pnpmVersion,
          excludeLinksFromLockfile: setting,
          environmentVariables: {
            HOME: { value: tempFolderPath, override: true },
            USERPROFILE: { value: tempFolderPath, override: true }
          }
        });
        const subspace = configuration.defaultSubspace;
        subspace.getRepoState().refreshState(configuration, subspace);
        const manager = createInstallManager(configuration);
        for (const recorded of [false, true, undefined]) {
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
            'exclude-links-from-lockfile=${NPM_CONFIG_CHECK_EXCLUDE}'
          );
          const stale = recorded !== undefined && recorded !== useUserConfig;
          expect(shrinkwrapWarnings).toEqual(
            stale ? [expect.stringContaining('excludeLinksFromLockfile')] : []
          );
          expect(shrinkwrapIsUpToDate).toBe(!stale);
        }
      }
    );

    it.each([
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
