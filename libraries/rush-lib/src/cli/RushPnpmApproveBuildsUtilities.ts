// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import * as fs from 'node:fs';
import * as path from 'node:path';

import {
  FileConstants,
  FileSystem,
  JsonFile,
  type JsonObject,
  Objects,
  Path
} from '@rushstack/node-core-library';
import type { ITerminal } from '@rushstack/terminal';

import { RushConfiguration } from '../api/RushConfiguration';
import type { RushConfigurationProject } from '../api/RushConfigurationProject';
import type { Subspace } from '../api/Subspace';
import { RushConstants } from '../logic/RushConstants';
import { InstallHelpers } from '../logic/installManager/InstallHelpers';
import {
  getCommonPnpmConfigFilePath,
  getEffectiveAllowBuilds,
  getEffectivePnpmOptions,
  getOtherSubspacesSharingPnpmConfig
} from '../logic/pnpm/EffectivePnpmOptions';
import {
  getPnpmBuildPolicySources,
  type PnpmBuildSetting,
  PnpmOptionsConfiguration
} from '../logic/pnpm/PnpmOptionsConfiguration';
import { PnpmWorkspaceFile } from '../logic/pnpm/PnpmWorkspaceFile';

export interface IApprovalInputs {
  rushJson: Buffer;
  subspacesJson: Buffer | undefined;
}

// The first snapshot precedes RushConfiguration itself, so derive the common folder from rush.json.
export function readApprovalInputs(rushJsonFile: string): IApprovalInputs {
  const rushJson: Buffer = FileSystem.readFileToBuffer(rushJsonFile);
  const commonRushConfigFolder: string = path.join(
    path.dirname(rushJsonFile),
    RushConstants.commonFolderName,
    'config',
    'rush'
  );
  let subspacesJson: Buffer | undefined;
  try {
    subspacesJson = FileSystem.readFileToBuffer(
      path.join(commonRushConfigFolder, RushConstants.subspacesConfigFilename)
    );
  } catch (error) {
    if (!FileSystem.isNotExistError(error as Error)) {
      throw error;
    }
  }
  return { rushJson, subspacesJson };
}

/**
 * The build settings that Rush generated for PNPM.
 */
export interface IBuildPolicySnapshot {
  /** The boolean entries of "allowBuilds" in pnpm-workspace.yaml */
  allowBuilds: Record<string, boolean>;
  hasAllowBuilds: boolean;
  /** Even an empty "permissions" map changes where PNPM records decisions. */
  hasPermissions: boolean;
  /** Lists in pnpm-workspace.yaml, before merging package.json entries for decision detection. */
  workspaceOnly?: string[];
  workspaceIgnored?: string[];
  onlyBuiltDependencies: string[];
  ignoredBuiltDependencies: string[];
  /** "packageExtensions" in pnpm-workspace.yaml */
  packageExtensions: Record<string, unknown>;
}

export interface IBuildDecisions {
  approved: string[];
  denied: string[];
}

// Some Windows network file systems return zero or all ones instead of a file ID.
export function hasFileId(file: fs.BigIntStats): boolean {
  return file.dev > 0n && file.ino > 0n && file.ino !== 0xffffffffffffffffn;
}

export function getStringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === 'string') : [];
}

export function getNeverBuiltDependenciesConflictMessage(): string {
  return (
    `Cannot record an approval in ${RushConstants.pnpmConfigFilename}, because PNPM 10 rejects ` +
    `"globalNeverBuiltDependencies" together with "globalOnlyBuiltDependencies".  Move the packages of ` +
    `"globalNeverBuiltDependencies" into "globalAllowBuilds" with the value false (PNPM 10.26.0 or newer) or ` +
    `into "ignoredBuiltDependencies" in "pnpmWorkspaceSettings", and remove "globalNeverBuiltDependencies".`
  );
}

// PNPM already recorded its decisions in the files that Rush generated, so running "rush-pnpm approve-builds"
// again may not ask about the same packages
export function getUnsavedDecisionsAdvice(decisions: readonly string[]): string {
  return (
    `PNPM recorded ${decisions.join(', ')}.  Add them to ${RushConstants.pnpmConfigFilename} yourself, ` +
    'using a file that belongs to this subspace alone, because running the command again may not ask about them.'
  );
}

/** Reports the decisions that Rush discarded after PNPM failed, when it restored the pending builds. */
export function getRestoredDecisionsWarning(decisions: readonly string[]): string {
  return (
    `PNPM failed, so Rush did not save the decisions that it recorded: ${decisions.join(', ')}.  ` +
    'Rush restored the pending builds, so "rush-pnpm approve-builds" asks about them again.'
  );
}

