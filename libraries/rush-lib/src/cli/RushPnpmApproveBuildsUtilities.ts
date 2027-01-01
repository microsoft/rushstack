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
  getOnlyBuiltDependenciesFile,
  getPnpmBuildPolicySources,
  pinBuildFile,
  type PnpmBuildSetting,
  type PnpmOptionsConfiguration
} from '../logic/pnpm/PnpmOptionsConfiguration';
import {
  checkApprovalSelectorsAsync,
  checkBuildDenials,
  checkBuildSettingsUnchanged,
  checkPnpmApprovalEnvironmentAsync,
  isPnpmBlanketBuildOption,
  isPnpmDirectoryOption
} from '../logic/pnpm/PnpmBuildPolicy';
import { PNPM_OPTIONS_WITH_VALUE, PNPM_SEPARATOR } from './RushPnpmCommandLineArguments';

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
  hasManifestAllowBuilds: boolean;
  /** Even an empty "permissions" map changes where PNPM records decisions. */
  hasPermissions: boolean;
  workspace: Record<string, unknown>;
  hasOnlyBuiltDependenciesFile: boolean;
  projectScopedOptionalPeers: boolean;
  /** The list in pnpm-workspace.yaml, before merging package.json entries for decision detection. */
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

/**
 * The decisions that PNPM recorded and the current policy lacks. The current policy may have changed while PNPM was
 * prompting, so this never includes an approval that it denies, or one that Rush could not reconcile with it.
 */
function getUnsavedBuildDecisions(
  { approved, denied }: IBuildDecisions,
  pnpmOptions: PnpmOptionsConfiguration | undefined,
  canReportApprovals: boolean,
  pnpmVersion: string
): IBuildDecisions {
  const current: Record<string, boolean> | undefined = pnpmOptions && getEffectiveAllowBuilds(pnpmOptions);
  const configuredDenials: Set<string> = new Set(
    getStringArray(pnpmOptions?.pnpmWorkspaceSettings?.ignoredBuiltDependencies)
  );
  for (const [selector, allowed] of Object.entries(current ?? {})) {
    if (!allowed) configuredDenials.add(selector);
  }
  const denials: string[] = denied.filter((name) => !configuredDenials.has(name));
  const blocked: string[] = [...configuredDenials, ...denials];
  const approvals: string[] =
    pnpmOptions &&
    pnpmOptions.pnpmWorkspaceSettings?.permissions === undefined &&
    canReportApprovals &&
    getOnlyBuiltDependenciesFile(pnpmOptions) === undefined
      ? approved.filter(
          (name) =>
            current?.[name] !== true &&
            !blocked.some((entry) => InstallHelpers.doBuildSelectorsOverlap(name, entry, pnpmVersion))
        )
      : [];
  return { approved: approvals, denied: denials };
}

function formatBuildDecisions({ approved, denied }: IBuildDecisions): string[] {
  return [
    ...approved.map((name) => `${JSON.stringify(name)}: true`),
    ...denied.map((name) => `${JSON.stringify(name)}: false`)
  ];
}

// PNPM already recorded its decisions in the files that Rush generated, so running "rush-pnpm approve-builds"
// again may not ask about the same packages, unless Rush restored the pending builds. Approvals are reported only
// if the effective policy, including script suppression, is still the one that PNPM ran with.
export function getUnsavedDecisionsAdvice(
  decisions: IBuildDecisions,
  pnpmOptions: PnpmOptionsConfiguration | undefined,
  settings: readonly PnpmBuildSetting[],
  restored: boolean,
  canReportApprovals: boolean,
  pnpmVersion: string
): string {
  const unsaved: IBuildDecisions = getUnsavedBuildDecisions(
    decisions,
    pnpmOptions,
    canReportApprovals,
    pnpmVersion
  );
  const { approved: approvals, denied: denials } = unsaved;
  if (!approvals.length && !denials.length) {
    return '';
  }
  const instructions: string[] = [];
  if (pnpmOptions?.pnpmWorkspaceSettings?.permissions !== undefined) {
    instructions.push(
      `Review the denials for ${JSON.stringify(denials)} in "pnpmWorkspaceSettings.permissions".`
    );
  } else if (settings.includes('globalAllowBuilds')) {
    instructions.push(
      `PNPM recorded ${formatBuildDecisions(unsaved).join(', ')}.  Add these entries to "globalAllowBuilds".`
    );
    if (settings.length > 1) {
      instructions.push('Migrate the existing legacy lists to that map first.');
    }
  } else {
    const names = (list: string[]): string => list.map((name) => JSON.stringify(name)).join(', ');
    if (approvals.length) {
      instructions.push(`Add ${names(approvals)} to "globalOnlyBuiltDependencies".`);
    }
    if (denials.length) {
      instructions.push(
        `Add ${names(denials)} to "pnpmWorkspaceSettings.ignoredBuiltDependencies" ` +
          '(requires "useWorkspaces" and PNPM 10.6.0 or newer).'
      );
    }
  }
  return (
    `${instructions.join('  ')}  Use only this subspace's own ${RushConstants.pnpmConfigFilename}` +
    (restored ? '.' : '; PNPM may not ask again.')
  );
}

