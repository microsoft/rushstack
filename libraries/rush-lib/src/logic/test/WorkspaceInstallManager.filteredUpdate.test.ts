// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import { FileSystem } from '@rushstack/node-core-library';

import { EnvironmentConfiguration, EnvironmentVariableNames } from '../../api/EnvironmentConfiguration';
import { DependencyType } from '../../api/PackageJsonEditor';
import type { RushConfiguration } from '../../api/RushConfiguration';
import type { RushConfigurationProject } from '../../api/RushConfigurationProject';
import type { Subspace } from '../../api/Subspace';
import { WorkspaceInstallManager } from '../installManager/WorkspaceInstallManager';
import { PnpmShrinkwrapFile } from '../pnpm/PnpmShrinkwrapFile';
import { Utilities } from '../../utilities/Utilities';
import {
  type TestWorkspaceInstallManager,
  createFixtureRepoAsync,
  createInstallManager,
  isolatePnpmSettings
} from './WorkspaceInstallManagerTestUtilities';

describe(WorkspaceInstallManager.name, () => {
  describe('prepareCommonTempAsync before a filtered "rush update"', () => {
    const tempFolderPath: string = `${__dirname}/temp/${WorkspaceInstallManager.name}FilteredUpdate`;

    let configQuery: jest.SpyInstance;

    beforeEach(async () => {
      jest.replaceProperty(process, 'env', { ...process.env });
      isolatePnpmSettings(tempFolderPath);
      delete process.env[EnvironmentVariableNames.RUSH_PNPM_STORE_PATH];
      delete process.env[EnvironmentVariableNames.RUSH_PNPM_ENABLE_GLOBAL_VIRTUAL_STORE];
      EnvironmentConfiguration.reset();
      EnvironmentConfiguration.validate({ doNotNormalizePaths: true });
      await FileSystem.ensureEmptyFolderAsync(tempFolderPath);
      PnpmShrinkwrapFile.clearCache();
      configQuery = jest
        .spyOn(Utilities, 'executeCommandAndCaptureOutputAsync')
        .mockResolvedValue({ stdout: '{}', stderr: '', exitCode: 0, signal: null });
    });

    afterEach(async () => {
      jest.restoreAllMocks();
      EnvironmentConfiguration.reset();
      await FileSystem.deleteFolderAsync(tempFolderPath);
    });

    it.each([
      // Before PNPM 11, .npmrc can enable "auto-install-peers", so PNPM installs b's new peer dependency.
      { scenario: 'unselected new peer', pnpmVersion: '10.27.0', override: undefined, error: 'out of date' },
      { scenario: 'unselected new peer', pnpmVersion: '11.29.0', override: undefined, error: undefined },
      { scenario: 'selected peer', pnpmVersion: '10.27.0', override: undefined, error: undefined },
      // An override for b replaces its catalog reference, so only a uses the entry.
      {
        scenario: 'selected overridden',
        pnpmVersion: '10.27.0',
        override: '18.3.1',
        error: 'remove that entry'
      },
      { scenario: 'selected overridden', pnpmVersion: '11.28.5', override: '-', error: 'remove that entry' }
    ])(
      'checks the $scenario catalog reference with PNPM $pnpmVersion and override $override',
      async ({ scenario, pnpmVersion, override, error }) => {
        const config: RushConfiguration = await createFixtureRepoAsync(tempFolderPath, {
          pnpmVersion,
          globalOverrides: override ? { 'b>react': override } : undefined
        });
        const subspace: Subspace = config.defaultSubspace;
        // Only .npmrc sets "auto-install-peers" for the peer rows.
        Object.defineProperty(config.pnpmOptions, 'autoInstallPeers', {
          value: override ? false : undefined
        });
        const npmrcText: string | undefined = override ? undefined : 'auto-install-peers=true';
        if (npmrcText) {
          await FileSystem.writeFileAsync(`${subspace.getSubspaceConfigFolderPath()}/.npmrc`, npmrcText);
        }
        const b: RushConfigurationProject = config.getProjectByName('b')!;
        b.packageJsonEditor.addOrUpdateDependency(
          'react',
          'catalog:',
          override ? DependencyType.Regular : DependencyType.Peer
        );
        await subspace.getPnpmOptions()!.updateGlobalCatalogsAsync({
          default: { react: scenario.startsWith('unselected') ? '^19.0.0' : '^18.0.0' }
        });
        const bReact: string =
          scenario === 'selected peer' ? "      react: { specifier: 'catalog:', version: 18.3.1 }\n" : '';
        const lockfile: PnpmShrinkwrapFile = await PnpmShrinkwrapFile.loadFromStringAsync(
          `lockfileVersion: '9.0'
catalogs: { default: { react: { specifier: ^18.0.0, version: 18.3.1 } } }
${override ? `overrides:\n  b>react: '${override}'\n` : ''}importers:
  .: {}
  ../../../a:
    dependencies:
      react: { specifier: 'catalog:', version: 18.3.1 }
  ../../../b:
    dependencies:
      foo: { specifier: ~1.0.0, version: 1.0.0 }
${bReact}  ../../../c:
    dependencies:
      b: { specifier: 'workspace:*', version: 'link:../b' }
`,
          { subspaceHasNoProjects: false }
        );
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
          lockfile,
          npmrcText
        );
        if (error) {
          await expect(preparation).rejects.toThrow(error);
          expect(configQuery).not.toHaveBeenCalled();
        } else {
          await expect(preparation).resolves.toMatchObject({ shrinkwrapIsUpToDate: false });
        }
      }
    );
  });
});