/** Reports the decisions that Rush discarded after PNPM failed, when it could not restore the pending builds. */
export function getUnrestoredDecisionsWarning(decisions: readonly string[]): string {
  return `PNPM failed, so Rush did not save its decisions.  ${getUnsavedDecisionsAdvice(decisions)}`;
}

/**
 * Returns the decisions that PNPM made while "approve-builds" ran, which are the settings that are new or
 * different afterwards. The unchanged ones come from the settings that Rush generated, whose values are not
 * decisions, and can be out of date. PNPM 10 also writes the settings that it read from "allowBuilds" to the lists
 * in package.json, so those are not decisions either.
 */
export function getNewBuildDecisions(
  before: IBuildPolicySnapshot,
  after: IBuildPolicySnapshot,
  alreadyIgnored: readonly string[]
): IBuildDecisions {
  const approved: Set<string> = new Set();
  const denied: Set<string> = new Set();
  for (const [packageName, allowed] of Object.entries(after.allowBuilds)) {
    if (before.allowBuilds[packageName] !== allowed) {
      (allowed ? approved : denied).add(packageName);
    }
  }
  for (const packageName of after.onlyBuiltDependencies) {
    if (!before.onlyBuiltDependencies.includes(packageName) && before.allowBuilds[packageName] !== true) {
      approved.add(packageName);
    }
  }
  for (const packageName of after.ignoredBuiltDependencies) {
    if (!before.ignoredBuiltDependencies.includes(packageName) && before.allowBuilds[packageName] !== false) {
      denied.add(packageName);
    }
  }

  return {
    // A package that PNPM both approved and denied stays denied
    approved: Array.from(approved).filter((packageName) => !denied.has(packageName)),
    denied: Array.from(denied).filter((packageName) => !alreadyIgnored.includes(packageName))
  };
}

/**
 * Refuses to save build decisions to a pnpm-config.json whose build settings other subspaces inherit.
 */
export function throwIfSharedBuildConfig(
  settings: readonly PnpmBuildSetting[],
  rushConfiguration: RushConfiguration,
  original: { rushConfiguration: RushConfiguration; subspace: Subspace }
): void {
  if (!rushConfiguration.subspacesFeatureEnabled && !original.rushConfiguration.subspacesFeatureEnabled) {
    return;
  }

  const subspace: Subspace = rushConfiguration.getSubspace(original.subspace.subspaceName);
  const filename: string = subspace.getPnpmConfigFilePath();
  if (!Path.isEqual(filename, original.subspace.getPnpmConfigFilePath())) {
    throw new Error(
      `The configuration folder for "${subspace.subspaceName}" changed while PNPM was running.`
    );
  }

  // stat follows symlinks and also identifies hard links. Check the current paths, not cached subspace
  // settings: another subspace can start or stop using the common fallback while PNPM waits for answers.
  const owner: fs.BigIntStats = fs.statSync(filename, { bigint: true });
  const isOwner = (source: string, file: fs.BigIntStats): boolean => {
    if (hasFileId(owner) && hasFileId(file)) {
      return file.dev === owner.dev && file.ino === owner.ino;
    }
    if (Path.isEqual(fs.realpathSync.native(filename), fs.realpathSync.native(source))) {
      return true;
    }
    if (owner.nlink > 1n && file.nlink > 1n && owner.size === file.size) {
      throw new Error(
        `Cannot determine whether ${filename} and ${source} are hard links to the same file ` +
          'because the file system does not provide file IDs. Use a separate pnpm-config.json file.'
      );
    }
    return false;
  };
  const sharesPolicy = (configPath: string): boolean | undefined => {
    try {
      for (const source of getPnpmBuildPolicySources(configPath, settings)) {
        const file: fs.BigIntStats | undefined = fs.statSync(source, {
          bigint: true,
          throwIfNoEntry: false
        });
        if (!file) {
          if (source === configPath) {
            return undefined;
          }
          throw new Error(`${source} does not exist.`);
        }
        if (isOwner(source, file)) {
          return true;
        }
      }
    } catch (error) {
      throw new Error(
        `Build approvals are blocked until the configuration in ${configPath} is fixed. ` +
          `Rush cannot rule out a shared build policy: ${(error as Error).message}`
      );
    }
    return false;
  };
  const common: boolean = sharesPolicy(getCommonPnpmConfigFilePath(rushConfiguration)) ?? false;
  const sharedWith: string[] = [];
  if (common) {
    sharedWith.push('the common configuration');
  }
  for (const other of rushConfiguration.subspaces) {
    if (other !== subspace && (sharesPolicy(other.getPnpmConfigFilePath()) ?? common)) {
      sharedWith.push(`the "${other.subspaceName}" subspace`);
    }
  }
  if (sharedWith.length > 0) {
    throw new Error(
      `The "rush-pnpm approve-builds" command cannot proceed because the "${original.subspace.subspaceName}" ` +
        `subspace shares ${filename} with ${sharedWith.join(', ')}. ` +
        'Use a separate pnpm-config.json file whose build settings are not inherited by other subspaces.'
    );
  }
}

