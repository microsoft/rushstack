// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import { AlreadyReportedError, FileSystem, JsonFile } from '@rushstack/node-core-library';
import { StringBufferTerminalProvider, Terminal } from '@rushstack/terminal';

import { RushConfiguration } from '../../api/RushConfiguration';
import { RushGlobalFolder } from '../../api/RushGlobalFolder';
import type { Subspace } from '../../api/Subspace';
import { Utilities } from '../../utilities/Utilities';
import type { IInstallManagerOptions } from '../base/BaseInstallManagerTypes';
import type { IConfigurationEnvironment } from '../base/BasePackageManagerOptionsConfiguration';
import { InstallHelpers } from '../installManager/InstallHelpers';
import { WorkspaceInstallManager } from '../installManager/WorkspaceInstallManager';
import { PnpmfileConfiguration } from '../pnpm/PnpmfileConfiguration';
import type { PnpmStoreLocation } from '../pnpm/PnpmOptionsConfiguration';
import { PnpmShrinkwrapFile } from '../pnpm/PnpmShrinkwrapFile';
import { PurgeManager } from '../PurgeManager';
import { RushConstants } from '../RushConstants';

export class TestWorkspaceInstallManager extends WorkspaceInstallManager {
  public prepareCommonTempForTestAsync(
    subspace: Subspace,
    shrinkwrapFile?: PnpmShrinkwrapFile,
    npmrcText?: string
  ): Promise<{ shrinkwrapIsUpToDate: boolean; shrinkwrapWarnings: string[] }> {
    // BaseInstallManager prepends this line even when a subspace has no committed .npmrc.
    if (this.rushConfiguration.subspacesFeatureEnabled && npmrcText === undefined) {
      npmrcText = `global-pnpmfile=${subspace.getSubspaceTempFolderPath()}/${RushConstants.pnpmfileGlobalFilename}`;
    }
    return super.prepareCommonTempAsync(subspace, shrinkwrapFile, npmrcText);
  }

  public prepareForTestAsync(subspace: Subspace): Promise<{ variantIsUpToDate: boolean }> {
    return super.prepareAsync(subspace, this.options.variant, undefined);
  }

  public installForTestAsync(subspace: Subspace): Promise<void> {
    return super.installAsync(false, subspace);
  }
}

/**
 * Keeps the PNPM settings and pnpmfiles of the user running the tests out of Rush's settings resolution.
 * Call this after replacing `process.env` for the test.
 */
export function isolatePnpmSettings(tempFolderPath: string): void {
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
