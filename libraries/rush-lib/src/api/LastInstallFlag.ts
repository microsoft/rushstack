// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import { pnpmSyncGetJsonVersion } from 'pnpm-sync-lib';
import * as semver from 'semver';

import {
  JsonFile,
  type JsonNull,
  type JsonObject,
  Path,
  type IPackageJson,
  Objects,
  Async
} from '@rushstack/node-core-library';

import type { PackageManagerName } from './packageManager/PackageManager';
import type { RushConfiguration } from './RushConfiguration';
import { EnvironmentConfiguration } from './EnvironmentConfiguration';
import * as objectUtilities from '../utilities/objectUtilities';
import type { Subspace } from './Subspace';
import { Selection } from '../logic/Selection';
import { FlagFile } from './FlagFile';

const LAST_INSTALL_FLAG_FILE_NAME: string = 'last-install';

/**
 * This represents the JSON data structure for the "last-install.flag" file.
 */
export interface ILastInstallFlagJson {
  /**
   * Current node version
   */
  node?: string;
  /**
   * Current package manager name
   */
  packageManager?: PackageManagerName;
  /**
   * Current package manager version
   */
  packageManagerVersion: string;
  /**
   * Current rush json folder
   */
  rushJsonFolder: string;
  /**
   * The content of package.json, used in the flag file of autoinstaller
   */
  packageJson?: IPackageJson;
  /**
   * Same with pnpmOptions.pnpmStorePath in rush.json
   */
  storePath?: string;
  /**
   * True when RUSH_PNPM_ENABLE_GLOBAL_VIRTUAL_STORE is enabled.
   */
  pnpmGlobalVirtualStore?: boolean;
  /** The environment graph (including package integrity) used by the installed pnpmfile. */
  pnpmConfigDependenciesHash?: string;
  /**
   * An experimental flag used by cleanInstallAfterNpmrcChanges
   */
  npmrcHash?: string;
  /**
   * True when "useWorkspaces" is true in rush.json
   */
  workspaces?: boolean;
  /**
   * The variant installed in this subspace. Null identifies the default, distinct from older flags.
   */
  variant?: string | JsonNull;
  /**
   * True when user explicitly specify "--ignore-scripts" CLI parameter or deferredInstallationScripts
   */
  ignoreScripts?: boolean;
  /**
   * When specified, it is a list of selected projects during partial install
   * It is undefined when full install
   */
  selectedProjectNames?: string[];
  /**
   * pnpm-sync-lib version
   */
  pnpmSync?: string;
  /**
   * Fingerprint of the PNPM workspace settings used to install an autoinstaller.
   */
  pnpmWorkspaceHash?: string;
  /**
   * PNPM layout arguments used to install the autoinstaller. Older installations may have used a shared store.
   */
  pnpmInstallArgs?: string[];
  /**
   * Fingerprint of the autoinstaller's PNPM lockfile, including when there is no workspace YAML.
   */
  pnpmLockfileHash?: string;
  /**
   * Fingerprint of the user's global pnpmfile for a workspace ("none" without one), or the autoinstaller's
   * default pnpmfile. A workspace install adopts the first fingerprint and preserves it across changes
   * until an update resolves every project. Flags from older Rush versions omit it.
   */
  pnpmfileHash?: string;
  /** Installed lockfiles, keyed by variant (empty for the default). */
  pnpmfileLockfileHashes?: Record<string, string>;
  /** Variants that still need to resolve with the current global pnpmfile, even after a frozen install. */
  pnpmfilePendingVariants?: string[];
}

interface ILockfileValidityCheckOptions {
  statePropertiesToIgnore?: (keyof ILastInstallFlagJson)[];
  rushVerb?: string;
}

/**
 * A helper class for managing last-install flags, which are persistent and
 * indicate that something installed in the folder was successfully completed.
 * It also compares state, so that if something like the Node.js version has changed,
 * it can invalidate the last install.
 */
export class LastInstallFlag extends FlagFile<Partial<ILastInstallFlagJson>> {
  /**
   * Creates a new LastInstall flag
   * @param folderPath - the folder that this flag is managing
   * @param state - optional, the state that should be managed or compared
   */
  public constructor(folderPath: string, state?: Partial<ILastInstallFlagJson>) {
    super(folderPath, LAST_INSTALL_FLAG_FILE_NAME, state || {});
  }

  /**
   * Returns true if the file exists and the contents match the current state.
   */
  public override async isValidAsync(): Promise<boolean> {
    return await this.#isValidAsync(false, {});
  }