/** Reads the build decisions that PNPM recorded in the generated files of a subspace. */
export async function readBuildPolicySnapshotAsync(
  subspaceTempFolder: string
): Promise<IBuildPolicySnapshot> {
  const workspaceFile: PnpmWorkspaceFile | undefined = await PnpmWorkspaceFile.tryLoadAsync(
    `${subspaceTempFolder}/${RushConstants.pnpmWorkspaceFileName}`
  );
  const allowBuilds: Record<string, boolean> = {};
  for (const [packageName, allowed] of Object.entries<unknown>(workspaceFile?.allowBuilds ?? {})) {
    // PNPM 11 marks the packages that it has not asked about yet with a "set this to true or false" string
    if (typeof allowed === 'boolean') {
      allowBuilds[packageName] = allowed;
    }
  }

  // PNPM 10 records its answers as lists in the "pnpm" field of package.json
  // Example: "C:\MyRepo\common\temp\package.json"
  const commonPackageJsonFilename: string = `${subspaceTempFolder}/${FileConstants.PackageJson}`;
  const pnpmSection: JsonObject | undefined = (await FileSystem.existsAsync(commonPackageJsonFilename))
    ? (await JsonFile.loadAsync(commonPackageJsonFilename))?.pnpm
    : undefined;

  // PNPM 10 also copies the lists of pnpm-workspace.yaml (generated from "pnpmWorkspaceSettings") into the ones
  // that it writes to package.json, and those copies are not decisions either
  const workspaceYamlFilename: string = `${subspaceTempFolder}/${RushConstants.pnpmWorkspaceFileName}`;
  let workspaceYaml: unknown;
  if (await FileSystem.existsAsync(workspaceYamlFilename)) {
    const yamlModule: typeof import('js-yaml') = await import('js-yaml');
    workspaceYaml = yamlModule.load(await FileSystem.readFileAsync(workspaceYamlFilename));
  }
  const yamlSettings: Record<string, unknown> =
    typeof workspaceYaml === 'object' && workspaceYaml !== null
      ? (workspaceYaml as Record<string, unknown>)
      : {};
  const { packageExtensions } = yamlSettings;
  const workspaceOnly: string[] | undefined =
    yamlSettings.onlyBuiltDependencies === undefined
      ? undefined
      : getStringArray(yamlSettings.onlyBuiltDependencies);
  const workspaceIgnored: string[] | undefined =
    yamlSettings.ignoredBuiltDependencies === undefined
      ? undefined
      : getStringArray(yamlSettings.ignoredBuiltDependencies);
  return {
    allowBuilds,
    hasAllowBuilds: !!workspaceFile?.allowBuilds,
    hasPermissions: Object.prototype.hasOwnProperty.call(yamlSettings, 'permissions'),
    workspaceOnly,
    workspaceIgnored,
    onlyBuiltDependencies: Array.from(
      new Set([...getStringArray(pnpmSection?.onlyBuiltDependencies), ...(workspaceOnly ?? [])])
    ),
    ignoredBuiltDependencies: Array.from(
      new Set([...getStringArray(pnpmSection?.ignoredBuiltDependencies), ...(workspaceIgnored ?? [])])
    ),
    packageExtensions:
      typeof packageExtensions === 'object' && packageExtensions !== null && !Array.isArray(packageExtensions)
        ? (packageExtensions as Record<string, unknown>)
        : {}
  };
}

/** The snapshot for a command that has no generated files to compare with. */
export const EMPTY_BUILD_POLICY_SNAPSHOT: Readonly<IBuildPolicySnapshot> = {
  allowBuilds: {},
  hasAllowBuilds: false,
  hasPermissions: false,
  onlyBuiltDependencies: [],
  ignoredBuiltDependencies: [],
  packageExtensions: {}
};

