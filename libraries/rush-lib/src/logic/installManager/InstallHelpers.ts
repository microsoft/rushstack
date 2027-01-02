// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import * as path from 'node:path';

import * as semver from 'semver';

import {
  FileConstants,
  FileSystem,
  type FileSystemStats,
  type IPackageJson,
  JsonFile,
  LockFile,
  Objects,
  Path
} from '@rushstack/node-core-library';
import { Colorize, type ITerminal } from '@rushstack/terminal';

import { LastInstallFlag } from '../../api/LastInstallFlag';
import type { PackageManagerName } from '../../api/packageManager/PackageManager';
import type { RushConfiguration } from '../../api/RushConfiguration';
import type { RushGlobalFolder } from '../../api/RushGlobalFolder';
import { type IExecuteCommandOptions, Utilities } from '../../utilities/Utilities';
import type { IConfigurationEnvironment } from '../base/BasePackageManagerOptionsConfiguration';
import {
  getPnpm10IgnoredBuilds,
  getPnpmManifestSettings,
  PNPM_MANIFEST_BUILD_SETTINGS,
  type PnpmOptionsConfiguration
} from '../pnpm/PnpmOptionsConfiguration';
import { PnpmWorkspaceFile } from '../pnpm/PnpmWorkspaceFile';
import { getEffectiveAllowBuilds, getEffectivePnpmOptions } from '../pnpm/EffectivePnpmOptions';
import { getLockfileOverrides, resolvePnpmOverrideEntries } from '../pnpm/PnpmOverrides';
import { merge } from '../../utilities/objectUtilities';
import {
  getNpmrcEnvironmentVariables,
  getNpmrcSettingNames,
  isSensitiveNpmConfigEnvironmentVariable,
  normalizePnpmEnvironmentVariables
} from '../../utilities/npmrcUtilities';
import type { Subspace } from '../../api/Subspace';
import { RushConstants } from '../RushConstants';
import { clearPhasedCommandEnvironment } from '../operations/PhasedCommandLock';

export interface ICommonPackageJsonPnpmSection {
  overrides?: typeof PnpmOptionsConfiguration.prototype.globalOverrides;
  packageExtensions?: typeof PnpmOptionsConfiguration.prototype.globalPackageExtensions;
  peerDependencyRules?: typeof PnpmOptionsConfiguration.prototype.globalPeerDependencyRules;
  neverBuiltDependencies?: typeof PnpmOptionsConfiguration.prototype.globalNeverBuiltDependencies;
  onlyBuiltDependencies?: typeof PnpmOptionsConfiguration.prototype.globalOnlyBuiltDependencies;
  ignoredOptionalDependencies?: typeof PnpmOptionsConfiguration.prototype.globalIgnoredOptionalDependencies;
  allowedDeprecatedVersions?: typeof PnpmOptionsConfiguration.prototype.globalAllowedDeprecatedVersions;
  patchedDependencies?: typeof PnpmOptionsConfiguration.prototype.globalPatchedDependencies;
  trustPolicy?: typeof PnpmOptionsConfiguration.prototype.trustPolicy;
  trustPolicyExclude?: typeof PnpmOptionsConfiguration.prototype.trustPolicyExclude;
  trustPolicyIgnoreAfter?: typeof PnpmOptionsConfiguration.prototype.trustPolicyIgnoreAfterMinutes;
}

interface ICommonPackageJson extends IPackageJson {
  pnpm?: ICommonPackageJsonPnpmSection & { configDependencies?: unknown };
}

/**
 * The pnpm-specific settings that Rush writes into the generated `common/temp` install files,
 * derived from a subspace's pnpm options by {@link InstallHelpers.resolvePnpmSettings}.
 */
export interface IResolvedPnpmSettings {
  /**
   * The "pnpm" field to write into `common/temp/package.json`. PNPM 11+ ignores this field,
   * so Rush places its settings on {@link workspaceFile} instead.
   */
  packageJsonPnpmSection: ICommonPackageJsonPnpmSection | undefined;

  /**
   * Additional top-level properties to merge into `common/temp/package.json`
   * (from `pnpmOptions.unsupportedPackageJsonSettings`).
   */
  additionalPackageJsonProperties: unknown;

  /**
   * The `common/temp/pnpm-workspace.yaml` file, populated with the version-gated pnpm settings.
   * The caller is responsible for adding the workspace packages and saving the file. Only used by
   * workspace installs.
   */
  workspaceFile: PnpmWorkspaceFile;

  /**
   * The effective pnpm overrides with catalog values resolved as in the lockfile.
   * Used to verify that the shrinkwrap file is up to date.
   */
  configuredOverrides: Record<string, string>;

  /**
   * The same overrides in declaration order. Unlike `configuredOverrides`, selectors that PNPM trims to
   * the same key remain separate rules.
   */
  configuredOverrideEntries: [string, string][];

  /**
   * The configured pnpm `globalPackageExtensions`, regardless of the pnpm version. Used to verify
   * that the shrinkwrap file is up to date.
   */
  configuredPackageExtensions: typeof PnpmOptionsConfiguration.prototype.globalPackageExtensions;
}

/**
 * The lockfile settings from each source that PNPM 9 and 10 read separately. "pnpm config list" doesn't report
 * which source each setting came from.
 */
export interface IPnpmLockfileSettingSources {
  /**
   * The output of "pnpm config list --json --ignore-workspace", from .npmrc files and environment variables.
   */
  npmrcSettings: Record<string, unknown>;

  /**
   * The settings in pnpm-workspace.yaml.
   */
  workspaceSettings: Record<string, unknown>;
}

export class InstallHelpers {
  public static syncTempShrinkwrap(
    subspace: Subspace,
    variant: string | undefined,
    hasShrinkwrap: boolean
  ): void {
    if (hasShrinkwrap) {
      const committedShrinkwrapFileName: string = subspace.getCommittedShrinkwrapFilePath(variant);
      Utilities.syncFile(committedShrinkwrapFileName, subspace.getTempShrinkwrapFilename());
      Utilities.syncFile(committedShrinkwrapFileName, subspace.getTempShrinkwrapPreinstallFilePath());
    } else {
      FileSystem.deleteFile(subspace.getTempShrinkwrapFilename());
    }
  }