  /**
   * Same as isValid(), but with an additional check:  If the current state is not equal to the previous
   * state, and an the current state causes an error, then throw an exception with a friendly message.
   *
   * @internal
   */
  public async checkValidAndReportStoreIssuesAsync(
    options: ILockfileValidityCheckOptions & { rushVerb: string }
  ): Promise<boolean> {
    return this.#isValidAsync(true, options);
  }

  public async tryLoadStateAsync(): Promise<Partial<ILastInstallFlagJson> | undefined> {
    try {
      return await JsonFile.loadAsync(this.path);
    } catch (err) {
      // A missing or corrupt marker cannot establish a successful prior install.
      return undefined;
    }
  }

  /** Retain the coverage of a validated installation when refreshing its flag without running PNPM. */
  public async retainProjectSelectionAsync(): Promise<void> {
    const { selectedProjectNames }: ILastInstallFlagJson = await JsonFile.loadAsync(this.path);
    if (selectedProjectNames) {
      this._state.selectedProjectNames = selectedProjectNames;
    } else {
      delete this._state.selectedProjectNames;
    }
  }

  async #isValidAsync(
    checkValidAndReportStoreIssues: boolean,
    { rushVerb = 'update', statePropertiesToIgnore }: ILockfileValidityCheckOptions = {}
  ): Promise<boolean> {
    const oldState: Partial<ILastInstallFlagJson> | undefined = await this.tryLoadStateAsync();
    if (!oldState) {
      return false;
    }

    const newState: ILastInstallFlagJson = { ...this._state } as ILastInstallFlagJson;
    if (statePropertiesToIgnore) {
      for (const optionToIgnore of statePropertiesToIgnore) {
        delete newState[optionToIgnore];
        delete oldState[optionToIgnore];
      }
    }

    if (!Objects.areDeepEqual(oldState, newState)) {
      if (checkValidAndReportStoreIssues) {
        const pkgManager: PackageManagerName = newState.packageManager as PackageManagerName;
        if (pkgManager === 'pnpm') {
          if (
            // Only throw an error if the package manager hasn't changed from PNPM
            oldState.packageManager === pkgManager
          ) {
            const normalizedOldStorePath: string = oldState.storePath
              ? Path.convertToPlatformDefault(oldState.storePath)
              : '<global>';
            const normalizedNewStorePath: string = newState.storePath
              ? Path.convertToPlatformDefault(newState.storePath)
              : '<global>';
            if (
              // Throw if the store path changed
              normalizedOldStorePath !== normalizedNewStorePath
            ) {
              throw new Error(
                'Current PNPM store path does not match the last one used. This may cause inconsistency in your builds.\n\n' +
                  `If you wish to install with the new store path, please run "rush ${rushVerb} --purge"\n\n` +
                  `Old Path: ${normalizedOldStorePath}\n` +
                  `New Path: ${normalizedNewStorePath}`
              );
            }
            const oldPnpmGlobalVirtualStore: boolean = oldState.pnpmGlobalVirtualStore === true;
            const newPnpmGlobalVirtualStore: boolean = newState.pnpmGlobalVirtualStore === true;
            if (oldPnpmGlobalVirtualStore !== newPnpmGlobalVirtualStore) {
              // Recreate node_modules automatically when switching virtual store layouts.
              return false;
            }
          }
          // A subset is reusable only if the rest of the installation state still matches.
          // In particular, switching PNPM versions must recycle the incompatible modules layout.
          const { selectedProjectNames: previous, ...oldSettings } = oldState;
          const { selectedProjectNames: selected, ...newSettings } = newState;
          if (selected && Objects.areDeepEqual(oldSettings, newSettings)) {
            return !previous || Selection.union(selected, previous).size === previous.length;
          }
        }
      }
      return false;
    }

    return true;
  }

  /**
   * Merge new data into current state by "merge"
   */
  public mergeFromObject(data: JsonObject): void {
    if (objectUtilities.isMatch(this._state, data)) {
      return;
    }
    objectUtilities.merge(this._state, data);
  }
}

/**
 * Gets the LastInstall flag and sets the current state. This state is used to compare
 * against the last-known-good state tracked by the LastInstall flag.
 * @param rushConfiguration - the configuration of the Rush repo to get the install
 * state from
 *
 * @internal
 */