/**
 * PNPM 12.11 and newer record the decisions in "permissions" if pnpm-workspace.yaml has that setting, and its rules
 * take precedence over "allowBuilds", so Rush could neither find nor apply what it saves.
 */
function throwIfPermissionsSet(
  pnpmOptions: PnpmOptionsConfiguration,
  rushConfiguration: RushConfiguration,
  semver: typeof import('semver'),
  pnpmOptionsJsonFilename: string
): void {
  if (
    semver.gte(rushConfiguration.packageManagerToolVersion, '12.11.0') &&
    pnpmOptions.pnpmWorkspaceSettings &&
    Object.prototype.hasOwnProperty.call(pnpmOptions.pnpmWorkspaceSettings, 'permissions')
  ) {
    throw new Error(
      `The "rush-pnpm approve-builds" command cannot save the decisions of PNPM because "permissions" ` +
        `is set in "pnpmWorkspaceSettings" in ${pnpmOptions.jsonFilename ?? pnpmOptionsJsonFilename}, ` +
        'where PNPM would record them instead of "allowBuilds".  Edit the build rules in "permissions" ' +
        'yourself, or migrate the rules to "globalAllowBuilds", remove "permissions" and run "rush update".'
    );
  }
}

/**
 * PNPM asks about the build scripts that the generated files do not deny and runs the approved ones before Rush
 * can keep a denial of pnpm-config.json, so those files must already contain every denial.
 */
export function checkInstalledBuildPolicy(
  installed: IBuildPolicySnapshot,
  pnpmOptions: PnpmOptionsConfiguration,
  rushConfiguration: RushConfiguration,
  semver: typeof import('semver')
): void {
  checkBuildSettingsUnchanged(pnpmOptions, 'before PNPM could start');
  const version: string = rushConfiguration.packageManagerToolVersion;
  if (installed.hasPermissions && semver.gte(version, '12.11.0')) {
    throw new Error(
      `PNPM would still record build decisions in "permissions" in the generated ` +
        `${RushConstants.pnpmWorkspaceFileName} instead of "allowBuilds".  Run "rush update" to apply the ` +
        'current settings, then run "rush-pnpm approve-builds" again.'
    );
  }
  const currentAllowBuilds: Record<string, boolean> | undefined = getEffectiveAllowBuilds(pnpmOptions);
  const denials: string[] = [];
  const missing: string[] = [];
  if (getBuildSettingsToUpdate(rushConfiguration, pnpmOptions, semver).includes('globalAllowBuilds')) {
    for (const [selector, allowed] of Object.entries(currentAllowBuilds ?? {})) {
      if (!allowed) {
        denials.push(selector);
        if (installed.allowBuilds[selector] !== false) {
          missing.push(`"${selector}": false`);
        }
      }
    }
  }
  // PNPM 10 applies YAML after package.json. Even an empty YAML list overrides its counterpart, and
  // converting allowBuilds creates both lists. The union is only for detecting copied decisions.
  const usesAllowBuilds: boolean = installed.hasAllowBuilds && semver.gte(version, '10.26.0');
  if (
    rushConfiguration.pnpmOptions.useWorkspaces &&
    semver.gte(version, '10.6.0') &&
    semver.lt(version, '11.0.0')
  ) {
    const ignored: string[] =
      installed.workspaceIgnored ?? (usesAllowBuilds ? [] : installed.ignoredBuiltDependencies);
    for (const selector of getStringArray(pnpmOptions.pnpmWorkspaceSettings?.ignoredBuiltDependencies)) {
      denials.push(selector);
      if (!ignored.includes(selector) && !(usesAllowBuilds && installed.allowBuilds[selector] === false)) {
        missing.push(`"${selector}" in "ignoredBuiltDependencies"`);
      }
    }
  }
  if (missing.length > 0) {
    throw new Error(
      `The files that Rush generated for PNPM do not include the denials ${missing.join(', ')} of ` +
        `${RushConstants.pnpmConfigFilename} yet, so PNPM could run those build scripts.  Run "rush install" ` +
        'or "rush update" to apply the current settings, then run "rush-pnpm approve-builds" again.'
    );
  }
  // PNPM 10 can still run a matching approval even if the generated file also contains the denial.
  if (denials.length > 0 && semver.lt(version, '11.0.0')) {
    const installedApprovals: string[] = [
      ...Object.keys(installed.allowBuilds).filter((selector) => installed.allowBuilds[selector]),
      ...(installed.workspaceOnly ?? (usesAllowBuilds ? [] : installed.onlyBuiltDependencies))
    ];
    for (const selector of installedApprovals) {
      if (
        currentAllowBuilds?.[selector] !== true &&
        denials.some((entry) => InstallHelpers.doBuildSelectorsOverlap(selector, entry))
      ) {
        throw new Error(
          `The stale approval for "${selector}" in the generated files conflicts with a denial in ` +
            `${RushConstants.pnpmConfigFilename}.  Run "rush update" before running "rush-pnpm approve-builds" again.`
        );
      }
    }
  }
}

