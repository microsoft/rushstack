// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import {
  AlreadyReportedError,
  FileSystem,
  type IWaitForExitResult,
  JsonFile
} from '@rushstack/node-core-library';
import { StringBufferTerminalProvider, Terminal } from '@rushstack/terminal';

import { EnvironmentConfiguration, EnvironmentVariableNames } from '../../api/EnvironmentConfiguration';
import { getCommonTempFlag, type LastInstallFlag } from '../../api/LastInstallFlag';
import { RushConfiguration } from '../../api/RushConfiguration';
import { RushGlobalFolder } from '../../api/RushGlobalFolder';
import type { Subspace } from '../../api/Subspace';
import { Utilities } from '../../utilities/Utilities';
import type { IInstallValidation } from '../base/BaseInstallManager';
import type { IInstallManagerOptions } from '../base/BaseInstallManagerTypes';
import type { IConfigurationEnvironment } from '../base/BasePackageManagerOptionsConfiguration';
import { InstallHelpers } from '../installManager/InstallHelpers';
import { WorkspaceInstallManager } from '../installManager/WorkspaceInstallManager';
import { PnpmfileConfiguration } from '../pnpm/PnpmfileConfiguration';
import type { IPnpmOptionsJson, PnpmStoreLocation } from '../pnpm/PnpmOptionsConfiguration';
import { PnpmShrinkwrapFile } from '../pnpm/PnpmShrinkwrapFile';
import { PurgeManager } from '../PurgeManager';
import { RushConstants } from '../RushConstants';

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
    // BaseInstallManager prepends this line even when a subspace has no committed .npmrc.
    if (this.rushConfiguration.subspacesFeatureEnabled && npmrcText === undefined) {
      npmrcText = `global-pnpmfile=${subspace.getSubspaceTempFolderPath()}/${RushConstants.pnpmfileGlobalFilename}`;
    }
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

  public prepareForTestAsync(subspace: Subspace): Promise<{ variantIsUpToDate: boolean }> {
    return super.prepareAsync(subspace, this.options.variant, undefined);
  }

  public async installForTestAsync(subspace: Subspace): Promise<void> {
    await super.installAsync(false, subspace);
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

export const hookSource: string = `exports.readPackage = async (pkg) => {
  if (pkg.name === 'a' && process.env.CONFIG_HOOK === 'link') pkg.dependencies.b = 'link:../b';
  if (pkg.name === 'b' && process.env.CONFIG_HOOK === 'outdated') pkg.dependencies.foo = '~2.0.0';
  return pkg;
};`;

export function hookLockfile(
  specifier: string = '1.0.0',
  version: string = '1.0.0',
  integrity: string = 'sha512-YQ=='
): string {
  return `---
lockfileVersion: '9.0'
importers:
  .:
    configDependencies:
      hook-config: {specifier: ${specifier}, version: ${version}}
packages:
  hook-config@${version}:
    resolution: {integrity: ${integrity}}
snapshots:
  hook-config@${version}: {}
---
${getShrinkwrapText('catalog:')}`;
}

export async function createConfigHookFixtureAsync(
  tempFolderPath: string,
  pnpmVersion: string,
  installedVersion?: string,
  workspaceSettings: Record<string, unknown> = {
    configDependencies: { 'hook-config': '1.0.0+sha512-YQ==' }
  },
  environmentVariables?: IConfigurationEnvironment
): Promise<{
  config: RushConfiguration;
  subspace: Subspace;
  configDependencyFolder: string;
  installConfigDependencyAsync: () => Promise<void>;
}> {
  const config: RushConfiguration = await createFixtureRepoAsync(tempFolderPath, {
    pnpmVersion,
    workspaceSettings,
    environmentVariables
  });
  const subspace: Subspace = config.defaultSubspace;
  const folder: string = `${subspace.getSubspaceTempFolderPath()}/node_modules/.pnpm-config/hook-config`;
  const writeConfigDependencyAsync = async (version: string): Promise<void> => {
    await JsonFile.saveAsync({ name: 'hook-config', version }, `${folder}/package.json`, {
      ensureFolderExists: true
    });
    await FileSystem.writeFileAsync(`${folder}/index.js`, hookSource);
  };
  await FileSystem.writeFileAsync(
    subspace.getPnpmfilePath(undefined),
    `module.exports = { hooks: require(${JSON.stringify(folder)}) };`
  );
  await subspace.getRepoState().refreshStateAsync(config, subspace);
  const hasConfigDocument =
    parseInt(pnpmVersion, 10) >= 11 &&
    (workspaceSettings.configDependencies || workspaceSettings.include || workspaceSettings['${CONFIG_KEY}']);
  const committed = hasConfigDocument ? hookLockfile() : getShrinkwrapText('catalog:');
  await FileSystem.writeFileAsync(subspace.getCommittedShrinkwrapFilePath(), committed);
  if (installedVersion) {
    await writeConfigDependencyAsync(installedVersion);
  }
  jest.spyOn(InstallHelpers, 'ensureLocalPackageManagerAsync').mockResolvedValue(undefined);
  return {
    config,
    subspace,
    configDependencyFolder: folder,
    installConfigDependencyAsync: () => writeConfigDependencyAsync('1.0.0')
  };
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

export const loadLockfileAsync = (lockfile: object, prefix: string = ''): Promise<PnpmShrinkwrapFile> => {
  const text = prefix + JSON.stringify({ lockfileVersion: '9.0', ...lockfile });
  return PnpmShrinkwrapFile.loadFromStringAsync(text, { subspaceHasNoProjects: false });
};

export const linkImporters = {
  '.': {},
  '../../../a': { dependencies: { react: { specifier: 'catalog:', version: '18.0.0' } } },
  '../../../b': { dependencies: { foo: { specifier: '~1.0.0', version: '1.0.1' } } },
  '../../../c': { dependencies: { b: { specifier: 'workspace:*', version: 'link:../b' } } }
};

export async function expectLinkExclusionAsync(
  configuration: RushConfiguration,
  expected: boolean
): Promise<void> {
  const subspace = configuration.defaultSubspace;
  await subspace.getRepoState().refreshStateAsync(configuration, subspace);
  const manager = createInstallManager(configuration, subspace, undefined, {
    allowShrinkwrapUpdates: false
  });
  for (const recorded of [true, false]) {
    const lockfile = await loadLockfileAsync({
      settings: { excludeLinksFromLockfile: recorded },
      catalogs: { default: { react: { specifier: '^18.0.0', version: '18.0.0' } } },
      importers: linkImporters
    });
    const { shrinkwrapWarnings } = await manager.prepareCommonTempForTestAsync(subspace, lockfile, '');
    expect(shrinkwrapWarnings).toEqual(
      recorded === expected ? [] : [expect.stringContaining('excludeLinksFromLockfile')]
    );
  }
}

export async function expectProjectLinkGuardAsync(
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

export async function expectIgnoredPnpmfileAsync(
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

export const inputsChanged: string = 'PNPM settings or pnpmfiles changed';

/**
 * Runs a stale update whose "beforeInstall" hook calls `change`. When Rush rejects the change, it must
 * invalidate the install and link flags but keep the temporary lockfile and the installed variant.
 * The error must name the `changedInputs`.
 * @returns The error message and the warnings that Rush wrote
 */
export async function expectBeforeInstallChangeAsync(
  config: RushConfiguration,
  change: () => Promise<void>,
  rejected: boolean,
  changedInputs: string[] = [],
  expectedError: string = inputsChanged
): Promise<{ message: string; warnings: string }> {
  jest.spyOn(console, 'log').mockImplementation(() => undefined);
  jest.spyOn(InstallHelpers, 'ensureLocalPackageManagerAsync').mockResolvedValue(undefined);
  const install = jest
    .spyOn(Utilities, 'executeCommandWithRetryAsync')
    .mockRejectedValue(new Error('PNPM ran'));
  const subspace = config.defaultSubspace;
  const temp = subspace.getSubspaceTempFolderPath();
  const flags = [`${temp}/last-install.flag`, `${temp}/last-link.flag`];
  const tempShrinkwrap = subspace.getTempShrinkwrapFilename();
  for (const file of [...flags, tempShrinkwrap]) {
    await FileSystem.writeFileAsync(file, 'previous');
  }
  const beforeInstallAsync = jest.fn(change);
  const output: StringBufferTerminalProvider = new StringBufferTerminalProvider();

  const error: Error = await createInstallManager(config, undefined, undefined, {
    beforeInstallAsync,
    terminal: new Terminal(output)
  })
    .doInstallAsync()
    .then(
      () => new Error('Expected the installation to fail'),
      (e: Error) => e
    );
  expect(error.message).toContain(rejected ? expectedError : 'PNPM ran');
  for (const input of changedInputs) {
    expect(error.message).toContain(input);
  }
  expect(beforeInstallAsync).toHaveBeenCalledTimes(1);
  expect(install).toHaveBeenCalledTimes(rejected ? 0 : 1);
  if (rejected) {
    for (const flag of flags) {
      await expect(FileSystem.existsAsync(flag)).resolves.toBe(false);
    }
    await expect(FileSystem.readFileAsync(tempShrinkwrap)).resolves.toBe('previous');
    await expect(FileSystem.existsAsync(config.currentVariantJsonFilePath)).resolves.toBe(false);
  }
  return {
    message: error.message,
    warnings: output.getWarningOutput({ normalizeSpecialCharacters: false })
  };
}
