// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import * as os from 'node:os';
import * as path from 'node:path';
import * as crypto from 'node:crypto';
import { existsSync } from 'node:fs';
import { copyFile, readFile, rename, stat, unlink, utimes } from 'node:fs/promises';

import * as semver from 'semver';
import {
  type ILockfile,
  type ILogMessageCallbackOptions,
  pnpmSyncGetJsonVersion,
  pnpmSyncPrepareAsync
} from 'pnpm-sync-lib';

import {
  FileSystem,
  JsonFile,
  PosixModeBits,
  NewlineKind,
  AlreadyReportedError,
  type FileSystemStats,
  Path,
  type FolderItem,
  Async
} from '@rushstack/node-core-library';
import { PrintUtilities, Colorize, type ITerminal } from '@rushstack/terminal';

import { ApprovedPackagesChecker } from '../ApprovedPackagesChecker';
import type { AsyncRecycler } from '../../utilities/AsyncRecycler';
import type { BaseShrinkwrapFile } from './BaseShrinkwrapFile';
import { EnvironmentConfiguration } from '../../api/EnvironmentConfiguration';
import { Git } from '../Git';
import {
  type LastInstallFlag,
  getCommonTempFlag,
  clearSubspaceInstallFlagsAfterVariantRemovalAsync,
  type ILastInstallFlagJson
} from '../../api/LastInstallFlag';
import type { PnpmPackageManager } from '../../api/packageManager/PnpmPackageManager';
import type { PurgeManager } from '../PurgeManager';
import type { ICurrentVariantJson, RushConfiguration } from '../../api/RushConfiguration';
import { Rush } from '../../api/Rush';
import type { RushGlobalFolder } from '../../api/RushGlobalFolder';
import { RushConstants } from '../RushConstants';
import { ShrinkwrapFileFactory } from '../ShrinkwrapFileFactory';
import { Utilities } from '../../utilities/Utilities';
import { InstallHelpers } from '../installManager/InstallHelpers';
import * as PolicyValidator from '../policy/PolicyValidator';
import type { WebClient as WebClientType, IWebClientResponse } from '../../utilities/WebClient';
import { SetupPackageRegistry } from '../setup/SetupPackageRegistry';
import { PnpmfileConfiguration } from '../pnpm/PnpmfileConfiguration';
import type { IPnpmInstallSettings } from '../pnpm/PnpmLinkExclusion';
import {
  type ILoadFromStringOptions,
  PnpmShrinkwrapFile,
  restoreUntrackedPnpmfileReadPackageHook
} from '../pnpm/PnpmShrinkwrapFile';
import type { IInstallManagerOptions } from './BaseInstallManagerTypes';
import { isVariableSetInNpmrcFile } from '../../utilities/npmrcUtilities';
import type { PnpmResolutionMode } from '../pnpm/PnpmOptionsConfiguration';
import { SubspacePnpmfileConfiguration } from '../pnpm/SubspacePnpmfileConfiguration';
import { getEffectivePnpmOptions, type IPnpmPatchSettings } from '../pnpm/EffectivePnpmOptions';
import type { Subspace } from '../../api/Subspace';
import { ProjectImpactGraphGenerator } from '../ProjectImpactGraphGenerator';
import { FlagFile } from '../../api/FlagFile';
import { PnpmSyncUtilities } from '../../utilities/PnpmSyncUtilities';
import { HotlinkManager } from '../../utilities/HotlinkManager';
import { detectAndReportWorkspaceCycles } from '../WorkspaceCycleDetector';

/**
 * Pnpm don't support --ignore-compatibility-db, so use --config.ignoreCompatibilityDb for now.
 */
export const pnpmIgnoreCompatibilityDbParameter: string = '--config.ignoreCompatibilityDb';
const pnpmCacheDirParameter: string = '--config.cacheDir';
const pnpmStateDirParameter: string = '--config.stateDir';

const gitLfsHooks: ReadonlySet<string> = new Set(['post-checkout', 'post-commit', 'post-merge', 'pre-push']);

export interface IInstallValidation {
  validateBeforeSyncAsync?: () => Promise<void>;
  validateSettingsAsync?: (restoredFlag: Partial<ILastInstallFlagJson> | undefined) => Promise<void>;
  validateLockfileAsync?: () => Promise<void>;
}

export async function getPnpmfileDigestAsync(filename: string): Promise<string> {
  try {
    const contents: Buffer = await FileSystem.readFileToBufferAsync(filename);
    return crypto.createHash('sha256').update(contents).digest('hex');
  } catch (error) {
    if (!FileSystem.isNotExistError(error)) {
      throw error;
    }
    return 'missing';
  }
}

function getGlobalPnpmfileHash(filename: string, digest: string): string {
  return crypto
    .createHash('sha256')
    .update(JSON.stringify([filename, digest]))
    .digest('hex');
}

/**
 * PNPM 12 writes the same lockfile for the same dependency graph, and it leaves an up-to-date lockfile
 * unchanged unless it resolves dependencies again. When it changes the lockfile, the resolution changed.
 */
function isPnpmLockfileDeterministic(rushConfiguration: RushConfiguration): boolean {
  const { isPnpm, pnpmOptions, packageManagerToolVersion } = rushConfiguration;
  return isPnpm && !!pnpmOptions?.useWorkspaces && semver.gte(packageManagerToolVersion, '12.0.0');
}

/**
 * Whether "rush update" requires PNPM to write the shared lockfile for a workspace with projects.
 * Without it, Rush would delete the committed lockfile.
 */
function requiresPnpmWorkspaceLockfileOutput(rushConfiguration: RushConfiguration): boolean {
  const { isPnpm, pnpmOptions, packageManagerToolVersion } = rushConfiguration;
  return isPnpm && !!pnpmOptions?.useWorkspaces && semver.gte(packageManagerToolVersion, '9.0.0');
}

/**
 * This class implements common logic between "rush install" and "rush update".
 */
export abstract class BaseInstallManager {
  readonly #commonTempLinkFlag: FlagFile;
  #npmSetupValidated: boolean = false;
  #syncNpmrcAlreadyCalled: boolean = false;
  #previousPnpmfileSettings: Buffer | undefined;

  protected readonly _terminal: ITerminal;

  protected readonly rushConfiguration: RushConfiguration;
  protected readonly rushGlobalFolder: RushGlobalFolder;
  protected readonly installRecycler: AsyncRecycler;
  protected readonly options: IInstallManagerOptions;
  protected pnpmInstallSettings: IPnpmInstallSettings | undefined;
  protected pnpmConfigDependenciesHash: string | undefined;
  /** Use the same inputs to check the committed lockfile and the one PNPM writes. */
  protected pnpmPatchSettings: IPnpmPatchSettings | undefined;
  #pnpmfileState: Pick<
    ILastInstallFlagJson,
    'pnpmfileHash' | 'pnpmfilePendingVariants' | 'pnpmfileLockfileHashes'
  > = {};
  #pnpmfileToRefresh: { filename: string | undefined; resolvesAll: boolean } | undefined;
  #pnpmfileChanged: boolean = false;
  #canRecordPnpmfileLockfile: boolean = false;
  // Mapping of subspaceName -> LastInstallFlag
  protected readonly subspaceInstallFlags: Map<string, LastInstallFlag>;

  public constructor(
    rushConfiguration: RushConfiguration,
    rushGlobalFolder: RushGlobalFolder,
    purgeManager: PurgeManager,
    options: IInstallManagerOptions
  ) {
    this._terminal = options.terminal;
    this.rushConfiguration = rushConfiguration;
    this.rushGlobalFolder = rushGlobalFolder;
    this.installRecycler = purgeManager.commonTempFolderRecycler;
    this.options = options;

    this.#commonTempLinkFlag = new FlagFile(
      options.subspace.getSubspaceTempFolderPath(),
      RushConstants.lastLinkFlagFilename,
      {}
    );