/** Refuses to continue if the build settings of pnpm-config.json changed since Rush loaded them. */
export function checkBuildSettingsUnchanged(
  pnpmOptions: PnpmOptionsConfiguration,
  when: 'before PNPM could start' | 'while PNPM was running'
): void {
  const changedSettings: string[] = pnpmOptions._getBuildSettingsChangedOnDisk();
  if (changedSettings.length > 0) {
    throw new Error(
      `The ${changedSettings.map((name) => `"${name}"`).join(', ')} in ` +
        `${pnpmOptions.jsonFilename ?? RushConstants.pnpmConfigFilename} changed ${when}.`
    );
  }
}

/**
 * PNPM 12.30 and newer can add an optional "node" peer to "packageExtensions" for an approved package before
 * rebuilding it, but Rush generates them from "globalPackageExtensions" on update.
 */
export function getPackageExtensionsAdvice(
  baseline: IBuildPolicySnapshot,
  snapshot: IBuildPolicySnapshot,
  pnpmOptions: PnpmOptionsConfiguration
): string | undefined {
  const changedExtensions: Record<string, unknown> = {};
  for (const [selector, extension] of Object.entries(snapshot.packageExtensions)) {
    if (
      !Objects.areDeepEqual(baseline.packageExtensions[selector], extension) &&
      !Objects.areDeepEqual(pnpmOptions.globalPackageExtensions?.[selector], extension)
    ) {
      changedExtensions[selector] = extension;
    }
  }
  if (Object.keys(changedExtensions).length > 0) {
    return (
      `PNPM changed "packageExtensions".  Merge these entries into "globalPackageExtensions" in ` +
      `${pnpmOptions.jsonFilename ?? RushConstants.pnpmConfigFilename}, then run "rush update": ` +
      JSON.stringify(changedExtensions)
    );
  }
}

/** The decisions that PNPM recorded before it failed, except approvals that the configuration denies. */
export function getUnsavedDecisions(
  baseline: IBuildPolicySnapshot,
  snapshot: IBuildPolicySnapshot,
  pnpmOptions: PnpmOptionsConfiguration
): string[] {
  const ignored: string[] = getStringArray(pnpmOptions.pnpmWorkspaceSettings?.ignoredBuiltDependencies);
  const { approved, denied } = getNewBuildDecisions(baseline, snapshot, ignored);
  const configuredDenials: string[] = [
    ...Object.entries(getEffectiveAllowBuilds(pnpmOptions) ?? {})
      .filter(([, allowed]: [string, boolean]) => !allowed)
      .map(([selector]: [string, boolean]) => selector),
    ...ignored
  ];
  return [
    ...approved
      .filter(
        (packageName: string) =>
          !configuredDenials.some((entry: string) =>
            InstallHelpers.doBuildSelectorsOverlap(packageName, entry)
          )
      )
      .map((packageName) => `"${packageName}": true`),
    ...denied.map((packageName) => `"${packageName}": false`)
  ];
}

/**
 * Reads the decisions that PNPM recorded before it failed, or reports why they are unknown. This also reports
 * a change of "packageExtensions", before Rush restores the generated files.
 */
export async function readUnsavedDecisionsAsync(
  baseline: IBuildPolicySnapshot,
  subspace: Subspace,
  terminal: ITerminal
): Promise<string[]> {
  try {
    const folder: string = subspace.getSubspaceTempFolderPath();
    const snapshot: IBuildPolicySnapshot = await readBuildPolicySnapshotAsync(folder);
    // The policy may have changed while PNPM was prompting. Never advise overriding a new denial.
    const pnpmOptions: PnpmOptionsConfiguration = PnpmOptionsConfiguration.loadFromJsonFileOrThrow(
      subspace.getPnpmConfigFilePath(),
      folder
    );
    const extensionAdvice: string | undefined = getPackageExtensionsAdvice(baseline, snapshot, pnpmOptions);
    if (extensionAdvice) {
      terminal.writeWarningLine(extensionAdvice);
    }
    return getUnsavedDecisions(baseline, snapshot, pnpmOptions);
  } catch (error) {
    terminal.writeWarningLine(
      `PNPM failed, and Rush could not determine which decisions it recorded: ${(error as Error).message}`
    );
    return [];
  }
}

