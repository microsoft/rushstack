// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import * as path from 'node:path';
import { createHash } from 'node:crypto';

import * as semver from 'semver';

import {
  FileSystem,
  FileConstants,
  AlreadyReportedError,
  Async,
  type IDependenciesMetaTable,
  Import,
  InternalError,
  Objects,
  Path,
  Sort
} from '@rushstack/node-core-library';
import {
  Colorize,
  ConsoleTerminalProvider,
  StringBufferTerminalProvider,
  Terminal
} from '@rushstack/terminal';

import { BaseInstallManager, getPnpmfileDigestAsync } from '../base/BaseInstallManager';
import type { IInstallManagerOptions } from '../base/BaseInstallManagerTypes';
import type { BaseShrinkwrapFile } from '../base/BaseShrinkwrapFile';
import { DependencySpecifier, DependencySpecifierType } from '../DependencySpecifier';
import {
  type PackageJsonDependency,
  type PackageJsonEditor,
  DependencyType,
  type PackageJsonDependencyMeta
} from '../../api/PackageJsonEditor';
import type { RushConfiguration } from '../../api/RushConfiguration';
import type { RushConfigurationProject } from '../../api/RushConfigurationProject';
import type { PnpmPackageManager } from '../../api/packageManager/PnpmPackageManager';
import { RushConstants } from '../RushConstants';
import { Utilities } from '../../utilities/Utilities';
import {
  InstallHelpers,
  type IPnpmLockfileSettingSources,
  type IResolvedPnpmSettings
} from './InstallHelpers';
import type { CommonVersionsConfiguration } from '../../api/CommonVersionsConfiguration';
import type { RepoStateFile } from '../RepoStateFile';
import { EnvironmentConfiguration, EnvironmentVariableNames } from '../../api/EnvironmentConfiguration';
import type { PnpmStoreLocation } from '../pnpm/PnpmOptionsConfiguration';
import { ShrinkwrapFileFactory } from '../ShrinkwrapFileFactory';
import { BaseProjectShrinkwrapFile } from '../base/BaseProjectShrinkwrapFile';
import { type CustomTipId, type ICustomTipInfo, PNPM_CUSTOM_TIPS } from '../../api/CustomTipsConfiguration';
import {
  createPnpmProjectTransformerAsync,
  getPnpmLinkTarget,
  PnpmShrinkwrapFile,
  type TransformPnpmProject
} from '../pnpm/PnpmShrinkwrapFile';
import { PnpmLockfileEditor, type IPnpmYamlCodec } from '../pnpm/PnpmLockfileEditor';
import {
  getPnpmfileShimName,
  getPnpmInstallSettingsAsync,
  getPnpmLinkExclusionAsync,
  getRealFolder,
  isPnpmfileSetting,
  isPnpmPlugin,
  isUserPnpmfile,
  mayDefineUpdateConfigHookAsync,
  resolvePnpmfilePath,
  usesNpmrcAutoInstallPeers,
  type IPnpmInstallSettings,
  type PnpmLinkExclusion
} from '../pnpm/PnpmLinkExclusion';
import { hasReorderedOverrides, PnpmOverrides, type ResolvePnpmOverride } from '../pnpm/PnpmOverrides';
import { getProjectDependencySpecifier, tryGetProjectDependency } from '../pnpm/ProjectDependencySpecifier';
import type { Subspace } from '../../api/Subspace';
import { BaseLinkManager, SymlinkKind } from '../base/BaseLinkManager';
import { FlagFile } from '../../api/FlagFile';
import { Stopwatch } from '../../utilities/Stopwatch';
import { checkExternalVirtualStoreLayoutAsync } from '../pnpm/checkExternalVirtualStoreLayout';
import { PnpmDirectLinks } from '../pnpm/PnpmDirectLinks';
import { getEffectivePnpmCatalogs, type PnpmCatalogs } from '../pnpm/EffectivePnpmOptions';
import {
  tryGetPnpmCatalogVersion,
  tryParsePnpmCatalogName,
  tryResolvePnpmCatalogReference
} from '../pnpm/PnpmCatalogReference';
import { SubspacePnpmfileConfiguration } from '../pnpm/SubspacePnpmfileConfiguration';

// PNPM 11+ loads this file instead of the generated .pnpmfile.cjs shim when both exist.
const ESM_PNPMFILE_FILENAME: '.pnpmfile.mjs' = '.pnpmfile.mjs';
const ini: typeof import('ini') = Import.lazy('ini', require);

export interface IPnpmModules {
  hoistedDependencies: { [dep in string]: { [depPath in string]: string } };
}

interface ICatalogEntryReference {
  catalogName: string;
  name: string;
}

/**
 * Returns the dependencies that the lockfile resolved from a catalog for a project.
 */