/** Reports the decisions that Rush discarded after PNPM failed, when it restored the pending builds. */
export function getRestoredDecisionsWarning(advice: string): string {
  return (
    'PNPM failed, so Rush did not save its decisions.  Rush restored the pending builds, so ' +
    `"rush-pnpm approve-builds" asks about them again.  To save the same decisions manually instead: ${advice}`
  );
}

/** Reports the decisions that Rush discarded after PNPM failed, when it could not restore the pending builds. */
export function getUnrestoredDecisionsWarning(advice: string): string {
  return `PNPM failed, so Rush did not save its decisions.  ${advice}`;
}

/**
 * Returns the decisions that PNPM made while "approve-builds" ran, which are the settings that are new or
 * different afterwards. The unchanged ones come from the settings that Rush generated, whose values are not
 * decisions, and can be out of date. PNPM 10 also writes the settings that it read from "allowBuilds" to the lists
 * in package.json, so those are not decisions either.
 */
export function getNewBuildDecisions(
  before: IBuildPolicySnapshot | undefined,
  after: IBuildPolicySnapshot,
  alreadyIgnored: readonly string[]
): IBuildDecisions {
  const approved: Set<string> = new Set();
  const denied: Set<string> = new Set();
  for (const [packageName, allowed] of Object.entries(after.allowBuilds)) {
    if (before?.allowBuilds[packageName] !== allowed) {
      (allowed ? approved : denied).add(packageName);
    }
  }
  for (const packageName of after.onlyBuiltDependencies) {
    if (!before?.onlyBuiltDependencies.includes(packageName) && before?.allowBuilds[packageName] !== true) {
      approved.add(packageName);
    }
  }
  for (const packageName of after.ignoredBuiltDependencies) {
    if (
      !before?.ignoredBuiltDependencies.includes(packageName) &&
      before?.allowBuilds[packageName] !== false
    ) {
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
  original: { rushConfiguration: RushConfiguration; subspace: Subspace },
  initial: boolean = false
): void {
  const subspace: Subspace = rushConfiguration.getSubspace(original.subspace.subspaceName);
  const filename: string = subspace.getPnpmConfigFilePath();
  if (!Path.isEqual(filename, original.subspace.getPnpmConfigFilePath())) {
    throw new Error(
      `The configuration folder for "${subspace.subspaceName}" changed while PNPM was running.`
    );
  }

  // stat follows symlinks and also identifies hard links. Check the current paths, not cached subspace
  // settings: another subspace can start or stop using the common fallback while PNPM waits for answers.
  const { target, owner } = pinBuildFile(
    getApproveBuildsPnpmOptionsOrThrow(original.subspace, original.rushConfiguration),
    filename,
    initial
  );
  if (!rushConfiguration.subspacesFeatureEnabled && !original.rushConfiguration.subspacesFeatureEnabled) {
    return;
  }
  const isOwner = (source: string, file: fs.BigIntStats): boolean => {
    if (hasFileId(owner) && hasFileId(file)) {
      return file.dev === owner.dev && file.ino === owner.ino;
    }
    if (Path.isEqual(target, fs.realpathSync.native(source))) {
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
  subspaceTempFolder: string,
  pnpmVersion: string
): Promise<IBuildPolicySnapshot> {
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
  const yamlSettings: Record<string, unknown> = Objects.isRecord(workspaceYaml) ? workspaceYaml : {};
  const { packageExtensions } = yamlSettings;
  const entries: Record<string, unknown> | undefined = Objects.isRecord(yamlSettings.allowBuilds)
    ? yamlSettings.allowBuilds
    : undefined;
  const allowBuilds: Record<string, boolean> = {};
  for (const [packageName, allowed] of Object.entries(entries ?? {})) {
    // PNPM 11 marks the packages that it has not asked about yet with a "set this to true or false" string
    if (typeof allowed === 'boolean') {
      allowBuilds[packageName] = allowed;
    }
  }
  const workspaceIgnored: string[] | undefined =
    yamlSettings.ignoredBuiltDependencies === undefined
      ? undefined
      : getStringArray(yamlSettings.ignoredBuiltDependencies);
  return {
    allowBuilds,
    hasAllowBuilds: !!entries,
    hasManifestAllowBuilds: pnpmSection?.allowBuilds !== undefined,
    hasPermissions: Object.prototype.hasOwnProperty.call(yamlSettings, 'permissions'),
    // PNPM 10's package.json lists (including empty ones) supersede lists from .npmrc.
    workspace: pnpmVersion.startsWith('10.') ? { ...pnpmSection, ...yamlSettings } : yamlSettings,
    hasOnlyBuiltDependenciesFile:
      yamlSettings.onlyBuiltDependenciesFile !== undefined ||
      (parseInt(pnpmVersion, 10) === 10 && pnpmSection?.onlyBuiltDependenciesFile !== undefined),
    projectScopedOptionalPeers: yamlSettings.projectScopedOptionalPeers === true,
    workspaceIgnored,
    onlyBuiltDependencies: Array.from(
      new Set([
        ...getStringArray(pnpmSection?.onlyBuiltDependencies),
        ...getStringArray(yamlSettings.onlyBuiltDependencies)
      ])
    ),
    ignoredBuiltDependencies: Array.from(
      new Set([...getStringArray(pnpmSection?.ignoredBuiltDependencies), ...(workspaceIgnored ?? [])])
    ),
    packageExtensions: Objects.isRecord(packageExtensions) ? packageExtensions : {}
  };
}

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
    Object.hasOwn(pnpmOptions.pnpmWorkspaceSettings, 'permissions')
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
 * PNPM can rebuild already approved packages without prompting. Check for obsolete approvals as well as
 * missing denials before PNPM starts. Returns the denials.
 */
function checkInstalledBuildPolicy(
  installed: IBuildPolicySnapshot,
  pnpmOptions: PnpmOptionsConfiguration,
  rushConfiguration: RushConfiguration,
  semver: typeof import('semver')
): string[] {
  const version: string = rushConfiguration.packageManagerToolVersion;
  if (
    (pnpmOptions.pnpmWorkspaceSettings?.ignoreScripts ?? false) !==
    (installed.workspace.ignoreScripts ?? false)
  ) {
    throw new Error(
      'The generated pnpm-workspace.yaml does not match "pnpmWorkspaceSettings.ignoreScripts". ' +
        'Run "rush update" before approving builds.'
    );
  }
  if (installed.hasManifestAllowBuilds && semver.satisfies(version, '>=10.26.0 <11')) {
    throw new Error(
      'The generated package.json still contains "allowBuilds". Move the decisions to "globalAllowBuilds" ' +
        'in pnpm-config.json and run "rush update" before approving builds.'
    );
  }
  if (installed.hasOnlyBuiltDependenciesFile || getOnlyBuiltDependenciesFile(pnpmOptions) !== undefined) {
    throw new Error(
      'Rush cannot reconcile build decisions with "onlyBuiltDependenciesFile". Review the file, migrate its ' +
        'approvals to pnpm-config.json, remove the setting and run "rush update" before approving builds.'
    );
  }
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
  // converting allowBuilds creates both lists. Check the effective denials, not just the union.
  const usesAllowBuilds: boolean = installed.hasAllowBuilds && semver.gte(version, '10.26.0');
  const isPnpm10: boolean = semver.lt(version, '11.0.0');
  if (rushConfiguration.pnpmOptions.useWorkspaces && semver.gte(version, '10.6.0') && isPnpm10) {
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
  // Even shadowed package.json entries count: PNPM can record the same answer without changing the file.
  const installedApprovals: string[] = isPnpm10 ? [...installed.onlyBuiltDependencies] : [];
  const installedDenials: string[] = isPnpm10 ? [...installed.ignoredBuiltDependencies] : [];
  if (usesAllowBuilds) {
    for (const [selector, allowed] of Object.entries(installed.allowBuilds)) {
      (allowed ? installedApprovals : installedDenials).push(selector);
    }
  }
  const staleApproval: string | undefined = installedApprovals.find(
    (selector) => currentAllowBuilds?.[selector] !== true
  );
  const stale: string | undefined =
    staleApproval ?? installedDenials.find((selector) => !denials.includes(selector));
  if (stale !== undefined) {
    throw new Error(
      `The generated files still ${staleApproval !== undefined ? 'approve' : 'deny'} "${stale}", but ${RushConstants.pnpmConfigFilename} does not.  ` +
        (getPackageExtensionsAdvice(installed, pnpmOptions) ??
          'Run "rush update" before running "rush-pnpm approve-builds" again.')
    );
  }
  if (isPnpm10 && currentAllowBuilds) {
    InstallHelpers.checkPnpm10BuildConflicts(
      Object.keys(currentAllowBuilds).filter((selector) => currentAllowBuilds[selector]),
      denials,
      RushConstants.pnpmConfigFilename
    );
  }
  return denials;
}

const APPROVAL_OPTIONS_WITH_VALUE: ReadonlySet<string> = new Set([
  ...PNPM_OPTIONS_WITH_VALUE,
  '--store-dir',
  '--state-dir',
  '--registry'
]);

const APPROVAL_POLICY_OPTIONS: ReadonlySet<string> = new Set([
  'envfile',
  'location',
  'workspacedir',
  'workspaceprefix',
  'userconfig',
  'globalconfig',
  'lockfiledir',
  'sharedworkspacelockfile',
  'modulesdir',
  'settingsdir',
  'pnpmfile',
  'globalpnpmfile',
  'ignorepnpmfile',
  'configdependencies',
  'include',
  'allowbuilds',
  'onlybuiltdependencies',
  'onlybuiltdependenciesfile',
  'ignoredbuiltdependencies',
  'neverbuiltdependencies',
  'permissions',
  'ignorescripts',
  'ignoredepscripts'
]);

function checkApprovalOption(arg: string): void {
  const option: string = arg.split('=', 1)[0];
  const value: string = arg.slice(option.length + 1);
  // PNPM's JS parser expands abbreviated options and clusters of short flags with any number of
  // leading dashes, renames prefix to dir, and can parse an attached value as another option.
  const name: string = option.replace(/^-+(?:no-)*(?:config\.)?(?:no-)*/i, '');
  const key: string = name.split(/[.[]/, 1)[0].replace(/[-_]/g, '').toLowerCase();
  if (
    /^-[^\d]/.test(value) ||
    isPnpmDirectoryOption(option) ||
    isPnpmBlanketBuildOption(option) ||
    (/^[sdLrqhH?vflpgSDPEOCwiFy]+$/.test(name) && /[gw]/.test(name)) ||
    (key.length > 1 &&
      ['global', 'workspaceroot', 'workspacepackages', 'ignoreworkspace'].some((flag) =>
        flag.startsWith(key)
      )) ||
    ['lockfile', 'shrinkwrap'].some(
      (prefix) => key.startsWith(prefix) && `${prefix}directory`.startsWith(key)
    ) ||
    APPROVAL_POLICY_OPTIONS.has(key) ||
    APPROVAL_POLICY_OPTIONS.has(name.toLowerCase().replace(/[^a-z]/g, ''))
  ) {
    throw new Error(
      `The "${option}" option can change the workspace or its build policy. ` +
        'Run "rush-pnpm approve-builds" without this option and use the selected subspace configuration.'
    );
  }
}

/** The arguments of "approve-builds" that PNPM may approve, and whether it may prompt for the pending list. */
export interface IApprovalOperands {
  operands: string[];
  mayPrompt: boolean;
}

/**
 * Returns the packages that the arguments after the "approve-builds" verb name. The options before the verb,
 * such as "-C" after a dispatch prefix, also apply to the command, but their values are not packages.
 */
export function getApprovalOperands(args: readonly string[], commandIndex: number): IApprovalOperands {
  for (let i: number = 0; i < commandIndex; i++) {
    // A separator before the verb also makes everything after the verb an argument.
    if (PNPM_SEPARATOR.test(args[i])) {
      const operands: string[] = args.slice(commandIndex + 1);
      return { operands, mayPrompt: operands.length === 0 };
    }
    if (args[i].startsWith('-')) checkApprovalOption(args[i]);
  }
  const operands: string[] = [];
  let mayPrompt: boolean = true;
  let ambiguous: boolean = false;
  for (let i: number = commandIndex + 1; i < args.length; i++) {
    const arg: string = args[i];
    if (PNPM_SEPARATOR.test(arg)) {
      operands.push(...args.slice(i + 1));
      mayPrompt &&= operands.length === 0;
      break;
    }
    if (!arg.startsWith('-')) {
      operands.push(arg);
      mayPrompt &&= ambiguous || arg === 'true' || arg === 'false';
      ambiguous = false;
      continue;
    }
    checkApprovalOption(arg);
    const option: string = arg.split('=', 1)[0];
    const value: string = arg.slice(option.length + 1);
    // For example, PNPM 11 treats "--yes=probe" as an approval of "probe".
    if (
      value &&
      value !== 'true' &&
      value !== 'false' &&
      !APPROVAL_OPTIONS_WITH_VALUE.has(option) &&
      !/^-+config\./.test(option)
    ) {
      operands.push(value);
    }
    if (APPROVAL_OPTIONS_WITH_VALUE.has(arg) && !ambiguous && !args[i + 1]?.startsWith('-')) {
      i++;
    } else {
      // A value after an unfamiliar option or "--loglevel --reporter" may be an operand, but
      // it might also be consumed, leaving PNPM to approve the pending list.
      ambiguous = !arg.includes('=') && !['--yes', '-y', '--silent', '--no-color', '--stream'].includes(arg);
    }
  }
  return { operands, mayPrompt };
}

/** How PNPM will run "approve-builds". */
export interface IApprovalCommand {
  /** The arguments, with the verb at `commandIndex` */
  args: readonly string[];
  commandIndex: number;
  cwd: string;
  env: NodeJS.ProcessEnv;
}

/**
 * Checks the generated build policy, the named approvals and the effective PNPM settings of the command
 * before PNPM starts. Returns the effective "ignoreScripts" setting, which the update must keep.
 */
export async function checkApprovalCommandAsync(
  installed: IBuildPolicySnapshot,
  command: IApprovalCommand,
  { rushConfiguration, subspace }: IApprovalContext,
  terminal: ITerminal
): Promise<boolean> {
  const pnpmOptions: PnpmOptionsConfiguration = getApproveBuildsPnpmOptionsOrThrow(
    subspace,
    rushConfiguration
  );
  const ignoreScripts: boolean = await checkPnpmApprovalEnvironmentAsync(
    rushConfiguration,
    subspace,
    terminal,
    {
      cwd: command.cwd,
      env: command.env,
      workspace: installed.workspace
    }
  );
  const semver: typeof import('semver') = await import('semver');
  const denials: string[] = checkInstalledBuildPolicy(installed, pnpmOptions, rushConfiguration, semver);
  await checkApprovalSelectorsAsync(
    rushConfiguration.packageManagerToolVersion,
    subspace.getSubspaceTempFolderPath(),
    denials,
    getApprovalOperands(command.args, command.commandIndex)
  );
  const settings: PnpmBuildSetting[] = getBuildSettingsToUpdate(rushConfiguration, pnpmOptions, semver);
  checkBuildSettingsUnchanged(pnpmOptions, 'before PNPM could start');
  // Another subspace may have started to inherit the policy since the check during initialization.
  throwIfSharedBuildConfig(settings, rushConfiguration, { rushConfiguration, subspace });
  return ignoreScripts;
}

/**
 * PNPM 12.30 and newer can add an optional "node" peer to "packageExtensions" for an approved package before
 * rebuilding it, but Rush generates them from "globalPackageExtensions" on update.
 */
export function getPackageExtensionsAdvice(
  snapshot: IBuildPolicySnapshot,
  pnpmOptions: PnpmOptionsConfiguration | undefined
): string | undefined {
  const changedExtensions: Record<string, unknown> = {};
  for (const [selector, extension] of Object.entries(snapshot.packageExtensions)) {
    if (!Objects.areDeepEqual(pnpmOptions?.globalPackageExtensions?.[selector], extension)) {
      changedExtensions[selector] = extension;
    }
  }
  const advice: string[] = [];
  if (Object.keys(changedExtensions).length > 0) {
    advice.push(
      `Review the unsaved "packageExtensions" and merge ${JSON.stringify(changedExtensions)} into "globalPackageExtensions".`
    );
  }
  if (
    snapshot.projectScopedOptionalPeers &&
    pnpmOptions?.pnpmWorkspaceSettings?.projectScopedOptionalPeers !== true
  ) {
    advice.push('Set "projectScopedOptionalPeers": true in "pnpmWorkspaceSettings".');
  }
  if (advice.length > 0) {
    return `${advice.join('  ')}  Make these changes in ${pnpmOptions?.jsonFilename ?? RushConstants.pnpmConfigFilename}, then run "rush update".`;
  }
}

/** The current build policy to check advice against. */
export interface IAdvicePolicy {
  pnpmOptions: PnpmOptionsConfiguration | undefined;
  /** False unless the effective "ignoreScripts" setting is still the one that PNPM ran with. */
  canReportApprovals: boolean;
}

/** Loads the current configuration to check advice against, or warns and reports only what it could load. */
export async function loadPolicyForAdviceAsync(
  { rushConfiguration, subspace }: Pick<IApprovalContext, 'rushConfiguration' | 'subspace'>,
  terminal: ITerminal,
  approvalIgnoreScripts: boolean
): Promise<IAdvicePolicy> {
  let pnpmOptions: PnpmOptionsConfiguration | undefined;
  try {
    const current: RushConfiguration = RushConfiguration.loadFromConfigurationFile(
      rushConfiguration.rushJsonFile
    );
    const currentSubspace: Subspace = current.getSubspace(subspace.subspaceName);
    pnpmOptions = currentSubspace.getPnpmOptions();
    if (!pnpmOptions) throw new Error(`${currentSubspace.getPnpmConfigFilePath()} does not exist.`);
    // A project move can prevent saving without changing how PNPM interprets the recorded selectors.
    checkApprovalToolchain(current, { rushConfiguration });
    const ignoreScripts: boolean = await checkPnpmApprovalEnvironmentAsync(
      current,
      currentSubspace,
      terminal
    );
    return { pnpmOptions, canReportApprovals: ignoreScripts === approvalIgnoreScripts };
  } catch (error) {
    terminal.writeWarningLine(`Rush could not check the current build policy: ${(error as Error).message}`);
    return { pnpmOptions, canReportApprovals: false };
  }
}

/**
 * Advice for the runtime settings in the generated files, checked against the configuration that the next update
 * reloads. A previous attempt may already have saved the decisions but left these settings in the YAML.
 */
export async function getRuntimeSettingsAdviceAsync(
  snapshot: IBuildPolicySnapshot,
  context: Pick<IApprovalContext, 'rushConfiguration' | 'subspace'>,
  terminal: ITerminal,
  approvalIgnoreScripts: boolean
): Promise<string | undefined> {
  if (snapshot.projectScopedOptionalPeers || Object.keys(snapshot.packageExtensions).length > 0) {
    const { pnpmOptions } = await loadPolicyForAdviceAsync(context, terminal, approvalIgnoreScripts);
    return getPackageExtensionsAdvice(snapshot, pnpmOptions);
  }
}

/**
 * PNPM has already recorded its decisions, and a conflict can stop the whole batch before the first save, so even a
 * failure to reload the file must say what to save.
 */
export async function getUnsavedDecisionsErrorAsync(
  error: Error,
  decisions: IBuildDecisions,
  snapshot: IBuildPolicySnapshot,
  settings: readonly PnpmBuildSetting[],
  context: IApprovalContext,
  terminal: ITerminal,
  semver: typeof import('semver'),
  approvalIgnoreScripts: boolean
): Promise<Error> {
  const { pnpmOptions: current, canReportApprovals } = await loadPolicyForAdviceAsync(
    context,
    terminal,
    approvalIgnoreScripts
  );
  const advice: string = getUnsavedDecisionsAdvice(
    decisions,
    current,
    current ? getBuildSettingsToUpdate(context.rushConfiguration, current, semver) : settings,
    false,
    canReportApprovals,
    context.rushConfiguration.packageManagerToolVersion
  );
  return new Error(
    [error.message, advice, getPackageExtensionsAdvice(snapshot, current)].filter(Boolean).join('  ')
  );
}

/** What PNPM recorded before it failed, which Rush did not save. */
export interface IUnsavedDecisions {
  /** Where to save them, for when Rush restores the pending builds. */
  restoredAdvice: string;
  /** Where to save them, for when Rush cannot restore the pending builds. */
  advice: string;
}

/**
 * Reads the decisions that PNPM recorded before it failed, or reports why they are unknown. This also reports
 * the runtime settings that PNPM changed, before Rush restores the generated files.
 */
export async function readUnsavedDecisionsAsync(
  baseline: IBuildPolicySnapshot,
  subspace: Subspace,
  rushConfiguration: RushConfiguration,
  terminal: ITerminal,
  approvalIgnoreScripts: boolean
): Promise<IUnsavedDecisions | undefined> {
  try {
    const snapshot: IBuildPolicySnapshot = await readBuildPolicySnapshotAsync(
      subspace.getSubspaceTempFolderPath(),
      rushConfiguration.packageManagerToolVersion
    );
    const { pnpmOptions, canReportApprovals } = await loadPolicyForAdviceAsync(
      { rushConfiguration, subspace },
      terminal,
      approvalIgnoreScripts
    );
    const extensionAdvice: string | undefined = getPackageExtensionsAdvice(snapshot, pnpmOptions);
    if (extensionAdvice) {
      terminal.writeWarningLine(extensionAdvice);
    }
    const ignored: string[] = getStringArray(pnpmOptions?.pnpmWorkspaceSettings?.ignoredBuiltDependencies);
    const decisions: IBuildDecisions = getNewBuildDecisions(baseline, snapshot, ignored);
    const settings: PnpmBuildSetting[] = getBuildSettingsToUpdate(
      rushConfiguration,
      pnpmOptions ?? getApproveBuildsPnpmOptionsOrThrow(subspace, rushConfiguration),
      await import('semver')
    );
    return {
      restoredAdvice: getUnsavedDecisionsAdvice(
        decisions,
        pnpmOptions,
        settings,
        true,
        canReportApprovals,
        rushConfiguration.packageManagerToolVersion
      ),
      advice: getUnsavedDecisionsAdvice(
        decisions,
        pnpmOptions,
        settings,
        false,
        canReportApprovals,
        rushConfiguration.packageManagerToolVersion
      )
    };
  } catch (error) {
    terminal.writeWarningLine(
      `PNPM failed, and Rush could not determine which decisions it recorded: ${(error as Error).message}`
    );
    return undefined;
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
  throwIfSharedBuildConfig(settings, rushConfiguration, { rushConfiguration, subspace }, true);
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

/** Refuses to save decisions if the toolchain changed while PNPM was running. */
export function checkApprovalToolchain(
  current: RushConfiguration,
  original: Pick<IApprovalContext, 'rushConfiguration'>
): void {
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
}

/** Refuses to save decisions if the repository changed in a way that affects them while PNPM was running. */
export async function checkApprovalContextAsync(
  current: RushConfiguration,
  original: IApprovalContext,
  terminal: ITerminal,
  approvalIgnoreScripts: boolean
): Promise<void> {
  checkApprovalToolchain(current, original);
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
  const ignoreScripts: boolean = await checkPnpmApprovalEnvironmentAsync(current, subspace, terminal);
  if (ignoreScripts !== approvalIgnoreScripts) {
    throw new Error(
      'The effective "ignoreScripts" setting changed. Review the build settings before updating.'
    );
  }
  checkApprovalInputs(
    original.approvalInputs,
    original.rushConfiguration.rushJsonFile,
    'while PNPM was running'
  );
}

/** The update after saving the decisions must use the context that PNPM used, including "ignoreScripts". */
export async function checkSavedApprovalContextAsync(
  current: RushConfiguration,
  original: IApprovalContext,
  terminal: ITerminal,
  approvalIgnoreScripts: boolean
): Promise<void> {
  try {
    await checkApprovalContextAsync(current, original, terminal, approvalIgnoreScripts);
  } catch (error) {
    throw new Error(
      `Rush saved the build decisions. Resolve this problem before running "rush update": ${(error as Error).message}`
    );
  }
}

// PNPM runs the build scripts of a package that an approval selects, even when an ignored entry selects it too
function isIgnoredByWorkspaceSettings(
  selector: string,
  ignoredByWorkspaceSettings: readonly string[],
  pnpmVersion: string
): boolean {
  return ignoredByWorkspaceSettings.some((entry: string) =>
    InstallHelpers.doBuildSelectorsOverlap(selector, entry, pnpmVersion)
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
  terminal: ITerminal,
  pnpmVersion: string
): { approvals: string[]; denials: string[] } {
  const approvals: string[] = [];
  for (const packageName of decisions.approved) {
    if (currentNever.includes(packageName)) {
      terminal.writeWarningLine(
        `PNPM recorded "${packageName}": true, but "globalNeverBuiltDependencies" in ${RushConstants.pnpmConfigFilename} ` +
          `denies it.  Rush kept the denial.`
      );
    } else if (isIgnoredByWorkspaceSettings(packageName, ignoredByWorkspaceSettings, pnpmVersion)) {
      terminal.writeWarningLine(
        `PNPM recorded "${packageName}": true, but "ignoredBuiltDependencies" in "pnpmWorkspaceSettings" ` +
          `in ${RushConstants.pnpmConfigFilename} denies it.  Rush kept the denial.`
      );
    } else if (!currentOnly.includes(packageName)) {
      approvals.push(packageName);
    }
  }
  const denials: string[] = decisions.denied.filter((packageName) => !currentNever.includes(packageName));
  InstallHelpers.checkPnpm10BuildConflicts(
    [...currentOnly, ...approvals],
    denials,
    RushConstants.pnpmConfigFilename
  );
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
  terminal: ITerminal,
  pnpmVersion: string
): { approvedAllowBuilds: Record<string, boolean>; newDecisions: IBuildDecisions } {
  const approvedAllowBuilds: Record<string, boolean> = {};
  for (const [packageName, allowed] of Object.entries(currentAllowBuilds ?? {})) {
    approvedAllowBuilds[packageName] = allowed;
  }
  // A broader or differently qualified approval, such as "pkg@file:../pkg.tgz" for a denied "pkg", would let
  // PNPM run what the denial selects
  const getOverlappingDenial = (selector: string): string | undefined =>
    Object.entries(currentAllowBuilds ?? {}).find(
      ([entry, allowed]: [string, boolean]) =>
        !allowed && InstallHelpers.doBuildSelectorsOverlap(selector, entry, pnpmVersion)
    )?.[0];
  const newDecisions: IBuildDecisions = { approved: [], denied: [] };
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
        } else if (
          allowed &&
          isIgnoredByWorkspaceSettings(packageName, ignoredByWorkspaceSettings, pnpmVersion)
        ) {
          terminal.writeWarningLine(
            `PNPM recorded "${packageName}": true, but "ignoredBuiltDependencies" in "pnpmWorkspaceSettings" ` +
              `in ${RushConstants.pnpmConfigFilename} denies it.  Rush kept the denial.`
          );
        } else {
          approvedAllowBuilds[packageName] = allowed;
          (allowed ? newDecisions.approved : newDecisions.denied).push(packageName);
        }
      } else if (approvedAllowBuilds[packageName] !== allowed) {
        if (!allowed) {
          throw new Error(
            `PNPM denied "${packageName}", but ${RushConstants.pnpmConfigFilename} allows it. ` +
              'Resolve the conflict before updating.'
          );
        }
        terminal.writeWarningLine(
          `PNPM recorded "${packageName}": true, but "globalAllowBuilds" in ${RushConstants.pnpmConfigFilename} ` +
            'denies it.  Rush kept the denial.'
        );
      }
    }
  }
  if (parseInt(pnpmVersion, 10) === 10) {
    InstallHelpers.checkPnpm10BuildConflicts(
      Object.keys(approvedAllowBuilds).filter((selector) => approvedAllowBuilds[selector]),
      newDecisions.denied,
      RushConstants.pnpmConfigFilename
    );
  } else {
    checkBuildDenials(pnpmVersion, { allowBuilds: approvedAllowBuilds });
  }
  return { approvedAllowBuilds, newDecisions };
}

/** Refuses to save the decisions of PNPM if anything that they depend on changed while PNPM was running. */
export async function checkCanSaveDecisionsAsync(
  pnpmOptions: PnpmOptionsConfiguration,
  settings: readonly PnpmBuildSetting[],
  original: IApprovalContext,
  terminal: ITerminal,
  approvalIgnoreScripts: boolean
): Promise<void> {
  checkApprovalInputs(
    original.approvalInputs,
    original.rushConfiguration.rushJsonFile,
    'while PNPM was running'
  );
  const current: RushConfiguration = RushConfiguration.loadFromConfigurationFile(
    original.rushConfiguration.rushJsonFile
  );
  checkBuildSettingsUnchanged(pnpmOptions, 'while PNPM was running');
  await checkApprovalContextAsync(current, original, terminal, approvalIgnoreScripts);
  // Do not leave an asynchronous policy read between checking the owner and starting the save.
  throwIfSharedBuildConfig(settings, current, original);
  checkBuildSettingsUnchanged(pnpmOptions, 'while PNPM was running');
}