/** Rejects an approval that Rush could not save, before PNPM runs the approved build scripts. */
export async function checkCanApproveBuildsAsync(
  subspace: Subspace,
  rushConfiguration: RushConfiguration,
  semver: typeof import('semver'),
  pnpmOptionsJsonFilename: string
): Promise<void> {
  const pnpmOptions: PnpmOptionsConfiguration = getApproveBuildsPnpmOptionsOrThrow(
    subspace,
    rushConfiguration
  );
  throwIfPermissionsSet(pnpmOptions, rushConfiguration, semver, pnpmOptionsJsonFilename);
  const settings: PnpmBuildSetting[] = getBuildSettingsToUpdate(rushConfiguration, pnpmOptions, semver);
  throwIfSharedBuildConfig(settings, rushConfiguration, { rushConfiguration, subspace });
  await pnpmOptions._checkCanSaveAsync();
  if (settings.includes('globalAllowBuilds')) {
    if (pnpmOptions.globalOnlyBuiltDependencies || pnpmOptions.globalNeverBuiltDependencies) {
      // The legacy lists become "globalAllowBuilds" entries, which fails if another file defines them
      await pnpmOptions._checkGlobalAllowBuildsUpdateAsync(getEffectiveAllowBuilds(pnpmOptions));
    }
  } else {
    // PNPM 10 with the legacy lists: the approvals are added to "globalOnlyBuiltDependencies"
    if (pnpmOptions.globalNeverBuiltDependencies && !pnpmOptions.globalOnlyBuiltDependencies) {
      throw new Error(getNeverBuiltDependenciesConflictMessage());
    }
    await pnpmOptions._checkGlobalOnlyBuiltDependenciesUpdateAsync(
      pnpmOptions.globalOnlyBuiltDependencies ?? []
    );
  }
}

/** The configuration that "approve-builds" saves to, which must belong to this subspace alone. */
export function getApproveBuildsPnpmOptionsOrThrow(
  subspace: Subspace,
  rushConfiguration: RushConfiguration
): PnpmOptionsConfiguration {
  const pnpmOptions: PnpmOptionsConfiguration | undefined = subspace.getPnpmOptions();
  if (pnpmOptions) {
    return pnpmOptions;
  }

  const subspaceConfigFolder: string = subspace.getSubspaceConfigFolderPath();
  if (!rushConfiguration.subspacesFeatureEnabled) {
    throw new Error(
      `The "rush-pnpm approve-builds" command cannot proceed without a pnpm-config.json file.` +
        `  Create one in this folder: ${subspaceConfigFolder}`
    );
  }

  const { pnpmConfigFilePath } = getEffectivePnpmOptions(subspace, rushConfiguration);
  const otherSubspaces: Subspace[] = getOtherSubspacesSharingPnpmConfig(subspace, rushConfiguration);
  const sharedWith: string =
    otherSubspaces.length > 0
      ? `also used by the ${otherSubspaces.map((otherSubspace) => `"${otherSubspace.subspaceName}"`).join(', ')} subspace`
      : 'shared by the subspaces that have no pnpm-config.json of their own';
  throw new Error(
    `The "rush-pnpm approve-builds" command cannot proceed because the "${subspace.subspaceName}" subspace ` +
      `has no pnpm-config.json file of its own. It uses ${pnpmConfigFilePath}, which is ${sharedWith}, ` +
      `so approving build scripts would also allow them in those subspaces.` +
      `  To record the approvals for this subspace only, create a pnpm-config.json file in this folder: ` +
      subspaceConfigFolder
  );
}

/** The build settings that "approve-builds" updates for this PNPM version and configuration. */
export function getBuildSettingsToUpdate(
  rushConfiguration: RushConfiguration,
  pnpmOptions: PnpmOptionsConfiguration,
  semver: typeof import('semver')
): PnpmBuildSetting[] {
  const version: string = rushConfiguration.packageManagerToolVersion;
  const { globalOnlyBuiltDependencies, globalNeverBuiltDependencies } = pnpmOptions;
  if (
    semver.lt(version, '11.0.0') &&
    (semver.lt(version, '10.26.0') || globalOnlyBuiltDependencies || globalNeverBuiltDependencies)
  ) {
    return rushConfiguration.pnpmOptions.useWorkspaces && semver.gte(version, '10.6.0')
      ? ['globalOnlyBuiltDependencies', 'ignoredBuiltDependencies']
      : ['globalOnlyBuiltDependencies'];
  }

  // Migrating a legacy list also removes it from every configuration that inherits it.
  const settings: PnpmBuildSetting[] = ['globalAllowBuilds'];
  if (globalOnlyBuiltDependencies) {
    settings.push('globalOnlyBuiltDependencies');
  }
  if (globalNeverBuiltDependencies) {
    settings.push('globalNeverBuiltDependencies');
  }
  return settings;
}