    this.subspaceInstallFlags = new Map();
    if (rushConfiguration.subspacesFeatureEnabled) {
      for (const subspace of rushConfiguration.subspaces) {
        this.subspaceInstallFlags.set(subspace.subspaceName, getCommonTempFlag(rushConfiguration, subspace));
      }
    }
  }

  public async doInstallAsync(): Promise<void> {
    let completed: boolean = false;
    try {
      await this.#doInstallCoreAsync();
      completed = true;
    } finally {
      // An install that stops before invalidating the old installation must not leave the
      // requested variant's preferred versions and pnpmfile for rush-pnpm.
      await this.#rollBackAsync(completed, () => this.#restorePnpmfileSettingsAsync(this.options.subspace));
    }
  }

  async #doInstallCoreAsync(): Promise<void> {
    const { allowShrinkwrapUpdates, selectedProjects, pnpmFilterArgumentValues, resolutionOnly, variant } =
      this.options;
    const isFilteredInstall: boolean = pnpmFilterArgumentValues.length > 0;
    const useWorkspaces: boolean =
      this.rushConfiguration.pnpmOptions && this.rushConfiguration.pnpmOptions.useWorkspaces;
    // Prevent filtered installs when workspaces is disabled
    if (isFilteredInstall && !useWorkspaces) {
      // eslint-disable-next-line no-console
      console.log();
      // eslint-disable-next-line no-console
      console.log(
        Colorize.red(
          'Project filtering arguments can only be used when running in a workspace environment. Run the ' +
            'command again without specifying these arguments.'
        )
      );
      throw new AlreadyReportedError();
    }

    // Prevent update when using a filter, as modifications to the shrinkwrap shouldn't be saved
    if (allowShrinkwrapUpdates && isFilteredInstall) {
      // Allow partial update when there are subspace projects
      if (!this.rushConfiguration.subspacesFeatureEnabled) {
        // eslint-disable-next-line no-console
        console.log();
        // eslint-disable-next-line no-console
        console.log(
          Colorize.red(
            'Project filtering arguments cannot be used when running "rush update". Run the command again ' +
              'without specifying these arguments.'
          )
        );
        throw new AlreadyReportedError();
      }
    }

    const subspace: Subspace = this.options.subspace;

    const projectImpactGraphGenerator: ProjectImpactGraphGenerator | undefined = this.rushConfiguration
      .experimentsConfiguration.configuration.generateProjectImpactGraphDuringRushUpdate
      ? new ProjectImpactGraphGenerator(this._terminal, this.rushConfiguration)
      : undefined;
    const {
      shrinkwrapIsUpToDate,
      npmrcHash,
      projectImpactGraphIsUpToDate,
      variantIsUpToDate,
      validation,
      hasShrinkwrap
    } = await this.prepareAsync(subspace, variant, projectImpactGraphGenerator);

    if (this.options.checkOnly) {
      return;
    }

    // eslint-disable-next-line no-console
    console.log('\n' + Colorize.bold(`Checking installation in "${subspace.getSubspaceTempFolderPath()}"`));

    // This marker file indicates that the last "rush install" completed successfully.
    // A filtered request can reuse an installation that covers all of its projects.
    const commonTempInstallFlag: LastInstallFlag = getCommonTempFlag(this.rushConfiguration, subspace, {
      npmrcHash: npmrcHash || '<NO NPMRC>',
      // Older Rush versions marked installs current even when PNPM resolved different peer variants.
      ...(isPnpmLockfileDeterministic(this.rushConfiguration) && { pnpmLockfileTrackingVersion: '1' })
    });
    if (this.rushConfiguration.subspacesFeatureEnabled) {
      // Even after the last variant is removed, an unselected subspace may still have a legacy
      // flag from a named install. Only an explicit null identifies a default installation.
      commonTempInstallFlag.mergeFromObject({ variant: variant ?? null });
    }
    if (isFilteredInstall && selectedProjects) {
      const selectedProjectNames: string[] = [];
      for (const { packageName } of selectedProjects) {
        selectedProjectNames.push(packageName);
      }

      selectedProjectNames.sort();
      // Get the projects involved in this filtered install
      commonTempInstallFlag.mergeFromObject({
        selectedProjectNames
      });
    }
    // Changed hooks or configuration dependencies require PNPM to run, not a clean install.
    const optionsToIgnore: (keyof ILastInstallFlagJson)[] = [
      'pnpmConfigDependenciesHash',
      'pnpmfileHash',
      'pnpmfilePendingVariants',
      'pnpmfileLockfileHashes'
    ];
    if (!this.rushConfiguration.experimentsConfiguration.configuration.cleanInstallAfterNpmrcChanges) {
      optionsToIgnore.push('npmrcHash');
    }
    const cleanInstall: boolean = !(await commonTempInstallFlag.checkValidAndReportStoreIssuesAsync({
      rushVerb: allowShrinkwrapUpdates ? 'update' : 'install',
      statePropertiesToIgnore: optionsToIgnore
    }));

    const hotlinkManager: HotlinkManager = HotlinkManager.loadFromRushConfiguration(this.rushConfiguration);

    // Allow us to defer the file read until we need it
    const canSkipInstallAsync: () => Promise<boolean> = async () => {
      // Based on timestamps, can we skip this install entirely?
      const outputStats: FileSystemStats = await FileSystem.getStatisticsAsync(commonTempInstallFlag.path);
      return this.canSkipInstallAsync(outputStats.mtime, subspace, variant);
    };

    let shouldCreateInstallFlag: boolean = true;
    if (
      resolutionOnly ||
      cleanInstall ||
      this.#pnpmfileChanged ||
      hotlinkManager.hasAnyHotlinksInSubspace(subspace.subspaceName) ||
      !variantIsUpToDate ||
      !shrinkwrapIsUpToDate ||
      !(await canSkipInstallAsync()) ||
      !projectImpactGraphIsUpToDate
    ) {
      // eslint-disable-next-line no-console
      console.log();
      await this.validateNpmSetupAsync();

      if (!this.rushConfiguration.rushConfigurationJson.suppressRushIsPublicVersionCheck) {
        let publishedRelease: boolean | undefined;
        try {
          publishedRelease = await this.#checkIfReleaseIsPublishedAsync();
        } catch {
          // If the user is working in an environment that can't reach the registry,
          // don't bother them with errors.
        }

        if (publishedRelease === false) {
          // eslint-disable-next-line no-console
          console.log(
            Colorize.yellow('Warning: This release of the Rush tool was unpublished; it may be unstable.')
          );
        }
      }

      const { beforeInstallAsync } = this.options;
      const preflight: IInstallValidation | undefined = resolutionOnly
        ? { validateLockfileAsync: () => this.installAsync(false, subspace) }
        : (validation ?? (this.rushConfiguration.isPnpm && beforeInstallAsync ? {} : undefined));
      if (preflight) {
        // The hook and PNPM must see the requested lockfiles, but only a real installation
        // that passes validation may keep them.
        await this.#withProvisionalShrinkwrapsAsync(
          subspace,
          hasShrinkwrap,
          commonTempInstallFlag,
          hotlinkManager,
          preflight
        );
        if (resolutionOnly) {
          return;
        }
      } else {
        // A failed sync must not leave a success flag for an incomplete installation.
        await this.#clearFlagsAsync(commonTempInstallFlag);
        this.#previousPnpmfileSettings = undefined;
        this.#syncTempShrinkwrap(subspace, hasShrinkwrap);
      }
      if (preflight || (cleanInstall && this.rushConfiguration.isPnpm)) {
        // Discard only our backups, including any left by an interrupted diagnostic.
        await Promise.all(
          this.#getProvisionalFiles(subspace, commonTempInstallFlag).map((file) =>
            FileSystem.deleteFileAsync(`${file}.rush-backup`)
          )
        );
      }
      await this.#publishInstallStateAsync(subspace, hasShrinkwrap);

      // Without a hook, a preflight must accept the installation before Rush purges hotlinks.
      // Without a preflight, purge before the hook so that it can restore packages at the same paths.
      if (!preflight || !beforeInstallAsync) {
        await hotlinkManager.purgeLinksAsync(this._terminal, subspace.subspaceName);
      }
      if (!preflight && beforeInstallAsync) {
        try {
          await beforeInstallAsync(subspace);
          if (hasShrinkwrap) {
            // A hook may restore cached lockfiles, but the package manager must use the requested one.
            await this.#restageTempShrinkwrapAsync(subspace);
          }
        } finally {
          await this.#clearFlagsAsync(commonTempInstallFlag);
        }
      }

      // A failed graph write must not release the repository lock while PNPM is still running.
      const results: PromiseSettledResult<void>[] = await Promise.allSettled([
        this.installAsync(cleanInstall, subspace),
        allowShrinkwrapUpdates ? projectImpactGraphGenerator?.generateAsync() : undefined
      ]);
      for (const result of results) {
        if (result.status === 'rejected') {
          throw result.reason;
        }
      }

      shouldCreateInstallFlag = await this.saveShrinkwrapAfterInstallAsync(
        subspace,
        variant,
        shrinkwrapIsUpToDate
      );

      // Always update the state file if running "rush update"
      if (this.options.allowShrinkwrapUpdates) {
        if (await subspace.getRepoState().refreshStateAsync(this.rushConfiguration, subspace, variant)) {
          // eslint-disable-next-line no-console
          console.log(
            Colorize.yellow(
              `${RushConstants.repoStateFilename} has been modified and must be committed to source control.`
            )
          );
        }
      }
    } else {
      if (isFilteredInstall) {
        // Publishing the variant can clear the old flag even when no packages changed.
        await commonTempInstallFlag.retainProjectSelectionAsync();
      }
      // The installed variant is current, so its regenerated settings are kept.
      this.#previousPnpmfileSettings = undefined;
      this.#syncTempShrinkwrap(subspace, hasShrinkwrap);
      await this.#publishInstallStateAsync(subspace, hasShrinkwrap);
      // eslint-disable-next-line no-console
      console.log('Installation is already up-to-date.');
    }

    await this.#preparePnpmSyncAsync(subspace);
    await this.postInstallAsync(subspace);

    if (shouldCreateInstallFlag) {
      commonTempInstallFlag.mergeFromObject(this.#pnpmfileState);
      if (this.pnpmConfigDependenciesHash) {
        commonTempInstallFlag.mergeFromObject({
          pnpmConfigDependenciesHash: this.pnpmConfigDependenciesHash
        });
      }
      await commonTempInstallFlag.createAsync();
    }

    // Give plugins an opportunity to act after a successful install
    if (this.options.afterInstallAsync !== undefined) {
      await this.options.afterInstallAsync(subspace);
    }

    // eslint-disable-next-line no-console
    console.log('');
  }

  async #preparePnpmSyncAsync(subspace: Subspace): Promise<void> {
    const { configuration: experiments } = this.rushConfiguration.experimentsConfiguration;
    // if usePnpmSyncForInjectedDependencies is true
    // the pnpm-sync will generate the pnpm-sync.json based on lockfile
    if (this.rushConfiguration.isPnpm && experiments?.usePnpmSyncForInjectedDependencies) {
      const pnpmLockfilePath: string = subspace.getTempShrinkwrapFilename();
      const dotPnpmFolder: string = `${subspace.getSubspaceTempFolderPath()}/node_modules/.pnpm`;
      const modulesFilePath: string = `${subspace.getSubspaceTempFolderPath()}/node_modules/.modules.yaml`;
      const useInstalledInjectedDeps: boolean = semver.gte(
        this.rushConfiguration.packageManagerToolVersion,
        '12.0.0'
      );

      // we have an edge case here
      // if a package.json has no dependencies, pnpm will still generate the pnpm-lock.yaml but not .pnpm folder
      // Native PNPM records its virtual-store location in .modules.yaml instead.
      if (
        (await FileSystem.existsAsync(pnpmLockfilePath)) &&
        (await FileSystem.existsAsync(modulesFilePath)) &&
        (useInstalledInjectedDeps || (await FileSystem.existsAsync(dotPnpmFolder)))
      ) {
        if (useInstalledInjectedDeps) {
          await PnpmSyncUtilities.prepareFromModulesAsync({
            modulesFilePath,
            lockfileFolder: path.dirname(pnpmLockfilePath),
            lockfileId: subspace.subspaceName,
            pnpmVersion: this.rushConfiguration.packageManagerToolVersion,
            sourceProjectFolders: this.rushConfiguration.projects.map((project) => project.projectFolder),
            terminal: this._terminal
          });
        } else {
          await pnpmSyncPrepareAsync({
            lockfilePath: pnpmLockfilePath,
            dotPnpmFolder,
            lockfileId: subspace.subspaceName,
            ensureFolderAsync: FileSystem.ensureFolderAsync.bind(FileSystem),
            // eslint-disable-next-line @typescript-eslint/naming-convention
            readPnpmLockfile: async (lockfilePath: string, options): Promise<ILockfile | undefined> => {
              const pnpmLockFolder: string = path.dirname(lockfilePath);

              // TODO: Rework this to pre-parse out the version first, then load
              // the relevant `@rushstack/rush-pnpm-kit-*` package.
              const { lockfileFs: lockfileFsV9 } = await import('@rushstack/rush-pnpm-kit-v9');
              const lockfileV9: ILockfile | null = (await lockfileFsV9.readWantedLockfile(
                pnpmLockFolder,
                options
                // TODO: pnpm-sync-lib.d.ts was at some point generalized to support multiple lockfile formats,
                // however its API still returns a single "ILockfile" that is incompatible with the newer interfaces
              )) as ILockfile | null;

              if (lockfileV9?.lockfileVersion.toString().startsWith('9')) {
                return lockfileV9;
              }

              const { lockfileFs: lockfileFsV6 } = await import('@rushstack/rush-pnpm-kit-v8');
              const lockfileV6: ILockfile | null = await lockfileFsV6.readWantedLockfile(
                pnpmLockFolder,
                options
              );

              if (lockfileV6?.lockfileVersion.toString().startsWith('6')) {
                return lockfileV6;
              }

              return undefined;
            },
            logMessageCallback: (logMessageOptions: ILogMessageCallbackOptions) =>
              PnpmSyncUtilities.processLogMessage(logMessageOptions, this._terminal)
          });
        }
      }

      // clean up the out of date .pnpm-sync.json
      for (const rushProject of subspace.getProjects()) {
        const pnpmSyncJsonPath: string = `${rushProject.projectFolder}/${RushConstants.nodeModulesFolderName}/${RushConstants.pnpmSyncFilename}`;
        if (!existsSync(pnpmSyncJsonPath)) {
          continue;
        }

        let existingPnpmSyncJsonFile: { version: string } | undefined;
        try {
          existingPnpmSyncJsonFile = JSON.parse((await readFile(pnpmSyncJsonPath)).toString());
          if (existingPnpmSyncJsonFile?.version !== pnpmSyncGetJsonVersion()) {
            await unlink(pnpmSyncJsonPath);
          }
        } catch (e) {
          await unlink(pnpmSyncJsonPath);
        }
      }
    }
  }

  /**
   * Compare with the last successful install, not a shared lockfile or repo-state that other users commit.
   * Returns true if the dependencies might not have been resolved with the current global pnpmfile.
   * @param filename - The active user global pnpmfile, or undefined if there is none
   * @param digests - File digests captured before checking the dependencies
   * @param lockfileHash - The selected committed lockfile before this installation
   */
  protected async trackPnpmfileAsync(
    filename: string | undefined,
    digests: ReadonlyMap<string, string>,
    lockfileHash: string | undefined
  ): Promise<boolean> {
    const { allowShrinkwrapUpdates, checkOnly, pnpmFilterArgumentValues, variant = '' } = this.options;
    const current: string = filename ? getGlobalPnpmfileHash(filename, digests.get(filename)!) : 'none';
    const previous: Partial<ILastInstallFlagJson> | undefined = await getCommonTempFlag(
      this.rushConfiguration,
      this.options.subspace
    ).tryLoadStateAsync();
    // A fresh clone or an older Rush flag provides no evidence that the hook changed.
    const baseline: string = previous?.pnpmfileHash ?? current;
    if (checkOnly) {
      // A pulled lockfile or a different variant need not have been installed on this machine.
      return baseline !== current;
    }
    const hashes: Record<string, string> | undefined = previous?.pnpmfileLockfileHashes;
    const differentLockfile: boolean = !!hashes && hashes[variant] !== lockfileHash;
    // A first frozen install can reuse a lockfile produced without the hook. Resolve on the first update,
    // not on every install. Before PNPM 12, a filtered update resolves only the selected projects.
    const pending: string[] = previous?.pnpmfilePendingVariants ?? (!previous && filename ? [variant] : []);
    const resolvesAll: boolean =
      allowShrinkwrapUpdates &&
      (!pnpmFilterArgumentValues.length ||
        semver.gte(this.rushConfiguration.packageManagerToolVersion, '12.0.0'));
    // A successful install can adopt a pulled lockfile for an unchanged hook. It cannot
    // resolve a hook change, and a partial update cannot certify a different lockfile.
    this.#canRecordPnpmfileLockfile =
      resolvesAll || (baseline === current && (!allowShrinkwrapUpdates || !differentLockfile));
    this.#pnpmfileState = { pnpmfileHash: baseline };
    if (hashes || baseline !== 'none' || (resolvesAll && filename)) {
      const lockfiles: Record<string, string> = { ...hashes };
      if (this.#canRecordPnpmfileLockfile && lockfileHash) {
        lockfiles[variant] = lockfileHash;
      }
      this.#pnpmfileState.pnpmfileLockfileHashes = lockfiles;
      this.#pnpmfileState.pnpmfilePendingVariants = resolvesAll
        ? pending.filter((v) => v !== variant)
        : pending;
    }
    // A config dependency can supply the hook itself. Adopt its installed contents only when establishing
    // a baseline or resolving all projects, never over a known baseline on a frozen or partial install.
    this.#pnpmfileToRefresh = resolvesAll || !previous?.pnpmfileHash ? { filename, resolvesAll } : undefined;
    // Don't adopt a different lockfile on the timestamp-based skip path.
    this.#pnpmfileChanged =
      baseline !== current || differentLockfile || (allowShrinkwrapUpdates && pending.includes(variant));
    return this.#pnpmfileChanged;
  }

  protected abstract prepareCommonTempAsync(
    subspace: Subspace,
    shrinkwrapFile: BaseShrinkwrapFile | undefined,
    npmrcText?: string
  ): Promise<{
    shrinkwrapIsUpToDate: boolean;
    shrinkwrapWarnings: string[];
    recommendFullUpdate?: boolean;
    validation?: IInstallValidation;
  }>;

  protected abstract installAsync(cleanInstall: boolean, subspace: Subspace): Promise<void>;

  protected abstract postInstallAsync(subspace: Subspace): Promise<void>;

  /**
   * Restores the state that an interrupted `rush-pnpm` command left behind, before preparation copies
   * the committed patches and reads the installed layout.
   */
  protected async restoreInterruptedCommandStateAsync(subspace: Subspace): Promise<void> {
    // Only workspace installs restore an interrupted command's state.
  }

  /** Reports why the shrinkwrap file does not match the workspace. */
  protected reportShrinkwrapWarnings(shrinkwrapWarnings: readonly string[]): void {
    if (shrinkwrapWarnings.length > 0) {
      const terminal: ITerminal = this._terminal;
      terminal.writeLine();
      terminal.writeLine(
        Colorize.yellow(
          PrintUtilities.wrapWords(
            `The ${this.rushConfiguration.shrinkwrapFilePhrase} contains the following issues:`
          )
        )
      );

      for (const shrinkwrapWarning of shrinkwrapWarnings) {
        terminal.writeLine(Colorize.yellow('  ' + shrinkwrapWarning));
      }

      terminal.writeLine();
    }
  }

  protected reportOutdatedShrinkwrap(recommendFullUpdate: boolean | undefined): void {
    const command: string = recommendFullUpdate ? 'rush update --full' : 'rush update';
    this._terminal.writeErrorLine();
    this._terminal.writeErrorLine(
      `The ${this.rushConfiguration.shrinkwrapFilePhrase} is out of date. You need to run "${command}".`
    );
  }

  protected async canSkipInstallAsync(
    lastModifiedDate: Date,
    subspace: Subspace,
    variant: string | undefined
  ): Promise<boolean> {
    // Based on timestamps, can we skip this install entirely?
    const potentiallyChangedFiles: string[] = [];

    // Consider the timestamp on the node_modules folder; if someone tampered with it
    // or deleted it entirely, then we can't skip this install
    potentiallyChangedFiles.push(
      path.join(subspace.getSubspaceTempFolderPath(), RushConstants.nodeModulesFolderName)
    );

    // Additionally, if they pulled an updated shrinkwrap file from Git,
    // then we can't skip this install
    potentiallyChangedFiles.push(subspace.getCommittedShrinkwrapFilePath(variant));

    // Add common-versions.json file to the potentially changed files list.
    potentiallyChangedFiles.push(subspace.getCommonVersionsFilePath(variant));

    // Add pnpm-config.json file to the potentially changed files list.
    potentiallyChangedFiles.push(
      getEffectivePnpmOptions(subspace, this.rushConfiguration).pnpmConfigFilePath
    );

    if (this.rushConfiguration.isPnpm) {
      // If the repo is using pnpmfile.js, consider that also
      const pnpmFileFilePath: string = subspace.getPnpmfilePath(variant);
      const pnpmFileExists: boolean = await FileSystem.existsAsync(pnpmFileFilePath);

      if (pnpmFileExists) {
        potentiallyChangedFiles.push(pnpmFileFilePath);
      }
    }

    return await Utilities.isFileTimestampCurrentAsync(lastModifiedDate, potentiallyChangedFiles);
  }

  protected async prepareAsync(
    subspace: Subspace,
    variant: string | undefined,
    projectImpactGraphGenerator: ProjectImpactGraphGenerator | undefined
  ): Promise<{
    shrinkwrapIsUpToDate: boolean;
    npmrcHash: string | undefined;
    projectImpactGraphIsUpToDate: boolean;
    variantIsUpToDate: boolean;
    validation?: IInstallValidation;
    hasShrinkwrap: boolean;
  }> {
    const terminal: ITerminal = this._terminal;
    const { allowShrinkwrapUpdates } = this.options;

    // Check the policies
    await PolicyValidator.validatePolicyAsync(this.rushConfiguration, subspace, variant, this.options);

    // Fail fast if there are undeclared cycles in the workspace package dependency graph.
    // Pnpm cannot install a workspace with cycles, so this gives a clearer error message
    // than whatever pnpm would emit.
    detectAndReportWorkspaceCycles(this.rushConfiguration, terminal);

    await this.#installGitHooksAsync();

    const approvedPackagesChecker: ApprovedPackagesChecker = new ApprovedPackagesChecker(
      this.rushConfiguration
    );
    if (approvedPackagesChecker.approvedPackagesFilesAreOutOfDate) {
      approvedPackagesChecker.rewriteConfigFiles();
      if (allowShrinkwrapUpdates) {
        terminal.writeLine(
          Colorize.yellow(
            'Approved package files have been updated. These updates should be committed to source control'
          )
        );
      } else {
        throw new Error(`Approved packages files are out-of date. Run "rush update" to update them.`);
      }
    }

    // Ensure that the package manager is installed
    await InstallHelpers.ensureLocalPackageManagerAsync(
      this.rushConfiguration,
      this.rushGlobalFolder,
      this.options.maxInstallAttempts
    );

    let shrinkwrapFile: BaseShrinkwrapFile | undefined = undefined;

    // (If it's a full update, then we ignore the shrinkwrap from Git since it will be overwritten)
    if (!this.options.fullUpgrade) {
      const shrinkwrapFilePath: string = subspace.getCommittedShrinkwrapFilePath(variant);
      try {
        shrinkwrapFile = await ShrinkwrapFileFactory.getShrinkwrapFileAsync({
          packageManager: this.rushConfiguration.packageManager,
          shrinkwrapFilePath,
          subspaceHasNoProjects: subspace.getProjects().length === 0
        });
      } catch (ex) {
        terminal.writeLine();
        terminal.writeLine(
          `Unable to load the ${this.rushConfiguration.shrinkwrapFilePhrase}: ${(ex as Error).message}`
        );

        if (!allowShrinkwrapUpdates) {
          terminal.writeLine();
          terminal.writeLine(Colorize.red('You need to run "rush update" to fix this problem'));
          throw new AlreadyReportedError();
        }

        shrinkwrapFile = undefined;
      }
    }

    if (this.options.variant) {
      terminal.writeLine();
      terminal.writeLine(Colorize.bold(`Using variant '${this.options.variant}' for installation.`));
    }

    const extraNpmrcLines: string[] = [];
    if (this.rushConfiguration.subspacesFeatureEnabled) {
      // Look for a monorepo level .npmrc file
      const commonNpmrcPath: string = `${this.rushConfiguration.commonRushConfigFolder}/.npmrc`;
      let commonNpmrcFileLines: string[] | undefined;
      try {
        commonNpmrcFileLines = (await FileSystem.readFileAsync(commonNpmrcPath)).split('\n');
      } catch (e) {
        if (!FileSystem.isNotExistError(e)) {
          throw e;
        }
      }

      if (commonNpmrcFileLines) {
        extraNpmrcLines.push(...commonNpmrcFileLines);
      }

      // NOTE: pnpm 11+ only reads auth/registry settings from .npmrc, so it ignores this line;
      // for pnpm 11+ the global pnpmfile path is emitted via the generated pnpm-workspace.yaml
      // instead (see InstallHelpers.resolvePnpmSettings). The line is kept for pnpm 10 and earlier.
      extraNpmrcLines.push(
        `global-pnpmfile=${subspace.getSubspaceTempFolderPath()}/${RushConstants.pnpmfileGlobalFilename}`
      );
    }

    // Also copy down the committed .npmrc file, if there is one
    // "common\config\rush\.npmrc" --> "common\temp\.npmrc"
    // Also ensure that we remove any old one that may be hanging around
    const {
      isPnpm,
      packageManagerToolVersion,
      experimentsConfiguration: {
        configuration: { provideNpmrcCredentialsViaEnvironment }
      }
    } = this.rushConfiguration;
    const shouldWarnAboutIgnoredEnvironmentVariables: boolean | undefined =
      isPnpm && provideNpmrcCredentialsViaEnvironment && semver.gte(packageManagerToolVersion, '11.6.0');
    const environmentVariableSettingNames: Set<string> | undefined =
      shouldWarnAboutIgnoredEnvironmentVariables ? new Set() : undefined;
    const npmrcText: string | undefined = Utilities.syncNpmrc({
      sourceNpmrcFolder: subspace.getSubspaceConfigFolderPath(),
      targetNpmrcFolder: subspace.getSubspaceTempFolderPath(),
      linesToPrepend: extraNpmrcLines,
      createIfMissing: this.rushConfiguration.subspacesFeatureEnabled,
      supportEnvVarFallbackSyntax: this.rushConfiguration.isPnpm,
      moveSensitiveSettingsToEnvironment: InstallHelpers.shouldProvideNpmrcCredentialsViaEnvironment(
        this.rushConfiguration
      ),
      environmentVariableSettingNames
    });
    this.#syncNpmrcAlreadyCalled = true;

    if (environmentVariableSettingNames?.size) {
      terminal.writeWarningLine(
        `The "provideNpmrcCredentialsViaEnvironment" experiment does not translate project ` +
          `.npmrc settings for PNPM ${packageManagerToolVersion}. PNPM will ignore environment ` +
          `variables in these settings: ${Array.from(environmentVariableSettingNames).join(', ')}. ` +
          `Supply credentials using URL-scoped "pnpm_config_//..." environment variables, or move ` +
          `the settings to trusted user, global, CLI, or environment configuration. See the PNPM ` +
          `11.6.0 section in the Rush upgrade notes.`
      );
    }

    const npmrcHash: string | undefined = npmrcText
      ? crypto.createHash('sha1').update(npmrcText).digest('hex')
      : undefined;

    if (this.rushConfiguration.isPnpm) {
      // An interrupted command can have deleted or partially published committed patches.
      await this.restoreInterruptedCommandStateAsync(subspace);

      // Copy the committed patches folder if using pnpm
      const commonTempPnpmPatchesFolder: string = `${subspace.getSubspaceTempFolderPath()}/${
        RushConstants.pnpmPatchesFolderName
      }`;
      const rushPnpmPatchesFolder: string = subspace.getSubspacePnpmPatchesFolderPath();
      let rushPnpmPatches: FolderItem[] | undefined;
      try {
        rushPnpmPatches = await FileSystem.readFolderItemsAsync(rushPnpmPatchesFolder);
      } catch (e) {
        if (!FileSystem.isNotExistError(e)) {
          throw e;
        }
      }

      if (rushPnpmPatches) {
        await FileSystem.ensureFolderAsync(commonTempPnpmPatchesFolder);
        const existingPatches: FolderItem[] =
          await FileSystem.readFolderItemsAsync(commonTempPnpmPatchesFolder);
        const copiedPatchNames: Set<string> = new Set();
        await Async.forEachAsync(
          rushPnpmPatches,
          async (patch: FolderItem) => {
            const name: string = patch.name;
            const sourcePath: string = `${rushPnpmPatchesFolder}/${name}`;
            if (patch.isFile()) {
              await FileSystem.copyFileAsync({
                sourcePath,
                destinationPath: `${commonTempPnpmPatchesFolder}/${name}`
              });
              copiedPatchNames.add(name);
            } else {
              throw new Error(`Unexpected non-file item found in ${rushPnpmPatchesFolder}: ${sourcePath}`);
            }
          },
          { concurrency: 50 }
        );

        await Async.forEachAsync(
          existingPatches,
          async (patch: FolderItem) => {
            const name: string = patch.name;
            if (!copiedPatchNames.has(name)) {
              await FileSystem.deleteFileAsync(`${commonTempPnpmPatchesFolder}/${name}`);
            }
          },
          { concurrency: 50 }
        );
      } else {
        await FileSystem.deleteFolderAsync(commonTempPnpmPatchesFolder);
      }
    }

    // Shim support for pnpmfile in.
    // Additionally when in workspaces, the shim implements support for common versions.
    if (this.rushConfiguration.isPnpm) {
      // An early exit or rollback must not leave the requested variant's preferred versions and
      // pnpmfile for rush-pnpm.
      this.#previousPnpmfileSettings = undefined;
      const pnpmfileSettingsPath: string = this.#getPnpmfileSettingsPath(subspace);
      try {
        this.#previousPnpmfileSettings = await readFile(pnpmfileSettingsPath);
      } catch (error) {
        if (!FileSystem.isNotExistError(error)) {
          throw error;
        }
      }
      // A previous cache restore may have linked the settings to its cache. Detach before either shim writes.
      await FileSystem.deleteFileAsync(pnpmfileSettingsPath);

      await PnpmfileConfiguration.writeCommonTempPnpmfileShimAsync(
        this.rushConfiguration,
        subspace.getSubspaceTempFolderPath(),
        subspace,
        variant
      );

      if (this.rushConfiguration.subspacesFeatureEnabled) {
        await SubspacePnpmfileConfiguration.writeCommonTempSubspaceGlobalPnpmfileAsync(
          this.rushConfiguration,
          subspace,
          variant
        );
      }
    }

    const [preparation, projectImpactGraphIsUpToDate = true] = await Promise.all([
      // Allow for package managers to do their own preparation and check that the shrinkwrap is up to date
      this.prepareCommonTempAsync(subspace, shrinkwrapFile, npmrcText),
      projectImpactGraphGenerator?.validateAsync()
    ]);
    const { shrinkwrapWarnings, validation } = preparation;
    const shrinkwrapIsUpToDate: boolean = preparation.shrinkwrapIsUpToDate && !this.options.recheckShrinkwrap;

    this.reportShrinkwrapWarnings(shrinkwrapWarnings);

    let hasErrors: boolean = false;
    // Force update if the shrinkwrap is out of date
    if (!shrinkwrapIsUpToDate && !allowShrinkwrapUpdates) {
      this.reportOutdatedShrinkwrap(preparation.recommendFullUpdate);
      hasErrors = true;
    }

    if (!projectImpactGraphIsUpToDate && !allowShrinkwrapUpdates) {
      hasErrors = true;
      terminal.writeErrorLine();
      terminal.writeErrorLine(
        Colorize.red(
          `The ${RushConstants.projectImpactGraphFilename} file is missing or out of date. You need to run "rush update".`
        )
      );
    }

    if (hasErrors) {
      throw new AlreadyReportedError();
    }

    return {
      shrinkwrapIsUpToDate,
      npmrcHash,
      projectImpactGraphIsUpToDate,
      variantIsUpToDate: !this.options.checkOnly && (await this.#isInstalledVariantCurrentAsync(variant)),
      validation,
      hasShrinkwrap: !!shrinkwrapFile
    };
  }

  async #isInstalledVariantCurrentAsync(variant: string | undefined): Promise<boolean> {
    if (this.options.skipVariantUpdate) {
      // The subspace's last-install flag checks its own variant.
      return true;
    }
    try {
      const { variant: installedVariant }: ICurrentVariantJson = await JsonFile.loadAsync(
        this.rushConfiguration.currentVariantJsonFilePath
      );
      return installedVariant === (variant ?? null);
    } catch {
      return false;
    }
  }

  async #publishInstallStateAsync(subspace: Subspace, hasShrinkwrap: boolean): Promise<void> {
    // Only a validated installation may invalidate the other subspaces before resetting the variant.
    await clearSubspaceInstallFlagsAfterVariantRemovalAsync(this.rushConfiguration);
    if (!hasShrinkwrap && this.rushConfiguration.isPnpm) {
      // Only remove it once validation has passed.
      this.#deleteInstalledPnpmLockfile(subspace);
    }
    if (this.options.skipVariantUpdate) {
      return;
    }

    // Bulk scripts use this file to select the installed lockfile.
    const { variant } = this.options;
    const currentVariantJson: ICurrentVariantJson = { variant: variant ?? null };
    const variantChanged: boolean = await JsonFile.saveAsync(
      currentVariantJson,
      this.rushConfiguration.currentVariantJsonFilePath,
      { onlyIfChanged: true }
    );
    this.rushConfiguration._currentVariantJsonLoadingPromise = undefined;

    if (variantChanged && !variant && this.rushConfiguration.variants.size > 0) {
      this._terminal.writeLine();
      this._terminal.writeLine(Colorize.bold('Using the default variant for installation.'));
    }
  }

  /**
   * Git hooks are only installed if the repo opts in by including files in /common/git-hooks
   */
  async #installGitHooksAsync(): Promise<void> {
    const hookSource: string = path.join(this.rushConfiguration.commonFolder, 'git-hooks');
    const git: Git = new Git(this.rushConfiguration);
    const hookDestination: string | undefined = git.getHooksFolder();

    if (FileSystem.exists(hookSource) && hookDestination) {
      const allHookFilenames: string[] = FileSystem.readFolderItemNames(hookSource);
      // Ignore the ".sample" file(s) in this folder.
      const hookFilenames: string[] = allHookFilenames.filter((x) => !/\.sample$/.test(x));
      if (hookFilenames.length > 0) {
        // eslint-disable-next-line no-console
        console.log('\n' + Colorize.bold('Found files in the "common/git-hooks" folder.'));

        if (!(await git.getIsHooksPathDefaultAsync())) {
          const hooksPath: string = await git.getConfigHooksPathAsync();
          const color: (str: string) => string = this.options.bypassPolicy ? Colorize.yellow : Colorize.red;
          // eslint-disable-next-line no-console
          console.error(
            color(
              [
                ' ',
                `Rush cannot install the "common/git-hooks" scripts because your Git configuration `,
                `specifies "core.hooksPath=${hooksPath}". You can remove the setting by running:`,
                ' ',
                '    git config --unset core.hooksPath',
                ' '
              ].join('\n')
            )
          );
          if (this.options.bypassPolicy) {
            // If "--bypass-policy" is specified, skip installation of hooks because Rush doesn't
            // own the hooks folder
            return;
          }
          // eslint-disable-next-line no-console
          console.error(
            color(
              [
                '(Or, to temporarily ignore this problem, invoke Rush with the ' +
                  `"${RushConstants.bypassPolicyFlagLongName}" option.)`,
                ' '
              ].join('\n')
            )
          );
          throw new AlreadyReportedError();
        }

        // Clear the currently installed git hooks and install fresh copies
        FileSystem.ensureEmptyFolder(hookDestination);

        // Find the relative path from Git hooks directory to the directory storing the actual scripts.
        const hookRelativePath: string = Path.convertToSlashes(path.relative(hookDestination, hookSource));

        // Only copy files that look like Git hook names
        const filteredHookFilenames: string[] = hookFilenames.filter((x) => /^[a-z\-]+/.test(x));
        for (const filename of filteredHookFilenames) {
          const hookFilePath: string = `${hookSource}/${filename}`;
          // Make sure the actual script in the hookSource directory has correct Linux compatible line endings
          const originalHookFileContent: string = FileSystem.readFile(hookFilePath);
          FileSystem.writeFile(hookFilePath, originalHookFileContent, {
            convertLineEndings: NewlineKind.Lf
          });
          // Make sure the actual script in the hookSource directory has required permission bits
          const originalPosixModeBits: PosixModeBits = FileSystem.getPosixModeBits(hookFilePath);
          FileSystem.changePosixModeBits(
            hookFilePath,
            // eslint-disable-next-line no-bitwise
            originalPosixModeBits | PosixModeBits.UserRead | PosixModeBits.UserExecute
          );

          const gitLfsHookHandling: string = gitLfsHooks.has(filename)
            ? `
# Inspired by https://github.com/git-lfs/git-lfs/issues/2865#issuecomment-365742940
if command -v git-lfs &> /dev/null; then
  git lfs ${filename} "$@"
fi
`
            : '';

          const hookFileContent: string = `#!/usr/bin/env bash
set -e
SCRIPT_DIR="$( cd "$( dirname "\${BASH_SOURCE[0]}" )" &> /dev/null && pwd )"
SCRIPT_IMPLEMENTATION_PATH="$SCRIPT_DIR/${hookRelativePath}/${filename}"

if [[ -f "$SCRIPT_IMPLEMENTATION_PATH" ]]; then
  "$SCRIPT_IMPLEMENTATION_PATH" $@
else
  echo "The ${filename} Git hook no longer exists in your version of the repo. Run 'rush install' or 'rush update' to refresh your installed Git hooks." >&2
fi
${gitLfsHookHandling}
`;
          // Create the hook file.  Important: For Bash scripts, the EOL must not be CRLF.
          FileSystem.writeFile(path.join(hookDestination, filename), hookFileContent, {
            convertLineEndings: NewlineKind.Lf
          });

          FileSystem.changePosixModeBits(
            path.join(hookDestination, filename),
            // eslint-disable-next-line no-bitwise
            PosixModeBits.UserRead | PosixModeBits.UserExecute
          );
        }

        // eslint-disable-next-line no-console
        console.log(
          'Successfully installed these Git hook scripts: ' + filteredHookFilenames.join(', ') + '\n'
        );
      }
    }
  }

  /**
   * Used when invoking the NPM tool.  Appends the common configuration options
   * to the command-line.
   */
  protected pushConfigurationArgs(
    args: string[],
    options: IInstallManagerOptions,
    subspace: Subspace,
    validateFilteredLockfile: boolean = false
  ): void {
    const {
      offline,
      collectLogFile,
      pnpmFilterArgumentValues,
      onlyShrinkwrap,
      networkConcurrency,
      allowShrinkwrapUpdates,
      resolutionOnly
    } = options;

    if (offline && this.rushConfiguration.packageManager !== 'pnpm') {
      throw new Error('The "--offline" parameter is only supported when using the PNPM package manager.');
    }
    if (resolutionOnly && this.rushConfiguration.packageManager !== 'pnpm') {
      throw new Error(
        'The "--resolution-only" parameter is only supported when using the PNPM package manager.'
      );
    }
    if (this.rushConfiguration.packageManager === 'npm') {
      if (semver.lt(this.rushConfiguration.packageManagerToolVersion, '5.0.0')) {
        // NOTE:
        //
        // When using an npm version older than v5.0.0, we do NOT install optional dependencies for
        // Rush, because npm does not generate the shrinkwrap file consistently across platforms.
        //
        // Consider the "fsevents" package. This is a Mac specific package
        // which is an optional second-order dependency. Optional dependencies work by attempting to install
        // the package, but removes the package if the install failed.
        // This means that someone running generate on a Mac WILL have fsevents included in their shrinkwrap.
        // When someone using Windows attempts to install from the shrinkwrap, the install will fail.
        //
        // If someone generates the shrinkwrap using Windows, then fsevents will NOT be listed in the shrinkwrap.
        // When someone using Mac attempts to install from the shrinkwrap, they will NOT have the
        // optional dependency installed.
        //
        // This issue has been fixed as of npm v5.0.0: https://github.com/npm/npm/releases/tag/v5.0.0
        //
        // For more context, see https://github.com/microsoft/rushstack/issues/761#issuecomment-428689600
        args.push('--no-optional');
      }
      args.push('--cache', this.rushConfiguration.npmCacheFolder);
      args.push('--tmp', this.rushConfiguration.npmTmpFolder);

      if (collectLogFile) {
        args.push('--verbose');
      }
    } else if (this.rushConfiguration.isPnpm) {
      const pnpmVersion: string = this.rushConfiguration.packageManagerToolVersion;
      const isPnpm12OrNewer: boolean = semver.gte(pnpmVersion, '12.0.0');
      // Only explicitly define the store path if `pnpmStore` is using the default, or has been set to
      // 'local'.  If `pnpmStore` = 'global', then allow PNPM to use the system's default
      // path.  In all cases, this will be overridden by RUSH_PNPM_STORE_PATH
      if (
        this.rushConfiguration.pnpmOptions.pnpmStore === 'local' ||
        EnvironmentConfiguration.pnpmStorePathOverride
      ) {
        args.push('--store', this.rushConfiguration.pnpmOptions.pnpmStorePath);
        if (semver.gte(this.rushConfiguration.packageManagerToolVersion, '6.10.0')) {
          args.push(
            `${isPnpm12OrNewer ? '--config.cache-dir' : pnpmCacheDirParameter}=${this.rushConfiguration.pnpmOptions.pnpmStorePath}`
          );
          args.push(`${pnpmStateDirParameter}=${this.rushConfiguration.pnpmOptions.pnpmStorePath}`);
        }
      }

      const { pnpmVerifyStoreIntegrity } = EnvironmentConfiguration;
      if (pnpmVerifyStoreIntegrity !== undefined) {
        args.push(
          `${isPnpm12OrNewer ? '--config.verify-store-integrity' : '--verify-store-integrity'}=${pnpmVerifyStoreIntegrity}`
        );
      }

      const { configuration: experiments } = this.rushConfiguration.experimentsConfiguration;
      const refreshPnpmfile: boolean = allowShrinkwrapUpdates && this.#pnpmfileChanged;

      if (
        (experiments.usePnpmFrozenLockfileForRushInstall || validateFilteredLockfile) &&
        !allowShrinkwrapUpdates
      ) {
        if (
          semver.gte(this.rushConfiguration.packageManagerToolVersion, '12.0.0') &&
          subspace.getPackageJsonInjectedDependenciesHash(options.variant) !== undefined
        ) {
          // PNPM 12's frozen check rejects injected "workspace:" dependencies outside the workspace root,
          // which is every Rush project. Rush has already checked the shrinkwrap against each package.json.
          this._terminal.writeLine(
            `PNPM ${this.rushConfiguration.packageManagerToolVersion} cannot verify injected workspace ` +
              'dependencies with "--frozen-lockfile"; using "--prefer-frozen-lockfile" instead.'
          );
          args.push('--no-frozen-lockfile', '--prefer-frozen-lockfile');
        } else {
          args.push('--frozen-lockfile');
        }

        if (
          pnpmFilterArgumentValues.length > 0 &&
          Number.parseInt(this.rushConfiguration.packageManagerToolVersion, 10) >= 8 // PNPM Major version 8+
        ) {
          // On pnpm@8, disable the "dedupe-peer-dependents" feature when doing a filtered CI install so that filters take effect.
          args.push('--config.dedupe-peer-dependents=false');
        }
      } else if (experiments.usePnpmPreferFrozenLockfileForRushUpdate && !refreshPnpmfile) {
        // In workspaces, we want to avoid unnecessary lockfile churn
        args.push('--prefer-frozen-lockfile');
      } else if (!allowShrinkwrapUpdates && isPnpmLockfileDeterministic(this.rushConfiguration)) {
        // "rush install" has already verified that the shrinkwrap file is up to date. With
        // "--no-prefer-frozen-lockfile", PNPM 12 resolves peer dependencies again, so the installed
        // packages could differ from the shrinkwrap file.
        // See https://github.com/microsoft/rushstack/issues/6117
        args.push('--prefer-frozen-lockfile');
      } else {
        // Ensure that Rush's tarball dependencies get synchronized properly with the pnpm-lock.yaml file.
        // See this GitHub issue: https://github.com/pnpm/pnpm/issues/1342
        args.push('--no-prefer-frozen-lockfile');
        if (refreshPnpmfile && semver.gte(pnpmVersion, '10.1.0')) {
          // After a frozen install, PNPM can skip resolution before it checks the global hook.
          args.push('--config.optimistic-repeat-install=false');
        }
      }

      if (onlyShrinkwrap) {
        args.push(`--lockfile-only`);
      }

      if (collectLogFile) {
        args.push('--reporter', 'ndjson');
      }

      if (networkConcurrency) {
        args.push('--network-concurrency', networkConcurrency.toString());
      }

      if (offline) {
        args.push('--offline');
      }

      if (isPnpm12OrNewer) {
        // Early PNPM 12 releases only accept this setting via the universal configuration option.
        args.push(
          `--config.strict-peer-dependencies=${this.rushConfiguration.pnpmOptions.strictPeerDependencies !== false}`
        );
      } else if (this.rushConfiguration.pnpmOptions.strictPeerDependencies === false) {
        args.push('--no-strict-peer-dependencies');
      } else {
        args.push('--strict-peer-dependencies');
      }

      if (resolutionOnly) {
        args.push('--resolution-only');
      }

      const supportsNpmrcSettings: boolean = semver.lt(pnpmVersion, '11.0.0');

      /*
        If user set auto-install-peers in pnpm-config.json only, use the value in pnpm-config.json
        If user set auto-install-peers in pnpm-config.json and .npmrc, use the value in pnpm-config.json
        For PNPM 10 and earlier, if user set auto-install-peers in .npmrc only, let pnpm handle it
        If user does not set auto-install-peers in both pnpm-config.json and .npmrc, rush will default it to "false"
      */
      const isAutoInstallPeersInNpmrc: boolean = isVariableSetInNpmrcFile(
        subspace.getSubspaceConfigFolderPath(),
        'auto-install-peers',
        this.rushConfiguration.isPnpm
      );

      if (isAutoInstallPeersInNpmrc && !supportsNpmrcSettings) {
        this._terminal.writeWarningLine(
          `PNPM ${pnpmVersion} ignores "auto-install-peers" in .npmrc. ` +
            'Set "autoInstallPeers" in pnpm-config.json instead.'
        );
      }

      let autoInstallPeers: boolean | undefined = this.rushConfiguration.pnpmOptions.autoInstallPeers;
      if (autoInstallPeers !== undefined) {
        if (isAutoInstallPeersInNpmrc && supportsNpmrcSettings) {
          this._terminal.writeWarningLine(
            `Warning: PNPM's auto-install-peers is specified in both .npmrc and pnpm-config.json. ` +
              `The value in pnpm-config.json will take precedence.`
          );
        }
      } else if (!isAutoInstallPeersInNpmrc || !supportsNpmrcSettings) {
        // If auto-install-peers isn't specified in a supported configuration,
        // then rush will default it to "false"
        autoInstallPeers = false;
      }
      if (autoInstallPeers !== undefined) {
        args.push(`--config.auto-install-peers=${autoInstallPeers}`);
      }

      /*
        If user set resolution-mode in pnpm-config.json only, use the value in pnpm-config.json
        If user set resolution-mode in pnpm-config.json and .npmrc, use the value in pnpm-config.json
        For PNPM 10 and earlier, if user set resolution-mode in .npmrc only, let pnpm handle it
        If user does not set resolution-mode in pnpm-config.json and .npmrc, rush will default it to "highest"
      */
      const isResolutionModeInNpmrc: boolean = isVariableSetInNpmrcFile(
        subspace.getSubspaceConfigFolderPath(),
        'resolution-mode',
        this.rushConfiguration.isPnpm
      );

      if (isResolutionModeInNpmrc && !supportsNpmrcSettings) {
        this._terminal.writeWarningLine(
          `PNPM ${pnpmVersion} ignores "resolution-mode" in .npmrc. ` +
            'Set "resolutionMode" in pnpm-config.json instead.'
        );
      }

      let resolutionMode: PnpmResolutionMode | undefined = this.rushConfiguration.pnpmOptions.resolutionMode;
      if (resolutionMode) {
        if (isResolutionModeInNpmrc && supportsNpmrcSettings) {
          this._terminal.writeWarningLine(
            `Warning: PNPM's resolution-mode is specified in both .npmrc and pnpm-config.json. ` +
              `The value in pnpm-config.json will take precedence.`
          );
        }
      } else if (!isResolutionModeInNpmrc || !supportsNpmrcSettings) {
        // If resolution-mode isn't specified in a supported configuration,
        // then rush will default it to "highest"
        resolutionMode = 'highest';
      }
      if (resolutionMode) {
        args.push(`--config.resolutionMode=${resolutionMode}`);
      }

      if (
        semver.satisfies(
          this.rushConfiguration.packageManagerToolVersion,
          '6.32.12 - 6.33.x || 7.0.1 - 7.8.x'
        )
      ) {
        this._terminal.writeWarningLine(
          `Warning: Your ${RushConstants.rushJsonFilename} specifies a pnpmVersion with a known issue ` +
            'that may cause unintended version selections.' +
            " It's recommended to upgrade to PNPM >=6.34.0 or >=7.9.0. " +
            'For details see: https://rushjs.io/link/pnpm-issue-5132'
        );
      }
      if (
        semver.gte(this.rushConfiguration.packageManagerToolVersion, '7.9.0') ||
        semver.satisfies(this.rushConfiguration.packageManagerToolVersion, '^6.34.0')
      ) {
        // Native PNPM does not interpret a custom config flag without a value as true.
        args.push(
          semver.gte(pnpmVersion, '12.0.0')
            ? `${pnpmIgnoreCompatibilityDbParameter}=true`
            : pnpmIgnoreCompatibilityDbParameter
        );
      }
    } else if (this.rushConfiguration.packageManager === 'yarn') {
      args.push('--link-folder', 'yarn-link');
      args.push('--cache-folder', this.rushConfiguration.yarnCacheFolder);

      // Without this option, Yarn will sometimes stop and ask for user input on STDIN
      // (e.g. "Which command would you like to run?").
      args.push('--non-interactive');

      if (networkConcurrency) {
        args.push('--network-concurrency', networkConcurrency.toString());
      }

      if (this.rushConfiguration.yarnOptions.ignoreEngines) {
        args.push('--ignore-engines');
      }

      if (collectLogFile) {
        args.push('--verbose');
      }
    }
  }

  async #checkIfReleaseIsPublishedAsync(): Promise<boolean> {
    const lastCheckFile: string = path.join(
      this.rushGlobalFolder.nodeSpecificPath,
      'rush-' + Rush.version,
      'last-check.flag'
    );

    if (FileSystem.exists(lastCheckFile)) {
      let cachedResult: boolean | 'error' | undefined = undefined;
      try {
        // NOTE: mtimeMs is not supported yet in Node.js 6.x
        const nowMs: number = new Date().getTime();
        const ageMs: number = nowMs - FileSystem.getStatistics(lastCheckFile).mtime.getTime();
        const HOUR: number = 60 * 60 * 1000;

        // Is the cache too old?
        if (ageMs < 24 * HOUR) {
          // No, read the cached result
          cachedResult = JsonFile.load(lastCheckFile);
        }
      } catch (e) {
        // Unable to parse file
      }
      if (cachedResult === 'error') {
        throw new Error('Unable to contact server');
      }
      if (cachedResult === true || cachedResult === false) {
        return cachedResult;
      }
    }

    // Before we start the network operation, record a failed state.  If the process exits for some reason,
    // this will record the error.  It will also update the timestamp to prevent other Rush instances
    // from attempting to update the file.
    await JsonFile.saveAsync('error', lastCheckFile, { ensureFolderExists: true });

    try {
      // For this check we use the official registry, not the private registry
      const publishedRelease: boolean = await this.#queryIfReleaseIsPublishedAsync(
        'https://registry.npmjs.org:443'
      );
      // Cache the result
      await JsonFile.saveAsync(publishedRelease, lastCheckFile, { ensureFolderExists: true });
      return publishedRelease;
    } catch (error) {
      await JsonFile.saveAsync('error', lastCheckFile, { ensureFolderExists: true });
      throw error;
    }
  }

  // Helper for checkIfReleaseIsPublished()
  async #queryIfReleaseIsPublishedAsync(registryUrl: string): Promise<boolean> {
    let queryUrl: string = registryUrl;
    if (queryUrl[-1] !== '/') {
      queryUrl += '/';
    }
    // Note that the "@" symbol does not normally get URL-encoded
    queryUrl += RushConstants.rushPackageName.replace('/', '%2F');

    const { WebClient } = await import('../../utilities/WebClient');

    const webClient: WebClientType = new WebClient();
    webClient.userAgent = `pnpm/? npm/? node/${process.version} ${os.platform()} ${os.arch()}`;
    webClient.accept = 'application/vnd.npm.install-v1+json; q=1.0, application/json; q=0.8, */*';

    const response: IWebClientResponse = await webClient.fetchAsync(queryUrl);
    if (!response.ok) {
      throw new Error('Failed to query');
    }

    const data: { versions: { [version: string]: { dist: { tarball: string } } } } =
      await response.getJsonAsync();
    let url: string;
    try {
      if (!data.versions[Rush.version]) {
        // Version was not published
        return false;
      }

      url = data.versions[Rush.version].dist.tarball;
      if (!url) {
        throw new Error(`URL not found`);
      }
    } catch (e) {
      throw new Error('Error parsing response');
    }

    // Make sure the tarball wasn't deleted from the CDN
    webClient.accept = '*/*';

    const response2: IWebClientResponse = await webClient.fetchAsync(url);

    if (!response2.ok) {
      if (response2.status === 404) {
        return false;
      } else {
        throw new Error('Failed to fetch');
      }
    }

    return true;
  }

  /**
   * After the package manager runs, saves its shrinkwrap file for "rush update", or warns if
   * "rush install" changed it. Returns whether to mark the installation as current.
   */
  protected async saveShrinkwrapAfterInstallAsync(
    subspace: Subspace,
    variant: string | undefined,
    shrinkwrapIsUpToDate: boolean
  ): Promise<boolean> {
    const { allowShrinkwrapUpdates, pnpmFilterArgumentValues } = this.options;
    // PNPM can replace the active global pnpmfile while bootstrapping config dependencies. Save the
    // graph it resolved with that new hook even if the old hook matched during preparation.
    if (this.#pnpmfileToRefresh) {
      const { filename, resolvesAll } = this.#pnpmfileToRefresh;
      const installed: string = filename
        ? getGlobalPnpmfileHash(filename, await getPnpmfileDigestAsync(filename))
        : 'none';
      if (installed !== this.#pnpmfileState.pnpmfileHash) {
        this.#pnpmfileState.pnpmfileHash = installed;
        if (resolvesAll) {
          // Only this variant was resolved with the new hook. Installing another variant can reuse
          // its frozen graph, but its next update must still resolve transitive dependencies.
          this.#pnpmfileState.pnpmfileLockfileHashes = {};
          this.#pnpmfileState.pnpmfilePendingVariants = ['', ...this.rushConfiguration.variants].filter(
            (v) => v !== (variant ?? '')
          );
        }
        shrinkwrapIsUpToDate = false;
      }
    }
    if (
      allowShrinkwrapUpdates &&
      pnpmFilterArgumentValues.length > 0 &&
      isPnpmLockfileDeterministic(this.rushConfiguration)
    ) {
      await this.#restoreUntrackedPnpmfileReadPackageHookAsync(subspace, variant);
    }
    if (allowShrinkwrapUpdates && !shrinkwrapIsUpToDate) {
      await this.#saveTempShrinkwrapAsync(subspace, variant);
    } else if (
      isPnpmLockfileDeterministic(this.rushConfiguration) &&
      (await this.#isTempShrinkwrapModifiedAsync(subspace, variant))
    ) {
      const { packageManagerToolVersion, shrinkwrapFilePhrase } = this.rushConfiguration;
      if (allowShrinkwrapUpdates) {
        // Even when Rush finds the shrinkwrap file up to date, PNPM 12 may resolve peer dependencies
        // again and record different peer variants. Save the result so that the committed shrinkwrap
        // file matches the installed packages.
        // See https://github.com/microsoft/rushstack/issues/6117
        this._terminal.writeLine(
          Colorize.yellow(
            `PNPM ${packageManagerToolVersion} updated the ${shrinkwrapFilePhrase} even though no ` +
              'package.json file changed. The changes will be saved and must be committed to source control.'
          )
        );
        await this.#saveTempShrinkwrapAsync(subspace, variant);
      } else {
        this._terminal.writeWarningLine(
          `PNPM ${packageManagerToolVersion} changed the ${shrinkwrapFilePhrase} during installation, ` +
            `so the installed packages might not match ${subspace.getCommittedShrinkwrapFilePath(variant)}. ` +
            'Run "rush update" to save the changes.'
        );
        return false;
      }
    }
    return true;
  }

  /**
   * Copies (or deletes) common/temp/pnpm-lock.yaml --> common/config/rush/pnpm-lock.yaml
   */
  async #saveTempShrinkwrapAsync(subspace: Subspace, variant: string | undefined): Promise<void> {
    const shrinkwrapFilePath: string = subspace.getCommittedShrinkwrapFilePath(variant);
    const tempShrinkwrapFilePath: string = subspace.getTempShrinkwrapFilename();
    const subspaceHasNoProjects: boolean = subspace.getProjects().length === 0;
    const shrinkwrapFile: BaseShrinkwrapFile | undefined = await ShrinkwrapFileFactory.getShrinkwrapFileAsync(
      {
        packageManager: this.rushConfiguration.packageManager,
        shrinkwrapFilePath: tempShrinkwrapFilePath,
        subspaceHasNoProjects
      }
    );
    if (
      !shrinkwrapFile &&
      !subspaceHasNoProjects &&
      requiresPnpmWorkspaceLockfileOutput(this.rushConfiguration)
    ) {
      throw new Error(
        `PNPM did not generate the shared workspace lockfile at "${tempShrinkwrapFilePath}". ` +
          `Rush will not overwrite "${shrinkwrapFilePath}".`
      );
    }
    shrinkwrapFile?.validateShrinkwrapAfterUpdate(
      this.rushConfiguration,
      subspace,
      this._terminal,
      variant,
      this.pnpmInstallSettings,
      this.pnpmPatchSettings
    );
    Utilities.syncFile(tempShrinkwrapFilePath, shrinkwrapFilePath);
    const hashes: Record<string, string> | undefined = this.#pnpmfileState.pnpmfileLockfileHashes;
    if (hashes && this.#canRecordPnpmfileLockfile && shrinkwrapFile instanceof PnpmShrinkwrapFile) {
      hashes[variant ?? ''] = shrinkwrapFile.hash;
    }
  }

  /**
   * PNPM 12 doesn't write the `untrackedPnpmfileReadPackageHook` field for a filtered installation, but the
   * next full installation adds it again. Keep the committed value, so that "rush install" doesn't report
   * that PNPM changed the lockfile. PNPM 11 keeps the field itself, and older versions don't write it.
   */
  async #restoreUntrackedPnpmfileReadPackageHookAsync(
    subspace: Subspace,
    variant: string | undefined
  ): Promise<void> {
    const tempShrinkwrapFilePath: string = subspace.getTempShrinkwrapFilename();
    let tempShrinkwrapContent: string;
    let committedShrinkwrapContent: string;
    try {
      [tempShrinkwrapContent, committedShrinkwrapContent] = await Promise.all([
        FileSystem.readFileAsync(tempShrinkwrapFilePath),
        FileSystem.readFileAsync(subspace.getCommittedShrinkwrapFilePath(variant))
      ]);
    } catch (error) {
      if (FileSystem.isNotExistError(error as Error)) {
        return;
      }

      throw error;
    }

    const restoredContent: string | undefined = restoreUntrackedPnpmfileReadPackageHook(
      tempShrinkwrapContent,
      committedShrinkwrapContent
    );
    if (restoredContent !== undefined) {
      await FileSystem.writeFileAsync(tempShrinkwrapFilePath, restoredContent);
    }
  }

  async #isTempShrinkwrapModifiedAsync(subspace: Subspace, variant: string | undefined): Promise<boolean> {
    let tempShrinkwrapContent: string;
    let committedShrinkwrapContent: string;
    try {
      [tempShrinkwrapContent, committedShrinkwrapContent] = await Promise.all([
        FileSystem.readFileAsync(subspace.getTempShrinkwrapFilename(), {
          convertLineEndings: NewlineKind.Lf
        }),
        FileSystem.readFileAsync(subspace.getCommittedShrinkwrapFilePath(variant), {
          convertLineEndings: NewlineKind.Lf
        })
      ]);
    } catch (error) {
      if (FileSystem.isNotExistError(error as Error)) {
        return false;
      }

      throw error;
    }

    if (tempShrinkwrapContent === committedShrinkwrapContent) {
      return false;
    }

    const { allowShrinkwrapUpdates, pnpmFilterArgumentValues, selectedProjects } = this.options;
    if (allowShrinkwrapUpdates || !pnpmFilterArgumentValues.length) {
      return true;
    }

    // A filter can prune unrelated projects, but configuration dependencies apply to every project.
    const options: ILoadFromStringOptions = { subspaceHasNoProjects: subspace.getProjects().length === 0 };
    const [installed, committed] = await Promise.all([
      PnpmShrinkwrapFile.loadFromStringAsync(tempShrinkwrapContent, options),
      PnpmShrinkwrapFile.loadFromStringAsync(committedShrinkwrapContent, options)
    ]);
    if (
      !installed.isWorkspaceCompatible ||
      !committed.isWorkspaceCompatible ||
      installed.hasEnvironmentLockfileChanges(committed)
    ) {
      return true;
    }
    // Compare the selected dependency graphs, including workspace links PNPM may have replaced with copies.
    for (const project of selectedProjects) {
      if (installed.getProjectShrinkwrap(project).hasChanges(committed.getProjectShrinkwrap(project))) {
        return true;
      }
    }
    return false;
  }

  #syncTempShrinkwrap(subspace: Subspace, hasShrinkwrap: boolean): void {
    if (hasShrinkwrap) {
      const committedShrinkwrapFileName: string = subspace.getCommittedShrinkwrapFilePath(
        this.options.variant
      );
      Utilities.syncFile(committedShrinkwrapFileName, subspace.getTempShrinkwrapFilename());
      Utilities.syncFile(committedShrinkwrapFileName, subspace.getTempShrinkwrapPreinstallFilePath());
    } else {
      FileSystem.deleteFile(subspace.getTempShrinkwrapFilename());
    }
  }

  async #restageTempShrinkwrapAsync(subspace: Subspace): Promise<void> {
    const requested: Buffer = await FileSystem.readFileToBufferAsync(
      subspace.getCommittedShrinkwrapFilePath(this.options.variant)
    );
    for (const file of [
      subspace.getTempShrinkwrapFilename(),
      subspace.getTempShrinkwrapPreinstallFilePath()
    ]) {
      let stats: FileSystemStats | undefined;
      try {
        stats = await FileSystem.getLinkStatisticsAsync(file);
      } catch (error) {
        if (!FileSystem.isNotExistError(error)) {
          throw error;
        }
      }
      if (stats) {
        // A cache restore can link the file to its cache. Replace the link instead of writing through it.
        if (
          !stats.isSymbolicLink() &&
          stats.nlink === 1 &&
          (await FileSystem.readFileToBufferAsync(file)).equals(requested)
        ) {
          continue;
        }
        await FileSystem.deleteFileAsync(file);
      }
      await FileSystem.writeFileAsync(file, requested);
    }
  }

  async #clearFlagsAsync(installFlag: LastInstallFlag): Promise<void> {
    await installFlag.clearAsync();
    await this.#commonTempLinkFlag.clearAsync();
  }

  #getPnpmfileSettingsPath(subspace: Subspace): string {
    return path.join(subspace.getSubspaceTempFolderPath(), 'pnpmfileSettings.json');
  }

  async #restorePnpmfileSettingsAsync(subspace: Subspace): Promise<void> {
    const previousPnpmfileSettings: Buffer | undefined = this.#previousPnpmfileSettings;
    // Without a previous installation, there are no shim settings to restore.
    if (previousPnpmfileSettings) {
      this.#previousPnpmfileSettings = undefined;
      const pnpmfileSettingsPath: string = this.#getPnpmfileSettingsPath(subspace);
      // A "beforeInstall" cache restore can link the file to its cache.
      // Replace the link instead of writing through it.
      await FileSystem.deleteFileAsync(pnpmfileSettingsPath);
      await FileSystem.writeFileAsync(pnpmfileSettingsPath, previousPnpmfileSettings);
    }
  }

  async #rollBackAsync(completed: boolean, rollBackAsync: () => Promise<void>): Promise<void> {
    try {
      await rollBackAsync();
    } catch (error) {
      // Report the incomplete rollback without hiding the error that stopped the command.
      this._terminal.writeErrorLine(
        `Rush could not restore the previous installation files: ${(error as Error).message}`
      );
      this._terminal.writeErrorLine(
        'Run "rush install --purge" before running "rush link" or building again.'
      );
      if (completed) {
        throw new AlreadyReportedError();
      }
    }
  }

  #deleteInstalledPnpmLockfile(subspace: Subspace): void {
    // PNPM may recover a missing wanted lockfile from the installed one, defeating `update --full`.
    // See https://github.com/pnpm/pnpm/issues/1890.
    const pnpmPackageManager: PnpmPackageManager = this.rushConfiguration
      .packageManagerWrapper as PnpmPackageManager;
    FileSystem.deleteFile(
      path.join(subspace.getSubspaceTempFolderPath(), pnpmPackageManager.internalShrinkwrapRelativePath)
    );
  }

  #getProvisionalFiles(subspace: Subspace, installFlag: LastInstallFlag): string[] {
    // Invalidate success first. A crash or failed rollback must not let a later install skip
    // or "rush link" compute fingerprints from the diagnostic variant's lockfile.
    return [
      installFlag.path,
      this.#commonTempLinkFlag.path,
      subspace.getTempShrinkwrapFilename(),
      subspace.getTempShrinkwrapPreinstallFilePath()
    ];
  }

  async #withProvisionalShrinkwrapsAsync(
    subspace: Subspace,
    hasShrinkwrap: boolean,
    installFlag: LastInstallFlag,
    hotlinkManager: HotlinkManager,
    { validateBeforeSyncAsync, validateSettingsAsync, validateLockfileAsync }: IInstallValidation
  ): Promise<void> {
    const backups: Map<string, string | undefined> = new Map();
    let completed: boolean = false;
    let invalidateFlags: boolean = false;
    const validateWithConfigDepsAsync = async (runAsync: () => Promise<void>): Promise<void> => {
      // Even with --modules-dir, PNPM can add, replace or remove config dependencies here
      // without changing node_modules' timestamp. Check both sides, including failed commands.
      const configFolder: string = path.join(
        subspace.getSubspaceTempFolderPath(),
        'node_modules/.pnpm-config'
      );
      invalidateFlags ||= existsSync(configFolder);
      try {
        await runAsync();
      } finally {
        invalidateFlags ||= existsSync(configFolder);
      }
    };
    try {
      const wanted: string = subspace.getTempShrinkwrapFilename();
      const preinstall: string = subspace.getTempShrinkwrapPreinstallFilePath();
      for (const file of this.#getProvisionalFiles(subspace, installFlag)) {
        // Preserve the exact content and timestamp, even after a filtered install.
        const backup: string = `${file}.rush-backup`;
        try {
          await rename(file, backup);
        } catch (error) {
          if (!FileSystem.isNotExistError(error)) {
            throw error;
          }
          backups.set(file, undefined);
          continue;
        }
        backups.set(file, backup);
        if (
          (validateBeforeSyncAsync && hasShrinkwrap && file === wanted) ||
          (!hasShrinkwrap && file === preinstall)
        ) {
          // The settings query needs the wanted file; a full update hook can read the previous preinstall
          // file. Give each a private copy so an in-place write cannot reach a linked plugin cache.
          const { atime, mtime } = await stat(backup);
          await copyFile(backup, file);
          await utimes(file, atime, mtime);
        }
      }
      if (validateBeforeSyncAsync) {
        await validateWithConfigDepsAsync(validateBeforeSyncAsync);
      }
      this.#syncTempShrinkwrap(subspace, hasShrinkwrap);
      let restoredFlag: Partial<ILastInstallFlagJson> | undefined;
      if (this.options.beforeInstallAsync) {
        // The purge can fail partway through, and a hook can modify nested files in place.
        invalidateFlags = true;
        try {
          // A cache restore must not write through bridged hard links into developer sources.
          await hotlinkManager.purgeLinksAsync(this._terminal, subspace.subspaceName);
          await this.options.beforeInstallAsync(subspace);
          if (!hasShrinkwrap) {
            // A full update must resolve from scratch, even if the hook restored a cached lockfile.
            await FileSystem.deleteFileAsync(wanted);
          } else {
            // A hook may restore cached lockfiles, but validation and PNPM must use the requested one.
            await this.#restageTempShrinkwrapAsync(subspace);
          }
          // The restored installation may lack PNPM's workspace state identifying a global store.
          restoredFlag = await installFlag.tryLoadStateAsync();
        } finally {
          await this.#clearFlagsAsync(installFlag);
        }
      }
      if (validateSettingsAsync) {
        await validateSettingsAsync(restoredFlag);
        if (!hasShrinkwrap) {
          // Rechecking the hook's settings can itself write a config dependency lockfile.
          await FileSystem.deleteFileAsync(wanted);
        }
      }
      if (validateLockfileAsync) {
        await validateWithConfigDepsAsync(validateLockfileAsync);
      }
      completed = true;
    } finally {
      if (completed && !this.options.resolutionOnly) {
        // The requested variant's settings now describe the installation.
        this.#previousPnpmfileSettings = undefined;
      } else {
        await this.#rollBackAsync(completed, async () => {
          await this.#restorePnpmfileSettingsAsync(subspace);
          // Restore in reverse order so neither flag is published until both files are back.
          for (const [file, backup] of Array.from(backups).reverse()) {
            if (!backup) {
              await FileSystem.deleteFileAsync(file);
              continue;
            }
            if (invalidateFlags && (file === installFlag.path || file === this.#commonTempLinkFlag.path)) {
              await FileSystem.deleteFileAsync(backup);
              continue;
            }
            await rename(backup, file);
          }
        });
      }
    }
  }

  protected async validateNpmSetupAsync(): Promise<void> {
    if (this.#npmSetupValidated) {
      return;
    }

    if (!this.options.bypassPolicy) {
      const setupPackageRegistry: SetupPackageRegistry = new SetupPackageRegistry({
        rushConfiguration: this.rushConfiguration,
        isDebug: this.options.debug,
        syncNpmrcAlreadyCalled: this.#syncNpmrcAlreadyCalled
      });
      const valid: boolean = await setupPackageRegistry.checkOnlyAsync();
      if (!valid) {
        // eslint-disable-next-line no-console
        console.error();
        // eslint-disable-next-line no-console
        console.error(Colorize.red('ERROR: NPM credentials are missing or expired'));
        // eslint-disable-next-line no-console
        console.error();
        // eslint-disable-next-line no-console
        console.error(
          Colorize.bold(
            '==> Please run "rush setup" to update your NPM token. ' +
              `(Or append "${RushConstants.bypassPolicyFlagLongName}" to proceed anyway.)`
          )
        );
        throw new AlreadyReportedError();
      }
    }

    this.#npmSetupValidated = true;
  }
}
