// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import { FileSystem, JsonFile, Path } from '@rushstack/node-core-library';
import { StringBufferTerminalProvider, Terminal } from '@rushstack/terminal';

import { EnvironmentConfiguration, EnvironmentVariableNames } from '../../api/EnvironmentConfiguration';
import { DependencyType } from '../../api/PackageJsonEditor';
import { RushConfiguration } from '../../api/RushConfiguration';
import { RushGlobalFolder } from '../../api/RushGlobalFolder';
import type { Subspace } from '../../api/Subspace';
import {
  WorkspaceInstallManager,
  validateGlobalVirtualStoreOptionsAndGetWarning
} from '../installManager/WorkspaceInstallManager';
import { PurgeManager } from '../PurgeManager';
import type { IInstallManagerOptions } from '../base/BaseInstallManagerTypes';
import type { PnpmStoreLocation } from '../pnpm/PnpmOptionsConfiguration';
import { PnpmDirectLinks } from '../pnpm/PnpmDirectLinks';
import { PnpmShrinkwrapFile } from '../pnpm/PnpmShrinkwrapFile';

class TestWorkspaceInstallManager extends WorkspaceInstallManager {
  public prepareCommonTempForTestAsync(
    subspace: Subspace,
    shrinkwrapFile?: PnpmShrinkwrapFile
  ): Promise<{ shrinkwrapIsUpToDate: boolean; shrinkwrapWarnings: string[] }> {
    return super.prepareCommonTempAsync(subspace, shrinkwrapFile);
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
      await JsonFile.saveAsync(commonPnpmConfigJson, commonPnpmConfigPath, { updateExistingFile: true });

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

    function getShrinkwrapFile(reactSpecifier: string): PnpmShrinkwrapFile {
      const catalogs: string =
        reactSpecifier === 'catalog:'
          ? 'catalogs: { default: { react: { specifier: ^18.0.0, version: 18.3.1 } } }'
          : '';
      return PnpmShrinkwrapFile.loadFromString(
        `lockfileVersion: '9.0'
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
`,
        { subspaceHasNoProjects: false }
      );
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
