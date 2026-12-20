// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import { FileSystem, LockFile } from '@rushstack/node-core-library';
import type { ITerminal } from '@rushstack/terminal';

import { RushConfiguration } from '../../api/RushConfiguration';
import type { RushGlobalFolder } from '../../api/RushGlobalFolder';
import type { BaseInstallManager } from '../base/BaseInstallManager';
import type { IInstallManagerOptions } from '../base/BaseInstallManagerTypes';
import { InstallManagerFactory } from '../InstallManagerFactory';
import { SetupChecks } from '../SetupChecks';
import { PurgeManager } from '../PurgeManager';
import { VersionMismatchFinder } from '../versionMismatch/VersionMismatchFinder';
import type { Subspace } from '../../api/Subspace';
import type { PnpmOptionsConfiguration } from '../pnpm/PnpmOptionsConfiguration';
import {
  isRushPnpmLockHeldByParent,
  markRushPnpmLockOwner,
  RUSH_PNPM_LOCK_NAME
} from '../pnpm/RushPnpmSyncState';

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
  subspace: Subspace;
}

export async function doBasicInstallAsync(options: IRunInstallOptions): Promise<void> {
  const { rushConfiguration, isUnlocked, terminal } = options;
  if (!isUnlocked) {
    await _doBasicInstallAsync(options);
    return;
  }
  // Exclude rush-pnpm, which changes the inputs that this install regenerates, and other automatic installs.
  const folder: string = rushConfiguration.commonTempFolder;
  await FileSystem.ensureFolderAsync(folder);
  let lock: LockFile | undefined = LockFile.tryAcquire(folder, RUSH_PNPM_LOCK_NAME);
  if (!lock) {
    if (isRushPnpmLockHeldByParent(folder, process.env)) {
      throw new Error(
        'This command cannot install dependencies while the Rush command that started it is running' +
          ' "rush-pnpm" or installing dependencies. Run it after that command finishes.'
      );
    }
    terminal.writeLine('Waiting for another Rush command to finish installing dependencies...');
    lock = await LockFile.acquireAsync(folder, RUSH_PNPM_LOCK_NAME);
  }
  // A Rush command that the install starts, such as through a lifecycle script, must not wait for this one.
  const unmarkLockOwner: () => void = markRushPnpmLockOwner(folder);
  try {
    // rush-pnpm may have saved new settings, such as catalogs, after this command loaded its configuration.
    // The command has already selected its projects using that configuration, so it cannot continue.
    const current: RushConfiguration = RushConfiguration.loadFromConfigurationFile(
      rushConfiguration.rushJsonFile
    );
    if (_getInstallInputs(current) !== _getInstallInputs(rushConfiguration)) {
      throw new Error(
        'The Rush configuration changed after this command started, for example because "rush-pnpm"' +
          ' saved new settings. Run the command again.'
      );
    }
    await _doBasicInstallAsync(options);
  } finally {
    unmarkLockOwner();
    lock.release();
  }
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
    projects: rushConfiguration.projects.map((project) => [
      project.packageName,
      project.projectRelativeFolder,
      project.subspace.subspaceName,
      [...project.decoupledLocalDependencies].sort(),
      project.packageJson
    ]),
    pnpmOptions: rushConfiguration.isPnpm
      ? [
          getPnpmOptions(rushConfiguration.pnpmOptions),
          ...rushConfiguration.subspaces.map((subspace) => getPnpmOptions(subspace.getPnpmOptions()))
        ]
      : undefined
  });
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
    subspace
  } = options;

  VersionMismatchFinder.ensureConsistentVersions(rushConfiguration, terminal, {
    variant,
    subspace
  });
  SetupChecks.validate(rushConfiguration);

  const purgeManager: typeof PurgeManager.prototype = new PurgeManager(rushConfiguration, rushGlobalFolder);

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
      selectedProjects: new Set(rushConfiguration.projects),
      maxInstallAttempts: 1,
      networkConcurrency: undefined,
      subspace,
      terminal,
      variant,
      afterInstallAsync,
      beforeInstallAsync
    }
  );

  try {
    await installManager.doInstallAsync();
  } finally {
    await purgeManager.startDeleteAllAsync();
  }
}