/** Refuses to continue if rush.json or subspaces.json changed since the snapshot. */
export function checkApprovalInputs(
  snapshot: IApprovalInputs | undefined,
  rushJsonFile: string,
  when: 'before PNPM could start' | 'while PNPM was running'
): void {
  if (!snapshot) {
    throw new Error('Missing the repository configuration snapshot for "approve-builds".');
  }
  const { rushJson, subspacesJson } = readApprovalInputs(rushJsonFile);
  if (!snapshot.rushJson.equals(rushJson)) {
    throw new Error(`${RushConstants.rushJsonFilename} changed ${when}.`);
  }
  const previous: Buffer | undefined = snapshot.subspacesJson;
  if (previous ? !subspacesJson?.equals(previous) : subspacesJson !== undefined) {
    throw new Error(`${RushConstants.subspacesConfigFilename} changed ${when}.`);
  }
}

/** What "approve-builds" started with. */
export interface IApprovalContext {
  rushConfiguration: RushConfiguration;
  subspace: Subspace;
  approvalInputs: IApprovalInputs | undefined;
}

/** Refuses to save decisions if the repository changed in a way that affects them while PNPM was running. */
export function checkApprovalContext(current: RushConfiguration, original: IApprovalContext): void {
  if (
    current.rushConfigurationJson.rushVersion !==
      original.rushConfiguration.rushConfigurationJson.rushVersion ||
    current.packageManager !== original.rushConfiguration.packageManager ||
    current.packageManagerToolVersion !== original.rushConfiguration.packageManagerToolVersion
  ) {
    throw new Error(
      `The Rush version or package manager in ${RushConstants.rushJsonFilename} changed while PNPM was running.`
    );
  }
  if (current.pnpmOptions.useWorkspaces !== original.rushConfiguration.pnpmOptions.useWorkspaces) {
    throw new Error('The "useWorkspaces" setting changed while PNPM was running.');
  }

  const subspace: Subspace = current.getSubspace(original.subspace.subspaceName);
  const projects: readonly RushConfigurationProject[] = original.subspace.getProjects();
  if (
    projects.length !== subspace.getProjects().length ||
    projects.some(({ packageName, projectFolder }) => {
      const project: RushConfigurationProject | undefined = current.getProjectByName(packageName);
      return project?.subspace !== subspace || project.projectFolder !== projectFolder;
    })
  ) {
    throw new Error(
      `The projects or their folders in "${subspace.subspaceName}" changed while PNPM was running.`
    );
  }
  checkApprovalInputs(
    original.approvalInputs,
    original.rushConfiguration.rushJsonFile,
    'while PNPM was running'
  );
}

// PNPM runs the build scripts of a package that an approval selects, even when an ignored entry selects it too
function isIgnoredByWorkspaceSettings(
  selector: string,
  ignoredByWorkspaceSettings: readonly string[]
): boolean {
  return ignoredByWorkspaceSettings.some((entry: string) =>
    InstallHelpers.doBuildSelectorsOverlap(selector, entry)
  );
}

/**
 * Splits what PNPM 10 recorded with the legacy lists into what Rush can add to pnpm-config.json, and warns
 * about decisions that conflict with the settings there, which win.
 */
