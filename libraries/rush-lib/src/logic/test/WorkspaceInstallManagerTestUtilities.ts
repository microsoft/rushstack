// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import { FileSystem, type IWaitForExitResult, JsonFile } from '@rushstack/node-core-library';
import { StringBufferTerminalProvider, Terminal } from '@rushstack/terminal';

import { EnvironmentConfiguration, EnvironmentVariableNames } from '../../api/EnvironmentConfiguration';
import { getCommonTempFlag, type LastInstallFlag } from '../../api/LastInstallFlag';
import { RushConfiguration } from '../../api/RushConfiguration';
import { RushGlobalFolder } from '../../api/RushGlobalFolder';
import type { Subspace } from '../../api/Subspace';
import type { IInstallValidation } from '../base/BaseInstallManager';
import type { IInstallManagerOptions } from '../base/BaseInstallManagerTypes';
import type { IConfigurationEnvironment } from '../base/BasePackageManagerOptionsConfiguration';
import { InstallHelpers } from '../installManager/InstallHelpers';
import { WorkspaceInstallManager } from '../installManager/WorkspaceInstallManager';
import type { IPnpmOptionsJson, PnpmStoreLocation } from '../pnpm/PnpmOptionsConfiguration';
import { PnpmShrinkwrapFile } from '../pnpm/PnpmShrinkwrapFile';
import { PurgeManager } from '../PurgeManager';
import { Utilities } from '../../utilities/Utilities';

export class TestWorkspaceInstallManager extends WorkspaceInstallManager {
  /** The checks that the last preparation returned. */
  public validation: IInstallValidation | undefined;

  /**
   * Prepares the temporary folder and runs the checks that BaseInstallManager runs before it syncs the
   * temporary lockfiles.
   */
  public async prepareCommonTempForTestAsync(
    subspace: Subspace,
    shrinkwrapFile?: PnpmShrinkwrapFile,
    npmrcText?: string
  ): Promise<{ shrinkwrapIsUpToDate: boolean; shrinkwrapWarnings: string[]; recommendFullUpdate?: boolean }> {
    const { validation, ...result } = await super.prepareCommonTempAsync(subspace, shrinkwrapFile, npmrcText);
    this.validation = validation;
    await validation?.validateBeforeSyncAsync?.();
    return result;
  }

  public async restoreInterruptedCommandStateForTestAsync(subspace: Subspace): Promise<void> {
    await this.restoreInterruptedCommandStateAsync(subspace);
  }

  public async canSkipInstallForTestAsync(subspace: Subspace): Promise<boolean> {
    return await this.canSkipInstallAsync(new Date(), subspace, undefined);
  }

  public installForTestAsync(subspace: Subspace): Promise<void> {
    return super.installAsync(false, subspace);
  }
}

export const configResult = (settings: object): IWaitForExitResult<string> => ({
  stdout: JSON.stringify(settings),
  stderr: '',
  exitCode: 0,
  signal: null
});

/**
 * PNPM 9 to 11 would otherwise load the pnpmfiles, and PNPM 10 and 11 would install config dependencies,
 * while Rush reads the settings.
 */
export const getConfigListArgs = (pnpmVersion: string, ...args: string[]): string[] => [
  'config',
  'list',
  '--json',
  ...args,
  '--config.ignore-pnpmfile=true',
  ...(/^1[01]\./.test(pnpmVersion) ? ['--config.config-dependencies='] : [])
];

/**
 * Isolates the environment and PNPM settings, and reports empty PNPM settings by default.
 * @returns The mock of the PNPM settings query
 */
export async function setupWorkspaceTestAsync(tempFolderPath: string): Promise<jest.SpyInstance> {
  jest.replaceProperty(process, 'env', { ...process.env });
  isolatePnpmSettings(tempFolderPath);
  delete process.env[EnvironmentVariableNames.RUSH_PNPM_STORE_PATH];
  delete process.env[EnvironmentVariableNames.RUSH_PNPM_ENABLE_GLOBAL_VIRTUAL_STORE];
  EnvironmentConfiguration.reset();
  EnvironmentConfiguration.validate({ doNotNormalizePaths: true });
  await FileSystem.ensureEmptyFolderAsync(tempFolderPath);
  // A cached lockfile would keep the pnpmfile settings of an earlier test's repo.
  PnpmShrinkwrapFile.clearCache();
  return jest.spyOn(Utilities, 'executeCommandAndCaptureOutputAsync').mockResolvedValue(configResult({}));
}