function getLockfileCatalogReferences(
  shrinkwrapFile: PnpmShrinkwrapFile,
  subspace: Subspace,
  project: RushConfigurationProject
): ICatalogEntryReference[] {
  const importerKey: string = shrinkwrapFile.getImporterKeyByPath(
    subspace.getSubspaceTempFolderPath(),
    project.projectFolder
  );
  const references: ICatalogEntryReference[] = [];
  for (const [name, specifier] of Object.entries(shrinkwrapFile.getImporter(importerKey)?.specifiers ?? {})) {
    const catalogName: string | undefined = tryParsePnpmCatalogName(specifier);
    if (catalogName !== undefined) {
      references.push({ catalogName, name });
    }
  }
  return references;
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

  if (semver.lt(pnpmVersion, '10.12.1')) {
    throw new Error(
      `Your version of PNPM (${pnpmVersion}) doesn't support the ` +
        `${EnvironmentVariableNames.RUSH_PNPM_ENABLE_GLOBAL_VIRTUAL_STORE} environment variable. ` +
        'Unset this environment variable or upgrade to PNPM 10.12.1 or newer.'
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
  #validatedEnvironment: NodeJS.ProcessEnv | undefined;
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

    await super.doInstallAsync();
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
    validateAfterHookAsync?: () => Promise<void>;
  }> {
    // Block use of the RUSH_TEMP_FOLDER environment variable
    if (EnvironmentConfiguration.rushTempFolderOverride !== undefined) {
      throw new Error(
        'The RUSH_TEMP_FOLDER environment variable is not compatible with workspace installs. If attempting ' +
          'to move the PNPM store path, see the `RUSH_PNPM_STORE_PATH` environment variable.'
      );
    }

    const { fullUpgrade, allowShrinkwrapUpdates, variant } = this.options;

    const pnpmVersion: string = this.rushConfiguration.packageManagerToolVersion;
    const pnpmMajor: number = semver.major(pnpmVersion);
    if (
      this.rushConfiguration.isPnpm &&
      pnpmMajor >= 8 &&
      pnpmMajor <= 12 &&
      // The global virtual store is shared with other checkouts and isn't laid out like a local one.
      !EnvironmentConfiguration.enablePnpmGlobalVirtualStore &&
      !this.options.checkOnly &&
      !this.options.onlyShrinkwrap &&
      !this.options.resolutionOnly
    ) {
      const links: PnpmDirectLinks = new PnpmDirectLinks(subspace.getSubspaceTempFolderPath());
      // Track filtered installs across branch switches too. A later filtered install can replace
      // lock.yaml without touching the links in projects installed by the previous one.
      if (
        pnpmMajor === 12 ||
        this.options.pnpmFilterArgumentValues.length ||
        (await links.hasReceiptAsync())
      ) {
        this.#directLinks = links;
        // BaseInstallManager removes the installed lockfile after preparation for `rush update --full`.
        await links.capturePreviousInstallAsync(subspace.getProjects());
      }
    }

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

    if (
      shrinkwrapFile?.hasOutdatedConfigDependencies(
        workspaceFile.additionalSettings?.configDependencies,
        pnpmVersion,
        { rushConfiguration: this.rushConfiguration, subspace, npmrcText }
      )
    ) {
      shrinkwrapWarnings.push('The configDependencies setting does not match the current shrinkwrap.');
      shrinkwrapIsUpToDate = false;
    }

    // For pnpm package manager, we need to handle dependenciesMeta changes in package.json. See more: https://pnpm.io/package_json#dependenciesmeta
    // If dependenciesMeta settings is different between package.json and pnpm-lock.yaml, then shrinkwrapIsUpToDate return false.
    // Build a object for dependenciesMeta settings in projects' package.json
    // key is the package path, value is the dependenciesMeta info for that package
    const expectedDependenciesMetaByProjectRelativePath: Record<string, IDependenciesMetaTable> = {};
    const commonTempFolder: string = subspace.getSubspaceTempFolderPath();
    const rushJsonFolder: string = this.rushConfiguration.rushJsonFolder;
    // get the relative path from common temp folder to repo root folder
    const relativeFromTempFolderToRootFolder: string = path.relative(commonTempFolder, rushJsonFolder);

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

    // Write the common package.json using the "pnpm" field derived above.
    await InstallHelpers.generateCommonPackageJsonAsync(subspace, undefined, pnpmSettings);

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

    // The pnpm-workspace.yaml settings were already populated by resolvePnpmSettings, and the
    // workspace packages were added in the loop above. Save the generated workspace file. Don't
    // update the file timestamp unless the content has changed, since "rush install" considers it.
    await workspaceFile.saveAsync(workspaceFile.workspaceFilename, { onlyIfChanged: true });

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
    const tempFolder: string = subspace.getSubspaceTempFolderPath();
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
    const shimName: string | undefined = globalPnpmfile && getPnpmfileShimName(globalPnpmfile, tempFolder);
    const userPnpmfile: string | undefined = ignorePnpmfile || shimName ? undefined : globalPnpmfile;
    const subspaceShimDisabled: boolean =
      this.rushConfiguration.subspacesFeatureEnabled &&
      (ignorePnpmfile || shimName !== RushConstants.pnpmfileGlobalFilename);
    const linkExclusion: PnpmLinkExclusion | undefined = await getPnpmLinkExclusionAsync(
      this.rushConfiguration,
      subspace,
      npmrcText ?? '',
      this._terminal,
      { globalPnpmfile: userPnpmfile }
    );
    if (shrinkwrapFile?.isLinkExclusionModified(linkExclusion)) {
      shrinkwrapWarnings.push('The excludeLinksFromLockfile setting does not match the current shrinkwrap.');
      shrinkwrapIsUpToDate = false;
    }
    const excludeLinksFromLockfile: boolean =
      shrinkwrapFile?.getEffectiveLinkExclusion(linkExclusion) ?? !!linkExclusion;
    // A global readPackage hook can change only transitive edges. Save those changes on update too.
    const refreshPnpmfile: boolean = await this.trackPnpmfileAsync(
      userPnpmfile,
      pnpmfileInputDigests.files,
      shrinkwrapFile?.hash
    );
    if (refreshPnpmfile && (allowShrinkwrapUpdates || this.options.checkOnly)) {
      if (this.options.checkOnly) {
        shrinkwrapWarnings.push('The dependencies were not resolved with the current global pnpmfile.');
      }
      shrinkwrapIsUpToDate = false;
    }
    const checkValidatedPnpmfilesAsync = async (): Promise<IPnpmInstallSettings> => {
      // A "beforeInstall" plugin hook can also edit the .npmrc file that BaseInstallManager generated.
      let currentNpmrcText: string | undefined;
      try {
        currentNpmrcText = await FileSystem.readFileAsync(`${tempFolder}/.npmrc`);
      } catch (error) {
        if (!FileSystem.isNotExistError(error)) {
          throw error;
        }
      }
      // Report why settings changed, for example if PNPM ignores an .npmrc file with an undefined variable.
      const warnings: StringBufferTerminalProvider = new StringBufferTerminalProvider();
      const currentSettings: IPnpmInstallSettings = await getPnpmInstallSettingsAsync(
        this.rushConfiguration,
        subspace,
        currentNpmrcText ?? '',
        new Terminal(warnings)
      );
      const changedInputs: string[] = getChangedPnpmfileInputs(
        pnpmfileInputDigests,
        await getPnpmfileInputDigestsAsync(
          this.rushConfiguration,
          subspace,
          variant,
          currentSettings,
          currentNpmrcText
        )
      );
      if (changedInputs.length > 0) {
        // Warnings that Rush already reported, such as for a user .npmrc file with an undefined variable,
        // didn't cause the change.
        const causes: string[] = getWarningLines(warnings).filter((warning) => !initialWarnings.has(warning));
        throw new Error(
          'PNPM settings or pnpmfiles changed after Rush checked the dependencies, ' +
            'for example in a "beforeInstall" plugin hook:\n' +
            changedInputs.map((input) => `  ${input}\n`).join('') +
            causes.map((cause) => `${cause}\n`).join('') +
            'Change them before running "rush install" or "rush update".'
        );
      }
      return currentSettings;
    };
    this.#checkValidatedPnpmfilesAsync = checkValidatedPnpmfilesAsync;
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
    const transformProject: TransformPnpmProject = await createPnpmProjectTransformerAsync(
      this.rushConfiguration,
      subspace,
      variant,
      installSettings
    );
    let projectsByRealFolder: Map<string, RushConfigurationProject> | undefined;
    // PNPM resolves the manifests after the pnpmfile hooks change them. The filtered-update check uses them too.
    const editors: Map<RushConfigurationProject, PackageJsonEditor> = new Map();
    for (const rushProject of subspace.getProjects()) {
      // Validate the same post-hook dependencies even for "update --full" or a missing importer.
      const editor: PackageJsonEditor = await transformProject(rushProject);
      editors.set(rushProject, editor);
      const resolveOverride: ResolvePnpmOverride = overrides.forProject(editor, catalogs);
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
        throw new AlreadyReportedError();
      };

      for (const dependency of [...editor.dependencyList, ...editor.devDependencyList]) {
        const { name, version, dependencyType } = dependency;
        const catalogVersion: string | undefined = getCatalogVersion(dependency);
        const declared: string = catalogVersion ?? version;
        const declaredLink: boolean = declared.startsWith('link:');
        // The subspace shim also rewrites direct npm aliases, but not optional or catalog npm aliases.
        const checkSubspaceTarget: boolean =
          subspaceShimDisabled &&
          dependencyType !== DependencyType.Peer &&
          (declared.startsWith('workspace:') ||
            (dependencyType !== DependencyType.Optional && version.startsWith('npm:')));
        const override: string | undefined =
          hasLinkOverrides || declaredLink || checkSubspaceTarget ? resolveOverride(dependency) : undefined;
        if (!declaredLink && !override?.startsWith('link:') && !checkSubspaceTarget) {
          continue;
        }
        // PNPM 12 can install a manifest link on disk even when it omits the importer entry.
        const fallbackLink: boolean =
          declaredLink &&
          pnpmMajor >= 12 &&
          dependencyType !== DependencyType.Peer &&
          (catalogVersion === undefined || semver.gte(pnpmVersion, '12.23.0'));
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
        if (checkSubspaceTarget && override === undefined) {
          const target: RushConfigurationProject | undefined = tryGetProjectDependency(
            rushProject,
            name,
            version
          );
          if (target && target.subspace !== subspace) {
            throw new Error(
              `Rush's global pnpmfile subspace shim is required for "${rushProject.packageName}" to depend on ` +
                `"${target.packageName}" in subspace "${target.subspace.subspaceName}". ` +
                'Remove "ignorePnpmfile" and any "globalPnpmfile" override, including PNPM_CONFIG_GLOBAL_PNPMFILE.'
            );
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
          recommendFullUpdate = true;
          shrinkwrapWarnings.push(
            `The "link:" dependency "${invalidLink}" of project "${rushProject.packageName}" ` +
              'has a non-link resolution in the shrinkwrap.'
          );
        } else {
          shrinkwrapWarnings.push(
            `Dependencies of project "${rushProject.packageName}" do not match the current shrinkwrap.`
          );
        }
        shrinkwrapIsUpToDate = false;
      }
    }
    if (recommendFullUpdate && allowShrinkwrapUpdates) {
      shrinkwrapWarnings.push('If PNPM retains the non-link resolution, run "rush update --full".');
    }

    this.#validatedEnvironment = undefined;
    const needsUpdate: boolean = !shrinkwrapIsUpToDate || this.options.recheckShrinkwrap;
    if (allowShrinkwrapUpdates && needsUpdate) {
      // Rush saves the lockfile from this update, so refuse before PNPM changes the installation.
      this.#validateFilteredUpdate(
        subspace,
        shrinkwrapFile,
        editors,
        catalogs,
        catalogsChanged,
        !!injectedHash && injectedInputsChanged
      );
    }
    const validateLockfileSettings: boolean =
      allowShrinkwrapUpdates &&
      pnpmMajor >= 9 &&
      (catalogsChanged ||
        injectedInputsChanged ||
        // Every stale update needs PNPM to rewrite the lockfile. Otherwise, the temporary copy of the
        // committed lockfile passes the missing-output check and Rush keeps the stale lockfile.
        (needsUpdate && (subspace.getProjects().length > 0 || !!(catalogsHash || injectedHash))));
    if (validateLockfileSettings) {
      // Check before BaseInstallManager replaces the temporary lockfiles. Injected catalog ranges aren't in
      // the consumer's lockfile, and a compatible edit may legitimately keep it byte-identical.
      await this.#validateEffectiveLockfileSettingsAsync(subspace, !installSettings.ignorePnpmfile);
    }
    let validateAfterHookAsync: (() => Promise<void>) | undefined;
    if (this.options.beforeInstallAsync) {
      validateAfterHookAsync = async () => {
        const currentSettings: IPnpmInstallSettings = await checkValidatedPnpmfilesAsync();
        this.#checkValidatedPnpmfilesAsync = undefined;
        if (validateLockfileSettings && needsUpdate) {
          this.#validatedEnvironment = await this.#validateEffectiveLockfileSettingsAsync(
            subspace,
            !currentSettings.ignorePnpmfile
          );
        }
      };
    }
    return { shrinkwrapIsUpToDate, shrinkwrapWarnings, recommendFullUpdate, validateAfterHookAsync };
  }

  #getPackageManagerEnvironment(subspace: Subspace): NodeJS.ProcessEnv {
    return InstallHelpers.getPackageManagerEnvironment(this.rushConfiguration, {
      ...this.options,
      npmrcFolder: subspace.getSubspaceTempFolderPath()
    });
  }

  /**
   * Rush projects are outside the PNPM workspace root, so before PNPM 12, a filtered PNPM install only
   * resolves the selected projects. It doesn't update the other projects that use a changed catalog entry
   * or the injected dependencies of the other projects, and PNPM before 11.28.6 also removes the lockfile
   * catalog entries that only the other projects use. PNPM 12 updates them. Like PNPM 11, prereleases of
   * PNPM 12 are checked, which can only refuse an update unnecessarily.
   */
  #validateFilteredUpdate(
    subspace: Subspace,
    shrinkwrapFile: PnpmShrinkwrapFile | undefined,
    editors: ReadonlyMap<RushConfigurationProject, PackageJsonEditor>,
    catalogs: PnpmCatalogs | undefined,
    catalogsChanged: boolean,
    injectedInputsChanged: boolean
  ): void {
    const { pnpmFilterArgumentValues, selectedProjects, variant } = this.options;
    const pnpmVersion: string = this.rushConfiguration.packageManagerToolVersion;
    if (
      !this.rushConfiguration.isPnpm ||
      !shrinkwrapFile ||
      !pnpmFilterArgumentValues.length ||
      semver.gte(pnpmVersion, '12.0.0')
    ) {
      return;
    }

    const variantParameter: string = variant ? ` --variant ${variant}` : '';
    const advice: string =
      `Run "rush update --subspace ${subspace.subspaceName}${variantParameter}", or run ` +
      `"rush update${variantParameter}" without selecting projects.`;
    // Like pushConfigurationArgs(), which passes the "autoInstallPeers" setting of pnpm-config.json. If only
    // .npmrc enables "auto-install-peers", PNPM decides, and ignoring the peer dependencies of the selected
    // projects can only refuse an update unnecessarily.
    const autoInstallPeers: boolean = this.rushConfiguration.pnpmOptions.autoInstallPeers === true;
    const selectedEntries: Set<string> = new Set();
    const unselectedReferences: (ICatalogEntryReference & {
      project: RushConfigurationProject;
      isInLockfile: boolean;
    })[] = [];
    for (const project of subspace.getProjects()) {
      const isSelected: boolean = selectedProjects.has(project);
      const { dependencyList, devDependencyList } = editors.get(project)!;
      // Like PNPM, a regular or optional dependency replaces a dev dependency on the same package. With
      // "auto-install-peers", PNPM installs a peer dependency like a regular dependency, unless the project
      // also has another kind of dependency on that package.
      const specifiers: Map<string, string> = new Map();
      for (const { name, version, dependencyType } of [...devDependencyList, ...dependencyList]) {
        if (dependencyType !== DependencyType.Peer) {
          specifiers.set(name, version);
        }
      }
      for (const { name, version, dependencyType } of dependencyList) {
        if (autoInstallPeers && dependencyType === DependencyType.Peer && !specifiers.has(name)) {
          specifiers.set(name, version);
        }
      }
      for (const [name, version] of specifiers) {
        const catalogName: string | undefined = tryParsePnpmCatalogName(version);
        if (catalogName === undefined) {
          continue;
        } else if (isSelected) {
          selectedEntries.add(`${catalogName}\0${name}`);
        } else {
          unselectedReferences.push({ project, catalogName, name, isInLockfile: false });
        }
      }
      if (!isSelected) {
        // PNPM 11.28.6 and newer keep the catalog entries that the lockfile uses for unselected projects.
        for (const reference of getLockfileCatalogReferences(shrinkwrapFile, subspace, project)) {
          unselectedReferences.push({ project, ...reference, isInLockfile: true });
        }
      }
    }

    const dropsEntries: boolean = semver.lt(pnpmVersion, '11.28.6');
    for (const { project, catalogName, name, isInLockfile } of unselectedReferences) {
      const recordedSpecifier: string | undefined = shrinkwrapFile.tryGetCatalogSpecifier(catalogName, name);
      if (recordedSpecifier === undefined) {
        // Like hasOutdatedCatalogs(), ignore the entries that PNPM didn't record, such as overridden ones.
        // A filtered update with PNPM before 11.28.6 removed the entries that only unselected projects use.
        // PNPM doesn't always add them again, even for a full update, so only refuse if they could be outdated.
        // Repo state only has a hash of all catalogs, so any catalog change counts, even a reordering.
        if (!isInLockfile || !catalogsChanged) {
          continue;
        }
        throw new Error(
          `The PNPM catalogs changed, and project "${project.packageName}", which uses the "${name}" entry ` +
            `of the "${catalogName}" PNPM catalog, is not selected. The lockfile doesn't record that entry, so ` +
            `with PNPM ${pnpmVersion}, a filtered "rush update" could leave that project out of date. ${advice} ` +
            'If later catalog changes still stop filtered updates, run ' +
            `"rush update --full --subspace ${subspace.subspaceName}${variantParameter}", which records that ` +
            'entry again but also upgrades the other dependencies of the subspace.'
        );
      }

      if (recordedSpecifier !== tryGetPnpmCatalogVersion(catalogs, catalogName, name)) {
        throw new Error(
          `The "${name}" entry of the "${catalogName}" PNPM catalog changed, but project ` +
            `"${project.packageName}", which uses it, is not selected. With PNPM ${pnpmVersion}, a filtered ` +
            `"rush update" would leave that project out of date. ${advice}`
        );
      }
      if (dropsEntries && !selectedEntries.has(`${catalogName}\0${name}`)) {
        throw new Error(
          `Project "${project.packageName}" uses the "${name}" entry of the "${catalogName}" PNPM catalog ` +
            `but is not selected. With PNPM ${pnpmVersion}, a filtered "rush update" would remove that entry ` +
            `from the lockfile. ${advice}`
        );
      }
    }

    if (!injectedInputsChanged) {
      return;
    }

    // Repo state records one hash for all injected dependencies of the subspace, so it doesn't show which
    // projects they affect. Like getPackageJsonInjectedDependenciesHash(), only count workspace projects.
    const { subspaceProjects } = SubspacePnpmfileConfiguration.getSubspacePnpmfileShimSettings(
      this.rushConfiguration,
      subspace,
      variant
    );
    for (const project of subspace.getProjects()) {
      if (selectedProjects.has(project)) {
        continue;
      }
      for (const dependencyName of subspaceProjects[project.packageName]?.injectedDependencies ?? []) {
        const dependencyProject: RushConfigurationProject | undefined = tryGetProjectDependency(
          project,
          dependencyName
        );
        if (dependencyProject && project.dependencyProjects.has(dependencyProject)) {
          throw new Error(
            `The package manifests or catalogs of injected dependencies changed, but project ` +
              `"${project.packageName}", which has injected dependencies, is not selected. With PNPM ` +
              `${pnpmVersion}, a filtered "rush update" would leave its injected dependencies out of date. ` +
              advice
          );
        }
      }
    }
  }

  /**
   * Verifies that PNPM will write the shared workspace lockfile, using the environment that the
   * installation will use. The effective configuration is not printed, since it can contain credentials.
   * This check must not change the installation: if it fails before a beforeInstall hook runs, Rush keeps the
   * previous installation flag.
   * @param loadsPnpmfiles - Whether PNPM loads pnpmfiles, so that Rush may load them to inspect their hooks
   */
  async #validateEffectiveLockfileSettingsAsync(
    subspace: Subspace,
    loadsPnpmfiles: boolean
  ): Promise<NodeJS.ProcessEnv> {
    const workingDirectory: string = subspace.getSubspaceTempFolderPath();
    const environment: NodeJS.ProcessEnv = this.#getPackageManagerEnvironment(subspace);
    const pnpmVersion: string = this.rushConfiguration.packageManagerToolVersion;
    const pnpmMajor: number = semver.major(pnpmVersion);
    const workspaceSettings: Record<string, unknown> = await readWorkspaceSettingsAsync(
      `${workingDirectory}/${RushConstants.pnpmWorkspaceFileName}`
    );
    if (
      pnpmMajor === 10 &&
      semver.gte(pnpmVersion, '10.8.0') &&
      (await hasPackageJsonConfigDependenciesAsync(`${workingDirectory}/${FileConstants.PackageJson}`))
    ) {
      throw new Error(
        `PNPM ${pnpmVersion} installs the "configDependencies" in the "pnpm" field of package.json when Rush ` +
          `reads its .npmrc settings. Specify them in "pnpmWorkspaceSettings" instead of ` +
          `"unsupportedPackageJsonSettings" in pnpm-config.json.`
      );
    }
    // PNPM 9 to 11 load the pnpmfiles even for "pnpm config list", and PNPM 10 and 11 run their "updateConfig"
    // hooks before Rush can reject them. The ignore-pnpmfile setting prevents that but still reports the
    // pnpmfile settings. These versions reject the --ignore-pnpmfile option for this command.
    // PNPM 10 and 11 also install the config dependencies from pnpm-workspace.yaml. Clearing them doesn't
    // change the other reported settings.
    const configArgs: string[] = [
      '--config.ignore-pnpmfile=true',
      ...(pnpmMajor === 10 || pnpmMajor === 11 ? ['--config.config-dependencies='] : [])
    ];
    const settings: Record<string, unknown> = await this.#getPnpmConfigAsync(
      workingDirectory,
      environment,
      configArgs
    );
    let sources: IPnpmLockfileSettingSources | undefined;
    if (pnpmMajor <= 10) {
      // PNPM 9 and 10 read some lockfile settings only from .npmrc files and environment variables, and
      // others only from pnpm-workspace.yaml. Read both, since a beforeInstall hook can edit either source.
      sources = {
        npmrcSettings: await this.#getPnpmConfigAsync(workingDirectory, environment, [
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
    const hookSources: string[] = await getUpdateConfigHookSourcesAsync(
      pnpmVersion,
      settings,
      workspaceSettings,
      workingDirectory,
      // Don't load a pnpmfile that PNPM ignores, since it may require a config dependency that isn't installed.
      loadsPnpmfiles ? environment : undefined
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

  async #getPnpmConfigAsync(
    workingDirectory: string,
    environment: NodeJS.ProcessEnv,
    extraArgs: string[] = []
  ): Promise<Record<string, unknown>> {
    const args: string[] = ['config', 'list', '--json', ...extraArgs];
    const command: string = `pnpm ${args.join(' ')}`;
    const { stdout, exitCode } = await Utilities.executeCommandAndCaptureOutputAsync({
      command: this.rushConfiguration.packageManagerToolFilename,
      args,
      workingDirectory,
      environment,
      ...InstallHelpers.getPackageManagerExecutionOptions(this.rushConfiguration),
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

  protected override async canSkipInstallAsync(
    lastModifiedDate: Date,
    subspace: Subspace,
    variant: string | undefined
  ): Promise<boolean> {
    if (!(await super.canSkipInstallAsync(lastModifiedDate, subspace, variant))) {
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

  /**
   * Runs "pnpm install" in the common folder.
   */
  protected async installAsync(cleanInstall: boolean, subspace: Subspace): Promise<void> {
    // A "beforeInstall" plugin hook runs after Rush validated the dependencies that the pnpmfiles add.
    await this.#checkValidatedPnpmfilesAsync?.();

    // Example: "C:\MyRepo\common\temp\npm-local\node_modules\.bin\npm"
    const packageManagerFilename: string = this.rushConfiguration.packageManagerToolFilename;

    const packageManagerEnv: NodeJS.ProcessEnv =
      this.#validatedEnvironment ?? this.#getPackageManagerEnvironment(subspace);
    const executionOptions: ReturnType<typeof InstallHelpers.getPackageManagerExecutionOptions> =
      InstallHelpers.getPackageManagerExecutionOptions(this.rushConfiguration);
    if (ConsoleTerminalProvider.supportsColor) {
      packageManagerEnv.FORCE_COLOR = '1';
    }

    const commonNodeModulesFolder: string = `${subspace.getSubspaceTempFolderPath()}/${RushConstants.nodeModulesFolderName}`;

    if (this.#directLinks && semver.major(this.rushConfiguration.packageManagerToolVersion) === 12) {
      const workingDirectory: string = subspace.getSubspaceTempFolderPath();
      await checkExternalVirtualStoreLayoutAsync(workingDirectory, (key) =>
        Utilities.executeCommandAndCaptureOutputAsync({
          command: packageManagerFilename,
          args: ['config', 'get', '--json', key],
          workingDirectory,
          environment: packageManagerEnv,
          ...executionOptions
        })
      );
    }

    // Is there an existing "node_modules" folder to consider?
    if (FileSystem.exists(commonNodeModulesFolder)) {
      // Should we delete the entire "node_modules" folder?
      if (cleanInstall) {
        // YES: Delete "node_modules"

        // Explain to the user why we are hosing their node_modules folder
        // eslint-disable-next-line no-console
        console.log('Deleting files from ' + commonNodeModulesFolder);

        this.installRecycler.moveFolder(commonNodeModulesFolder);

        Utilities.createFolderWithRetry(commonNodeModulesFolder);
      }
    }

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
          Colorize.bold(
            `Running "${this.rushConfiguration.packageManager} install" in` +
              ` ${subspace.getSubspaceTempFolderPath()}`
          ) +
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
            workingDirectory: subspace.getSubspaceTempFolderPath(),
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
              this.installRecycler.moveFolder(commonNodeModulesFolder);

              // Leave the pnpm-store as is for the retry. This ensures that packages that have already
              // been downloaded need not be downloaded again, thereby potentially increasing the chances
              // of a subsequent successful install.

              Utilities.createFolderWithRetry(commonNodeModulesFolder);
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

    const doInstallInternalAsync = async (options: IInstallManagerOptions): Promise<void> => {
      const lockfile: PnpmShrinkwrapFile | undefined =
        await this.#getFilteredLockfileToValidateAsync(options);
      const installArgs: string[] = ['install'];
      this.pushConfigurationArgs(installArgs, options, subspace, !!lockfile);

      let checkLockfile: (() => Promise<void>) | undefined;
      if (lockfile && installArgs.includes('--frozen-lockfile')) {
        // PNPM can't check excluded workspace targets outside common/temp. Validate with all
        // manifests visible, then install only the requested projects against that same lock.
        // The validation doesn't touch node_modules, so a retry must not recycle a reusable installation.
        await runPnpmAsync([...installArgs, '--lockfile-only', '--ignore-scripts'], {
          recycleOnRetry: false
        });
        checkLockfile = async () => {
          const filename: string = subspace.getTempShrinkwrapFilename();
          if (
            (await PnpmShrinkwrapFile.loadFromFileAsync(filename, { subspaceHasNoProjects: false }))?.hash !==
            lockfile.hash
          ) {
            throw new Error(`The PNPM lockfile changed during frozen validation: ${filename}`);
          }
        };
        installArgs.push('--ignore-manifest-check');
      }
      if (this.rushConfiguration.isPnpm) {
        for (const arg of options.pnpmFilterArgumentValues) {
          installArgs.push('--filter', arg);
        }
      }
      await runPnpmAsync(installArgs, { checkLockfile });
      await checkLockfile?.();
    };

    const { configuration: experiments } = this.rushConfiguration.experimentsConfiguration;
    if (
      this.options.allowShrinkwrapUpdates &&
      experiments.usePnpmLockfileOnlyThenFrozenLockfileForRushUpdate
    ) {
      await doInstallInternalAsync({
        ...this.options,
        onlyShrinkwrap: true
      });

      await doInstallInternalAsync({
        ...this.options,
        allowShrinkwrapUpdates: false
      });
    } else {
      await doInstallInternalAsync(this.options);
    }

    // If all attempts fail we just terminate. No special handling needed.

    if (this.#directLinks) {
      const projects: readonly RushConfigurationProject[] = subspace.getProjects();
      const wanted: PnpmShrinkwrapFile | undefined = await PnpmShrinkwrapFile.loadFromFileAsync(
        subspace.getTempShrinkwrapFilename(),
        { subspaceHasNoProjects: projects.length === 0 }
      );
      if (wanted) {
        const { pnpmFilterArgumentValues, selectedProjects } = this.options;
        await this.#directLinks.reconcileAsync(
          this.rushConfiguration.rushJsonFolder,
          projects
            .filter((project) => !pnpmFilterArgumentValues.length || selectedProjects.has(project))
            .map((project) => project.projectFolder),
          wanted
        );
      }
    }

    // Ensure that node_modules folders exist after install, since the timestamps on these folders are used
    // to determine if the install can be skipped
    const projectNodeModulesFolders: string[] = [
      `${subspace.getSubspaceTempFolderPath()}/${RushConstants.nodeModulesFolderName}`,
      ...this.rushConfiguration.projects.map((project) => {
        return `${project.projectFolder}/${RushConstants.nodeModulesFolderName}`;
      })
    ];

    for (const nodeModulesFolder of projectNodeModulesFolders) {
      FileSystem.ensureFolder(nodeModulesFolder);
    }

    // eslint-disable-next-line no-console
    console.log('');
  }

  async #getFilteredLockfileToValidateAsync(
    options: IInstallManagerOptions
  ): Promise<PnpmShrinkwrapFile | undefined> {
    const { subspace, selectedProjects, pnpmFilterArgumentValues } = options;
    if (
      !this.rushConfiguration.isPnpm ||
      !pnpmFilterArgumentValues.length ||
      options.allowShrinkwrapUpdates ||
      options.onlyShrinkwrap ||
      options.resolutionOnly ||
      !semver.satisfies(this.rushConfiguration.packageManagerToolVersion, '^12.15.0')
    ) {
      return undefined;
    }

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

/**
 * Source: https://github.com/pnpm/pnpm/blob/ba9409ffcef0c36dc1b167d770a023c87444822d/pkg-manager/core/src/install/index.ts#L821-L824
 */
function createObjectChecksumLegacy(obj: Record<string, unknown>): string {
  const s: string = JSON.stringify(Sort.sortKeys(obj));
  return createHash('md5').update(s).digest('hex');
}

/**
 * Source: https://github.com/pnpm/pnpm/blob/bdbd31aa4fa6546d65b6eee50a79b51879340d40/crypto/object-hasher/src/index.ts#L8-L12
 */
const defaultOptions: import('object-hash').NormalOption = {
  respectType: false,
  algorithm: 'sha256',
  encoding: 'base64'
};

/**
 * https://github.com/pnpm/pnpm/blob/bdbd31aa4fa6546d65b6eee50a79b51879340d40/crypto/object-hasher/src/index.ts#L21-L26
 */
const withSortingOptions: import('object-hash').NormalOption = {
  ...defaultOptions,
  unorderedArrays: true,
  unorderedObjects: true,
  unorderedSets: true
};

/**
 * Source: https://github.com/pnpm/pnpm/blob/bdbd31aa4fa6546d65b6eee50a79b51879340d40/crypto/object-hasher/src/index.ts#L45-L49
 */
async function createObjectChecksumAsync(obj: Record<string, unknown>): Promise<string> {
  const { default: hash } = await import('object-hash');
  const packageExtensionsChecksum: string = hash(obj, withSortingOptions);
  return `${defaultOptions.algorithm}-${packageExtensionsChecksum}`;
}

async function readWorkspaceSettingsAsync(workspaceFilename: string): Promise<Record<string, unknown>> {
  let workspaceYaml: unknown;
  try {
    const yaml: IPnpmYamlCodec = await PnpmLockfileEditor.loadYamlAsync();
    workspaceYaml = yaml.parse(await FileSystem.readFileAsync(workspaceFilename));
  } catch (error) {
    if (FileSystem.isNotExistError(error)) {
      return {};
    }
    // Do not include excerpts of the user's PNPM configuration in the error.
    throw new Error(`Unable to read the lockfile settings from ${workspaceFilename}.`);
  }
  return workspaceYaml && typeof workspaceYaml === 'object' && !Array.isArray(workspaceYaml)
    ? (workspaceYaml as Record<string, unknown>)
    : {};
}

async function hasPackageJsonConfigDependenciesAsync(packageJsonFilename: string): Promise<boolean> {
  const { pnpm } = await InstallHelpers.readCommonPackageJsonAsync(packageJsonFilename);
  const configDependencies: unknown = pnpm?.configDependencies;
  return (
    !!configDependencies &&
    (typeof configDependencies !== 'object' || Object.keys(configDependencies).length > 0)
  );
}

interface IPnpmfileInputDigests {
  /** Digests of settings that affect dependency validation, by description */
  settings: Map<string, string>;
  /** Digests of the pnpmfiles that PNPM loads, by path */
  files: Map<string, string>;
}

function getWarningLines(provider: StringBufferTerminalProvider): string[] {
  return provider
    .getWarningOutput({ normalizeSpecialCharacters: false })
    .split(/\r?\n/)
    .filter((line) => line.trim());
}

/**
 * Serializes a setting with sorted object keys, so that reformatting a settings file doesn't change it.
 * Arrays keep their order.
 */
function stringifySetting(value: unknown): string {
  return (
    JSON.stringify(value, (key: string, item: unknown) =>
      item && typeof item === 'object' && !Array.isArray(item)
        ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
        : item
    ) ?? 'undefined'
  );
}

/**
 * Digests the dependency settings and the pnpmfiles that PNPM loads, so that Rush can detect changes
 * after it validated their effects. Modules that the pnpmfiles load are not included.
 * @param npmrcText - The .npmrc file in the workspace folder
 */
async function getPnpmfileInputDigestsAsync(
  rushConfiguration: RushConfiguration,
  subspace: Subspace,
  variant: string | undefined,
  { autoInstallPeers, ignorePnpmfile, globalPnpmfile }: IPnpmInstallSettings,
  npmrcText: string | undefined
): Promise<IPnpmfileInputDigests> {
  const workingDirectory: string = subspace.getSubspaceTempFolderPath();
  const version: string = rushConfiguration.packageManagerToolVersion;
  const pnpmMajor: number = semver.major(version);
  const settings: Map<string, string> = new Map();
  const addSetting = (name: string, value: unknown): void => {
    settings.set(name, createHash('sha256').update(stringifySetting(value)).digest('hex'));
  };
  addSetting('the effective "autoInstallPeers" setting', autoInstallPeers);
  addSetting('the effective "ignorePnpmfile" setting', ignorePnpmfile);
  addSetting('the effective "globalPnpmfile" setting', globalPnpmfile);
  const exclusion: unknown = await getPnpmLinkExclusionAsync(
    rushConfiguration,
    subspace,
    npmrcText ?? '',
    undefined,
    { beforeHooks: true }
  );
  addSetting('the effective "excludeLinksFromLockfile" setting', exclusion);
  // Check the generated files that PNPM reads. Unrelated settings, such as credentials, can change.
  let readWorkspaceOverrides: boolean = semver.gte(version, '10.5.1');
  if (pnpmMajor < 11) {
    // A nonempty package.json override map wins over workspace overrides. Use entries in both files
    // because stringifySetting sorts object keys, but overlapping selectors can depend on order.
    const filename: string = `${workingDirectory}/${FileConstants.PackageJson}`;
    const overrides: [string, string][] = Object.entries(
      InstallHelpers.getPackageJsonOverrides(await InstallHelpers.readCommonPackageJsonAsync(filename))
    );
    if (overrides.length) {
      addSetting(`"overrides" in ${filename} (including "resolutions")`, overrides);
      readWorkspaceOverrides = false;
    }
    const npmrcFilename: string = `${workingDirectory}/.npmrc`;
    // Digest the values that ini parses, since a later or quoted key can override a key, and keys can
    // move into sections.
    const addNpmrcSettings = (fields: Record<string, unknown>, sections: string[]): void => {
      for (const [key, value] of Object.entries(fields)) {
        if (/pnpmfile/i.test(key)) {
          const section: string = sections.length ? `the ${JSON.stringify(sections)} section of ` : '';
          addSetting(`${JSON.stringify(key)} in ${section}${npmrcFilename}`, value);
        } else if (value && typeof value === 'object' && !Array.isArray(value)) {
          addNpmrcSettings(value as Record<string, unknown>, [...sections, key]);
        }
      }
    };
    addNpmrcSettings(ini.parse(npmrcText ?? ''), []);
  }
  const workspaceFilename: string = `${workingDirectory}/${RushConstants.pnpmWorkspaceFileName}`;
  for (const [key, value] of Object.entries(await readWorkspaceSettingsAsync(workspaceFilename))) {
    if (key === 'overrides' && readWorkspaceOverrides && value && typeof value === 'object') {
      addSetting(`"overrides" in ${workspaceFilename}`, Object.entries(value));
    } else if (
      /pnpmfile/i.test(key) ||
      key === 'include' ||
      key === 'excludeLinksFromLockfile' ||
      key === 'configDependencies' ||
      ((key === 'catalog' || key === 'catalogs') && semver.gte(version, '9.5.0')) ||
      (key === 'autoInstallPeers' &&
        semver.gte(version, '10.6.0') &&
        usesNpmrcAutoInstallPeers(rushConfiguration, subspace))
    ) {
      addSetting(`"${key}" in ${workspaceFilename}`, value);
    }
  }
  for (const [name, value] of Object.entries(process.env)) {
    if (/^p?npm_config_.*pnpmfile$/i.test(name)) {
      // Windows variable names are case-insensitive.
      addSetting(
        `the ${process.platform === 'win32' ? name.toUpperCase() : name} environment variable`,
        value
      );
    }
  }

  const files: Map<string, string> = new Map();
  if (!ignorePnpmfile) {
    const { pnpmfileFilename } = rushConfiguration.packageManagerWrapper as PnpmPackageManager;
    // Rush's shims load their settings and the user's pnpmfile.
    const filenames: (string | undefined)[] = [
      globalPnpmfile,
      subspace.getPnpmfilePath(variant),
      ...[
        pnpmfileFilename,
        RushConstants.pnpmfileGlobalFilename,
        'pnpmfileSettings.json',
        ...(pnpmMajor >= 11 ? [ESM_PNPMFILE_FILENAME] : [])
      ].map((filename) => `${workingDirectory}/${filename}`)
    ];
    for (const filename of filenames.filter((name): name is string => !!name)) {
      files.set(filename, await getPnpmfileDigestAsync(filename));
    }
  }
  return { settings, files };
}

/**
 * Lists the settings and pnpmfiles whose digests differ. A changed setting can select or ignore pnpmfiles,
 * so pnpmfiles that only one of the digests includes are listed only if no setting changed.
 */
function getChangedPnpmfileInputs(previous: IPnpmfileInputDigests, current: IPnpmfileInputDigests): string[] {
  const getChangedKeys = (a: Map<string, string>, b: Map<string, string>): string[] =>
    [...new Set([...a.keys(), ...b.keys()])].filter((key) => a.get(key) !== b.get(key));
  const changedSettings: string[] = getChangedKeys(previous.settings, current.settings);
  const changedFiles: string[] = getChangedKeys(previous.files, current.files);
  return changedSettings.length > 0
    ? [
        ...changedSettings,
        ...changedFiles.filter((file) => previous.files.has(file) && current.files.has(file))
      ]
    : changedFiles;
}

/**
 * Since PNPM 10.8, "updateConfig" hooks can change any setting after "pnpm config list" reports it.
 * Rush's generated pnpmfiles don't have this hook, so only other pnpmfiles and config dependency plugins matter.
 * PNPM loads a global pnpmfile that it doesn't ignore before the update anyway, so Rush loads it to allow
 * one without "updateConfig".
 */
async function getUpdateConfigHookSourcesAsync(
  pnpmVersion: string,
  settings: Record<string, unknown>,
  workspaceSettings: Record<string, unknown>,
  workingDirectory: string,
  environment: NodeJS.ProcessEnv | undefined
): Promise<string[]> {
  if (semver.lt(pnpmVersion, '10.8.0')) {
    return [];
  }
  const sources: string[] = [];
  for (const [key, value] of Object.entries(settings)) {
    if (
      isPnpmfileSetting(key) &&
      isUserPnpmfile(value, workingDirectory) &&
      !(
        key.replace(/[-_]/g, '').toLowerCase() === 'globalpnpmfile' &&
        environment &&
        typeof value === 'string' &&
        !(await mayDefineUpdateConfigHookAsync(
          resolvePnpmfilePath(value, workingDirectory, environment),
          pnpmVersion,
          workingDirectory,
          environment
        ))
      )
    ) {
      sources.push(`the "${key}" setting`);
    }
  }
  // PNPM 10.13 added config dependency plugins.
  const { configDependencies } = workspaceSettings;
  if (semver.gte(pnpmVersion, '10.13.0') && configDependencies && typeof configDependencies === 'object') {
    for (const name of Object.keys(configDependencies)) {
      if (isPnpmPlugin(name)) {
        sources.push(`the "${name}" config dependency`);
      }
    }
  }
  return sources;
}
