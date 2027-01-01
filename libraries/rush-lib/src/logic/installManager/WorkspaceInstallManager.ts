// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import * as path from 'node:path';

import * as semver from 'semver';

import {
  FileSystem,
  FileConstants,
  AlreadyReportedError,
  Async,
  type IDependenciesMetaTable,
  InternalError,
  Objects,
  Path
} from '@rushstack/node-core-library';
import {
  Colorize,
  ConsoleTerminalProvider,
  StringBufferTerminalProvider,
  Terminal
} from '@rushstack/terminal';

import { BaseInstallManager, type IInstallValidation } from '../base/BaseInstallManager';
import type { IInstallManagerOptions } from '../base/BaseInstallManagerTypes';
import type { BaseShrinkwrapFile } from '../base/BaseShrinkwrapFile';
import { DependencySpecifier, DependencySpecifierType } from '../DependencySpecifier';
import {
  type PackageJsonDependency,
  type PackageJsonEditor,
  DependencyType,
  type PackageJsonDependencyMeta
} from '../../api/PackageJsonEditor';
import type { RushConfigurationProject } from '../../api/RushConfigurationProject';
import { RushConstants } from '../RushConstants';
import { Utilities } from '../../utilities/Utilities';
import { InstallHelpers, type IResolvedPnpmSettings } from './InstallHelpers';
import type { CommonVersionsConfiguration } from '../../api/CommonVersionsConfiguration';
import type { RepoStateFile } from '../RepoStateFile';
import { EnvironmentConfiguration, EnvironmentVariableNames } from '../../api/EnvironmentConfiguration';
import type { PnpmStoreLocation } from '../pnpm/PnpmOptionsConfiguration';
import { ShrinkwrapFileFactory } from '../ShrinkwrapFileFactory';
import { BaseProjectShrinkwrapFile } from '../base/BaseProjectShrinkwrapFile';
import { type CustomTipId, type ICustomTipInfo, PNPM_CUSTOM_TIPS } from '../../api/CustomTipsConfiguration';
import { getPnpmLinkTarget, PnpmShrinkwrapFile } from '../pnpm/PnpmShrinkwrapFile';
import { createPnpmProjectTransformerAsync, type TransformPnpmProject } from '../pnpm/PnpmProjectTransformer';
import {
  getExternalPnpmPatchSettingsAsync,
  getPnpmConfigEnvironment,
  getPnpmInstallSettingsAsync,
  getPnpmLinkSettingsAsync,
  getRealFolder,
  type IPnpmInstallSettings,
  isUserPnpmfile
} from '../pnpm/PnpmLinkExclusion';
import { getPnpmWorkspaceInstallEnvironmentAsync } from '../pnpm/PnpmBuildPolicy';
import {
  type ConfigDependencyState,
  getConfigDependencyPatches,
  getConfigDependencyStateAsync,
  isConfigDependencyMissingAsync,
  isInConfigDependency,
  isMissingConfigImport,
  readWorkspaceSettingsAsync
} from './PnpmConfigurationChecks';
import {
  getPnpmHookEnvironment,
  validateEffectiveLockfileSettingsAsync
} from './PnpmEffectiveLockfileSettings';
import { createObjectChecksumAsync, createObjectChecksumLegacy } from '../pnpm/PnpmObjectChecksum';
import { hasReorderedOverrides, PnpmOverrides, type ResolvePnpmOverride } from '../pnpm/PnpmOverrides';
import { getProjectDependencySpecifier } from '../pnpm/ProjectDependencySpecifier';
import type { Subspace } from '../../api/Subspace';
import { BaseLinkManager, SymlinkKind } from '../base/BaseLinkManager';
import { FlagFile } from '../../api/FlagFile';
import { type ILastInstallFlagJson, LastInstallFlag } from '../../api/LastInstallFlag';
import { Stopwatch } from '../../utilities/Stopwatch';
import {
  checkExternalVirtualStoreLayoutAsync,
  getStoreFolderIdentity,
  MINIMUM_PNPM_VERSION_FOR_GLOBAL_VIRTUAL_STORE,
  readIsolatedPnpmLayoutAsync,
  type IInstalledLayout
} from '../pnpm/checkExternalVirtualStoreLayout';
import { PnpmDirectLinks } from '../pnpm/PnpmDirectLinks';
import {
  type IPendingLinkCheck,
  PnpmPendingLinkCheck,
  removeUndeclaredProjectLinksAfterInstallAsync
} from '../pnpm/PnpmPendingLinkCheck';
import {
  getPatchEditsItemsToKeep,
  getPnpmPatchRefreshFlag,
  PNPM_PATCH_EDITS_FOLDER_NAME,
  publishRegeneratedInputsAsync,
  recoverPendingBuildsBeforeInstallAsync,
  restorePendingBuildsBeforeInstallAsync,
  RUSH_PNPM_ROLLBACK_FILENAME
} from '../pnpm/RushPnpmSyncState';
import {
  getEffectivePatchedDependencies,
  getEffectivePnpmCatalogs,
  getEffectivePnpmOptions,
  mayIncludePatchedDependencies,
  type PnpmCatalogs
} from '../pnpm/EffectivePnpmOptions';
import { tryResolvePnpmCatalogReference } from '../pnpm/PnpmCatalogReference';
import { getRushUpdateCommand } from '../pnpm/RushUpdateCommand';
import { validateFilteredPnpmUpdate } from './PnpmFilteredUpdateValidation';
import {
  checkPnpmfileInputsAsync,
  ESM_PNPMFILE_FILENAME,
  getPnpmfileInputDigestsAsync,
  getWarningLines,
  type IPnpmfileInputDigests
} from './PnpmfileInputDigests';

interface ITransformedProjectsCheck {
  warnings: string[];
  recommendFullUpdate: boolean;
  editors: Map<RushConfigurationProject, PackageJsonEditor>;
  /** The dependency names of each project's transformed manifest, by project folder */
  dependencyNames: Map<string, Set<string>>;
}

export interface IPnpmModules {
  hoistedDependencies: { [dep in string]: { [depPath in string]: string } };
}

export interface IGlobalVirtualStoreValidationOptions {
  pnpmVersion: string;
  rushJsonFolder: string;
  pnpmStore: PnpmStoreLocation;
  pnpmStorePath: string;
  pnpmStorePathOverride: string | undefined;
  usePnpmSyncForInjectedDependencies: boolean | undefined;
}

export function validateGlobalVirtualStoreOptionsAndGetWarning(
  options: IGlobalVirtualStoreValidationOptions
): string | undefined {
  const {
    pnpmVersion,
    rushJsonFolder,
    pnpmStore,
    pnpmStorePath,
    pnpmStorePathOverride,
    usePnpmSyncForInjectedDependencies
  } = options;

  if (semver.lt(pnpmVersion, MINIMUM_PNPM_VERSION_FOR_GLOBAL_VIRTUAL_STORE)) {
    throw new Error(
      `Your version of PNPM (${pnpmVersion}) doesn't support the ` +
        `${EnvironmentVariableNames.RUSH_PNPM_ENABLE_GLOBAL_VIRTUAL_STORE} environment variable. ` +
        `Unset this environment variable or upgrade to PNPM ${MINIMUM_PNPM_VERSION_FOR_GLOBAL_VIRTUAL_STORE} or newer.`
    );
  }

  if (pnpmStore === 'local' && !pnpmStorePathOverride) {
    throw new Error(
      `The ${EnvironmentVariableNames.RUSH_PNPM_ENABLE_GLOBAL_VIRTUAL_STORE} environment ` +
        `variable requires a shared PNPM store. The current "pnpmStore" setting resolves to ` +
        `a worktree-local store under ${pnpmStorePath}. Set "pnpmStore" to "global" ` +
        `or use ${EnvironmentVariableNames.RUSH_PNPM_STORE_PATH}.`
    );
  }

  if (pnpmStorePathOverride) {
    if (Path.isUnderOrEqual(path.resolve(pnpmStorePathOverride), rushJsonFolder)) {
      return (
        `The ${EnvironmentVariableNames.RUSH_PNPM_STORE_PATH} environment variable points inside ` +
        `the Rush repo: ${pnpmStorePathOverride}. PNPM global virtual store will still ` +
        `be enabled, but the store will remain worktree-local and will not reduce setup or ` +
        `cleanup costs across multiple worktrees.`
      );
    }
  }

  if (usePnpmSyncForInjectedDependencies) {
    throw new Error(
      `The ${EnvironmentVariableNames.RUSH_PNPM_ENABLE_GLOBAL_VIRTUAL_STORE} environment ` +
        `variable is not compatible with the ` +
        `"usePnpmSyncForInjectedDependencies" experiment. PNPM global virtual store moves the ` +
        `virtual store out of "node_modules/.pnpm", but pnpm-sync currently requires that folder.`
    );
  }

  return undefined;
}

/**
 * This class implements common logic between "rush install" and "rush update".
 */
export class WorkspaceInstallManager extends BaseInstallManager {
  #directLinks: PnpmDirectLinks | undefined;
  #validatedInstallAsync: (() => Promise<void>) | undefined;
  #validatedEnvironment: NodeJS.ProcessEnv | undefined;
  #configDependencyHooks: boolean = false;
  #linkCheck: PnpmPendingLinkCheck | undefined;
  #loadsUserPnpmfilesAsync: (() => Promise<boolean>) | undefined;
  #configDependencyShrinkwrap: PnpmShrinkwrapFile | undefined;
  #configDependencyFlag: Partial<ILastInstallFlagJson> | undefined;
  #checkProjectsAfterInstallAsync:
    | ((environment: NodeJS.ProcessEnv) => Promise<ITransformedProjectsCheck>)
    | undefined;
  #needsConfigDependencyInstall: boolean = false;
  #mayAddConfigDependencyDocument: boolean = false;
  #pendingPatchRefresh: FlagFile | undefined;
  // The subspaces in which an interrupted command may have changed the installation without changing any file
  // that a skip checks.
  readonly #recoveredSubspaces: Set<Subspace> = new Set();
  #needsPatchValidation: boolean = false;
  #checkInstalledPatches: (() => void) | undefined;
  // The hooks that PNPM ran changed the projects after Rush found the shrinkwrap file up to date.
  #projectsChangedDuringInstall: boolean = false;
  #checkValidatedPnpmfilesAsync: (() => Promise<IPnpmInstallSettings>) | undefined;

  public override async doInstallAsync(): Promise<void> {
    // TODO: Remove when "rush link" and "rush unlink" are deprecated
    if (this.options.noLink) {
      // eslint-disable-next-line no-console
      console.log(
        Colorize.red(
          'The "--no-link" option was provided but is not supported when using workspaces. Run the command again ' +
            'without specifying this argument.'
        )
      );
      throw new AlreadyReportedError();
    }

    if (
      this.options.rushPnpmContext === 'unlocked' &&
      (await FileSystem.existsAsync(
        `${this.options.subspace.getSubspaceTempFolderPath()}/${RUSH_PNPM_ROLLBACK_FILENAME}`
      ))
    ) {
      throw new Error(
        'A rush-pnpm command is running or was interrupted. Wait for it to finish, then run "rush install".'
      );
    }

    await super.doInstallAsync();
    // Only an update that saved this variant's lockfile completes its pending patch refresh.
    if (this.options.allowShrinkwrapUpdates && !this.options.checkOnly && !this.options.resolutionOnly) {
      await this.#pendingPatchRefresh?.clearAsync();
    }
  }

