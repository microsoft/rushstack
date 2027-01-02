// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import type { ITerminal } from '@rushstack/terminal';

import { RushConfiguration } from '../../api/RushConfiguration';
import type { RushGlobalFolder } from '../../api/RushGlobalFolder';
import type { BaseInstallManager } from '../base/BaseInstallManager';
import type { IInstallManagerOptions } from '../base/BaseInstallManagerTypes';
import { InstallManagerFactory } from '../InstallManagerFactory';
import { SetupChecks } from '../SetupChecks';
import { PurgeManager } from '../PurgeManager';
import { VersionMismatchFinder } from '../versionMismatch/VersionMismatchFinder';
import { CommonVersionsConfiguration } from '../../api/CommonVersionsConfiguration';
import type { Subspace } from '../../api/Subspace';
import type { PnpmOptionsConfiguration } from '../pnpm/PnpmOptionsConfiguration';
import { withRushPnpmLockAsync } from '../pnpm/RushPnpmSyncState';

export interface IRunInstallOptions {
  afterInstallAsync?: IInstallManagerOptions['afterInstallAsync'];
  beforeInstallAsync?: IInstallManagerOptions['beforeInstallAsync'];
  rushConfiguration: RushConfiguration;
  rushGlobalFolder: RushGlobalFolder;
  isDebug: boolean;
  /** The command runs without the repository lock, alongside other Rush commands. */
  isUnlocked: boolean;
  terminal: ITerminal;
  variant: string | undefined;
  /** The variant is the one that was installed when the command started, rather than one that it requested. */
  usesInstalledVariant?: boolean;
  subspaces: ReadonlySet<Subspace>;
}

export async function doBasicInstallAsync(options: IRunInstallOptions): Promise<void> {
  const { rushConfiguration, isUnlocked, terminal } = options;
  await withRushPnpmLockAsync(
    rushConfiguration.commonTempFolder,
    () => _doBasicInstallAsync(options),
    isUnlocked ? terminal : undefined
  );
}

// The package manager, the projects, their dependencies and the PNPM settings, including catalogs, that select
// and install them.
function _getInstallInputs(rushConfiguration: RushConfiguration): string {
  // JSON.stringify omits getters backed by private fields, including all build decisions.
  const getPnpmOptions = (options: PnpmOptionsConfiguration | undefined): unknown[] | undefined =>
    options && [
      options,
      options.globalCatalogs,
      options.globalPatchedDependencies,
      options.globalAllowBuilds,
      options.globalOnlyBuiltDependencies,
      options.globalNeverBuiltDependencies,
      options.pnpmWorkspaceSettings
    ];
  return JSON.stringify({
    packageManager: [rushConfiguration.packageManager, rushConfiguration.packageManagerToolVersion],
    // Subspaces move the temporary and configuration folders, even of a repository with only the default one.
    subspacesFeatureEnabled: rushConfiguration.subspacesFeatureEnabled,
    // A command can request any of these variants, or select projects by their tags and version policies.
    variants: [...rushConfiguration.variants].sort(),
    projects: rushConfiguration.projects.map((project) => [
      project.packageName,
      project.projectRelativeFolder,
      project.subspace.subspaceName,
      [...project.decoupledLocalDependencies].sort(),
      [...project.tags].sort(),
      project.versionPolicyName,
      // The consistency check that runs before the install exempts these projects.
      project.skipRushCheck,
      project.packageJson
    ]),
    pnpmOptions: rushConfiguration.isPnpm
      ? [
          getPnpmOptions(rushConfiguration.pnpmOptions),
          ...rushConfiguration.subspaces.map((subspace) => getPnpmOptions(subspace.getPnpmOptions()))
        ]
      : undefined,
    packageManagerOptions: rushConfiguration.isPnpm ? undefined : rushConfiguration.packageManagerOptions
  });
}

// The settings of common-versions.json that the install applies, including the default from rush.json for
// ensureConsistentVersions.
function _getCommonVersionsInputs(commonVersions: CommonVersionsConfiguration): string {
  return JSON.stringify([
    commonVersions.ensureConsistentVersions,
    commonVersions.implicitlyPreferredVersions,
    [...commonVersions.preferredVersions],
    [...commonVersions.allowedAlternativeVersions]
  ]);
}

async function _doBasicInstallAsync(options: IRunInstallOptions): Promise<void> {
  const {
    rushConfiguration,
    rushGlobalFolder,
    isDebug,
    variant,
    terminal,
    beforeInstallAsync,
    afterInstallAsync,
    subspaces
  } = options;

  // This command read the configuration and the installed variant before it took the install lock.
  if (options.isUnlocked || options.usesInstalledVariant) {
    const current: RushConfiguration = RushConfiguration.loadFromConfigurationFile(
      rushConfiguration.rushJsonFile
    );
    if (options.isUnlocked) {
      // rush-pnpm may have saved new settings after this command selected its projects.
      let changed: boolean = _getInstallInputs(current) !== _getInstallInputs(rushConfiguration);
      for (const subspace of subspaces) {
        // A subspace loads common-versions.json only once, possibly for another variant, so compare the
        // settings that the install will use with what that file has now.
        const commonVersions: CommonVersionsConfiguration = subspace.getCommonVersions(variant);
        changed ||=
          _getCommonVersionsInputs(
            await CommonVersionsConfiguration.loadFromFileAsync(commonVersions.filePath, current)
          ) !== _getCommonVersionsInputs(commonVersions);
      }
      if (changed) {
        throw new Error(
          'The Rush configuration changed after this command started, for example because "rush-pnpm"' +
            ' saved new settings. Run the command again.'
        );
      }
    }
    // Installing the variant that this command read would undo another install of a different one. A command
    // that holds the repository lock does not exclude an automatic install that runs alongside it, so the
    // install can have finished after the command started, too.
    if (options.usesInstalledVariant && (await current.getCurrentlyInstalledVariantAsync()) !== variant) {
      throw new Error(
        'Another Rush command installed a different variant after this command started. Run the command again.'
      );
    }
  }

  for (const subspace of subspaces) {
    VersionMismatchFinder.ensureConsistentVersions(rushConfiguration, terminal, { variant, subspace });
  }
  SetupChecks.validate(rushConfiguration);

  const purgeManager: typeof PurgeManager.prototype = new PurgeManager(rushConfiguration, rushGlobalFolder);

  try {
    let remainingSubspaces: number = subspaces.size;
    for (const subspace of subspaces) {
      const installManager: BaseInstallManager = await InstallManagerFactory.getInstallManagerAsync(
        rushConfiguration,
        rushGlobalFolder,
        purgeManager,
        {
          debug: isDebug,
          rushPnpmContext: options.isUnlocked ? 'unlocked' : undefined,
          allowShrinkwrapUpdates: false,
          checkOnly: false,
          bypassPolicy: false,
          noLink: false,
          fullUpgrade: false,
          recheckShrinkwrap: false,
          offline: false,
          collectLogFile: false,
          pnpmFilterArgumentValues: [],
          selectedProjects: new Set(subspace.getProjects()),
          maxInstallAttempts: 1,
          networkConcurrency: undefined,
          subspace,
          terminal,
          variant,
          skipVariantUpdate: --remainingSubspaces > 0,
          afterInstallAsync,
          beforeInstallAsync
        }
      );
      await installManager.doInstallAsync();
    }
  } finally {
    await purgeManager.startDeleteAllAsync();
  }
}
