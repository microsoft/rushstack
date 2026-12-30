// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import { FileSystem, type IWaitForExitResult, JsonFile } from '@rushstack/node-core-library';
import { StringBufferTerminalProvider, Terminal } from '@rushstack/terminal';

import { EnvironmentConfiguration, EnvironmentVariableNames } from '../../api/EnvironmentConfiguration';
import { RushConfiguration } from '../../api/RushConfiguration';
import { RushGlobalFolder } from '../../api/RushGlobalFolder';
import type { Subspace } from '../../api/Subspace';
import { WorkspaceInstallManager } from '../installManager/WorkspaceInstallManager';
import { PurgeManager } from '../PurgeManager';
import type { IInstallManagerOptions } from '../base/BaseInstallManagerTypes';
import type { IConfigurationEnvironment } from '../base/BasePackageManagerOptionsConfiguration';
import type { PnpmLinkExclusion } from '../pnpm/PnpmLinkExclusion';
import type { PnpmStoreLocation } from '../pnpm/PnpmOptionsConfiguration';
import type { PnpmShrinkwrapFile } from '../pnpm/PnpmShrinkwrapFile';
import { Utilities } from '../../utilities/Utilities';

export class TestWorkspaceInstallManager extends WorkspaceInstallManager {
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

export const configResult = (settings: object): IWaitForExitResult<string> => ({
  stdout: JSON.stringify(settings),
  stderr: '',
  exitCode: 0,
  signal: null
});

export async function setupWorkspaceTestAsync(tempFolderPath: string): Promise<jest.SpyInstance> {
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
  return jest.spyOn(Utilities, 'executeCommandAndCaptureOutputAsync').mockResolvedValue(configResult({}));
}

export async function cleanupWorkspaceTestAsync(tempFolderPath: string): Promise<void> {
  jest.restoreAllMocks();
  EnvironmentConfiguration.reset();
  await FileSystem.deleteFolderAsync(tempFolderPath);
}

export async function prepareWorkspaceRepoAsync(
  tempFolderPath: string,
  options: {
    pnpmStore?: PnpmStoreLocation;
    pnpmVersion?: string;
    injected?: boolean;
    excludeLinksFromLockfile?: PnpmLinkExclusion;
    workspaceSettings?: Record<string, unknown>;
    environmentVariables?: IConfigurationEnvironment;
    globalOverrides?: Record<string, string>;
  }
): Promise<RushConfiguration> {
  const repoPath: string = `${tempFolderPath}/repo`;
  await FileSystem.copyFilesAsync({
    sourcePath: options.injected
      ? `${__dirname}/../pnpm/test/repoWithInjectedSubspaceCatalogs`
      : `${__dirname}/repoWithSubspacesCatalogs`,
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

export function getInstallOptions(rushConfiguration: RushConfiguration): IInstallManagerOptions {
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

export function createInstallManager(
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

export function getShrinkwrapText(reactSpecifier: string): string {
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

// Only the consumer's catalog appears in the lockfile. The global shim rewrites workspace:* to file:.
export const injectedLockfile: string = `lockfileVersion: '9.0'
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

export const installedInjectedLockfile: string = injectedLockfile.replace(
  'workspace:*',
  'file:../catalog-provider'
);