export async function cleanupWorkspaceTestAsync(tempFolderPath: string): Promise<void> {
  jest.restoreAllMocks();
  EnvironmentConfiguration.reset();
  await FileSystem.deleteFolderAsync(tempFolderPath);
}

/**
 * Keeps the PNPM settings and pnpmfiles of the user running the tests out of Rush's settings resolution.
 * Call this after replacing `process.env` for the test.
 */
export function isolatePnpmSettings(tempFolderPath: string): void {
  for (const key of Object.keys(process.env)) {
    if (/^p?npm_config_/i.test(key)) {
      delete process.env[key];
    }
  }
  delete process.env.MISSING_SCOPE;
  delete process.env.MISSING_ROOT;
  delete process.env.NOT_SET;
  delete process.env.UNSET_GLOB;
  delete process.env.DESTDIR;
  process.env.PREFIX = tempFolderPath;
  process.env.HOME = tempFolderPath;
  process.env.USERPROFILE = tempFolderPath;
  process.env.XDG_CONFIG_HOME = `${tempFolderPath}/config`;
}

export async function createInstalledSubspaceAsync(
  tempFolderPath: string,
  pnpmVersion?: string
): Promise<{
  config: RushConfiguration;
  subspace: Subspace;
  installedLockfile: string;
}> {
  const config: RushConfiguration = await createFixtureRepoAsync(tempFolderPath, {
    injected: true,
    pnpmVersion
  });
  const subspace: Subspace = config.getSubspace('consumer-subspace');
  const installedLockfile: string = `${subspace.getSubspaceTempFolderPath()}/node_modules/.pnpm/lock.yaml`;
  await FileSystem.writeFileAsync(installedLockfile, 'installed', { ensureFolderExists: true });
  await FileSystem.writeFileAsync(subspace.getTempShrinkwrapFilename(), 'wanted');
  await JsonFile.saveAsync({ variant: null }, config.currentVariantJsonFilePath);
  jest.spyOn(InstallHelpers, 'ensureLocalPackageManagerAsync').mockResolvedValue(undefined);
  return { config, subspace, installedLockfile };
}

export interface IFixtureRepoOptions {
  pnpmStore?: PnpmStoreLocation;
  pnpmVersion?: string;
  injected?: boolean;
  // eslint-disable-next-line @rushstack/no-new-null -- PNPM reads a null setting from pnpm-workspace.yaml.
  excludeLinksFromLockfile?: boolean | string | number | null;
  workspaceSettings?: Record<string, unknown>;
  environmentVariables?: IConfigurationEnvironment;
  globalOverrides?: Record<string, string>;
  buildSettings?: Pick<IPnpmOptionsJson, 'globalNeverBuiltDependencies' | 'unsupportedPackageJsonSettings'>;
}

/**
 * Copies the fixture repo to `<tempFolderPath>/repo` and applies the options.
 */
export async function createFixtureRepoAsync(
  tempFolderPath: string,
  options: IFixtureRepoOptions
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

  const { workspaceSettings, excludeLinksFromLockfile, globalOverrides, buildSettings } = options;
  if (workspaceSettings || excludeLinksFromLockfile !== undefined || globalOverrides || buildSettings) {
    const subspacePnpmConfigPath: string = `${repoPath}/common/config/subspaces/default/pnpm-config.json`;
    const subspacePnpmConfig: Record<string, unknown> = await JsonFile.loadAsync(subspacePnpmConfigPath);
    Object.assign(subspacePnpmConfig, buildSettings);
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

/** The leading document that PNPM 11+ writes for the configuration dependencies of a lockfile. */
export function getConfigDependencyDocument(name: string, version: string = '1.0.0'): string {
  return `---
lockfileVersion: '9.0'
importers:
  .:
    configDependencies:
      '${name}': { specifier: ${version}, version: ${version} }
packages:
  '${name}@${version}':
    resolution: { integrity: sha512-YQ== }
snapshots:
  '${name}@${version}': {}
---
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

export async function createVariantSwitchAsync(
  tempFolderPath: string,
  pnpmVersion: string = '12.24.0'
): Promise<{
  config: RushConfiguration;
  subspace: Subspace;
  installedLockfile: string;
  flag: LastInstallFlag;
}> {
  const fixture = await createInstalledSubspaceAsync(tempFolderPath, pnpmVersion);
  const { config, subspace } = fixture;
  await subspace.getRepoState().refreshStateAsync(config, subspace, 'canary');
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