export function getLegacyBuildDecisions(
  decisions: IBuildDecisions,
  currentOnly: readonly string[],
  currentNever: readonly string[],
  ignoredByWorkspaceSettings: readonly string[],
  terminal: ITerminal
): { approvals: string[]; denials: string[] } {
  const approvals: string[] = [];
  for (const packageName of decisions.approved) {
    if (currentNever.includes(packageName)) {
      terminal.writeWarningLine(
        `PNPM recorded "${packageName}": true, but "globalNeverBuiltDependencies" in ${RushConstants.pnpmConfigFilename} ` +
          `denies it.  Rush kept the denial.`
      );
    } else if (isIgnoredByWorkspaceSettings(packageName, ignoredByWorkspaceSettings)) {
      terminal.writeWarningLine(
        `PNPM recorded "${packageName}": true, but "ignoredBuiltDependencies" in "pnpmWorkspaceSettings" ` +
          `in ${RushConstants.pnpmConfigFilename} denies it.  Rush kept the denial.`
      );
    } else if (!currentOnly.includes(packageName)) {
      approvals.push(packageName);
    }
  }
  const denials: string[] = [];
  for (const packageName of decisions.denied) {
    if (currentOnly.includes(packageName)) {
      terminal.writeWarningLine(
        `PNPM recorded "${packageName}": false, but "globalOnlyBuiltDependencies" in ${RushConstants.pnpmConfigFilename} ` +
          `allows it.  Rush kept the approval.`
      );
    } else if (!currentNever.includes(packageName)) {
      denials.push(packageName);
    }
  }
  return { approvals, denials };
}

/**
 * Adds what PNPM recorded in allowBuilds to the current decisions. The entries in pnpm-config.json win over
 * what PNPM recorded, and approving never removes one, so a mismatch cannot make the policy less restrictive.
 */
export function mergeAllowBuildsDecisions(
  decisions: IBuildDecisions,
  currentAllowBuilds: Record<string, boolean> | undefined,
  ignoredByWorkspaceSettings: readonly string[],
  terminal: ITerminal
): { approvedAllowBuilds: Record<string, boolean>; newDecisions: string[] } {
  const approvedAllowBuilds: Record<string, boolean> = {};
  for (const [packageName, allowed] of Object.entries(currentAllowBuilds ?? {})) {
    approvedAllowBuilds[packageName] = allowed;
  }
  // A broader or differently qualified approval, such as "pkg@file:../pkg.tgz" for a denied "pkg", would let
  // PNPM run what the denial selects
  const getOverlappingDenial = (selector: string): string | undefined =>
    Object.entries(currentAllowBuilds ?? {}).find(
      ([entry, allowed]: [string, boolean]) =>
        !allowed && InstallHelpers.doBuildSelectorsOverlap(selector, entry)
    )?.[0];
  const newDecisions: string[] = [];
  for (const [packageNames, allowed] of [
    [decisions.approved, true],
    [decisions.denied, false]
  ] as const) {
    for (const packageName of packageNames) {
      if (!Object.hasOwn(approvedAllowBuilds, packageName)) {
        const denial: string | undefined = allowed ? getOverlappingDenial(packageName) : undefined;
        if (denial !== undefined) {
          terminal.writeWarningLine(
            `PNPM recorded "${packageName}": true, but "${denial}": false in "globalAllowBuilds" in ` +
              `${RushConstants.pnpmConfigFilename} denies it.  Rush kept the denial.`
          );
        } else if (allowed && isIgnoredByWorkspaceSettings(packageName, ignoredByWorkspaceSettings)) {
          terminal.writeWarningLine(
            `PNPM recorded "${packageName}": true, but "ignoredBuiltDependencies" in "pnpmWorkspaceSettings" ` +
              `in ${RushConstants.pnpmConfigFilename} denies it.  Rush kept the denial.`
          );
        } else {
          approvedAllowBuilds[packageName] = allowed;
          newDecisions.push(`"${packageName}": ${allowed}`);
        }
      } else if (approvedAllowBuilds[packageName] !== allowed) {
        terminal.writeWarningLine(
          `PNPM recorded "${packageName}": ${allowed}, but "globalAllowBuilds" in ${RushConstants.pnpmConfigFilename} ` +
            `${allowed ? 'denies' : 'allows'} it.  Rush kept the ${allowed ? 'denial' : 'approval'}; ` +
            `set it to ${allowed} there to ${allowed ? 'allow' : 'deny'} its build scripts.`
        );
      }
    }
  }
  return { approvedAllowBuilds, newDecisions };
}

/** Refuses to save the decisions of PNPM if anything that they depend on changed while PNPM was running. */
export function checkCanSaveDecisions(
  pnpmOptions: PnpmOptionsConfiguration,
  settings: readonly PnpmBuildSetting[],
  original: IApprovalContext
): void {
  checkApprovalInputs(
    original.approvalInputs,
    original.rushConfiguration.rushJsonFile,
    'while PNPM was running'
  );
  const current: RushConfiguration = RushConfiguration.loadFromConfigurationFile(
    original.rushConfiguration.rushJsonFile
  );
  throwIfSharedBuildConfig(settings, current, original);
  checkBuildSettingsUnchanged(pnpmOptions, 'while PNPM was running');
  checkApprovalContext(current, original);
}