  public static async restageTempShrinkwrapAsync(
    subspace: Subspace,
    variant: string | undefined
  ): Promise<void> {
    const requested: Buffer = await FileSystem.readFileToBufferAsync(
      subspace.getCommittedShrinkwrapFilePath(variant)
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

  public static async generateCommonPackageJsonAsync(
    subspace: Subspace,
    dependenciesMap: Map<string, string> = new Map<string, string>(),
    resolvedPnpmSettings: IResolvedPnpmSettings | undefined,
    // Example: "C:\MyRepo\common\temp\package.json"
    commonPackageJsonFilename: string = `${subspace.getSubspaceTempFolderPath()}/${FileConstants.PackageJson}`
  ): Promise<void> {
    const { packageJsonPnpmSection, additionalPackageJsonProperties } = resolvedPnpmSettings ?? {};

    // Add any preferred versions to the top of the commonPackageJson
    // do this in alphabetical order for simpler debugging
    const sortedDependencyEntries: [string, string][] = Array.from(dependenciesMap.entries()).sort(
      ([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)
    );
    const dependencies: Record<string, string> = Object.fromEntries(sortedDependencyEntries);
    const commonPackageJson: ICommonPackageJson = {
      dependencies,
      description: 'Temporary file generated by the Rush tool',
      name: 'rush-common',
      private: true,
      version: '0.0.0',
      pnpm: packageJsonPnpmSection
    };

    if (additionalPackageJsonProperties) {
      merge(commonPackageJson, additionalPackageJsonProperties);
    }

    // Don't update the file timestamp unless the content has changed, since "rush install"
    // will consider this timestamp
    await JsonFile.saveAsync(commonPackageJson, commonPackageJsonFilename, {
      onlyIfChanged: true,
      ignoreUndefinedValues: true
    });
  }

  /** Read the generated manifest again, since a beforeInstall plugin can edit it. */
  public static async readCommonPackageJsonAsync(filename: string): Promise<Partial<ICommonPackageJson>> {
    try {
      return await JsonFile.loadAsync(filename);
    } catch (error) {
      if (FileSystem.isNotExistError(error)) {
        return {};
      }
      // Do not include excerpts of the PNPM configuration in the error.
      throw new Error(`Unable to read the PNPM settings from ${filename}.`);
    }
  }

  public static async hasPackageJsonConfigDependenciesAsync(packageJsonFilename: string): Promise<boolean> {
    const { pnpm } = await InstallHelpers.readCommonPackageJsonAsync(packageJsonFilename);
    const configDependencies: unknown = pnpm?.configDependencies;
    return (
      !!configDependencies &&
      (typeof configDependencies !== 'object' || Object.keys(configDependencies).length > 0)
    );
  }

  /** Before PNPM 11, package.json resolutions apply first, then pnpm.overrides takes precedence. */
  public static getPackageJsonOverrides({
    resolutions,
    pnpm
  }: Partial<ICommonPackageJson>): Record<string, string> {
    return { ...resolutions, ...pnpm?.overrides };
  }

  /**
   * Interprets the pnpm options for the given subspace and derives the pnpm-specific settings that
   * Rush writes into the generated install files: the "pnpm" field of `common/temp/package.json`
   * (see {@link IResolvedPnpmSettings.packageJsonPnpmSection}) and the settings for
   * `common/temp/pnpm-workspace.yaml` (see {@link IResolvedPnpmSettings.workspaceSettings}).
   *
   * This is the single place that reads through the pnpm options and emits the associated
   * version-compatibility warnings, so that both "rush install" code paths stay consistent.
   *
   * Returns `undefined` when the package manager is not pnpm.
   */
  public static resolvePnpmSettings(
    rushConfiguration: RushConfiguration,
    subspace: Subspace,
    terminal: ITerminal
  ): IResolvedPnpmSettings | undefined {
    if (!rushConfiguration.isPnpm) {
      return undefined;
    }

    const pnpmVersion: string = rushConfiguration.packageManagerToolVersion;
    const isPnpm11: boolean = semver.gte(pnpmVersion, '11.0.0');
    if (isPnpm11 && !rushConfiguration.pnpmOptions.useWorkspaces) {
      throw new Error(
        `PNPM ${pnpmVersion} requires "useWorkspaces": true in ` +
          `pnpm-config.json. PNPM 11 and newer read install settings from pnpm-workspace.yaml.`
      );
    }

    const { pnpmOptions, pnpmConfigFilePath: pnpmConfigLocation } = getEffectivePnpmOptions(
      subspace,
      rushConfiguration
    );
    const {
      globalOverrides = {},
      globalPackageExtensions,
      globalPeerDependencyRules,
      globalNeverBuiltDependencies,
      globalOnlyBuiltDependencies,
      globalIgnoredOptionalDependencies,
      globalAllowedDeprecatedVersions,
      globalPatchedDependencies,
      globalCatalogs,
      globalAllowBuilds,
      minimumReleaseAgeMinutes,
      minimumReleaseAgeExclude,
      trustPolicy,
      trustPolicyExclude,
      // NOTE: the pnpm setting is `trustPolicyIgnoreAfter`, but the rush pnpm setting is `trustPolicyIgnoreAfterMinutes`
      trustPolicyIgnoreAfterMinutes: trustPolicyIgnoreAfter,
      unsupportedPackageJsonSettings,
      pnpmWorkspaceSettings
    } = pnpmOptions;

    //
    // Derive the "pnpm" field of common/temp/package.json
    //
    let neverBuiltDependencies: ICommonPackageJsonPnpmSection['neverBuiltDependencies'];
    if (
      globalNeverBuiltDependencies &&
      !(isPnpm11 && globalAllowBuilds && !globalNeverBuiltDependencies.length)
    ) {
      if (isPnpm11) {
        terminal.writeWarningLine(
          Colorize.yellow(
            `Your version of PNPM (${pnpmVersion}) ` +
              `no longer supports the "globalNeverBuiltDependencies" field in ` +
              `${pnpmConfigLocation}. ` +
              'Use "globalAllowBuilds" instead (with a value of false to deny build scripts).'
          )
        );
      } else {
        neverBuiltDependencies = globalNeverBuiltDependencies;
      }
    }

    let onlyBuiltDependencies: ICommonPackageJsonPnpmSection['onlyBuiltDependencies'];
    if (globalOnlyBuiltDependencies) {
      if (isPnpm11) {
        terminal.writeWarningLine(
          Colorize.yellow(
            `Your version of PNPM (${pnpmVersion}) ` +
              `no longer supports the "globalOnlyBuiltDependencies" field in ` +
              `${pnpmConfigLocation}. ` +
              'Use "globalAllowBuilds" instead (with a value of true to allow build scripts).'
          )
        );
      } else {
        if (semver.lt(pnpmVersion, '10.1.0')) {
          terminal.writeWarningLine(
            Colorize.yellow(
              `Your version of PNPM (${pnpmVersion}) ` +
                `doesn't support the "globalOnlyBuiltDependencies" field in ` +
                `${pnpmConfigLocation}. ` +
                'Remove this field or upgrade to PNPM 10.1.0 or newer.'
            )
          );
        }

        onlyBuiltDependencies = globalOnlyBuiltDependencies;
      }
    }

    if (globalIgnoredOptionalDependencies && semver.lt(pnpmVersion, '9.0.0')) {
      terminal.writeWarningLine(
        Colorize.yellow(
          `Your version of PNPM (${pnpmVersion}) ` +
            `doesn't support the "globalIgnoredOptionalDependencies" field in ` +
            `${pnpmConfigLocation}. ` +
            'Remove this field or upgrade to PNPM 9.'
        )
      );
    }

    if (trustPolicy !== undefined && semver.lt(pnpmVersion, '10.21.0')) {
      terminal.writeWarningLine(
        Colorize.yellow(
          `Your version of PNPM (${pnpmVersion}) ` +
            `doesn't support the "trustPolicy" field in ` +
            `${pnpmConfigLocation}. ` +
            'Remove this field or upgrade to PNPM 10.21.0 or newer.'
        )
      );
    }

    if (trustPolicyExclude && semver.lt(pnpmVersion, '10.22.0')) {
      terminal.writeWarningLine(
        Colorize.yellow(
          `Your version of PNPM (${pnpmVersion}) ` +
            `doesn't support the "trustPolicyExclude" field in ` +
            `${pnpmConfigLocation}. ` +
            'Remove this field or upgrade to PNPM 10.22.0 or newer.'
        )
      );
    }

    if (trustPolicyIgnoreAfter !== undefined && semver.lt(pnpmVersion, '10.27.0')) {
      terminal.writeWarningLine(
        Colorize.yellow(
          `Your version of PNPM (${pnpmVersion}) ` +
            `doesn't support the "trustPolicyIgnoreAfterMinutes" field in ` +
            `${pnpmConfigLocation}. ` +
            'Remove this field or upgrade to PNPM 10.27.0 or newer.'
        )
      );
    }

    //
    // Derive the settings for common/temp/pnpm-workspace.yaml
    //
    if (globalCatalogs && semver.lt(pnpmVersion, '9.5.0')) {
      terminal.writeWarningLine(
        Colorize.yellow(
          `Your version of pnpm (${pnpmVersion}) ` +
            `doesn't support the "globalCatalogs" fields in ` +
            `${pnpmConfigLocation}. ` +
            'Remove these fields or upgrade to pnpm 9.5.0 or newer.'
        )
      );
    }

    // PNPM 10.26 and newer read "allowBuilds" from pnpm-workspace.yaml. For pnpm 11+, it replaces
    // onlyBuiltDependencies/neverBuiltDependencies, which are no longer read from package.json.
    let allowBuilds: Record<string, boolean> | undefined;
    if (globalAllowBuilds) {
      if (semver.lt(pnpmVersion, '10.26.0')) {
        terminal.writeWarningLine(
          Colorize.yellow(
            `Your version of pnpm (${pnpmVersion}) ` +
              `doesn't support the "globalAllowBuilds" field in ` +
              `${pnpmConfigLocation}. ` +
              'Remove this field or upgrade to pnpm 10.26.0 or newer.'
          )
        );
      } else if (!rushConfiguration.pnpmOptions.useWorkspaces) {
        // Rush writes "globalAllowBuilds" to pnpm-workspace.yaml, which it generates only for workspaces.
        throw new Error(
          `The "globalAllowBuilds" field in ${pnpmConfigLocation} requires "useWorkspaces": true, ` +
            `because PNPM reads it from pnpm-workspace.yaml and Rush would otherwise not pass it to PNPM. ` +
            `Enable "useWorkspaces", or instead use "globalOnlyBuiltDependencies" to allow builds or ` +
            `"globalNeverBuiltDependencies" to deny them, but not both.`
        );
      } else {
        allowBuilds = globalAllowBuilds;
      }
    } else if (isPnpm11) {
      allowBuilds = getEffectiveAllowBuilds(pnpmOptions);
    }

    // pnpm does not read these fields from package.json, only from pnpm-workspace.yaml or .npmrc.
    if (
      (minimumReleaseAgeMinutes !== undefined || minimumReleaseAgeExclude) &&
      semver.lt(pnpmVersion, '10.16.0')
    ) {
      terminal.writeWarningLine(
        Colorize.yellow(
          `Your version of pnpm (${pnpmVersion}) ` +
            `doesn't support the "minimumReleaseAgeMinutes" or "minimumReleaseAgeExclude" fields in ` +
            `${pnpmConfigLocation}. ` +
            'Remove these fields or upgrade to pnpm 10.16.0 or newer.'
        )
      );
    }

    // Populate a PnpmWorkspaceFile with the workspace settings. The caller adds the workspace
    // packages to this file and saves it; here we only set the pnpm settings.
    const workspaceFile: PnpmWorkspaceFile = new PnpmWorkspaceFile(
      `${subspace.getSubspaceTempFolderPath()}/${RushConstants.pnpmWorkspaceFileName}`
    );
    workspaceFile.catalogs = globalCatalogs;
    workspaceFile.allowBuilds = allowBuilds;
    // NOTE: the pnpm setting is `minimumReleaseAge`, but the Rush setting is `minimumReleaseAgeMinutes`
    workspaceFile.minimumReleaseAge = minimumReleaseAgeMinutes;
    workspaceFile.minimumReleaseAgeExclude = minimumReleaseAgeExclude;

    const hasPnpmWorkspaceSettings: boolean =
      !!pnpmWorkspaceSettings && Object.keys(pnpmWorkspaceSettings).length > 0;
    if (hasPnpmWorkspaceSettings && !rushConfiguration.pnpmOptions.useWorkspaces) {
      throw new Error(
        `The "pnpmWorkspaceSettings" field in ${pnpmConfigLocation} requires "useWorkspaces": true.`
      );
    }
    if (hasPnpmWorkspaceSettings && semver.lt(pnpmVersion, '10.6.0')) {
      terminal.writeWarningLine(
        Colorize.yellow(
          `Your version of pnpm (${pnpmVersion}) ` +
            `doesn't support the "pnpmWorkspaceSettings" field in ` +
            `${pnpmConfigLocation}. ` +
            'Remove this field or upgrade to pnpm 10.6.0 or newer.'
        )
      );
    } else if (hasPnpmWorkspaceSettings && pnpmWorkspaceSettings) {
      if (isPnpm11 && pnpmWorkspaceSettings.ignoredBuiltDependencies !== undefined) {
        throw new Error(
          `PNPM ${pnpmVersion} no longer supports "ignoredBuiltDependencies" in "pnpmWorkspaceSettings". ` +
            `Set the corresponding packages to false in "globalAllowBuilds" in ${pnpmConfigLocation} instead.`
        );
      }
      InstallHelpers.validatePnpmLockfileSettings(
        pnpmWorkspaceSettings,
        pnpmVersion,
        subspace.getSubspaceTempFolderPath(),
        `"pnpmWorkspaceSettings" in ${pnpmConfigLocation}`
      );
      workspaceFile.additionalSettings = pnpmWorkspaceSettings;
    }
    if (semver.major(pnpmVersion) === 10) {
      validatePnpm10BuildSettings(pnpmOptions, pnpmVersion, pnpmConfigLocation);
    }

    // pnpm 11 no longer reads the "pnpm" field of package.json, so for pnpm 11+ we don't generate
    // it at all; every setting is written to common/temp/pnpm-workspace.yaml instead.
    // See https://github.com/microsoft/rushstack/issues/5837
    let packageJsonPnpmSection: ICommonPackageJsonPnpmSection | undefined;

    if (isPnpm11) {
      warnAboutIgnoredNpmrcSettings(rushConfiguration, subspace, pnpmOptions, terminal);
      workspaceFile.overrides = globalOverrides;
      workspaceFile.packageExtensions = globalPackageExtensions;
      workspaceFile.peerDependencyRules = globalPeerDependencyRules;
      workspaceFile.allowedDeprecatedVersions = globalAllowedDeprecatedVersions;
      workspaceFile.patchedDependencies = globalPatchedDependencies;
      workspaceFile.ignoredOptionalDependencies = globalIgnoredOptionalDependencies;
      workspaceFile.trustPolicy = trustPolicy;
      workspaceFile.trustPolicyExclude = trustPolicyExclude;
      workspaceFile.trustPolicyIgnoreAfter = trustPolicyIgnoreAfter;

      if (rushConfiguration.subspacesFeatureEnabled) {
        // When subspaces are enabled, Rush generates a "global pnpmfile" that rewrites
        // cross-subspace "workspace:*" dependency specifiers to "link:" specifiers. For pnpm 10 and
        // earlier it is wired up via a "global-pnpmfile=" line in the generated .npmrc (see
        // BaseInstallManager), but pnpm 11+ only reads auth/registry settings from .npmrc, so that
        // line is silently ignored and installation fails with ERR_PNPM_WORKSPACE_PKG_NOT_FOUND.
        // For pnpm 11+, emit the path via the generated pnpm-workspace.yaml instead.
        workspaceFile.globalPnpmfile = `${subspace.getSubspaceTempFolderPath()}/${RushConstants.pnpmfileGlobalFilename}`;
      }
    } else {
      // For older pnpm, these settings live in the "pnpm" field of package.json.
      packageJsonPnpmSection = {
        neverBuiltDependencies,
        onlyBuiltDependencies,
        overrides: { ...globalOverrides },
        packageExtensions: globalPackageExtensions,
        peerDependencyRules: globalPeerDependencyRules,
        allowedDeprecatedVersions: globalAllowedDeprecatedVersions,
        // The manifest merge must not change the subspace's configured patch paths.
        patchedDependencies: globalPatchedDependencies && { ...globalPatchedDependencies },
        ignoredOptionalDependencies: globalIgnoredOptionalDependencies,
        trustPolicy,
        trustPolicyExclude,
        trustPolicyIgnoreAfter
      };
    }

    // Merge pnpm overrides before checking links and the lockfile, not just when writing package.json.
    const manifest: Partial<ICommonPackageJson> = { pnpm: packageJsonPnpmSection };
    if (unsupportedPackageJsonSettings) {
      merge(manifest, unsupportedPackageJsonSettings);
    }
    const { pnpm, ...additionalPackageJsonProperties } = manifest;
    const configuredOverrideEntries: [string, string][] = resolvePnpmOverrideEntries(
      isPnpm11 ? globalOverrides : InstallHelpers.getPackageJsonOverrides(manifest),
      globalCatalogs,
      pnpmVersion
    );
    return {
      packageJsonPnpmSection: pnpm,
      additionalPackageJsonProperties,
      workspaceFile,
      // The configured overrides/packageExtensions are needed to verify the shrinkwrap is up to
      // date, regardless of the pnpm version.
      configuredOverrides: getLockfileOverrides(configuredOverrideEntries, pnpmVersion),
      configuredOverrideEntries,
      configuredPackageExtensions: globalPackageExtensions
    };
  }

  // PNPM 10 converts false entries to ignoredBuiltDependencies, which do not override an approval.
  public static checkPnpm10BuildConflicts(
    approvals: readonly string[],
    denials: readonly string[],
    configFilename: string
  ): void {
    for (const denial of denials) {
      const approval: string | undefined = approvals.find((selector) =>
        InstallHelpers.doBuildSelectorsOverlap(selector, denial)
      );
      if (approval !== undefined) {
        throw new Error(
          `The build approval for "${approval}" conflicts with "${denial}".  PNPM 10 would still run the ` +
            `approved scripts.  Remove or narrow the approval and record the denial in ${configFilename}, ` +
            `then run "rush update".`
        );
      }
    }
  }

  /**
   * Returns whether two PNPM build selectors can select the same package, such as an "allowBuilds" key and an
   * "ignoredBuiltDependencies" entry. A selector is a package name, optionally followed by "@" and either a
   * "||" union of exact versions or the version part of a dependency path. Only callers specific to PNPM 10
   * can omit the version, since later releases reserve additional registry names for new protocols.
   */
  public static doBuildSelectorsOverlap(approval: string, denial: string, pnpmVersion?: string): boolean {
    const first: IBuildSelector = parseBuildSelector(approval);
    const second: IBuildSelector = parseBuildSelector(denial);
    if (first.name !== second.name) {
      return false;
    }
    const firstVersions: string[] | undefined = first.versions;
    const secondVersions: string[] | undefined = second.versions;
    // A selector without a version selects every version of the package
    return (
      !firstVersions ||
      !secondVersions ||
      // A denial without a registry covers the same version from any named registry, not vice versa.
      firstVersions.some((version: string) => {
        if (secondVersions.includes(version)) return true;
        const unqualified: string | undefined = getNamedRegistryVersion(version, pnpmVersion);
        return unqualified !== undefined && secondVersions.includes(unqualified);
      })
    );
  }

  /** The approval prompt groups registry versions by name. Newer PNPMs keep exact tarball selectors. */
  public static getPendingBuildSelector(dependencyPath: string, pnpmVersion: string): string {
    const { name, versions } = parseBuildSelector(dependencyPath);
    return versions &&
      !semver.valid(versions[0]) &&
      semver.satisfies(pnpmVersion, '>=10.34.2 <11 || >=11.5.3')
      ? dependencyPath
      : name;
  }

  public static validatePnpmLockfileSettings(
    settings: Record<string, unknown>,
    pnpmVersion: string,
    workspaceDir: string,
    source: string,
    sources?: IPnpmLockfileSettingSources
  ): void {
    const pnpmMajor: number = semver.major(pnpmVersion);
    if (pnpmMajor <= 10) {
      // Older versions report npmrc keys in kebab-case, unlike pnpm-workspace.yaml.
      settings = toCamelCaseKeys(settings);
      if (sources) {
        // PNPM 9 and 10 only honor "lockfile" and "package-lock" in .npmrc files and environment variables.
        // PNPM 10 only honors "saveLockfile" and "useLockfile" in pnpm-workspace.yaml, and PNPM 9 doesn't
        // read settings from that file.
        const { lockfile, packageLock } = toCamelCaseKeys(sources.npmrcSettings);
        const workspaceSettings: Record<string, unknown> = pnpmMajor === 10 ? sources.workspaceSettings : {};
        settings = {
          ...settings,
          lockfile,
          packageLock,
          saveLockfile: workspaceSettings.saveLockfile,
          useLockfile: workspaceSettings.useLockfile
        };
      }
    }
    const { lockfile, lockfileDir, mergeGitBranchLockfilesBranchPattern } = settings;
    const lockfileOptions: object | undefined =
      typeof lockfile === 'object' && lockfile !== null && !Array.isArray(lockfile) ? lockfile : undefined;
    // PNPM 10 can disable writes using either internal option, but only in pnpm-workspace.yaml.
    // PNPM 11 still honors saveLockfile.
    const requiredSettings: string[] = ['lockfile', 'packageLock', 'sharedWorkspaceLockfile'];
    if (pnpmMajor <= 11) {
      requiredSettings.push('saveLockfile');
    }
    if (pnpmMajor <= 10) {
      requiredSettings.push('useLockfile');
    }
    // PNPM versions interpret string booleans differently, even when quoted in the workspace YAML.
    for (const settingName of [...requiredSettings, 'gitBranchLockfile', 'mergeGitBranchLockfiles']) {
      const value: unknown = settings[settingName];
      if (
        value !== undefined &&
        typeof value !== 'boolean' &&
        !(settingName === 'lockfile' && lockfileOptions)
      ) {
        throw new Error(
          `The "${settingName}" setting in ${source} must be a ` +
            `JSON boolean${settingName === 'lockfile' ? ' or a lockfile options object' : ''}.`
        );
      }
    }
    // PNPM 9-12 still write the shared lockfile when lockfile=true overrides packageLock=false.
    // PNPM 12.10 added a lockfile settings section, which also turns the lockfile on. PNPM 11 ignores it.
    const lockfileEnabled: boolean =
      lockfile === true || (lockfileOptions !== undefined && semver.gte(pnpmVersion, '12.10.0'));
    const disabled: string | undefined = requiredSettings.find(
      (name) => settings[name] === false && !(name === 'packageLock' && lockfileEnabled)
    );
    if (disabled) {
      throw new Error(`The "${disabled}" setting in ${source} cannot disable the shared PNPM lockfile.`);
    }
    if (
      settings.gitBranchLockfile === true ||
      settings.mergeGitBranchLockfiles === true ||
      (mergeGitBranchLockfilesBranchPattern !== undefined &&
        (!Array.isArray(mergeGitBranchLockfilesBranchPattern) ||
          mergeGitBranchLockfilesBranchPattern.length > 0))
    ) {
      throw new Error(
        `Rush only synchronizes ${RushConstants.pnpmV3ShrinkwrapFilename}. Remove "gitBranchLockfile", ` +
          `"mergeGitBranchLockfiles" and "mergeGitBranchLockfilesBranchPattern" from ${source}.`
      );
    }
    if (
      lockfileOptions &&
      'format' in lockfileOptions &&
      lockfileOptions.format === 'v13' &&
      semver.gte(pnpmVersion, '12.19.0')
    ) {
      throw new Error(
        `Rush cannot read the PNPM v13 lockfile format. Remove "lockfile.format" from ${source} or set it to "v9".`
      );
    }
    if (
      typeof lockfileDir === 'string' &&
      !Path.isEqual(workspaceDir, path.resolve(workspaceDir, lockfileDir))
    ) {
      throw new Error(`The "lockfileDir" setting in ${source} must point to the PNPM workspace root.`);
    }
  }

  /**
   * Returns true if Rush (rather than PNPM) should expand the `${VAR}` tokens that appear in
   * credentials and registry URLs in the `.npmrc` file. See the
   * `provideNpmrcCredentialsViaEnvironment` experiment.
   */
  public static shouldProvideNpmrcCredentialsViaEnvironment(rushConfiguration: RushConfiguration): boolean {
    const {
      isPnpm,
      packageManagerToolVersion,
      experimentsConfiguration: {
        configuration: { provideNpmrcCredentialsViaEnvironment = false }
      }
    } = rushConfiguration;
    if (!isPnpm || !provideNpmrcCredentialsViaEnvironment) {
      return false;
    }

    if (semver.gte(packageManagerToolVersion, '11.5.3') && semver.lt(packageManagerToolVersion, '11.6.0')) {
      throw new Error(
        `The "provideNpmrcCredentialsViaEnvironment" experiment is not supported with PNPM ` +
          `${packageManagerToolVersion}: this version cannot consume URL-scoped environment credentials. ` +
          `Disable the experiment and use trusted user-level .npmrc credentials, or upgrade to PNPM 11.6.0 ` +
          `or newer and provide URL-scoped pnpm_config_//... credentials. See the Rush upgrade notes.`
      );
    }

    return semver.gte(packageManagerToolVersion, '10.34.2') && semver.lt(packageManagerToolVersion, '11.0.0');
  }

  /**
   * POSIX shells can discard URL-scoped configuration names. PNPM 11+ accepts them directly,
   * independently of the earlier experiment that extracts credentials from .npmrc.
   */
  public static getPackageManagerExecutionOptions(
    rushConfiguration: RushConfiguration
  ): Pick<IExecuteCommandOptions, 'keepEnvironment' | 'preserveNpmUserConfig' | 'useShell'> {
    const isPnpm11OrNewer: boolean =
      rushConfiguration.isPnpm && semver.gte(rushConfiguration.packageManagerToolVersion, '11.0.0');
    const keepEnvironment: boolean =
      !isPnpm11OrNewer && InstallHelpers.shouldProvideNpmrcCredentialsViaEnvironment(rushConfiguration);
    return {
      keepEnvironment,
      preserveNpmUserConfig: isPnpm11OrNewer,
      useShell: !isPnpm11OrNewer && !keepEnvironment
    };
  }

  /**
   * Returns the environment that the package manager should be invoked with, including any
   * credentials that were moved out of the generated `.npmrc` file in `npmrcFolder`.
   */
  public static getPackageManagerEnvironment(
    rushConfiguration: RushConfiguration,
    options: {
      debug?: boolean;
      npmrcFolder?: string;
      suppressOutput?: boolean;
    } = {}
  ): NodeJS.ProcessEnv {
    let configurationEnvironment: IConfigurationEnvironment | undefined = undefined;

    if (rushConfiguration.packageManager === 'npm') {
      configurationEnvironment = rushConfiguration.npmOptions?.environmentVariables;
    } else if (rushConfiguration.isPnpm) {
      configurationEnvironment = rushConfiguration.pnpmOptions?.environmentVariables;
    } else if (rushConfiguration.packageManager === 'yarn') {
      configurationEnvironment = rushConfiguration.yarnOptions?.environmentVariables;
    }

    let baseEnvironment: NodeJS.ProcessEnv = process.env;
    const isPnpm11OrNewer: boolean =
      rushConfiguration.isPnpm && semver.gte(rushConfiguration.packageManagerToolVersion, '11.0.0');
    if (isPnpm11OrNewer) {
      baseEnvironment = normalizePnpmEnvironmentVariables(baseEnvironment);
      if (configurationEnvironment) {
        configurationEnvironment = normalizePnpmEnvironmentVariables(configurationEnvironment);
      }
    }
    const packageManagerEnvironment: NodeJS.ProcessEnv = _mergeEnvironmentVariables(
      baseEnvironment,
      configurationEnvironment,
      options
    );
    if (isPnpm11OrNewer) {
      // Rush launches installs from the generated workspace root. Utilities filters the npm
      // spelling, but the PNPM spelling can still redirect the install to a parent workspace.
      delete packageManagerEnvironment.PNPM_CONFIG_WORKSPACE_DIR;
    }

    const { npmrcFolder } = options;
    const shouldProvideCredentials: boolean =
      InstallHelpers.shouldProvideNpmrcCredentialsViaEnvironment(rushConfiguration);
    if (npmrcFolder !== undefined && shouldProvideCredentials) {
      Object.assign(
        packageManagerEnvironment,
        getNpmrcEnvironmentVariables({
          npmrcFolder,
          supportEnvVarFallbackSyntax: rushConfiguration.isPnpm
        })
      );
    }

    clearPhasedCommandEnvironment(packageManagerEnvironment);
    return packageManagerEnvironment;
  }

  /**
   * If the "(p)npm-local" symlink hasn't been set up yet, this creates it, installing the
   * specified (P)npm version in the user's home directory if needed.
   */
  public static async ensureLocalPackageManagerAsync(
    rushConfiguration: RushConfiguration,
    rushGlobalFolder: RushGlobalFolder,
    maxInstallAttempts: number,
    restrictConsoleOutput?: boolean
  ): Promise<void> {
    let logIfConsoleOutputIsNotRestricted: (message?: string) => void;
    if (restrictConsoleOutput) {
      logIfConsoleOutputIsNotRestricted = () => {
        /* noop */
      };
    } else {
      logIfConsoleOutputIsNotRestricted = (message?: string) => {
        // eslint-disable-next-line no-console
        console.log(message);
      };
    }

    // Example: "C:\Users\YourName\.rush"
    const rushUserFolder: string = rushGlobalFolder.nodeSpecificPath;

    if (!FileSystem.exists(rushUserFolder)) {
      logIfConsoleOutputIsNotRestricted('Creating ' + rushUserFolder);
      FileSystem.ensureFolder(rushUserFolder);
    }

    const packageManager: PackageManagerName = rushConfiguration.packageManager;
    const packageManagerVersion: string = rushConfiguration.packageManagerToolVersion;

    const packageManagerAndVersion: string = `${packageManager}-${packageManagerVersion}`;
    // Example: "C:\Users\YourName\.rush\pnpm-1.2.3"
    const packageManagerToolFolder: string = `${rushUserFolder}/${packageManagerAndVersion}`;

    const packageManagerMarker: LastInstallFlag = new LastInstallFlag(packageManagerToolFolder, {
      node: process.versions.node
    });

    logIfConsoleOutputIsNotRestricted(`Trying to acquire lock for ${packageManagerAndVersion}`);

    const lock: LockFile = await LockFile.acquireAsync(rushUserFolder, packageManagerAndVersion);

    logIfConsoleOutputIsNotRestricted(`Acquired lock for ${packageManagerAndVersion}`);

    try {
      // Only the flag decides whether to reinstall. A stale lock (lock.dirtyWhenAcquired) only means that
      // some process exited while it held the lock. An install deletes the flag before it changes the
      // folder, so an interrupted install leaves no flag. Reinstalling because of a stale lock alone would
      // empty a shared folder that other processes may be running the package manager from.
      if (!(await packageManagerMarker.isValidAsync())) {
        logIfConsoleOutputIsNotRestricted(
          Colorize.bold(`Installing ${packageManager} version ${packageManagerVersion}\n`)
        );

        // Delete the flag first, so that an interrupted install can't leave it next to a partly
        // deleted or partly installed folder.
        await packageManagerMarker.clearAsync();

        await Utilities.installPackageInDirectoryAsync({
          directory: packageManagerToolFolder,
          packageName: packageManager,
          version: rushConfiguration.packageManagerToolVersion,
          tempPackageTitle: `${packageManager}-local-install`,
          maxInstallAttempts: maxInstallAttempts,
          // This is using a local configuration to install a package in a shared global location.
          // Generally that's a bad practice, but in this case if we can successfully install
          // the package at all, we can reasonably assume it's good for all the repositories.
          // In particular, we'll assume that two different NPM registries cannot have two
          // different implementations of the same version of the same package.
          // This was needed for: https://github.com/microsoft/rushstack/issues/691
          commonRushConfigFolder: rushConfiguration.commonRushConfigFolder,
          // Only filter npm-incompatible properties when the repo uses pnpm or yarn.
          // If the repo uses npm, the .npmrc is already configured for npm, so don't filter.
          filterNpmIncompatibleProperties: rushConfiguration.packageManager !== 'npm'
        });

        logIfConsoleOutputIsNotRestricted(
          `Successfully installed ${packageManager} version ${packageManagerVersion}`
        );

        // Write the flag only after an install. Rewriting a valid flag on every call would let a process
        // that is killed during the write leave an empty flag, and the next caller would reinstall.
        await packageManagerMarker.createAsync();
      } else {
        logIfConsoleOutputIsNotRestricted(
          `Found ${packageManager} version ${packageManagerVersion} in ${packageManagerToolFolder}`
        );
      }

      // Example: "C:\MyRepo\common\temp"
      FileSystem.ensureFolder(rushConfiguration.commonTempFolder);

      // Example: "C:\MyRepo\common\temp\pnpm-local"
      const localPackageManagerToolFolder: string = `${rushConfiguration.commonTempFolder}/${packageManager}-local`;

      logIfConsoleOutputIsNotRestricted(`\nSymlinking "${localPackageManagerToolFolder}"`);
      logIfConsoleOutputIsNotRestricted(`  --> "${packageManagerToolFolder}"`);

      // We cannot use FileSystem.exists() to test the existence of a symlink, because it will
      // return false for broken symlinks.  There is no way to test without catching an exception.
      try {
        await FileSystem.deleteFolderAsync(localPackageManagerToolFolder);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
          throw error;
        }
      }

      await FileSystem.createSymbolicLinkJunctionAsync({
        linkTargetPath: packageManagerToolFolder,
        newLinkPath: localPackageManagerToolFolder
      });
    } finally {
      // A long-lived process such as the Rush daemon calls this again after a failed install.
      // LockFile keeps an in-process record of every held lock, so a lock that is never released
      // makes that later call wait forever. A failed install deletes the last-install flag before it
      // changes the tool folder, so the next caller installs again.
      lock.release();
    }
  }
}

/**
 * PNPM settings that PNPM 10 and earlier read from `.npmrc`, but PNPM 11 and newer read only from
 * `pnpm-workspace.yaml`. ("auto-install-peers" and "resolution-mode" are reported separately, since
 * Rush provides them using its own pnpm-config.json settings.)
 */
const NPMRC_SETTINGS_MOVED_TO_PNPM_WORKSPACE: ReadonlySet<string> = new Set([
  'block-exotic-subdeps',
  'dedupe-direct-deps',
  'dedupe-injected-deps',
  'dedupe-peer-dependents',
  'enable-pre-post-scripts',
  'engine-strict',
  'hoist',
  'hoist-pattern',
  'hoist-workspace-packages',
  'ignore-scripts',
  'inject-workspace-packages',
  'node-linker',
  'package-import-method',
  'peers-suffix-max-length',
  'prefer-workspace-packages',
  'public-hoist-pattern',
  'shamefully-hoist',
  'side-effects-cache',
  'side-effects-cache-readonly',
  'strict-dep-builds',
  'symlink',
  'verify-store-integrity',
  'virtual-store-dir',
  'virtual-store-dir-max-length'
]);

const NPMRC_POLICY_SETTINGS: ReadonlyMap<string, keyof PnpmOptionsConfiguration> = new Map([
  ['trust-policy', 'trustPolicy'],
  ['trust-policy-exclude', 'trustPolicyExclude'],
  ['trust-policy-ignore-after', 'trustPolicyIgnoreAfterMinutes'],
  ['minimum-release-age', 'minimumReleaseAgeMinutes'],
  ['minimum-release-age-exclude', 'minimumReleaseAgeExclude']
]);

function warnAboutIgnoredNpmrcSettings(
  rushConfiguration: RushConfiguration,
  subspace: Subspace,
  pnpmOptions: PnpmOptionsConfiguration,
  terminal: ITerminal
): void {
  const settingNames: Set<string> = getNpmrcSettingNames(subspace.getSubspaceConfigFolderPath(), true);
  if (rushConfiguration.subspacesFeatureEnabled) {
    // Rush merges the common .npmrc into the file that it generates for each subspace.
    for (const settingName of getNpmrcSettingNames(rushConfiguration.commonRushConfigFolder, true)) {
      settingNames.add(settingName);
    }
  }

  const ignoredSettingNames: string[] = [];
  for (const settingName of settingNames) {
    const policyField: keyof PnpmOptionsConfiguration | undefined = NPMRC_POLICY_SETTINGS.get(settingName);
    if (policyField && pnpmOptions[policyField] === undefined) {
      terminal.writeWarningLine(
        `PNPM ${rushConfiguration.packageManagerToolVersion} ignores "${settingName}" in .npmrc. ` +
          `Set "${policyField}" in pnpm-config.json instead.`
      );
    } else if (
      NPMRC_SETTINGS_MOVED_TO_PNPM_WORKSPACE.has(settingName) &&
      !Object.prototype.hasOwnProperty.call(pnpmOptions.pnpmWorkspaceSettings ?? {}, toCamelCase(settingName))
    ) {
      ignoredSettingNames.push(settingName);
    }
  }

  if (ignoredSettingNames.length > 0) {
    ignoredSettingNames.sort();
    terminal.writeWarningLine(
      `PNPM ${rushConfiguration.packageManagerToolVersion} ignores these .npmrc settings: ` +
        `${ignoredSettingNames.map((settingName) => `"${settingName}"`).join(', ')}. Specify them in the ` +
        `"pnpmWorkspaceSettings" field of pnpm-config.json instead, using camelCase names such as ` +
        `"${toCamelCase(ignoredSettingNames[0])}".`
    );
  }
}

function validatePnpm10BuildSettings(
  options: PnpmOptionsConfiguration,
  version: string,
  configLocation: string
): void {
  const supportsMap: boolean = semver.gte(version, '10.26.0');
  // PNPM 10.26 and newer reject "neverBuiltDependencies" with "allowBuilds". Older versions ignore the map.
  if (supportsMap && options.globalNeverBuiltDependencies && options.globalAllowBuilds) {
    throw new Error(
      `PNPM 10 cannot combine "globalNeverBuiltDependencies" with "globalAllowBuilds". ` +
        `Remove the empty denylist from ${configLocation}.`
    );
  }
  const extra: Record<string, unknown> = getPnpmManifestSettings(options);
  const injected: string | undefined = PNPM_MANIFEST_BUILD_SETTINGS.find(
    (key) =>
      key !== 'ignoredBuiltDependencies' && (supportsMap || key !== 'allowBuilds') && extra[key] !== undefined
  );
  // PNPM 10 can reapply package.json grants at install time, even after loading a workspace denial.
  if (
    injected &&
    (options.globalOnlyBuiltDependencies ||
      options.globalNeverBuiltDependencies ||
      (supportsMap && options.globalAllowBuilds))
  ) {
    throw new Error(
      `"unsupportedPackageJsonSettings.pnpm.${injected}" can override Rush's build policy in ${configLocation}. ` +
        'Move the build decisions to the dedicated PNPM settings instead.'
    );
  }
  const map: Record<string, unknown> | undefined = supportsMap
    ? (options.globalAllowBuilds ?? (Objects.isRecord(extra.allowBuilds) ? extra.allowBuilds : undefined))
    : undefined;
  const only: unknown = options.globalOnlyBuiltDependencies ?? extra.onlyBuiltDependencies;
  // PNPM 10.19 introduced version selectors in these lists. Older versions never match them.
  const supportsVersions: boolean = semver.gte(version, '10.19.0');
  const approvals: string[] = Array.isArray(only)
    ? only.filter(
        (key): key is string =>
          typeof key === 'string' && (supportsVersions || !parseBuildSelector(key).versions)
      )
    : [];
  if (map) {
    const selectors: string[] = Object.keys(map);
    approvals.push(...selectors.filter((selector) => map[selector] === true));
    InstallHelpers.checkPnpm10BuildConflicts(
      approvals,
      selectors.filter((selector) => map[selector] === false),
      configLocation
    );
  }
  if (semver.lt(version, '10.6.0')) return;
  const never: unknown = options.globalNeverBuiltDependencies ?? extra.neverBuiltDependencies;
  for (const entry of getPnpm10IgnoredBuilds(options)) {
    const approval: string | undefined = approvals.find((selector) =>
      InstallHelpers.doBuildSelectorsOverlap(selector, entry)
    );
    const ignored: unknown = options.pnpmWorkspaceSettings?.ignoredBuiltDependencies;
    const source: string =
      Array.isArray(ignored) && ignored.includes(entry)
        ? 'pnpmWorkspaceSettings'
        : 'unsupportedPackageJsonSettings.pnpm';
    if (approval !== undefined) {
      const setting: string = injected
        ? `unsupportedPackageJsonSettings.pnpm.${injected}`
        : map
          ? 'globalAllowBuilds'
          : 'globalOnlyBuiltDependencies';
      throw new Error(
        `The "${setting}" setting allows build scripts for "${approval}", ` +
          `which "${source}.ignoredBuiltDependencies" ignores, in ${configLocation}. ` +
          `Remove or narrow the conflicting approvals in "${setting}".`
      );
    }
    // A denylist allows every package outside it. PNPM compares names, not versions.
    if (Array.isArray(never) && !never.includes(parseBuildSelector(entry).name)) {
      const setting: string = injected
        ? 'unsupportedPackageJsonSettings.pnpm.neverBuiltDependencies'
        : 'globalNeverBuiltDependencies';
      throw new Error(
        `PNPM 10's "${setting}" list does not block "${entry}" despite "${source}.ignoredBuiltDependencies". ` +
          `Add the package name to the denylist in ${configLocation}.`
      );
    }
  }
}

interface IBuildSelector {
  name: string;
  // Undefined when the selector has no version, so it selects every version of the package
  versions: string[] | undefined;
}

// PNPM reserves these protocols; in particular, `file:1.0.0` isn't a named registry version.
const RESERVED_PROTOCOLS: ReadonlySet<string> = new Set([
  'bitbucket',
  'catalog',
  'custom',
  'file',
  'git',
  'github',
  'gitlab',
  'http',
  'https',
  'jsr',
  'link',
  'npm',
  'runtime',
  'ssh',
  'workspace'
]);
const RESERVED_PROTOCOLS_SINCE: ReadonlyMap<string, string> = new Map([
  ['tool', '12.12.1'],
  ['aqua', '12.26.0'],
  ['gh-release', '12.27.0'],
  ['crate', '12.29.0']
]);

export function getNamedRegistryVersion(
  version: string,
  pnpmVersion: string | undefined
): string | undefined {
  const match: RegExpExecArray | null = /^([a-z][a-z0-9._-]*):(.+)$/i.exec(version);
  if (!match || RESERVED_PROTOCOLS.has(match[1])) return undefined;
  // Only the Package URL scheme is reserved case-insensitively. "FILE" can be a registry alias.
  const since: string | undefined = /^pkg$/i.test(match[1])
    ? '12.5.0'
    : RESERVED_PROTOCOLS_SINCE.get(match[1]);
  if (since && pnpmVersion && semver.gte(pnpmVersion, since)) return undefined;
  return semver.valid(match[2]) ?? undefined;
}

function removeBuildSelectorSuffix(version: string): string {
  // Unlike a lockfile ID, a selector can end in literal parentheses. Check each trailing
  // group separately so file:pkg(test)(react@18.2.0) keeps the directory name.
  let end: number = version.length;
  while (version[end - 1] === ')') {
    let start: number = end - 1;
    let depth: number = 1;
    while (start > 0 && depth > 0) {
      start--;
      if (version[start] === '(') depth--;
      else if (version[start] === ')') depth++;
    }
    if (depth !== 0) break;
    const group: string = version.slice(start + 1, end - 1);
    // Peers can be nested or represented by a compact hash.
    if (!/^(?:patch_hash=.+|[^()]+@.+|[a-f0-9]{32}|[a-z2-7]{26})$/.test(group)) break;
    end = start;
  }
  return version.slice(0, end);
}

export function parseBuildSelector(selector: string): IBuildSelector {
  // The "@" of a scope is the first character, so the version starts after the next "@"
  const versionIndex: number = selector.indexOf('@', 1);
  if (versionIndex < 0) {
    return { name: selector, versions: undefined };
  }
  const versions: string[] = selector
    .slice(versionIndex + 1)
    .split('||')
    .map((version: string) => {
      const trimmedVersion: string = removeBuildSelectorSuffix(version.trim());
      return semver.valid(trimmedVersion) ?? trimmedVersion;
    });
  return { name: selector.slice(0, versionIndex), versions };
}

function toCamelCase(settingName: string): string {
  return settingName.replace(/-([a-z])/g, (match: string, letter: string) => letter.toUpperCase());
}

function toCamelCaseKeys(settings: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(settings).map(([key, value]) => [toCamelCase(key), value]));
}

function formatEnvironmentValue(name: string, value: string | undefined): string | undefined {
  const sensitiveName: boolean =
    isSensitiveNpmConfigEnvironmentVariable(name) ||
    /token|password|passwd|secret|credential|auth|(?:api|access|private)[_-]?key/i.test(name);
  const containsUrl: boolean =
    value !== undefined && /(?:\b[a-z][a-z0-9+.-]*:\/\/|(?:^|\s)\/\/)/i.test(value);
  return sensitiveName || containsUrl ? '<redacted>' : value;
}

// Helper for getPackageManagerEnvironment
function _mergeEnvironmentVariables(
  baseEnv: NodeJS.ProcessEnv,
  environmentVariables?: IConfigurationEnvironment,
  options: {
    debug?: boolean;
    suppressOutput?: boolean;
  } = {}
): NodeJS.ProcessEnv {
  const packageManagerEnv: NodeJS.ProcessEnv = { ...baseEnv };
  const environmentKeys: Map<string, string> = new Map(
    Object.keys(packageManagerEnv).map((name) => [
      process.platform === 'win32' ? name.toUpperCase() : name,
      name
    ])
  );

  if (environmentVariables) {
    // eslint-disable-next-line no-console
    const log: ((message: string) => void) | undefined = options.suppressOutput ? undefined : console.log;
    // eslint-disable-next-line guard-for-in
    for (const envVar in environmentVariables) {
      let setEnvironmentVariable: boolean = true;
      const lookupKey: string = process.platform === 'win32' ? envVar.toUpperCase() : envVar;
      const existingName: string | undefined = environmentKeys.get(lookupKey);
      const configuredValue: string | undefined = formatEnvironmentValue(
        envVar,
        environmentVariables[envVar].value
      );
      log?.(`\nProcessing definition for environment variable: ${envVar}`);

      if (existingName !== undefined) {
        setEnvironmentVariable = false;
        log?.(`Environment variable already defined:`);
        log?.(`  Name: ${envVar}`);
        log?.(`  Existing value: ${formatEnvironmentValue(existingName, packageManagerEnv[existingName])}`);
        log?.(`  Value set in ${RushConstants.rushJsonFilename}: ${configuredValue}`);

        if (environmentVariables[envVar].override) {
          setEnvironmentVariable = true;
          log?.(
            `Overriding the environment variable with the value set in ${RushConstants.rushJsonFilename}.`
          );
        } else {
          log?.(Colorize.yellow(`WARNING: Not overriding the value of the environment variable.`));
        }
      }

      if (setEnvironmentVariable) {
        if (options.debug) {
          log?.(`Setting environment variable for package manager.`);
          log?.(`  Name: ${envVar}`);
          log?.(`  Value: ${configuredValue}`);
        }
        if (existingName !== undefined && existingName !== envVar) {
          delete packageManagerEnv[existingName];
        }
        packageManagerEnv[envVar] = environmentVariables[envVar].value;
        environmentKeys.set(lookupKey, envVar);
      }
    }
  }

  return packageManagerEnv;
}