export function getCommonTempFlag(
  rushConfiguration: RushConfiguration,
  subspace: Subspace,
  extraState: Record<string, string> = {}
): LastInstallFlag {
  const currentState: ILastInstallFlagJson = {
    node: process.versions.node,
    packageManager: rushConfiguration.packageManager,
    packageManagerVersion: rushConfiguration.packageManagerToolVersion,
    rushJsonFolder: rushConfiguration.rushJsonFolder,
    ignoreScripts: false,
    pnpmSync: pnpmSyncGetJsonVersion(),
    ...extraState
  };

  if (currentState.packageManager === 'pnpm' && rushConfiguration.pnpmOptions) {
    currentState.storePath = rushConfiguration.pnpmOptions.pnpmStorePath;
    if (rushConfiguration.pnpmOptions.useWorkspaces) {
      currentState.workspaces = rushConfiguration.pnpmOptions.useWorkspaces;
      if (EnvironmentConfiguration.enablePnpmGlobalVirtualStore) {
        currentState.pnpmGlobalVirtualStore = true;
      }
    }
  }

  return new LastInstallFlag(subspace.getSubspaceTempFolderPath(), currentState);
}

/**
 * PNPM 12 writes the same lockfile for the same dependency graph, and it leaves an up-to-date lockfile
 * unchanged unless it resolves dependencies again. When it changes the lockfile, the resolution changed.
 *
 * @internal
 */
export function isPnpmLockfileDeterministic(rushConfiguration: RushConfiguration): boolean {
  const { isPnpm, pnpmOptions, packageManagerToolVersion } = rushConfiguration;
  return isPnpm && !!pnpmOptions?.useWorkspaces && semver.gte(packageManagerToolVersion, '12.0.0');
}

/**
 * Install flag properties that "rush install" compares without requiring a clean install, because a changed
 * hook or configuration dependency only requires PNPM to run.
 *
 * @internal
 */
export const PNPM_RERUN_INSTALL_FLAG_PROPERTIES: readonly (keyof ILastInstallFlagJson)[] = [
  'pnpmConfigDependenciesHash',
  'pnpmfileHash',
  'pnpmfilePendingVariants',
  'pnpmfileLockfileHashes'
];

/**
 * Gets the install flag of a subspace with the state that "rush install" requires for the given variant.
 *
 * @internal
 */
export function getSubspaceInstallFlag(
  rushConfiguration: RushConfiguration,
  subspace: Subspace,
  variant: string | undefined,
  extraState: Record<string, string> = {}
): LastInstallFlag {
  const flag: LastInstallFlag = getCommonTempFlag(rushConfiguration, subspace, {
    ...extraState,
    // Older Rush versions marked installs current even when PNPM resolved different peer variants.
    ...(isPnpmLockfileDeterministic(rushConfiguration) && { pnpmLockfileTrackingVersion: '1' })
  });
  if (rushConfiguration.subspacesFeatureEnabled) {
    // Even after the last variant is removed, an unselected subspace may still have a legacy
    // flag from a named install. Only an explicit null identifies a default installation.
    flag.mergeFromObject({ variant: variant ?? null });
  }
  return flag;
}

/**
 * Exists from before Rush publishes an installation's flags until its "afterInstall" hooks and link
 * recovery finish. If Rush stops before then, builds reject the flags and the next install runs PNPM.
 *
 * @internal
 */
export function getUnfinishedInstallFlag(subspace: Subspace): FlagFile {
  return new FlagFile(subspace.getSubspaceTempFolderPath(), 'rush-install-unfinished', {});
}

const configurationsWithClearedFlags: WeakSet<RushConfiguration> = new WeakSet();

/**
 * Older Rush versions didn't always record the variant in subspace install flags.
 * After the last named variant is removed, only current-variants.json shows
 * that a subspace may still have a variant installed, and any install can reset that file without
 * installing the other subspaces. So before the first install that follows, clear every subspace's
 * flag so that each subspace installs again. This runs once per Rush configuration, so it keeps the
 * flags of subspaces that the same command has already installed.
 *
 * @internal
 */
export async function clearSubspaceInstallFlagsAfterVariantRemovalAsync(
  rushConfiguration: RushConfiguration
): Promise<void> {
  if (
    configurationsWithClearedFlags.has(rushConfiguration) ||
    !rushConfiguration.subspacesFeatureEnabled ||
    rushConfiguration.variants.size > 0 ||
    (await rushConfiguration.getCurrentlyInstalledVariantAsync()) === undefined
  ) {
    return;
  }

  configurationsWithClearedFlags.add(rushConfiguration);
  await Async.forEachAsync(rushConfiguration.subspaces, async (subspace: Subspace) => {
    await getCommonTempFlag(rushConfiguration, subspace).clearAsync();
  });
}