  // Only a locked install that will run PNPM may take over an interrupted rush-pnpm command's state.
  get #recoversInterruptedCommand(): boolean {
    const { checkOnly, resolutionOnly, onlyShrinkwrap, rushPnpmContext } = this.options;
    return !checkOnly && !resolutionOnly && !onlyShrinkwrap && !rushPnpmContext;
  }

  protected override async restoreInterruptedCommandStateAsync(subspace: Subspace): Promise<void> {
    if (!this.#recoversInterruptedCommand) return;
    // Reading the installed layout parses PNPM's metadata, which an interrupted command may have left
    // incomplete. Copying and checking the configured patches reads files that PNPM may have deleted, and
    // that an interrupted publication may have left without their mappings.
    const { pnpmOptions } = getEffectivePnpmOptions(subspace, this.rushConfiguration);
    const pnpmMajor: number = semver.major(this.rushConfiguration.packageManagerToolVersion);
    if (
      await restorePendingBuildsBeforeInstallAsync(
        subspace,
        pnpmOptions,
        getEffectivePatchedDependencies(pnpmOptions, pnpmMajor),
        this.rushConfiguration.variants,
        this._terminal,
        mayIncludePatchedDependencies(pnpmOptions, pnpmMajor)
      )
    ) {
      this.#recoveredSubspaces.add(subspace);
    }
  }

  /**
   * Regenerates the common/temp/package.json and related workspace files.
   * If shrinkwrapFile is provided, this function also validates whether it contains
   * everything we need to install and returns true if so; in all other cases,
   * the return value is false.
   */
  protected override async prepareCommonTempAsync(
    subspace: Subspace,
    shrinkwrapFile: (PnpmShrinkwrapFile & BaseShrinkwrapFile) | undefined,
    npmrcText?: string
  ): Promise<{
    shrinkwrapIsUpToDate: boolean;
    shrinkwrapWarnings: string[];
    recommendFullUpdate?: boolean;
    validation?: IInstallValidation;
  }> {
    // Block use of the RUSH_TEMP_FOLDER environment variable
    if (EnvironmentConfiguration.rushTempFolderOverride !== undefined) {
      throw new Error(
        'The RUSH_TEMP_FOLDER environment variable is not compatible with workspace installs. If attempting ' +
          'to move the PNPM store path, see the `RUSH_PNPM_STORE_PATH` environment variable.'
      );
    }

    const { fullUpgrade, allowShrinkwrapUpdates, variant } = this.options;
    const { rushPnpmContext } = this.options;

    const pnpmVersion: string = this.rushConfiguration.packageManagerToolVersion;
    const pnpmMajor: number = semver.major(pnpmVersion);

    // eslint-disable-next-line no-console
    console.log('\n' + Colorize.bold('Updating workspace files in ' + subspace.getSubspaceTempFolderPath()));

    const shrinkwrapWarnings: string[] = [];
    let recommendFullUpdate: boolean | undefined;

    // We will start with the assumption that it's valid, and then set it to false if
    // any of the checks fail
    let shrinkwrapIsUpToDate: boolean = true;

    if (!shrinkwrapFile) {
      shrinkwrapIsUpToDate = false;
    } else {
      if (!shrinkwrapFile.isWorkspaceCompatible && !fullUpgrade) {
        // eslint-disable-next-line no-console
        console.log();
        // eslint-disable-next-line no-console
        console.log(
          Colorize.red(
            'The shrinkwrap file has not been updated to support workspaces. Run "rush update --full" to update ' +
              'the shrinkwrap file.'
          )
        );
        throw new AlreadyReportedError();
      }

      // If there are orphaned projects, we need to update
      const orphanedProjects: ReadonlyArray<string> = shrinkwrapFile.findOrphanedProjects(
        this.rushConfiguration,
        subspace
      );

      if (orphanedProjects.length > 0) {
        for (const orphanedProject of orphanedProjects) {
          shrinkwrapWarnings.push(
            `Your ${this.rushConfiguration.shrinkwrapFilePhrase} references "${orphanedProject}" ` +
              `which was not found in ${RushConstants.rushJsonFilename}`
          );
        }

        shrinkwrapIsUpToDate = false;
      }
    }

    // Check inputs that can change without changing the dependency specifiers in package.json.
    const { pnpmOptions } = getEffectivePnpmOptions(subspace, this.rushConfiguration);
    const installSettingsWarnings: StringBufferTerminalProvider = new StringBufferTerminalProvider();
    let installSettings: IPnpmInstallSettings;
    try {
      installSettings = await getPnpmInstallSettingsAsync(
        this.rushConfiguration,
        subspace,
        npmrcText ?? '',
        new Terminal(installSettingsWarnings)
      );
    } finally {
      for (const warning of getWarningLines(installSettingsWarnings)) {
        this._terminal.writeWarningLine(warning);
      }
    }
    const initialWarnings: Set<string> = new Set(getWarningLines(installSettingsWarnings));
    const { linkExclusion, unverifiedHooks } = await getPnpmLinkSettingsAsync(
      this.rushConfiguration,
      subspace,
      npmrcText ?? '',
      this._terminal,
      installSettings
    );
    const { overrides: patchOverrides, unknown: unknownPatches } = await getExternalPnpmPatchSettingsAsync(
      this.rushConfiguration,
      subspace,
      npmrcText ?? ''
    );
    this.pnpmPatchSettings = { overrides: patchOverrides, unknown: unknownPatches || unverifiedHooks };
    const folder: string = subspace.getSubspaceTempFolderPath();
    // Read the flag that records the installed configuration graph before BaseInstallManager moves it.
    this.#configDependencyFlag = await new LastInstallFlag(folder).tryLoadStateAsync();
    const patches: Record<string, string> | undefined =
      patchOverrides ?? getEffectivePatchedDependencies(pnpmOptions, pnpmMajor);
    const configPatches: Map<string, string> = getConfigDependencyPatches(
      folder,
      pnpmMajor >= 10 && !this.pnpmPatchSettings.unknown ? installSettings.configDependencies : undefined,
      patches
    );
    const configPatchState: ConfigDependencyState =
      configPatches.size && installSettings.configDependencies
        ? await getConfigDependencyStateAsync(subspace, installSettings.configDependencies, shrinkwrapFile, {
            ...this.options,
            pnpmVersion,
            installFlag: this.#configDependencyFlag
          })
        : 'current';
    const deferredFiles: Set<string> = new Set(
      [...configPatches.keys()].filter((file) => configPatchState === 'outdated' || !FileSystem.exists(file))
    );
    // Updates validate the generated lockfile before saving. A frozen install must instead verify
    // the selected lockfile against the files PNPM actually restored.
    this.#checkInstalledPatches = configPatches.size
      ? () => {
          const [missing, provider] = [...configPatches].find(([file]) => !FileSystem.exists(file)) ?? [];
          if (missing) {
            throw new Error(
              `The PNPM configuration dependency "${provider}" did not provide "${missing}". Check the patch path and package version.`
            );
          }
          if (
            !allowShrinkwrapUpdates &&
            shrinkwrapFile?.hasOutdatedPatches(folder, pnpmMajor, pnpmOptions, this.pnpmPatchSettings)
          ) {
            throw new Error(
              'PNPM installed configuration dependencies with outdated patches. ' +
                `Run "${getRushUpdateCommand(this.rushConfiguration, subspace, variant)}".`
            );
          }
        }
      : undefined;
    // An override can also disappear between runs. A hook alone, without any patch inputs or
    // locked patches, should not prevent an otherwise valid skip.
    this.#needsPatchValidation =
      unknownPatches ||
      deferredFiles.size > 0 ||
      (unverifiedHooks && !!(patches || shrinkwrapFile?.hasPatchedDependencies()));
    if (this.#needsPatchValidation && this.options.checkOnly) {
      throw new Error(
        'Rush cannot check the patches supplied by the PNPM configuration. Run "rush install" instead.'
      );
    }
    const patchRefresh: FlagFile = getPnpmPatchRefreshFlag(folder, variant);
    this.#pendingPatchRefresh = (await FileSystem.existsAsync(patchRefresh.path)) ? patchRefresh : undefined;
    // A local retry marker can be missing in a new checkout or left behind after a branch switch.
    // For v9 lockfiles the selected lockfile itself is authoritative, unless PNPM takes the patches from
    // settings that Rush does not read.
    const patchesChanged: boolean =
      (pnpmMajor >= 9
        ? shrinkwrapFile?.hasOutdatedPatches(
            folder,
            pnpmMajor,
            pnpmOptions,
            this.pnpmPatchSettings,
            deferredFiles
          )
        : undefined) ??
      (!!this.#pendingPatchRefresh || (this.#needsPatchValidation && allowShrinkwrapUpdates));
    if (patchesChanged) {
      shrinkwrapWarnings.push('The lockfile still needs to be refreshed after a PNPM patch change.');
      shrinkwrapIsUpToDate = false;
    }
    const repoState: RepoStateFile = subspace.getRepoState();
    const catalogsHash: string | undefined = subspace.getPnpmCatalogsHash();
    const catalogs: PnpmCatalogs | undefined = getEffectivePnpmCatalogs(subspace, this.rushConfiguration);
    // Variants share repo-state.json, but each has its own lockfile.
    const catalogsChanged: boolean =
      repoState.pnpmCatalogsHash !== catalogsHash || !!shrinkwrapFile?.hasOutdatedCatalogs(catalogs);
    if (!repoState.isValid) {
      shrinkwrapWarnings.push(
        `The ${RushConstants.repoStateFilename} file is invalid. There may be a merge conflict marker in the file.`
      );
      shrinkwrapIsUpToDate = false;
    } else {
      const commonVersions: CommonVersionsConfiguration = subspace.getCommonVersions(variant);
      if (repoState.preferredVersionsHash !== commonVersions.getPreferredVersionsHash()) {
        shrinkwrapWarnings.push(
          `Preferred versions from ${RushConstants.commonVersionsFilename} have been modified.`
        );
        shrinkwrapIsUpToDate = false;
      }

      if (catalogsChanged) {
        shrinkwrapWarnings.push(`PNPM catalogs from ${RushConstants.pnpmConfigFilename} have been modified.`);
        shrinkwrapIsUpToDate = false;
      }
    }

    const stopwatch: Stopwatch = Stopwatch.start();
    const injectedHash: string | undefined = subspace.getPackageJsonInjectedDependenciesHash(variant);
    stopwatch.stop();

    this._terminal.writeDebugLine(
      `Total amount of time spent to hash related package.json files in the injected installation case: ${stopwatch.toString()}`
    );

    const recordedInjectedHash: string | undefined = repoState._getInjectedDependenciesHash(
      variant,
      this.rushConfiguration.variants
    );
    const injectedInputsChanged: boolean = injectedHash !== recordedInjectedHash;
    if (injectedHash && injectedInputsChanged) {
      shrinkwrapWarnings.push(
        `The recorded hash of injected dependencies does not match their package manifests and catalogs.`
      );
      shrinkwrapIsUpToDate = false;
    } else if (!injectedHash && recordedInjectedHash !== undefined) {
      // Injected dependencies don't depend on the variant, so this record is obsolete. "rush update"
      // only refreshes repo-state.json when it installs.
      shrinkwrapWarnings.push(
        `The ${repoState.filePath} file still tracks injected dependencies. Run "rush update" to refresh it.`
      );
      shrinkwrapIsUpToDate = false;
    }

    // Read the pnpm options in a single place, deriving the "pnpm" field for the common package.json
    // and a pnpm-workspace.yaml file pre-populated with its settings (and emitting any related
    // warnings). WorkspaceInstallManager is only used for pnpm, so this always returns a value.
    const pnpmSettings: IResolvedPnpmSettings | undefined = InstallHelpers.resolvePnpmSettings(
      this.rushConfiguration,
      subspace,
      this._terminal
    );
    if (!pnpmSettings) {
      throw new InternalError('Expected pnpm settings to be resolved for a workspace install');
    }

    // To generate the workspace file, we will add each project to the file as we loop through and
    // validate. The file already carries the pnpm settings; here we add the workspace packages.
    const { workspaceFile, configuredOverrides, configuredOverrideEntries, configuredPackageExtensions } =
      pnpmSettings;

    // For pnpm package manager, we need to handle dependenciesMeta changes in package.json. See more: https://pnpm.io/package_json#dependenciesmeta
    // If dependenciesMeta settings is different between package.json and pnpm-lock.yaml, then shrinkwrapIsUpToDate return false.
    // Build a object for dependenciesMeta settings in projects' package.json
    // key is the package path, value is the dependenciesMeta info for that package
    const expectedDependenciesMetaByProjectRelativePath: Record<string, IDependenciesMetaTable> = {};
    const tempFolder: string = subspace.getSubspaceTempFolderPath();
    const rushJsonFolder: string = this.rushConfiguration.rushJsonFolder;
    // get the relative path from common temp folder to repo root folder
    const relativeFromTempFolderToRootFolder: string = path.relative(tempFolder, rushJsonFolder);

    // Loop through the projects and add them to the workspace file. While we're at it, also validate that
    // referenced workspace projects are valid, and check if the shrinkwrap file is already up-to-date.
    for (const rushProject of this.rushConfiguration.projects) {
      if (!subspace.contains(rushProject)) {
        // skip processing any project that isn't in this subspace
        continue;
      }
      const packageJson: PackageJsonEditor = rushProject.packageJsonEditor;
      workspaceFile.addPackage(rushProject.projectFolder);

      for (const dependency of [...packageJson.dependencyList, ...packageJson.devDependencyList]) {
        const { name, version, dependencyType } = dependency;

        // Allow the package manager to handle peer dependency resolution, since this is simply a constraint
        // enforced by the package manager. Additionally, peer dependencies are simply a version constraint
        // and do not need to be converted to workspaces protocol.
        if (dependencyType === DependencyType.Peer) {
          continue;
        }

        const dependencySpecifier: DependencySpecifier = DependencySpecifier.parseWithCache(name, version);

        // Is there a locally built Rush project that could satisfy this dependency?
        let referencedLocalProject: RushConfigurationProject | undefined =
          this.rushConfiguration.getProjectByName(name);

        // If we enable exemptDecoupledDependenciesBetweenSubspaces, it will only check dependencies within the subspace.
        if (
          this.rushConfiguration.experimentsConfiguration.configuration
            .exemptDecoupledDependenciesBetweenSubspaces
        ) {
          if (referencedLocalProject && !subspace.contains(referencedLocalProject)) {
            referencedLocalProject = undefined;
          }
        }

        // Validate that local projects are referenced with workspace notation. If not, and it is not a
        // cyclic dependency, then it needs to be updated to specify `workspace:*` explicitly. Currently only
        // supporting versions and version ranges for specifying a local project.
        if (
          (dependencySpecifier.specifierType === DependencySpecifierType.Version ||
            dependencySpecifier.specifierType === DependencySpecifierType.Range) &&
          referencedLocalProject &&
          !rushProject.decoupledLocalDependencies.has(name)
        ) {
          // Make sure that this version is intended to target a local package. If not, then we will fail since it
          // is not explicitly specified as a cyclic dependency.
          if (
            !semver.satisfies(
              referencedLocalProject.packageJsonEditor.version,
              dependencySpecifier.versionSpecifier
            )
          ) {
            // eslint-disable-next-line no-console
            console.log();
            // eslint-disable-next-line no-console
            console.log(
              Colorize.red(
                `"${rushProject.packageName}" depends on package "${name}" (${version}) which belongs to ` +
                  'the workspace but cannot be fulfilled with the specified version range. Either ' +
                  'specify a valid version range, or add the package to "decoupledLocalDependencies" in rush.json.'
              )
            );
            throw new AlreadyReportedError();
          }

          if (!allowShrinkwrapUpdates) {
            // eslint-disable-next-line no-console
            console.log();
            // eslint-disable-next-line no-console
            console.log(
              Colorize.red(
                `"${rushProject.packageName}" depends on package "${name}" (${version}) which exists within ` +
                  'the workspace. Run "rush update" to update workspace references for this package. ' +
                  `If package "${name}" is intentionally expected to be installed from an external package feed, ` +
                  `list package "${name}" in the "decoupledLocalDependencies" field in the ` +
                  `"${rushProject.packageName}" entry in rush.json to suppress this error.`
              )
            );
            throw new AlreadyReportedError();
          }

          if (fullUpgrade) {
            // We will update to `workspace` notation. If the version specified is a range, then use the provided range.
            // Otherwise, use `workspace:*` to ensure we're always using the workspace package.
            const workspaceRange: string =
              !!semver.validRange(dependencySpecifier.versionSpecifier) &&
              !semver.valid(dependencySpecifier.versionSpecifier)
                ? dependencySpecifier.versionSpecifier
                : '*';
            packageJson.addOrUpdateDependency(name, `workspace:${workspaceRange}`, dependencyType);
            shrinkwrapIsUpToDate = false;
            continue;
          }
        } else if (
          dependencySpecifier.specifierType === DependencySpecifierType.Workspace &&
          rushProject.decoupledLocalDependencies.has(name)
        ) {
          // If the dependency is a local project that is decoupled, then we need to ensure that it is not specified
          // as a workspace project. If it is, then we need to update the package.json to remove the workspace notation.
          this._terminal.writeWarningLine(
            `"${rushProject.packageName}" depends on package ${name}@${version}, but also lists it in ` +
              `its "decoupledLocalDependencies" array. Either update the host project's package.json to use ` +
              `a version from an external feed instead of "workspace:" notation, or remove the dependency from the ` +
              `host project's "decoupledLocalDependencies" array in rush.json.`
          );
          throw new AlreadyReportedError();
        } else if (!rushProject.decoupledLocalDependencies.has(name)) {
          // Already specified as a local project. Allow the package manager to validate this
          continue;
        }
      }

      // Save the package.json if we modified the version references and warn that the package.json was modified
      const modified: boolean = await packageJson.saveIfModifiedAsync();
      if (modified) {
        // eslint-disable-next-line no-console
        console.log(
          Colorize.yellow(
            `"${rushProject.packageName}" depends on one or more workspace packages which did not use "workspace:" ` +
              'notation. The package.json has been modified and must be committed to source control.'
          )
        );
      }

      const dependencyMetaList: ReadonlyArray<PackageJsonDependencyMeta> = packageJson.dependencyMetaList;
      if (dependencyMetaList.length !== 0) {
        const dependenciesMeta: IDependenciesMetaTable = {};
        for (const dependencyMeta of dependencyMetaList) {
          dependenciesMeta[dependencyMeta.name] = {
            injected: dependencyMeta.injected
          };
        }

        // get the relative path from common temp folder to package folder, to align with the value in pnpm-lock.yaml
        const relativePathFromTempFolderToPackageFolder: string = Path.convertToSlashes(
          `${relativeFromTempFolderToRootFolder}/${rushProject.projectRelativeFolder}`
        );
        expectedDependenciesMetaByProjectRelativePath[relativePathFromTempFolderToPackageFolder] =
          dependenciesMeta;
      }
    }

    // Build a object for dependenciesMeta settings in pnpm-lock.yaml
    // key is the package path, value is the dependenciesMeta info for that package
    const lockfileDependenciesMetaByProjectRelativePath: { [key: string]: IDependenciesMetaTable } = {};
    if (shrinkwrapFile?.importers !== undefined) {
      for (const [key, value] of shrinkwrapFile?.importers) {
        const projectRelativePath: string = Path.convertToSlashes(key);

        // we only need to verify packages that exist in package.json and pnpm-lock.yaml
        // PNPM won't actively remove deleted packages in importers, unless it has to
        // so it is possible that a deleted package still showing in pnpm-lock.yaml
        if (expectedDependenciesMetaByProjectRelativePath[projectRelativePath] === undefined) {
          continue;
        }
        if (value.dependenciesMeta !== undefined) {
          lockfileDependenciesMetaByProjectRelativePath[projectRelativePath] = value.dependenciesMeta;
        }
      }
    }

    // Now, we compare these two objects to see if they are equal or not
    const dependenciesMetaAreEqual: boolean = Objects.areDeepEqual(
      expectedDependenciesMetaByProjectRelativePath,
      lockfileDependenciesMetaByProjectRelativePath
    );

    if (!dependenciesMetaAreEqual) {
      shrinkwrapWarnings.push(
        "The dependenciesMeta settings in one or more package.json don't match the current shrinkwrap."
      );
      shrinkwrapIsUpToDate = false;
    }

    const recorded: ReadonlyMap<string, string> | undefined = shrinkwrapFile?.overrides;
    if (!Objects.areDeepEqual(configuredOverrides, recorded ? Object.fromEntries(recorded) : {})) {
      shrinkwrapWarnings.push("The overrides settings doesn't match the current shrinkwrap.");
      shrinkwrapIsUpToDate = false;
    } else if (recorded && hasReorderedOverrides(configuredOverrides, recorded, pnpmVersion)) {
      // PNPM can reuse transitive resolutions from the old order, even on a non-frozen update.
      const message: string = 'The order of competing PNPM overrides changed.';
      if (allowShrinkwrapUpdates) {
        throw new Error(`${message} Run "rush update --full" to resolve transitive dependencies again.`);
      }
      shrinkwrapWarnings.push(message);
      shrinkwrapIsUpToDate = false;
      recommendFullUpdate = true;
    }

    // Check if packageExtensionsChecksum matches the configured packageExtensions' hash
    let packageExtensionsChecksum: string | undefined;
    let existingPackageExtensionsChecksum: string | undefined;
    if (shrinkwrapFile) {
      existingPackageExtensionsChecksum = shrinkwrapFile.packageExtensionsChecksum;
      let packageExtensionsChecksumAlgorithm: string | undefined;
      if (existingPackageExtensionsChecksum) {
        const dashIndex: number = existingPackageExtensionsChecksum.indexOf('-');
        if (dashIndex !== -1) {
          packageExtensionsChecksumAlgorithm = existingPackageExtensionsChecksum.substring(0, dashIndex);
        }

        if (packageExtensionsChecksumAlgorithm && packageExtensionsChecksumAlgorithm !== 'sha256') {
          this._terminal.writeErrorLine(
            `The existing packageExtensionsChecksum algorithm "${packageExtensionsChecksumAlgorithm}" is not supported. ` +
              `This may indicate that the shrinkwrap was created with a newer version of PNPM than Rush supports.`
          );
          throw new AlreadyReportedError();
        }
      }

      // https://github.com/pnpm/pnpm/blob/ba9409ffcef0c36dc1b167d770a023c87444822d/pkg-manager/core/src/install/index.ts#L331
      if (configuredPackageExtensions && Object.keys(configuredPackageExtensions).length !== 0) {
        if (packageExtensionsChecksumAlgorithm) {
          // In PNPM v10, the algorithm changed to SHA256 and the digest changed from hex to base64
          packageExtensionsChecksum = await createObjectChecksumAsync(configuredPackageExtensions);
        } else {
          packageExtensionsChecksum = createObjectChecksumLegacy(configuredPackageExtensions);
        }
      }
    }

    const packageExtensionsChecksumAreEqual: boolean =
      packageExtensionsChecksum === existingPackageExtensionsChecksum;

    if (!packageExtensionsChecksumAreEqual) {
      shrinkwrapWarnings.push("The package extension hash doesn't match the current shrinkwrap.");
      shrinkwrapIsUpToDate = false;
    }

    if (EnvironmentConfiguration.enablePnpmGlobalVirtualStore) {
      const globalVirtualStoreWarning: string | undefined = validateGlobalVirtualStoreOptionsAndGetWarning({
        pnpmVersion: this.rushConfiguration.packageManagerToolVersion,
        rushJsonFolder: this.rushConfiguration.rushJsonFolder,
        pnpmStore: this.rushConfiguration.pnpmOptions.pnpmStore,
        pnpmStorePath: this.rushConfiguration.pnpmOptions.pnpmStorePath,
        pnpmStorePathOverride: EnvironmentConfiguration.pnpmStorePathOverride,
        usePnpmSyncForInjectedDependencies:
          this.rushConfiguration.experimentsConfiguration.configuration?.usePnpmSyncForInjectedDependencies
      });
      if (globalVirtualStoreWarning) {
        this._terminal.writeWarningLine(globalVirtualStoreWarning);
      }
      workspaceFile.enableGlobalVirtualStore = true;
    }

    // Write the common package.json using the "pnpm" field derived above.
    const writeInputsAsync = async (getFilePath: (name: string) => string): Promise<void> => {
      await InstallHelpers.generateCommonPackageJsonAsync(
        subspace,
        undefined,
        pnpmSettings,
        getFilePath(FileConstants.PackageJson)
      );
      // The pnpm-workspace.yaml settings were already populated by resolvePnpmSettings, and the
      // workspace packages were added in the loop above. Save the generated workspace file. Don't
      // update the file timestamp unless the content has changed, since "rush install" considers it.
      await pnpmSettings.workspaceFile.saveAsync(getFilePath(RushConstants.pnpmWorkspaceFileName), {
        onlyIfChanged: true
      });
    };
    if (rushPnpmContext === 'unlocked') {
      // An unlocked install refuses to run with an interrupted command's record.
      await writeInputsAsync((name) => `${subspace.getSubspaceTempFolderPath()}/${name}`);
    } else {
      // A failed follow-up of a catalog command must not restore settings that were saved while PNPM ran.
      await publishRegeneratedInputsAsync(subspace.getSubspaceTempFolderPath(), writeInputsAsync);
    }

    if (shrinkwrapFile?.isLinkExclusionModified(linkExclusion)) {
      shrinkwrapWarnings.push('The excludeLinksFromLockfile setting does not match the current shrinkwrap.');
      shrinkwrapIsUpToDate = false;
    }
    const excludeLinksFromLockfile: boolean =
      shrinkwrapFile?.getEffectiveLinkExclusion(linkExclusion) ?? !!linkExclusion;
    const esmPnpmfile: string = `${tempFolder}/${ESM_PNPMFILE_FILENAME}`;
    if (pnpmMajor >= 11 && (await FileSystem.existsAsync(esmPnpmfile))) {
      // Rush never writes this file, and PNPM would load it instead of Rush's shim.
      this._terminal.writeWarningLine(
        `Deleting ${esmPnpmfile}, which PNPM ${pnpmVersion} would load instead of the pnpmfile that Rush generates.`
      );
      await FileSystem.deleteFileAsync(esmPnpmfile);
    }
    // Snapshot the settings and pnpmfiles before validating the dependencies they affect.
    const pnpmfileInputDigests: IPnpmfileInputDigests = await getPnpmfileInputDigestsAsync(
      this.rushConfiguration,
      subspace,
      variant,
      installSettings,
      npmrcText
    );
    const { globalPnpmfile, ignorePnpmfile } = installSettings;
    // Rush's subspace shim comes from the committed configuration, not from the user.
    const userPnpmfile: string | undefined =
      globalPnpmfile && !ignorePnpmfile && isUserPnpmfile(globalPnpmfile, tempFolder)
        ? globalPnpmfile
        : undefined;
    // A global readPackage hook can change only transitive edges. Save those changes on update too.
    const refreshPnpmfile: boolean = await this.trackPnpmfileAsync(userPnpmfile, pnpmfileInputDigests.files);
    if (refreshPnpmfile && (allowShrinkwrapUpdates || this.options.checkOnly)) {
      if (this.options.checkOnly) {
        shrinkwrapWarnings.push('The dependencies were not resolved with the current global pnpmfile.');
      }
      shrinkwrapIsUpToDate = false;
    }
    const configDependencyGraphChange: 'modified' | 'retargeted' | undefined =
      installSettings.configDependenciesKnown
        ? shrinkwrapFile?.getConfigDependencyGraphChange(installSettings.configDependencies)
        : undefined;
    if (configDependencyGraphChange) {
      // PNPM 11 resolves the new graph, but Rush would otherwise not save the lockfile.
      shrinkwrapWarnings.push('The configDependencies setting does not match the current shrinkwrap.');
      shrinkwrapIsUpToDate = false;
    }
    // PNPM 11 can keep a lockfile without the configuration document, but it adds the document when
    // it installs new configuration dependencies. Only the installation shows whether it did.
    this.#mayAddConfigDependencyDocument =
      !!allowShrinkwrapUpdates &&
      pnpmMajor === 11 &&
      !!shrinkwrapFile &&
      !shrinkwrapFile.environmentIntegrity &&
      !!installSettings.configDependencies;
    // A "beforeInstall" plugin hook can change the pnpmfiles after Rush checks the dependencies that they add.
    this.#checkValidatedPnpmfilesAsync = () =>
      checkPnpmfileInputsAsync(
        this.rushConfiguration,
        subspace,
        variant,
        pnpmfileInputDigests,
        initialWarnings
      );
    // PNPM 8+ auto-installs peers by default.
    const autoInstallPeers: boolean =
      shrinkwrapFile?.getEffectiveAutoInstallPeers(installSettings.autoInstallPeers) ??
      installSettings.autoInstallPeers ??
      true;

    // Overlapping selectors can change precedence even when only their declaration order changed.
    const overrides: PnpmOverrides = new PnpmOverrides(configuredOverrideEntries, pnpmVersion);
    const hasLinkOverrides: boolean = configuredOverrideEntries.some(([, value]) =>
      value.startsWith('link:')
    );
    const checkExcludedLinks: boolean = pnpmMajor >= 12 && excludeLinksFromLockfile;
    const getCatalogVersion = ({ name, version }: PackageJsonDependency): string | undefined =>
      tryResolvePnpmCatalogReference(name, version, catalogs)?.resolvedVersion;
    // PNPM 12 can install a manifest link on disk even when it omits the importer entry.
    const isFallbackLink = (dependency: PackageJsonDependency): boolean => {
      const catalogVersion: string | undefined = getCatalogVersion(dependency);
      return (
        (catalogVersion ?? dependency.version).startsWith('link:') &&
        pnpmMajor >= 12 &&
        dependency.dependencyType !== DependencyType.Peer &&
        (catalogVersion === undefined || semver.gte(pnpmVersion, '12.23.0'))
      );
    };
    // Rush's own global pnpmfile only loads the subspace pnpmfile and links projects in other subspaces.
    const loadsPnpmfilesAsync = async (userOnly: boolean = false): Promise<boolean> =>
      !ignorePnpmfile &&
      ((!!globalPnpmfile &&
        (!userOnly || !!userPnpmfile) &&
        (await FileSystem.existsAsync(globalPnpmfile))) ||
        (await FileSystem.existsAsync(subspace.getPnpmfilePath(variant))));
    this.#loadsUserPnpmfilesAsync = () => loadsPnpmfilesAsync(true);
    const loadsPnpmfiles: boolean = await loadsPnpmfilesAsync();
    // PNPM installs the configuration dependencies before it loads a global pnpmfile inside one of them.
    const pendingGlobalPnpmfile: string | undefined =
      !ignorePnpmfile &&
      globalPnpmfile &&
      installSettings.configDependencies &&
      !(await FileSystem.existsAsync(globalPnpmfile)) &&
      isInConfigDependency(subspace, installSettings.configDependencies, globalPnpmfile)
        ? globalPnpmfile
        : undefined;
    // A local or global pnpmfile can load its hooks from a configuration dependency.
    const configDependencies: Record<string, unknown> | undefined =
      loadsPnpmfiles || pendingGlobalPnpmfile ? installSettings.configDependencies : undefined;
    // Apply the pnpmfiles to each project, then check its links and compare it with the shrinkwrap.
    const checkProjectsAsync = async (
      environment?: NodeJS.ProcessEnv,
      links?: PnpmDirectLinks
    ): Promise<ITransformedProjectsCheck> => {
      const result: ITransformedProjectsCheck = {
        warnings: [],
        recommendFullUpdate: false,
        editors: new Map(),
        dependencyNames: new Map()
      };
      const transformProject: TransformPnpmProject = await createPnpmProjectTransformerAsync(
        this.rushConfiguration,
        subspace,
        variant,
        installSettings,
        // Like PNPM, run the hooks from the workspace with its configuration environment.
        {
          cwd: tempFolder,
          // Only a hook needs the environment, which can't be computed if PNPM's build policy rejects it.
          env: (await loadsPnpmfilesAsync())
            ? getPnpmHookEnvironment(
                this.rushConfiguration,
                environment ??
                  (await getPnpmWorkspaceInstallEnvironmentAsync(this.rushConfiguration, subspace, {
                    ...this.options,
                    suppressOutput: true
                  }))
              )
            : getPnpmConfigEnvironment(
                InstallHelpers.getPackageManagerEnvironment(this.rushConfiguration, {
                  suppressOutput: true,
                  npmrcFolder: tempFolder
                }),
                InstallHelpers.getPackageManagerExecutionOptions(this.rushConfiguration)
              )
        }
      );
      let projectsByRealFolder: Map<string, RushConfigurationProject> | undefined;
      let invalidProjectLink: boolean = false;
      for (const rushProject of subspace.getProjects()) {
        // Validate the same post-hook dependencies even for "update --full" or a missing importer.
        const editor: PackageJsonEditor = await transformProject(rushProject);
        result.editors.set(rushProject, editor);
        const resolveOverride: ResolvePnpmOverride = overrides.forProject(editor, catalogs);
        result.dependencyNames.set(
          rushProject.projectFolder,
          new Set(
            [...editor.dependencyList, ...editor.devDependencyList]
              .filter((dependency) => {
                const type: DependencyType | undefined = overrides.getDependencyType(
                  dependency,
                  resolveOverride(dependency)
                );
                // A "-" override removes the dependency, except for a link that PNPM 12 installs anyway.
                // Without autoInstallPeers, PNPM doesn't link a peer unless an override makes it a dependency.
                return type === undefined
                  ? isFallbackLink(dependency)
                  : autoInstallPeers || type !== DependencyType.Peer;
              })
              .map(({ name }) => name)
          )
        );
        const validateLink = (
          dependency: PackageJsonDependency,
          link: string,
          fromWorkspace: boolean
        ): void => {
          const target: string = getPnpmLinkTarget(rushProject, link, fromWorkspace);
          projectsByRealFolder ??= new Map(
            this.rushConfiguration.projects.map((project) => [getRealFolder(project.projectFolder), project])
          );
          const linkedProject: RushConfigurationProject | undefined = projectsByRealFolder.get(
            getRealFolder(target)
          );
          if (!linkedProject) {
            return;
          }
          const { name, version, dependencyType } = dependency;
          const original: PackageJsonDependency | undefined =
            dependencyType === DependencyType.Dev
              ? rushProject.packageJsonEditor.tryGetDevDependency(name)
              : rushProject.packageJsonEditor.tryGetDependency(name);
          if (original) {
            // The split-workspace shim itself converts workspace edges and cross-subspace npm aliases to links.
            const specifier: DependencySpecifier = getProjectDependencySpecifier(
              rushProject,
              name,
              original.version
            );
            if (
              (specifier.specifierType === DependencySpecifierType.Workspace &&
                rushProject.dependencyProjects.has(linkedProject)) ||
              (!fromWorkspace &&
                linkedProject.subspace !== subspace &&
                specifier.specifierType === DependencySpecifierType.Alias &&
                specifier.aliasTarget?.packageName === linkedProject.packageName)
            ) {
              return;
            }
          }
          // eslint-disable-next-line no-console
          console.log(
            Colorize.red(
              `"${rushProject.packageName}" links to the Rush project "${linkedProject.packageName}" ` +
                `(${link === version ? version : `${version} resolves to ${link}`}). Use the "workspace:" protocol ` +
                'so that Rush can order builds and select dependent projects.'
            )
          );
          if (!links) {
            throw new AlreadyReportedError();
          }
          // A hook can add several links that PNPM omits from the wanted lockfile.
          links.recordRejectedLink(rushProject.projectFolder, name, target);
          invalidProjectLink = true;
        };

        for (const dependency of [...editor.dependencyList, ...editor.devDependencyList]) {
          const { name, version, dependencyType } = dependency;
          const catalogVersion: string | undefined = getCatalogVersion(dependency);
          const declared: string = catalogVersion ?? version;
          const declaredLink: boolean = declared.startsWith('link:');
          const override: string | undefined =
            hasLinkOverrides || declaredLink ? resolveOverride(dependency) : undefined;
          if (!declaredLink && !override?.startsWith('link:')) {
            continue;
          }
          const fallbackLink: boolean = isFallbackLink(dependency);
          const primary: PackageJsonDependency | undefined =
            dependencyType === DependencyType.Dev ? editor.tryGetDependency(name) : undefined;
          if (primary) {
            const primaryOverride: string | undefined = resolveOverride(primary);
            const primaryType: DependencyType | undefined = overrides.getDependencyType(
              primary,
              primaryOverride
            );
            if (primaryType === DependencyType.Regular || primaryType === DependencyType.Optional) {
              // A regular or optional dependency wins over dev. Only an excluded regular link can
              // expose the literal dev link (not a dev override).
              const primaryVersion: string = primaryOverride ?? getCatalogVersion(primary) ?? primary.version;
              if (
                primaryType === DependencyType.Regular &&
                checkExcludedLinks &&
                fallbackLink &&
                primaryVersion.startsWith('link:')
              ) {
                validateLink(dependency, declared, catalogVersion !== undefined);
              }
              continue;
            }
          }
          const type: DependencyType | undefined = overrides.getDependencyType(dependency, override);
          if (type === DependencyType.Peer && !autoInstallPeers) {
            continue;
          }
          if (type === DependencyType.Peer || type === undefined) {
            const dev: PackageJsonDependency | undefined = editor.tryGetDevDependency(name);
            if (dev && overrides.getDependencyType(dev, resolveOverride(dev)) !== undefined) {
              continue;
            }
          }
          if (override?.startsWith('link:')) {
            validateLink(dependency, override, true);
          }
          if (
            (declaredLink && override === undefined) ||
            (fallbackLink && (type === undefined || (checkExcludedLinks && override?.startsWith('link:'))))
          ) {
            validateLink(dependency, declared, catalogVersion !== undefined);
          }
        }

        let invalidLink: string | undefined;
        if (
          await shrinkwrapFile?.isWorkspaceProjectModifiedAsync(rushProject, subspace, variant, {
            editor,
            overrides,
            resolveOverride,
            excludeLinksFromLockfile,
            autoInstallPeers,
            onNonLinkResolution: (name) => {
              invalidLink = name;
            }
          })
        ) {
          if (invalidLink) {
            result.recommendFullUpdate = true;
            result.warnings.push(
              `The "link:" dependency "${invalidLink}" of project "${rushProject.packageName}" ` +
                'has a non-link resolution in the shrinkwrap.'
            );
          } else {
            result.warnings.push(
              `Dependencies of project "${rushProject.packageName}" do not match the current shrinkwrap.`
            );
          }
        }
      }
      if (invalidProjectLink) {
        throw new AlreadyReportedError();
      }
      return result;
    };
    // A pnpmfile need not import every configuration dependency. Try it even on a clean checkout,
    // but never validate against a known stale implementation.
    this.pnpmConfigDependenciesHash =
      configDependencies || configPatches.size ? shrinkwrapFile?.environmentIntegrity : undefined;
    const configDependencyState: ConfigDependencyState =
      configDependencies && !configPatches.size
        ? await getConfigDependencyStateAsync(subspace, configDependencies, shrinkwrapFile, {
            ...this.options,
            pnpmVersion,
            installFlag: this.#configDependencyFlag
          })
        : configPatchState;
    this.#configDependencyShrinkwrap = shrinkwrapFile;
    let projects: ITransformedProjectsCheck | undefined;
    // Rush can't know the hooks of a global pnpmfile until PNPM installs the package that contains it.
    if (
      !configDependencies ||
      configDependencyState === 'current' ||
      (configDependencyState === 'missing' && !pendingGlobalPnpmfile)
    ) {
      try {
        projects = await checkProjectsAsync();
      } catch (error) {
        if (!configDependencies || !isMissingConfigImport(error, subspace, configDependencies)) {
          throw error;
        }
      }
    }
    // Even when the hook doesn't need it, an installation must restore a missing configuration package.
    // PNPM installs configuration dependencies even without a pnpmfile.
    this.#needsConfigDependencyInstall =
      !projects ||
      configDependencyState === 'missing' ||
      (!configDependencies &&
        pnpmMajor >= 10 &&
        !!installSettings.configDependencies &&
        (await isConfigDependencyMissingAsync(subspace, installSettings.configDependencies)));
    // PNPM may replace the configuration graph even if an earlier hook was loadable.
    this.#configDependencyHooks = !!configDependencies;
    // An earlier installation that didn't finish may have created links that a hook no longer adds.
    const tracksLinks: boolean =
      this.rushConfiguration.isPnpm &&
      pnpmMajor >= 8 &&
      pnpmMajor <= 12 &&
      !this.options.checkOnly &&
      !this.options.onlyShrinkwrap &&
      !this.options.resolutionOnly;
    // Only an installation that tracks the links can remove them.
    this.#linkCheck = tracksLinks
      ? await PnpmPendingLinkCheck.loadAsync(subspace, this._terminal)
      : undefined;
    if (!projects) {
      if (this.options.checkOnly) {
        throw new Error(
          'Rush cannot check how the pnpmfiles change the projects until PNPM installs the configuration ' +
            'dependencies that they can load. Run "rush install" first.'
        );
      }
      if (allowShrinkwrapUpdates) {
        // Save the lockfile that PNPM resolves using the installed hooks.
        shrinkwrapIsUpToDate = false;
      }
    } else {
      if (projects.warnings.length > 0) {
        shrinkwrapWarnings.push(...projects.warnings);
        shrinkwrapIsUpToDate = false;
      }
      if (projects.recommendFullUpdate) {
        recommendFullUpdate = true;
      }
    }
    if (recommendFullUpdate && allowShrinkwrapUpdates) {
      shrinkwrapWarnings.push('If PNPM retains the non-link resolution, run "rush update --full".');
    }
    if (configDependencyGraphChange === 'retargeted') {
      // PNPM checks a pinned integrity against the resolution that the lockfile records.
      recommendFullUpdate = true;
      if (allowShrinkwrapUpdates) {
        shrinkwrapWarnings.push(
          'A configDependencies entry pins an integrity that the shrinkwrap does not record. ' +
            'If PNPM rejects it, run "rush update --full".'
        );
      }
    }

    const needsUpdate: boolean = !shrinkwrapIsUpToDate || this.options.recheckShrinkwrap;
    const validateFilteredUpdate = (check: ITransformedProjectsCheck | undefined): void => {
      if (allowShrinkwrapUpdates && (needsUpdate || check?.warnings.length)) {
        validateFilteredPnpmUpdate(
          this.rushConfiguration,
          this.options,
          subspace,
          shrinkwrapFile,
          check?.editors,
          catalogs,
          catalogsChanged,
          !!injectedHash && injectedInputsChanged
        );
      }
    };
    // Refuse before PNPM runs when possible. A plugin or config dependency can replace a hook helper later.
    validateFilteredUpdate(projects);
    this.#checkProjectsAfterInstallAsync = undefined;
    if (configDependencies || this.options.beforeInstallAsync || this.#linkCheck?.previous) {
      this.#checkProjectsAfterInstallAsync = async (environment) => {
        const check: ITransformedProjectsCheck = await checkProjectsAsync(environment, this.#directLinks);
        validateFilteredUpdate(check);
        return check;
      };
    }

    let previousLayout: IInstalledLayout | undefined;
    // The global virtual store is shared with other checkouts and isn't laid out like a local one.
    const globalVirtualStore: boolean = EnvironmentConfiguration.enablePnpmGlobalVirtualStore;
    if (tracksLinks) {
      // With the global virtual store, only remember project links, which PNPM doesn't remove.
      const links: PnpmDirectLinks = new PnpmDirectLinks(tempFolder, globalVirtualStore);
      // A filtered install can replace lock.yaml without touching unselected projects. A rejected
      // deferred check can also leave links that the next install needs to remove.
      if (
        (!globalVirtualStore && (pnpmMajor === 12 || this.options.pnpmFilterArgumentValues.length)) ||
        this.#checkProjectsAfterInstallAsync ||
        (await links.hasReceiptAsync())
      ) {
        this.#directLinks = links;
        if (!globalVirtualStore) {
          // BaseInstallManager removes the installed lockfile after preparation for `rush update --full`.
          previousLayout = await links.capturePreviousInstallAsync(subspace.getProjects());
        }
      }
    }

    if (this.#recoversInterruptedCommand) {
      await recoverPendingBuildsBeforeInstallAsync(subspace, pnpmOptions);
    }

    this.#validatedEnvironment = undefined;
    this.#validatedInstallAsync = undefined;
    let validation: IInstallValidation | undefined;
    let recheckLockfileSettings: boolean = false;
    const validateEffectiveSettingsAsync = (): Promise<NodeJS.ProcessEnv> =>
      validateEffectiveLockfileSettingsAsync({
        rushConfiguration: this.rushConfiguration,
        subspace,
        installOptions: this.options,
        loadsPnpmfiles: !installSettings.ignorePnpmfile,
        deferredConfigDependencies: configDependencies,
        configDependencyShrinkwrap: this.#configDependencyShrinkwrap,
        configDependencyFlag: this.#configDependencyFlag
      });
    if (
      allowShrinkwrapUpdates &&
      pnpmMajor >= 9 &&
      (patchesChanged ||
        catalogsChanged ||
        injectedInputsChanged ||
        // Every stale update needs PNPM to rewrite the lockfile. Otherwise, the temporary copy of the
        // committed lockfile passes the missing-output check and Rush keeps the stale lockfile.
        (needsUpdate && (subspace.getProjects().length > 0 || !!(catalogsHash || injectedHash))))
    ) {
      if (pnpmMajor === 10 || pnpmMajor === 11) {
        // Even "config list" can install config dependencies, and PNPM 11 can rewrite the
        // wanted lockfile. Back up the installation before running that check.
        validation = {
          validateBeforeSyncAsync: async () => {
            await validateEffectiveSettingsAsync();
          }
        };
      } else {
        await validateEffectiveSettingsAsync();
      }
      recheckLockfileSettings = !!this.options.beforeInstallAsync && needsUpdate;
    }

    const checkExternalStore: boolean =
      pnpmMajor === 12 &&
      !globalVirtualStore &&
      !!this.#directLinks &&
      (!!previousLayout?.isExternal || !!this.options.beforeInstallAsync);
    // A plugin can change the pnpmfiles even on older PNPM versions without a build policy check.
    if (this.options.beforeInstallAsync || pnpmMajor >= 10) {
      const previousStoreIdentity: string | undefined =
        checkExternalStore && previousLayout?.isExternal && this.options.beforeInstallAsync
          ? getStoreFolderIdentity(previousLayout.virtualStoreDir)
          : undefined;
      validation ??= {};
      validation.validateSettingsAsync = async (restoredFlag) => {
        await this.#checkPnpmfilesAfterHookAsync();
        // Unless the hook restored an install flag, the previous one describes the installation.
        this.#configDependencyFlag = restoredFlag ?? this.#configDependencyFlag;
        const environment: NodeJS.ProcessEnv = recheckLockfileSettings
          ? await validateEffectiveSettingsAsync()
          : await this.#getInstallEnvironmentAsync(subspace);
        if (checkExternalStore) {
          const workingDirectory: string = subspace.getSubspaceTempFolderPath();
          const getConfigAsync = (key: string): Promise<string> =>
            Utilities.executeCommandAndCaptureOutputAsync({
              command: this.rushConfiguration.packageManagerToolFilename,
              args: ['config', 'get', '--json', key],
              workingDirectory,
              environment,
              ...InstallHelpers.getPackageManagerExecutionOptions(this.rushConfiguration)
            });
          // A cache restore can replace the directory at the same path. A manifest change
          // alone, however, does not make it safe to resize the original store.
          const reusePreviousStore: boolean =
            !!previousLayout?.isExternal &&
            (!this.options.beforeInstallAsync ||
              previousStoreIdentity === getStoreFolderIdentity(previousLayout.virtualStoreDir));
          if (reusePreviousStore) {
            await checkExternalVirtualStoreLayoutAsync(workingDirectory, getConfigAsync, previousLayout);
          }
          if (this.options.beforeInstallAsync) {
            // A plugin can restore cached node_modules, even on an initially clean checkout.
            const restored: IInstalledLayout | undefined = await readIsolatedPnpmLayoutAsync(
              workingDirectory,
              restoredFlag
            );
            if (
              restored?.isExternal &&
              (!reusePreviousStore ||
                restored.virtualStoreDir !== previousLayout?.virtualStoreDir ||
                restored.virtualStoreDirMaxLength !== previousLayout.virtualStoreDirMaxLength)
            ) {
              await checkExternalVirtualStoreLayoutAsync(workingDirectory, getConfigAsync, restored);
            }
          }
        }
        this.#validatedEnvironment = environment;
      };
    }
    if (this.#isFrozenRushInstall() || this.#isFilteredLockfileCandidate(this.options)) {
      validation ??= {};
      validation.validateLockfileAsync = async () => {
        await this.#checkPnpmfilesAfterHookAsync();
        this.#validatedEnvironment ??= await this.#getInstallEnvironmentAsync(subspace);
        this.#validatedInstallAsync = await this.#preparePnpmInstallAsync(
          this.options,
          this.#validatedEnvironment
        );
      };
    }

    return { shrinkwrapIsUpToDate, shrinkwrapWarnings, recommendFullUpdate, validation };
  }

  /**
   * Checks the pnpmfiles after "beforeInstall" plugin hooks, before the build policy or lockfile checks, and
   * before BaseInstallManager publishes the installation state.
   */
  async #checkPnpmfilesAfterHookAsync(): Promise<void> {
    await this.#checkValidatedPnpmfilesAsync?.();
    this.#checkValidatedPnpmfilesAsync = undefined;
  }

  /**
   * A "beforeInstall" plugin hook can edit the generated pnpm-workspace.yaml.
   */
  async #getInstallEnvironmentAsync(subspace: Subspace): Promise<NodeJS.ProcessEnv> {
    return await getPnpmWorkspaceInstallEnvironmentAsync(
      this.rushConfiguration,
      subspace,
      this.options,
      this.options.beforeInstallAsync
        ? await readWorkspaceSettingsAsync(
            `${subspace.getSubspaceTempFolderPath()}/${RushConstants.pnpmWorkspaceFileName}`
          )
        : undefined
    );
  }

  protected override async saveShrinkwrapAfterInstallAsync(
    subspace: Subspace,
    variant: string | undefined,
    shrinkwrapIsUpToDate: boolean
  ): Promise<boolean> {
    if (this.#projectsChangedDuringInstall) {
      shrinkwrapIsUpToDate = false;
    }
    if (shrinkwrapIsUpToDate && this.#mayAddConfigDependencyDocument) {
      const installed: PnpmShrinkwrapFile | undefined = await PnpmShrinkwrapFile.loadFromFileAsync(
        subspace.getTempShrinkwrapFilename(),
        { subspaceHasNoProjects: subspace.getProjects().length === 0 }
      );
      // "rush update" saves the configuration document if PNPM added it.
      shrinkwrapIsUpToDate = !installed?.environmentIntegrity;
    }
    return await super.saveShrinkwrapAfterInstallAsync(subspace, variant, shrinkwrapIsUpToDate);
  }

  protected override async canSkipInstallAsync(
    lastModifiedDate: Date,
    subspace: Subspace,
    variant: string | undefined
  ): Promise<boolean> {
    // A missing package under .pnpm-config need not change the node_modules timestamp. An earlier
    // "rush install" can't save the configuration document that PNPM 11 added, so "rush update" must run.
    if (
      this.#needsConfigDependencyInstall ||
      this.#mayAddConfigDependencyDocument ||
      this.#linkCheck?.previous?.retry
    ) {
      return false;
    }
    if (
      this.#needsPatchValidation ||
      this.#recoveredSubspaces.has(subspace) ||
      !(await super.canSkipInstallAsync(lastModifiedDate, subspace, variant))
    ) {
      return false;
    }

    const potentiallyChangedFiles: string[] = [];

    if (this.rushConfiguration.isPnpm) {
      // Add workspace file. This file is only modified when workspace packages change.
      const pnpmWorkspaceFilename: string = `${subspace.getSubspaceTempFolderPath()}/${RushConstants.pnpmWorkspaceFileName}`;

      if (FileSystem.exists(pnpmWorkspaceFilename)) {
        potentiallyChangedFiles.push(pnpmWorkspaceFilename);
      }
    }

    // Also consider timestamps for all the project node_modules folders, as well as the package.json
    // files
    // Example: [ "C:\MyRepo\projects\projectA\node_modules", "C:\MyRepo\projects\projectA\package.json" ]
    for (const { projectFolder } of subspace.getProjects()) {
      potentiallyChangedFiles.push(`${projectFolder}/${RushConstants.nodeModulesFolderName}`);
      potentiallyChangedFiles.push(`${projectFolder}/${FileConstants.PackageJson}`);
    }

    // NOTE: If any of the potentiallyChangedFiles does not exist, then isFileTimestampCurrent()
    // returns false.
    return Utilities.isFileTimestampCurrentAsync(lastModifiedDate, potentiallyChangedFiles);
  }

  #recycleNodeModulesFolder(folder: string): void {
    // A clean install must not discard unsaved "rush-pnpm patch" edits, which PNPM keeps here.
    const edits: string = `${folder}/${PNPM_PATCH_EDITS_FOLDER_NAME}`;
    if (FileSystem.exists(edits)) {
      // Keeping the edits means emptying the folder itself, which for a link would delete what it points to.
      if (FileSystem.getLinkStatistics(folder).isSymbolicLink()) {
        throw new Error(
          `Reinstalling would remove the link to unfinished "pnpm patch" edits in "${edits}". Move them outside` +
            ` the Rush temp folder, or delete them, then run the command again.`
        );
      }
      // A link to edits inside the folder needs its target kept too. Check before moving anything.
      const kept: string[] = getPatchEditsItemsToKeep(folder);
      Utilities.createFolderWithRetry(this.installRecycler.recyclerFolder);
      Utilities.retryUntilTimeout(
        () => this.installRecycler.moveAllItemsInFolder(folder, kept),
        7 * 1000,
        (e) =>
          new Error(
            `Error: ${e}\nOften this is caused by a file lock from a process like the virus scanner.`
          ),
        'recycleFolder'
      );
    } else {
      this.installRecycler.moveFolder(folder);
      Utilities.createFolderWithRetry(folder);
    }
  }

  async #preparePnpmInstallAsync(
    options: IInstallManagerOptions,
    packageManagerEnv: NodeJS.ProcessEnv
  ): Promise<() => Promise<void>> {
    const { subspace } = options;
    // Example: "C:\MyRepo\common\temp\npm-local\node_modules\.bin\npm"
    const packageManagerFilename: string = this.rushConfiguration.packageManagerToolFilename;
    const workingDirectory: string = subspace.getSubspaceTempFolderPath();

    const executionOptions: ReturnType<typeof InstallHelpers.getPackageManagerExecutionOptions> =
      InstallHelpers.getPackageManagerExecutionOptions(this.rushConfiguration);
    if (ConsoleTerminalProvider.supportsColor) {
      packageManagerEnv.FORCE_COLOR = '1';
    }

    const commonNodeModulesFolder: string = `${workingDirectory}/${RushConstants.nodeModulesFolderName}`;

    const runPnpmAsync = async (
      installArgs: string[],
      {
        checkLockfile,
        recycleOnRetry = true
      }: { checkLockfile?: () => Promise<void>; recycleOnRetry?: boolean } = {}
    ): Promise<void> => {
      // Run "npm install" in the common folder
      // To ensure that the output is always colored, set the option "--color=always", even when it's piped.
      // Without this argument, certain text that should be colored (such as red) will appear white.
      // eslint-disable-next-line no-console
      console.log(
        '\n' +
          Colorize.bold(`Running "${this.rushConfiguration.packageManager} install" in ${workingDirectory}`) +
          '\n'
      );

      // If any diagnostic options were specified, then show the full command-line
      if (
        this.options.debug ||
        this.options.collectLogFile ||
        this.options.networkConcurrency ||
        this.options.onlyShrinkwrap
      ) {
        // eslint-disable-next-line no-console
        console.log(
          '\n' +
            Colorize.green('Invoking package manager: ') +
            FileSystem.getRealPath(packageManagerFilename) +
            ' ' +
            installArgs.join(' ') +
            '\n'
        );
      }

      // Store the tip IDs that should be printed.
      // They will be printed all at once *after* the install
      const tipIDsToBePrinted: Set<CustomTipId> = new Set();
      const pnpmTips: ICustomTipInfo[] = [];
      for (const [customTipId, customTip] of Object.entries(PNPM_CUSTOM_TIPS)) {
        if (
          this.rushConfiguration.customTipsConfiguration.providedCustomTipsByTipId.has(
            customTipId as CustomTipId
          )
        ) {
          pnpmTips.push(customTip);
        }
      }

      const onPnpmStdoutChunk: ((chunk: string) => string | void) | undefined = (
        chunk: string
      ): string | void => {
        // Iterate over the supported custom tip metadata and try to match the chunk.
        if (pnpmTips.length > 0) {
          for (const { isMatch, tipId } of pnpmTips) {
            if (isMatch?.(chunk)) {
              tipIDsToBePrinted.add(tipId);
            }
          }
        }

        // Replace `pnpm approve-builds` with `rush-pnpm approve-builds` when running
        // `rush install` or `rush update` to instruct users to use the correct command
        const modifiedChunk: string = chunk.replace(
          /pnpm approve-builds/g,
          `rush-pnpm --subspace ${subspace.subspaceName} approve-builds`
        );

        // Return modified chunk if it was changed, otherwise return void to keep original
        return modifiedChunk !== chunk ? modifiedChunk : undefined;
      };
      try {
        await checkLockfile?.();
        await Utilities.executeCommandWithRetryAsync(
          {
            command: packageManagerFilename,
            args: installArgs,
            workingDirectory,
            environment: packageManagerEnv,
            ...executionOptions,
            suppressOutput: false,
            onStdoutStreamChunk: onPnpmStdoutChunk
          },
          this.options.maxInstallAttempts,
          async () => {
            await checkLockfile?.();
            if (this.rushConfiguration.isPnpm && recycleOnRetry) {
              this._terminal.writeWarningLine(`Deleting the "node_modules" folder`);
              // Leave the pnpm-store as is for the retry. This ensures that packages that have already
              // been downloaded need not be downloaded again, thereby potentially increasing the chances
              // of a subsequent successful install.
              this.#recycleNodeModulesFolder(commonNodeModulesFolder);
            }
          }
        );
      } finally {
        // The try-finally is to avoid the tips NOT being printed if the install fails.
        // NOT catching the error because we want to keep the other behaviors (i.e., the error will be caught and handle in upper layers).

        if (tipIDsToBePrinted.size > 0) {
          this._terminal.writeLine();
          for (const tipID of tipIDsToBePrinted) {
            this.rushConfiguration.customTipsConfiguration._showTip(this._terminal, tipID);
          }
        }
      }
    };

    const lockfile: PnpmShrinkwrapFile | undefined = await this.#getFilteredLockfileToValidateAsync(options);
    const installArgs: string[] = ['install'];
    this.pushConfigurationArgs(installArgs, options, subspace, !!lockfile);

    let checkLockfile: (() => Promise<void>) | undefined;
    if ((lockfile || this.#isFrozenRushInstall()) && installArgs.includes('--frozen-lockfile')) {
      // PNPM can reject a frozen lockfile that passes Rush's checks, for example after a settings change.
      // Even --lockfile-only probes the modules directory with a temporary file on PNPM 12. Keep that
      // probe away from the timestamp Rush uses to skip an unchanged install after a refusal.
      const filename: string = subspace.getTempShrinkwrapFilename();
      const original: Buffer | undefined = lockfile
        ? undefined
        : await FileSystem.readFileToBufferAsync(filename);
      await runPnpmAsync(
        [...installArgs, '--lockfile-only', '--ignore-scripts', '--config.modules-dir=.rush-preflight'],
        { recycleOnRetry: false }
      );
      if (lockfile) {
        // PNPM can't check excluded workspace targets outside common/temp, so install only the
        // requested projects against the lock that was just validated.
        checkLockfile = async () => {
          if (
            (await PnpmShrinkwrapFile.loadFromFileAsync(filename, { subspaceHasNoProjects: false }))?.hash !==
            lockfile.hash
          ) {
            throw new Error(`The PNPM lockfile changed during frozen validation: ${filename}`);
          }
        };
        await checkLockfile();
        installArgs.push('--ignore-manifest-check');
      } else if (original) {
        // --lockfile-only can reformat the file. The real frozen install must see the original input,
        // or Rush can mistake the check's changes for install drift and discard the success flag.
        await FileSystem.writeFileAsync(filename, original);
      }
    }
    if (this.rushConfiguration.isPnpm) {
      for (const arg of options.pnpmFilterArgumentValues) {
        installArgs.push('--filter', arg);
      }
    }
    return async () => {
      await runPnpmAsync(installArgs, { checkLockfile, recycleOnRetry: !options.resolutionOnly });
      await checkLockfile?.();
    };
  }

  /**
   * Runs "pnpm install" in the common folder.
   */
  protected async installAsync(cleanInstall: boolean, subspace: Subspace): Promise<void> {
    // A "beforeInstall" plugin hook runs after Rush validated the dependencies that the pnpmfiles add.
    await this.#checkValidatedPnpmfilesAsync?.();

    const packageManagerEnv: NodeJS.ProcessEnv =
      this.#validatedEnvironment ?? (await this.#getInstallEnvironmentAsync(subspace));
    const { configuration: experiments } = this.rushConfiguration.experimentsConfiguration;
    const twoPassUpdate: boolean =
      this.options.allowShrinkwrapUpdates && !!experiments.usePnpmLockfileOnlyThenFrozenLockfileForRushUpdate;
    const installAsync: () => Promise<void> =
      this.#validatedInstallAsync ??
      (await this.#preparePnpmInstallAsync(
        twoPassUpdate ? { ...this.options, onlyShrinkwrap: true } : this.options,
        packageManagerEnv
      ));

    const commonNodeModulesFolder: string = `${subspace.getSubspaceTempFolderPath()}/${RushConstants.nodeModulesFolderName}`;
    if (cleanInstall && FileSystem.exists(commonNodeModulesFolder)) {
      // eslint-disable-next-line no-console
      console.log('Deleting files from ' + commonNodeModulesFolder);
      this.#recycleNodeModulesFolder(commonNodeModulesFolder);
    }

    if (
      this.#checkProjectsAfterInstallAsync &&
      !this.#configDependencyHooks &&
      !this.#linkCheck?.previous &&
      !(await this.#loadsUserPnpmfilesAsync?.())
    ) {
      // The beforeInstall plugin left no pnpmfile that could change the projects.
      this.#checkProjectsAfterInstallAsync = undefined;
    }
    const linkCheck: PnpmPendingLinkCheck | undefined =
      this.#directLinks && this.#checkProjectsAfterInstallAsync ? this.#linkCheck : undefined;
    const { pnpmFilterArgumentValues, selectedProjects } = this.options;
    const installedProjectFolders: string[] = this.#directLinks
      ? subspace
          .getProjects()
          .filter((project) => !pnpmFilterArgumentValues.length || selectedProjects.has(project))
          .map((project) => project.projectFolder)
      : [];
    const runInstallAsync = async (): Promise<void> => {
      await installAsync();
      if (twoPassUpdate) {
        // The first invocation writes the lockfile needed for the frozen invocation.
        const frozenInstallAsync: () => Promise<void> = await this.#preparePnpmInstallAsync(
          { ...this.options, allowShrinkwrapUpdates: false },
          packageManagerEnv
        );
        await frozenInstallAsync();
      }
    };
    let addedLinks: ReadonlySet<string> | undefined;
    if (linkCheck) {
      addedLinks = await linkCheck.runAsync(runInstallAsync, installedProjectFolders, this._terminal);
    } else {
      await runInstallAsync();
    }

    // Ensure that node_modules folders exist after install, since the timestamps on these folders are used
    // to determine if the install can be skipped
    const projectNodeModulesFolders: string[] = [
      commonNodeModulesFolder,
      ...subspace.getProjects().map((project) => {
        return `${project.projectFolder}/${RushConstants.nodeModulesFolderName}`;
      })
    ];

    for (const nodeModulesFolder of projectNodeModulesFolders) {
      FileSystem.ensureFolder(nodeModulesFolder);
    }

    let check: ITransformedProjectsCheck | undefined;
    try {
      this.#checkInstalledPatches?.();
      check = await this.#checkProjectsAfterInstallAsync?.(packageManagerEnv);
      // "rush update" saves the lockfile that PNPM resolved with these hooks.
      this.#projectsChangedDuringInstall = !!check?.warnings.length;
      if (check?.warnings.length && !this.options.allowShrinkwrapUpdates) {
        this.reportShrinkwrapWarnings(check.warnings);
        this.reportOutdatedShrinkwrap(check.recommendFullUpdate);
        throw new AlreadyReportedError();
      }
    } catch (error) {
      // A rejected hook can't establish ownership of the wanted links. Use the installation snapshot.
      try {
        await this.#reconcileDirectLinksAsync(subspace, installedProjectFolders, addedLinks ?? new Set());
      } catch (cleanupError) {
        this._terminal.writeWarningLine(
          `Rush could not reconcile direct project links: ${(cleanupError as Error).message}`
        );
      }
      throw error;
    }
    await this.#reconcileDirectLinksAsync(subspace, installedProjectFolders);
    if (linkCheck && check) {
      const remaining: IPendingLinkCheck | undefined = linkCheck.previous
        ? await removeUndeclaredProjectLinksAfterInstallAsync(
            this.rushConfiguration,
            subspace,
            linkCheck.previous,
            check.dependencyNames,
            new Set(installedProjectFolders),
            this._terminal
          )
        : undefined;
      await linkCheck.finishAsync(remaining);
    }

    // eslint-disable-next-line no-console
    console.log('');
  }

  async #reconcileDirectLinksAsync(
    subspace: Subspace,
    installedProjectFolders: string[],
    addedByFailedInstall?: ReadonlySet<string>
  ): Promise<void> {
    if (!this.#directLinks && !this.#configDependencyHooks && !this.#checkInstalledPatches) {
      return;
    }
    const projects: readonly RushConfigurationProject[] = subspace.getProjects();
    const wanted: PnpmShrinkwrapFile | undefined = await PnpmShrinkwrapFile.loadFromFileAsync(
      subspace.getTempShrinkwrapFilename(),
      { subspaceHasNoProjects: projects.length === 0 }
    );
    if (this.#configDependencyHooks || this.#checkInstalledPatches) {
      this.pnpmConfigDependenciesHash = wanted?.environmentIntegrity;
    }
    if (wanted && this.#directLinks) {
      await this.#directLinks.reconcileAsync(
        this.rushConfiguration.rushJsonFolder,
        installedProjectFolders,
        wanted,
        !!this.#checkProjectsAfterInstallAsync &&
          semver.major(this.rushConfiguration.packageManagerToolVersion) === 10,
        addedByFailedInstall
      );
    }
  }

  #isFilteredLockfileCandidate(options: IInstallManagerOptions): boolean {
    return (
      this.rushConfiguration.isPnpm &&
      options.pnpmFilterArgumentValues.length > 0 &&
      !options.allowShrinkwrapUpdates &&
      !options.onlyShrinkwrap &&
      !options.resolutionOnly &&
      semver.satisfies(this.rushConfiguration.packageManagerToolVersion, '^12.15.0')
    );
  }

  #isFrozenRushInstall(): boolean {
    // Check the command, not the second (frozen) pass of a two-pass rush update.
    const { allowShrinkwrapUpdates, onlyShrinkwrap, resolutionOnly } = this.options;
    return (
      this.rushConfiguration.isPnpm &&
      !allowShrinkwrapUpdates &&
      !onlyShrinkwrap &&
      !resolutionOnly &&
      !!this.rushConfiguration.experimentsConfiguration.configuration.usePnpmFrozenLockfileForRushInstall
    );
  }

  async #getFilteredLockfileToValidateAsync(
    options: IInstallManagerOptions
  ): Promise<PnpmShrinkwrapFile | undefined> {
    if (!this.#isFilteredLockfileCandidate(options)) {
      return undefined;
    }

    const { subspace, selectedProjects } = options;
    const lockfile: PnpmShrinkwrapFile | undefined = await PnpmShrinkwrapFile.loadFromFileAsync(
      subspace.getTempShrinkwrapFilename(),
      { subspaceHasNoProjects: false }
    );
    if (!lockfile) {
      return undefined;
    }

    const workspaceRoot: string = subspace.getSubspaceTempFolderPath();
    const selected: Set<string> = new Set();
    for (const project of selectedProjects) {
      selected.add(lockfile.getImporterKeyByPath(workspaceRoot, project.projectFolder));
    }
    return lockfile.hasUnselectedWorkspaceLinks(selected) ? lockfile : undefined;
  }

  protected async postInstallAsync(subspace: Subspace): Promise<void> {
    // Grab the temp shrinkwrap, as this was the most recently completed install. It may also be
    // more up-to-date than the checked-in shrinkwrap since filtered installs are not written back.
    // Note that if there are no projects, or if we're in PNPM workspace mode and there are no
    // projects with dependencies, a lockfile won't be generated.
    const tempShrinkwrapFile: BaseShrinkwrapFile | undefined =
      await ShrinkwrapFileFactory.getShrinkwrapFileAsync({
        packageManager: this.rushConfiguration.packageManager,
        shrinkwrapFilePath: subspace.getTempShrinkwrapFilename(),
        subspaceHasNoProjects: subspace.getProjects().length === 0
      });

    if (tempShrinkwrapFile) {
      // Write or delete all project shrinkwraps related to the install
      await Async.forEachAsync(
        subspace.getProjects(),
        async (project) => {
          await tempShrinkwrapFile.getProjectShrinkwrap(project)?.updateProjectShrinkwrapAsync();
        },
        { concurrency: 10 }
      );
    } else if (this.rushConfiguration.isPnpm && this.rushConfiguration.pnpmOptions?.useWorkspaces) {
      // If we're in PNPM workspace mode and PNPM didn't create a shrinkwrap file,
      // there are no dependencies. Generate empty shrinkwrap files for all projects.
      await Async.forEachAsync(
        subspace.getProjects(),
        async (project) => {
          await BaseProjectShrinkwrapFile.saveEmptyProjectShrinkwrapFileAsync(project);
        },
        { concurrency: 10 }
      );
    } else {
      // This is an unexpected case
      throw new Error(
        'A shrinkwrap file does not exist after after successful installation. This probably indicates a ' +
          'bug in the package manager.'
      );
    }

    // If the splitWorkspaceCompatibility is enabled for subspaces, create symlinks to mimic the behaviour
    // of having the node_modules folder created directly in the project folder. This requires symlinking two categories:
    // 1) Symlink any packages that are declared to be publicly hoisted, such as by using public-hoist-pattern in .npmrc.
    //    This creates a symlink from <project_folder>/node_modules/<dependency> -> temp/<subspace_name>/node_modules/<dependency>
    // 2) Symlink any workspace packages that are declared in the temp folder, as some packages may expect these packages to exist
    //    in the node_modules folder.
    //    This creates a symlink from temp/<subspace_name>/node_modules/<workspace_dependency_name> -> <workspace_dependency_folder>
    if (
      this.rushConfiguration.subspacesFeatureEnabled &&
      this.rushConfiguration.subspacesConfiguration?.splitWorkspaceCompatibility
    ) {
      const tempNodeModulesPath: string = `${subspace.getSubspaceTempFolderPath()}/node_modules`;
      const modulesFilePath: string = `${tempNodeModulesPath}/${RushConstants.pnpmModulesFilename}`;
      if (
        subspace.subspaceName.startsWith('split_') &&
        subspace.getProjects().length === 1 &&
        (await FileSystem.existsAsync(modulesFilePath))
      ) {
        // Find the .modules.yaml file in the subspace temp/node_modules folder
        const modulesContent: string = await FileSystem.readFileAsync(modulesFilePath);
        const yaml: typeof import('js-yaml') = await import('js-yaml');
        const yamlContent: IPnpmModules = yaml.load(modulesContent, {
          filename: modulesFilePath
        }) as IPnpmModules;
        const { hoistedDependencies } = yamlContent;
        const subspaceProject: RushConfigurationProject = subspace.getProjects()[0];
        const projectNodeModulesPath: string = `${subspaceProject.projectFolder}/node_modules`;
        for (const value of Object.values(hoistedDependencies)) {
          for (const [filePath, type] of Object.entries(value)) {
            if (type === 'public') {
              if (Utilities.existsOrIsSymlink(`${projectNodeModulesPath}/${filePath}`)) {
                await FileSystem.deleteFolderAsync(`${projectNodeModulesPath}/${filePath}`);
              }
              // If we don't already have a symlink for this package, create one
              const parentDir: string = Utilities.trimAfterLastSlash(`${projectNodeModulesPath}/${filePath}`);
              await FileSystem.ensureFolderAsync(parentDir);
              await BaseLinkManager._createSymlinkAsync({
                linkTargetPath: `${tempNodeModulesPath}/${filePath}`,
                newLinkPath: `${projectNodeModulesPath}/${filePath}`,
                symlinkKind: SymlinkKind.Directory
              });
            }
          }
        }
      }

      // Look for any workspace linked packages anywhere in this subspace, symlink them from the temp node_modules folder.
      const subspaceDependencyProjects: Set<RushConfigurationProject> = new Set();
      for (const subspaceProject of subspace.getProjects()) {
        for (const dependencyProject of subspaceProject.dependencyProjects) {
          subspaceDependencyProjects.add(dependencyProject);
        }
      }
      for (const dependencyProject of subspaceDependencyProjects) {
        const symlinkToCreate: string = `${tempNodeModulesPath}/${dependencyProject.packageName}`;
        if (!Utilities.existsOrIsSymlink(symlinkToCreate)) {
          const parentFolder: string = Utilities.trimAfterLastSlash(symlinkToCreate);
          await FileSystem.ensureFolderAsync(parentFolder);
          await BaseLinkManager._createSymlinkAsync({
            linkTargetPath: dependencyProject.projectFolder,
            newLinkPath: symlinkToCreate,
            symlinkKind: SymlinkKind.Directory
          });
        }
      }
    }
    // TODO: Remove when "rush link" and "rush unlink" are deprecated
    await new FlagFile(
      subspace.getSubspaceTempFolderPath(),
      RushConstants.lastLinkFlagFilename,
      {}
    ).createAsync();
  }

  /**
   * Used when invoking the NPM tool.  Appends the common configuration options
   * to the command-line.
   */
  protected override pushConfigurationArgs(
    args: string[],
    options: IInstallManagerOptions,
    subspace: Subspace,
    validateFilteredLockfile: boolean = false
  ): void {
    super.pushConfigurationArgs(args, options, subspace, validateFilteredLockfile);

    // Add workspace-specific args
    if (this.rushConfiguration.isPnpm) {
      args.push('--recursive');
      args.push(
        semver.gte(this.rushConfiguration.packageManagerToolVersion, '12.0.0')
          ? '--config.link-workspace-packages=false'
          : '--link-workspace-packages=false'
      );

      if (process.stdout.isTTY) {
        // If we're on a TTY console and something else didn't set a `--reporter` parameter,
        // explicitly set the default reporter. This fixes an issue where, when the pnpm
        // output is being monitored to match custom tips, pnpm will detect a non-TTY
        // stdout stream and use the `append-only` reporter.
        //
        // See docs here: https://pnpm.io/cli/install#--reportername
        let includesReporterArg: boolean = false;
        for (const arg of args) {
          if (arg.startsWith('--reporter')) {
            includesReporterArg = true;
            break;
          }
        }

        if (!includesReporterArg) {
          args.push('--reporter', 'default');
        }
      }
    }
  }
}
