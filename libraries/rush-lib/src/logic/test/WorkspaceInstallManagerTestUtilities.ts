// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import { FileSystem, JsonFile } from '@rushstack/node-core-library';
import { StringBufferTerminalProvider, Terminal } from '@rushstack/terminal';

import { RushConfiguration } from '../../api/RushConfiguration';
import { RushGlobalFolder } from '../../api/RushGlobalFolder';
import type { Subspace } from '../../api/Subspace';
import type { IInstallManagerOptions } from '../base/BaseInstallManagerTypes';
import type { IConfigurationEnvironment } from '../base/BasePackageManagerOptionsConfiguration';
import { WorkspaceInstallManager } from '../installManager/WorkspaceInstallManager';
import type { IPnpmOptionsJson, PnpmStoreLocation } from '../pnpm/PnpmOptionsConfiguration';
import type { PnpmShrinkwrapFile } from '../pnpm/PnpmShrinkwrapFile';
import { PurgeManager } from '../PurgeManager';

export class TestWorkspaceInstallManager extends WorkspaceInstallManager {
  public prepareCommonTempForTestAsync(
    subspace: Subspace,
    shrinkwrapFile?: PnpmShrinkwrapFile,
    npmrcText?: string
  ): Promise<{ shrinkwrapIsUpToDate: boolean; shrinkwrapWarnings: string[] }> {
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
