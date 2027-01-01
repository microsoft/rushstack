// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import * as semver from 'semver';

import { FileConstants } from '@rushstack/node-core-library';
import { ConsoleTerminalProvider } from '@rushstack/terminal';

import type { RushConfiguration } from '../../api/RushConfiguration';
import type { ILastInstallFlagJson } from '../../api/LastInstallFlag';
import type { Subspace } from '../../api/Subspace';
import type { PnpmPackageManager } from '../../api/packageManager/PnpmPackageManager';
import { Utilities } from '../../utilities/Utilities';
import type { IInstallManagerOptions } from '../base/BaseInstallManagerTypes';
import { getPnpmWorkspaceInstallEnvironmentAsync } from '../pnpm/PnpmBuildPolicy';
import { getPnpmConfigEnvironment, readIncludedSettingAsync } from '../pnpm/PnpmLinkExclusion';
import { PnpmfileConfiguration } from '../pnpm/PnpmfileConfiguration';
import type { PnpmShrinkwrapFile } from '../pnpm/PnpmShrinkwrapFile';
import { RushConstants } from '../RushConstants';
import { InstallHelpers, type IPnpmLockfileSettingSources } from './InstallHelpers';
import {
  getConfigDependencyStateAsync,
  getUpdateConfigHookSourcesAsync,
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

async function getPnpmConfigAsync(
  rushConfiguration: RushConfiguration,
  workingDirectory: string,
  environment: NodeJS.ProcessEnv,
  extraArgs: string[] = []
): Promise<Record<string, unknown>> {
  const args: string[] = ['config', 'list', '--json', ...extraArgs];
  const command: string = `pnpm ${args.join(' ')}`;
  const { stdout, exitCode } = await Utilities.executeCommandAndCaptureOutputAsync({
    command: rushConfiguration.packageManagerToolFilename,
    args,
    workingDirectory,
    environment,
    ...InstallHelpers.getPackageManagerExecutionOptions(rushConfiguration),
    captureExitCodeAndSignal: true
  });
  if (exitCode !== 0) {
    throw new Error(`Unable to check lockfile settings: "${command}" failed.`);
  }
  let settings: unknown;
  try {
    settings = JSON.parse(stdout);
  } catch {
    // Do not include excerpts of the user's PNPM configuration in the error.
    throw new Error(`Unable to read the lockfile settings from "${command}".`);
  }
  if (!settings || typeof settings !== 'object' || Array.isArray(settings)) {
    throw new Error(`Expected "${command}" to return a configuration object.`);
  }
  return settings as Record<string, unknown>;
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
  const pnpmMajor: number = semver.major(pnpmVersion);
  if (
    pnpmMajor === 10 &&
    semver.gte(pnpmVersion, '10.8.0') &&
    (await InstallHelpers.hasPackageJsonConfigDependenciesAsync(
      `${workingDirectory}/${FileConstants.PackageJson}`
    ))
  ) {
    throw new Error(
      `PNPM ${pnpmVersion} installs the "configDependencies" in the "pnpm" field of package.json when Rush ` +
        `reads its .npmrc settings. Specify them in "pnpmWorkspaceSettings" instead of ` +
        `"unsupportedPackageJsonSettings" in pnpm-config.json.`
    );
  }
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
  // PNPM 9 to 11 load the pnpmfiles even for "pnpm config list", and PNPM 10 and 11 run their "updateConfig"
  // hooks before Rush can reject them. The ignore-pnpmfile setting prevents that but still reports the
  // pnpmfile settings. These versions reject the --ignore-pnpmfile option for this command.
  // PNPM 10 and 11 also install the config dependencies from pnpm-workspace.yaml. Clearing them doesn't
  // change the other reported settings.
  const configArgs: string[] = [
    '--config.ignore-pnpmfile=true',
    ...(pnpmMajor === 10 || pnpmMajor === 11 ? ['--config.config-dependencies='] : [])
  ];
  const settings: Record<string, unknown> = await getPnpmConfigAsync(
    rushConfiguration,
    workingDirectory,
    environment,
    configArgs
  );
  let sources: IPnpmLockfileSettingSources | undefined;
  if (pnpmMajor <= 10) {
    // PNPM 9 and 10 read some lockfile settings only from .npmrc files and environment variables, and
    // others only from pnpm-workspace.yaml. Read both, since a beforeInstall hook can edit either source.
    sources = {
      npmrcSettings: await getPnpmConfigAsync(rushConfiguration, workingDirectory, environment, [
        '--ignore-workspace',
        ...configArgs
      ]),
      workspaceSettings
    };
  }
  InstallHelpers.validatePnpmLockfileSettings(
    settings,
    pnpmVersion,
    workingDirectory,
    'the effective PNPM configuration (including environment variables)',
    sources
  );
  const { pnpmfileFilename } = rushConfiguration.packageManagerWrapper as PnpmPackageManager;
  // PNPM 12.15 and later also load plugins from configuration dependencies that a local file provides.
  const { value: includedConfigDependencies } = await readIncludedSettingAsync(
    workspaceSettings,
    workingDirectory,
    pnpmVersion,
    environment,
    'configDependencies'
  );
  const hookSources: string[] = await getUpdateConfigHookSourcesAsync(
    pnpmVersion,
    settings,
    {
      ...workspaceSettings,
      configDependencies: includedConfigDependencies ?? workspaceSettings.configDependencies
    },
    workingDirectory,
    [pnpmfileFilename, RushConstants.pnpmfileGlobalFilename],
    environment,
    // Don't load a pnpmfile that PNPM ignores, since it may require a config dependency that isn't installed.
    loadsPnpmfiles ? checkGlobalPnpmfileAsync : undefined
  );
  if (hookSources.length > 0) {
    throw new Error(
      `Rush cannot verify that PNPM ${pnpmVersion} will update the shared lockfile, because "updateConfig" ` +
        `hooks from ${hookSources.join(', ')} can change the lockfile settings after this check. ` +
        `Remove them before running "rush update".`
    );
  }
  return environment;
}
