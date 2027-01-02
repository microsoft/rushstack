// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import type * as fs from 'node:fs';
import * as path from 'node:path';

import * as semver from 'semver';

import { FileSystem, Objects } from '@rushstack/node-core-library';

import { RushConstants } from '../logic/RushConstants';
import { InstallHelpers } from '../logic/installManager/InstallHelpers';
import {
  getOnlyBuiltDependenciesFile,
  type PnpmBuildSetting,
  type PnpmOptionsConfiguration
} from '../logic/pnpm/PnpmOptionsConfiguration';
import { getStringArray } from '../logic/pnpm/PnpmFileSettingMerging';
import { getEffectiveAllowBuilds } from '../logic/pnpm/EffectivePnpmOptions';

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

// PNPM 12.30+ can add an optional "node" peer before rebuilding. Rush regenerates these entries on update.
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

export function getNeverBuiltDependenciesConflictMessage(): string {
  return (
    `Cannot record an approval in ${RushConstants.pnpmConfigFilename}, because PNPM 10 rejects ` +
    `"globalNeverBuiltDependencies" together with "globalOnlyBuiltDependencies".  Move the packages of ` +
    `"globalNeverBuiltDependencies" into "globalAllowBuilds" with the value false (PNPM 10.26.0 or newer) or ` +
    `into "ignoredBuiltDependencies" in "pnpmWorkspaceSettings", and remove "globalNeverBuiltDependencies".`
  );
}

/** PNPM 12.11 and newer record decisions in "permissions". Older versions ignore it and use "allowBuilds". */
function usesPermissions(pnpmOptions: PnpmOptionsConfiguration | undefined, pnpmVersion: string): boolean {
  return semver.gte(pnpmVersion, '12.11.0') && pnpmOptions?.pnpmWorkspaceSettings?.permissions !== undefined;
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
    !usesPermissions(pnpmOptions, pnpmVersion) &&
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
  if (usesPermissions(pnpmOptions, pnpmVersion)) {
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
