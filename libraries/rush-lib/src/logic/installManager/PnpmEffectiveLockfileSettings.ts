// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import { ConsoleTerminalProvider } from '@rushstack/terminal';

import type { RushConfiguration } from '../../api/RushConfiguration';
import type { ILastInstallFlagJson } from '../../api/LastInstallFlag';
import type { Subspace } from '../../api/Subspace';
import type { IInstallManagerOptions } from '../base/BaseInstallManagerTypes';
import { getPnpmWorkspaceInstallEnvironmentAsync } from '../pnpm/PnpmBuildPolicy';
import { getPnpmConfigEnvironment } from '../pnpm/PnpmLinkExclusion';
import { PnpmfileConfiguration } from '../pnpm/PnpmfileConfiguration';
import type { PnpmShrinkwrapFile } from '../pnpm/PnpmShrinkwrapFile';
import { RushConstants } from '../RushConstants';
import { InstallHelpers } from './InstallHelpers';
import {
  checkPnpmLockfileSettingsAsync,
  getConfigDependencyStateAsync,
  isMissingConfigImport,
  readWorkspaceSettingsAsync
} from './PnpmConfigurationChecks';

export interface IEffectiveLockfileSettingsOptions {
  rushConfiguration: RushConfiguration;
  subspace: Subspace;
  installOptions: IInstallManagerOptions;
  /** Whether PNPM loads pnpmfiles, so that Rush may load them to inspect their hooks */
  loadsPnpmfiles: boolean;
  /**
   * If specified, a global pnpmfile that imports one of these configuration dependencies before PNPM
   * installs it is checked after the installation instead. While PNPM is about to replace one of them,
   * the global pnpmfile is only checked after the installation.
   */
  deferredConfigDependencies?: Record<string, unknown>;
  /** The lockfile that the configuration dependency versions are compared with */
  configDependencyShrinkwrap: PnpmShrinkwrapFile | undefined;
  /** The install flag of the installation that contains the configuration dependencies */
  configDependencyFlag: Partial<ILastInstallFlagJson> | undefined;
}

/**
 * A hook can depend on any variable, so Rush runs it with the environment of the PNPM child process,
 * including the settings that Rush adds for the installation.
 */
export function getPnpmHookEnvironment(
  rushConfiguration: RushConfiguration,
  packageManagerEnv: NodeJS.ProcessEnv
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = getPnpmConfigEnvironment(
    { ...packageManagerEnv },
    InstallHelpers.getPackageManagerExecutionOptions(rushConfiguration)
  );
  if (ConsoleTerminalProvider.supportsColor) {
    env.FORCE_COLOR = '1';
  }
  return env;
}

/**
 * Verifies that PNPM will write the shared workspace lockfile, using the environment that the
 * installation will use. The effective configuration is not printed, since it can contain credentials.
 * This check must not change the installation: if it fails before a beforeInstall hook runs, Rush keeps the
 * previous installation flag.
 */
export async function validateEffectiveLockfileSettingsAsync({
  rushConfiguration,
  subspace,
  installOptions,
  loadsPnpmfiles,
  deferredConfigDependencies,
  configDependencyShrinkwrap,
  configDependencyFlag
}: IEffectiveLockfileSettingsOptions): Promise<NodeJS.ProcessEnv> {
  const workingDirectory: string = subspace.getSubspaceTempFolderPath();
  const workspaceSettings: Record<string, unknown> = await readWorkspaceSettingsAsync(
    `${workingDirectory}/${RushConstants.pnpmWorkspaceFileName}`
  );
  const environment: NodeJS.ProcessEnv = await getPnpmWorkspaceInstallEnvironmentAsync(
    rushConfiguration,
    subspace,
    installOptions,
    workspaceSettings
  );
  const pnpmVersion: string = rushConfiguration.packageManagerToolVersion;
  // Undefined if the pnpmfile has no "updateConfig" hook, or if Rush checks it after the installation.
  const checkedPnpmfiles: Map<string, Promise<string | undefined>> = new Map();
  const loadGlobalPnpmfileAsync = async (filename: string): Promise<string | undefined> => {
    // Check the installed packages now, since a beforeInstall plugin can restore an older one.
    if (
      deferredConfigDependencies &&
      (await getConfigDependencyStateAsync(subspace, deferredConfigDependencies, configDependencyShrinkwrap, {
        ...installOptions,
        pnpmVersion,
        installFlag: configDependencyFlag
      })) === 'outdated'
    ) {
      // The pnpmfile could load a configuration package that PNPM is about to replace.
      return undefined;
    }
    try {
      return (await PnpmfileConfiguration.definesUpdateConfigHookAsync(filename, pnpmVersion, {
        cwd: workingDirectory,
        env: getPnpmHookEnvironment(rushConfiguration, environment)
      }))
        ? 'its pnpmfile defines one'
        : undefined;
    } catch (error) {
      if (deferredConfigDependencies && isMissingConfigImport(error, subspace, deferredConfigDependencies)) {
        // The check after the installation loads it before Rush accepts the installation.
        return undefined;
      }
      return `Rush cannot load its pnpmfile: ${(error as Error).message}`;
    }
  };
  const checkGlobalPnpmfileAsync = (filename: string): Promise<string | undefined> => {
    let result: Promise<string | undefined> | undefined = checkedPnpmfiles.get(filename);
    if (!result) {
      result = loadGlobalPnpmfileAsync(filename);
      checkedPnpmfiles.set(filename, result);
    }
    return result;
  };
  await checkPnpmLockfileSettingsAsync(
    rushConfiguration,
    workingDirectory,
    environment,
    workspaceSettings,
    // Don't load a pnpmfile that PNPM ignores, since it may require a config dependency that isn't installed.
    loadsPnpmfiles ? checkGlobalPnpmfileAsync : undefined
  );
  return environment;
}
