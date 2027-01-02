// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import * as path from 'node:path';

import * as semver from 'semver';

import { FileConstants, FileSystem, Objects, Path } from '@rushstack/node-core-library';
import type { ITerminal } from '@rushstack/terminal';

import type { RushConfiguration } from '../../api/RushConfiguration';
import type { Subspace } from '../../api/Subspace';
import { trimNpmrcFileLines } from '../../utilities/npmrcUtilities';
import {
  pnpmfileShimFilename,
  scriptsFolderPath,
  subspacePnpmfileShimFilename
} from '../../utilities/PathConstants';
import {
  getNamedRegistryVersion,
  InstallHelpers,
  parseBuildSelector
} from '../installManager/InstallHelpers';
import { RushConstants } from '../RushConstants';
import { readPnpmModulesManifestAsync } from './checkExternalVirtualStoreLayout';
import { getEffectiveAllowBuilds, getEffectivePnpmOptions } from './EffectivePnpmOptions';
import {
  expandSetting,
  expandYamlKeys,
  getPnpmBooleanOverride,
  getPnpmConfigCwd,
  getPnpmConfigEnvironment,
  getYamlSetting,
  hasConfigHooks,
  type IPnpmConfigFileOptions,
  isPnpmfileIgnored,
  type PnpmYamlSettingName,
  readIncludedSettingAsync,
  readLocalPnpmIncludeAsync,
  readPnpmConfigFilesAsync,
  readYamlAsync,
  recordPnpmConfigRead
} from './PnpmLinkExclusion';
import {
  getPnpm10IgnoredBuilds,
  getPnpmManifestSettings,
  getStringArray,
  PNPM_MANIFEST_BUILD_SETTINGS,
  PnpmOptionsConfiguration
} from './PnpmOptionsConfiguration';

type Settings = Record<string, unknown>;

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

// JS PNPM expands top-level YAML keys before merging settings. A second spelling can replace
// the literal policy that Rush checked, and PNPM can copy its decisions into a new approval.
function checkBuildSettingNames(version: string, env: NodeJS.ProcessEnv, workspace: Settings): void {
  if (!semver.satisfies(version, '>=10.7.0 <12')) return;
  for (const key of Object.keys(workspace)) {
    if (!key.includes('${')) continue;
    const name: string = expandSetting(key, env);
    if (
      PNPM_MANIFEST_BUILD_SETTINGS.includes(name) ||
      name === 'onlyBuiltDependenciesFile' ||
      name === 'dangerouslyAllowAllBuilds'
    ) {
      throw new Error(
        `The interpolated build setting "${name}" in pnpm-workspace.yaml can override Rush's build policy. ` +
          'Use literal build setting names in pnpm-config.json and run "rush update".'
      );
    }
  }
}

function checkBuildEnvironment(
  version: string,
  env: NodeJS.ProcessEnv,
  workspaceFolder: string,
  cwd: string
): void {
  // Even an empty map replaces the entire workspace policy, including newly recorded decisions.
  if (semver.major(version) >= 12 && env.PNPM_CONFIG_ALLOW_BUILDS !== undefined) {
    throw new Error(
      'PNPM_CONFIG_ALLOW_BUILDS replaces the build policy in pnpm-workspace.yaml. Remove this environment ' +
        'variable (including its npm_config_allow_builds alias) and use "globalAllowBuilds" in pnpm-config.json.'
    );
  }
  if (
    semver.major(version) >= 11 &&
    env.PNPM_CONFIG_WORKSPACE_DIR &&
    !Path.isEqual(path.resolve(cwd, env.PNPM_CONFIG_WORKSPACE_DIR), workspaceFolder)
  ) {
    throw new Error(
      'Remove PNPM_CONFIG_WORKSPACE_DIR so PNPM uses the selected Rush workspace and its build policy.'
    );
  }
}

function checkPnpmConfigDir(env: NodeJS.ProcessEnv, cwd: string): void {
  // PNPM 11.29 uses the raw value as a filter prefix, so even "." is not equivalent to cwd.
  if (env.PNPM_CONFIG_DIR !== undefined && env.PNPM_CONFIG_DIR !== cwd) {
    throw new Error(
      'Remove PNPM_CONFIG_DIR (or its npm_config_dir alias) so PNPM uses the selected project and its build policy. ' +
        'Run the command from the project folder instead.'
    );
  }
}

function getWorkspaceBuildSettings(options: PnpmOptionsConfiguration, version: string): Settings {
  if (semver.major(version) >= 11) {
    const allowBuilds: Record<string, boolean> | undefined = getEffectiveAllowBuilds(options);
    return { ...options.pnpmWorkspaceSettings, ...(allowBuilds && { allowBuilds }) };
  }
  const extra: Settings = getPnpmManifestSettings(options);
  return {
    configDependencies: extra.configDependencies,
    onlyBuiltDependenciesFile: extra.onlyBuiltDependenciesFile,
    onlyBuiltDependencies: options.globalOnlyBuiltDependencies ?? extra.onlyBuiltDependencies,
    neverBuiltDependencies: options.globalNeverBuiltDependencies ?? extra.neverBuiltDependencies,
    ...options.pnpmWorkspaceSettings,
    allowBuilds: options.globalAllowBuilds ?? extra.allowBuilds,
    ignoredBuiltDependencies: getPnpm10IgnoredBuilds(options)
  };
}

interface IResolvedBuildSettings {
  settings: Settings;
  unknownGrant?: PnpmYamlSettingName;
}

async function resolveBuildIncludesAsync(
  workspace: Settings,
  files: IPnpmConfigFileOptions
): Promise<IResolvedBuildSettings> {
  const { version, env, workspaceFolder } = files;
  if (!workspace.include || semver.lt(version, '12.15.0')) return { settings: workspace };
  const settings: Settings = { ...workspace };
  let unknownGrant: PnpmYamlSettingName | undefined;
  // Resolve all local denials first. An environment override can mask only the blanket switch, not a map.
  // PNPM 12.23+ respects denials despite a blanket grant, but stale generated files may lack the denial.
  for (const key of ['allowBuilds', 'permissions', 'dangerouslyAllowAllBuilds'] as const) {
    const { value, unknown } = await readIncludedSettingAsync(workspace, workspaceFolder, version, env, key);
    if (value !== undefined) {
      settings[key] = value;
    } else if (unknown && !Object.hasOwn(settings, key)) {
      unknownGrant ??= key;
    }
  }
  return { settings, unknownGrant };
}

// Starting in 10.13 PNPM discards global grants if the project defines any build option,
// even an empty list or an explicit false. ignoredBuiltDependencies alone does not count.
function usesPnpm10FallbackGrants(version: string, workspace: Settings): boolean {
  return (
    workspace.onlyBuiltDependencies == null &&
    (semver.lt(version, '10.26.0') || workspace.allowBuilds == null) &&
    (semver.lt(version, '10.13.0') ||
      (workspace.neverBuiltDependencies == null &&
        workspace.onlyBuiltDependenciesFile == null &&
        workspace.dangerouslyAllowAllBuilds == null))
  );
}

// PNPM 10 can reapply package.json approvals even when the workspace has its own map.
// Check both generated files separately: merging them first can hide a conflicting decision.
async function checkPnpm10GeneratedBuildsAsync(
  configured: Settings,
  generated: Settings,
  { version, workspaceFolder }: IPnpmConfigFileOptions
): Promise<{ settings: Settings; denials: Set<string> }> {
  const { pnpm } = await InstallHelpers.readCommonPackageJsonAsync(
    path.join(workspaceFolder, FileConstants.PackageJson)
  );
  const manifest: Settings = Objects.isRecord(pnpm) ? pnpm : {};
  const approvals: string[] = [];
  const denials: Set<string> = new Set();
  const supportsMap: boolean = semver.gte(version, '10.26.0');
  const supportsVersions: boolean = semver.gte(version, '10.19.0');
  const collect = (settings: Settings, includeApprovals: boolean): void => {
    if (includeApprovals) {
      for (const selector of getStringArray(settings.onlyBuiltDependencies)) {
        if (supportsVersions || !parseBuildSelector(selector).versions) approvals.push(selector);
      }
    }
    for (const key of ['ignoredBuiltDependencies', 'neverBuiltDependencies'] as const) {
      for (const selector of getStringArray(settings[key])) denials.add(selector);
    }
    if (supportsMap && Objects.isRecord(settings.allowBuilds)) {
      for (const [selector, allowed] of Object.entries(settings.allowBuilds)) {
        if (allowed === false) denials.add(selector);
        if (allowed === true && includeApprovals) approvals.push(selector);
      }
    }
  };
  // Only generated approvals can run, but a hook must not erase a configured denial.
  collect(configured, false);
  const configuredDenials: number = denials.size;
  collect(generated, true);
  collect(manifest, true);
  InstallHelpers.checkPnpm10BuildConflicts(approvals, [...denials], RushConstants.pnpmConfigFilename);
  // Use the files that remain after the hook, not the original manifest lists, for .npmrc precedence.
  const settings: Settings = { ...manifest, ...generated };
  const { neverBuiltDependencies } = settings;
  if (Array.isArray(neverBuiltDependencies)) {
    // Even [] prevents PNPM from defaulting onlyBuiltDependencies to an empty allowlist.
    for (const denial of denials) {
      if (!neverBuiltDependencies.includes(parseBuildSelector(denial).name)) {
        throw new Error(
          `PNPM 10's generated "neverBuiltDependencies" list does not block "${denial}". ` +
            'Restore the package name in the denylist or remove the generated setting and run "rush update".'
        );
      }
    }
  }
  // A file may itself be installed by PNPM. Don't introduce a file/denial combination in a hook.
  if (
    denials.size &&
    [generated, manifest].some(
      ({ onlyBuiltDependenciesFile }) =>
        onlyBuiltDependenciesFile &&
        (denials.size > configuredDenials ||
          onlyBuiltDependenciesFile !== configured.onlyBuiltDependenciesFile)
    )
  ) {
    throw new Error(
      'A generated "onlyBuiltDependenciesFile" can override PNPM 10 build denials. ' +
        'Remove the generated setting and specify the approvals in pnpm-config.json.'
    );
  }
  return { settings, denials };
}

function getBuildDecisions(version: string, { allowBuilds, permissions }: Settings): Map<string, unknown> {
  const decisions: Map<string, unknown> = new Map(
    semver.gte(version, '10.26.0') && Objects.isRecord(allowBuilds) ? Object.entries(allowBuilds) : []
  );
  if (semver.gte(version, '12.11.0') && Objects.isRecord(permissions)) {
    // Starting in 12.24 a nonempty map of package entries denotes a section. A flat package
    // named "rules" can still have its own build decision, or be empty alongside other packages.
    const { rules } = permissions;
    const entries: Settings =
      semver.gte(version, '12.24.0') &&
      Objects.isRecord(rules) &&
      Object.keys(rules).length > 0 &&
      Object.values(rules).every((rule) => Objects.isRecord(rule))
        ? rules
        : permissions;
    for (const [selector, entry] of Object.entries(entries)) {
      if (!Objects.isRecord(entry)) continue;
      // PNPM merges these maps by exact key before evaluating version selectors.
      if (entry.build === true && Objects.isRecord(allowBuilds) && allowBuilds[selector] === false) {
        throw new Error(
          `The "permissions" grant for "${selector}" overrides its denial in "allowBuilds". ` +
            'Remove the conflicting build permission and run "rush update".'
        );
      }
      if (typeof entry.build === 'boolean') decisions.set(selector, entry.build);
    }
  }
  return decisions;
}

/** Reject conflicting approvals and report whether a blanket grant can override a denial. */
export function checkBuildDenials(version: string, workspace: Settings, generated?: Settings): boolean {
  const decisions: Map<string, unknown> = getBuildDecisions(version, workspace);
  const configuredRisk: boolean = checkBlanketGrant(version, workspace, decisions);
  if (!generated) return configuredRisk;

  const active: Map<string, unknown> = getBuildDecisions(version, generated);
  const generatedRisk: boolean = checkBlanketGrant(version, generated, active);
  let missingDenial: boolean = false;
  if (semver.major(version) >= 11) {
    for (const [denial, allowed] of decisions) {
      // Leave intact version exceptions to PNPM. A replaced or removed denial no longer protects them.
      if (
        allowed !== false ||
        active.get(denial) === false ||
        active.get(parseBuildSelector(denial).name) === false
      )
        continue;
      missingDenial = true;
      for (const [approval, granted] of active) {
        if (granted === true && InstallHelpers.doBuildSelectorsOverlap(approval, denial, version)) {
          throw new Error(
            `The generated build approval for "${approval}" conflicts with the configured denial for "${denial}". ` +
              'Check for stale workspace settings or changes from a beforeInstall hook, then run "rush update".'
          );
        }
      }
    }
  }
  return configuredRisk || generatedRisk || missingDenial;
}

// PNPM 12.12 respects denials except that it still compares `pkg@lab:1.0.0` only with the qualified
// selector. PNPM 12.23 also checks `pkg@1.0.0`, including when the grant names the registry explicitly.
function checkBlanketGrant(
  version: string,
  { neverBuiltDependencies, ignoredBuiltDependencies }: Settings,
  decisions: ReadonlyMap<string, unknown>
): boolean {
  if (semver.gte(version, '12.23.0')) return false;
  const hasDenials: boolean = Array.from(decisions.values()).includes(false);
  if (semver.major(version) === 12 && hasDenials) {
    const deniedVersions: Map<string, string> = new Map();
    const namedGrants: Map<string, string> = new Map();
    for (const [selector, allowed] of decisions) {
      const { name, versions } = parseBuildSelector(selector);
      for (const part of versions ?? []) {
        if (allowed === false && semver.valid(part)) {
          deniedVersions.set(`${name}@${part}`, selector);
        } else if (allowed === true) {
          const unqualified: string | undefined = getNamedRegistryVersion(part, version);
          if (unqualified) namedGrants.set(`${name}@${unqualified}`, selector);
        }
      }
    }
    for (const [key, grant] of namedGrants) {
      const denial: string | undefined = deniedVersions.get(key);
      if (denial) {
        throw new Error(
          `PNPM ${version} allows "${grant}" despite the build denial for "${denial}". ` +
            'Remove the conflicting grant or upgrade to PNPM 12.23 or newer.'
        );
      }
    }
    return semver.lt(version, '12.12.0') || deniedVersions.size > 0;
  }
  if (hasDenials) return true;
  if (semver.major(version) === 10) {
    // PNPM 10.27 started checking the blanket switch before neverBuiltDependencies.
    if (Array.isArray(neverBuiltDependencies) && neverBuiltDependencies.length > 0) {
      return semver.gte(version, '10.27.0');
    }
    return Array.isArray(ignoredBuiltDependencies) && ignoredBuiltDependencies.length > 0;
  }
  return false;
}

/** PNPM 12 accepts a directory attached to a short option cluster, e.g. `-yrC../other`. */
export function isPnpmDirectoryOption(arg: string): boolean {
  if (!arg.startsWith('-')) return false;
  const option: string = arg.split('=', 1)[0];
  const name: string = option.replace(/^-+(?:no-)*(?:config\.)?(?:no-)*/i, '');
  const key: string = name.split(/[.[]/, 1)[0].replace(/[-_]/g, '').toLowerCase();
  // -F consumes the rest of the argument as a filter. --config.d abbreviates --config.dir, unlike -d.
  return (
    /^-[a-zA-EG-Z?]*C/.test(option) ||
    /^[sdLrqhH?vflpgSDPEOwiy]*C[sdLrqhH?vflpgSDPEOCwiFy]*$/.test(name) ||
    (key === 'd' && /config\./i.test(option)) ||
    (key.length > 1 && ('dir'.startsWith(key) || 'prefix'.startsWith(key)))
  );
}

/** JS PNPM accepts unambiguous abbreviations, even `-da` on `update`. */
export function isPnpmBlanketBuildOption(option: string, major: number = 11): boolean {
  const key: string = option
    .replace(/^-+(?:no-)*(?:config\.)?(?:no-)*/i, '')
    .replace(/[^a-z]/gi, '')
    .toLowerCase();
  const name: string = 'dangerouslyallowallbuilds';
  return key === name || (major < 12 && key.length >= 2 && name.startsWith(key));
}

// CLI options can introduce a grant. Don't depend on them to mask an unsafe configuration:
// early PNPM 12 ignores --config overrides, and JS PNPM may consume a switch as another option's value.
function hasBlanketBuildOption(major: number, args: readonly string[]): boolean {
  let seenConfig: boolean = false;
  for (const [index, arg] of args.entries()) {
    if (arg === '--') break;
    if (!arg.startsWith('-')) continue;
    const option: string = arg.split('=', 1)[0];
    if (!isPnpmBlanketBuildOption(option, major)) continue;
    const value: string = arg === option ? (args[index + 1] ?? '') : arg.slice(option.length + 1);
    const negated: boolean = (option.match(/no-/gi)?.length ?? 0) % 2 === 1;
    if (major < 12) {
      // "0" and "FALSE" are truthy. Repeated --config flags can produce a truthy [false, false].
      if (negated === (value === 'false')) return true;
      if (/config\./i.test(option)) {
        if (seenConfig) return true;
        seenConfig = true;
      }
    } else if (!negated && !/^(?:0|false)$/i.test(value)) {
      return true;
    }
  }
  return false;
}

function isAllowBuildsOption(arg: string): boolean {
  const key: string | undefined = /^--config\.([^=]+)(?:=|$)/.exec(arg)?.[1];
  if (!key) return false;
  // Rust PNPM accepts both camelCase and word separators such as "-", "_" and ".".
  const words: string = key.replace(/([a-z])([A-Z])/g, '$1-$2').replace(/([A-Z])([A-Z][a-z])/g, '$1-$2');
  return /^[^a-z0-9]*allow[^a-z0-9]+builds[^a-z0-9]*$/i.test(words);
}

/** Check grants against both Rush's policy and the workspace PNPM will read. */
export async function checkPnpmBuildGrantsAsync(
  pnpmOptions: PnpmOptionsConfiguration,
  files: IPnpmConfigFileOptions,
  generated?: Settings,
  args?: readonly string[]
): Promise<void> {
  const { version, env, workspaceFolder, cwd } = files;
  const major: number = semver.major(version);
  const configured: IResolvedBuildSettings = await resolveBuildIncludesAsync(
    getWorkspaceBuildSettings(pnpmOptions, version),
    files
  );
  const { settings: workspace } = configured;
  const resolved: IResolvedBuildSettings = generated
    ? await resolveBuildIncludesAsync(generated, files)
    : configured;
  const { unknownGrant } = resolved;
  let active: Settings = resolved.settings;
  let fallbackDenials: Set<string> = new Set(getStringArray(workspace.ignoredBuiltDependencies));
  // JS PNPM reparses an attached option-like value, e.g. `--reporter=--dangerously` or `--reporter=-C=...`.
  const tokens: readonly string[] | undefined =
    major < 12 ? args?.flatMap((arg) => arg.split(/=(?=-)/)) : args;
  if (tokens?.some(isAllowBuildsOption) && semver.gte(version, '12.8.0')) {
    throw new Error(
      'The "--config.allow-builds" option can replace the workspace build policy. ' +
        'Remove it and use "globalAllowBuilds" in pnpm-config.json.'
    );
  }
  if (major === 10 && generated && semver.gte(version, '10.6.0')) {
    ({ settings: active, denials: fallbackDenials } = await checkPnpm10GeneratedBuildsAsync(
      workspace,
      generated,
      files
    ));
  }
  if (
    tokens &&
    [workspace, active].some(
      (settings) =>
        settings.allowBuilds ||
        settings.permissions ||
        settings.onlyBuiltDependencies ||
        settings.onlyBuiltDependenciesFile ||
        settings.neverBuiltDependencies ||
        settings.ignoreScripts ||
        settings.ignoreDepScripts ||
        (Array.isArray(settings.ignoredBuiltDependencies) && settings.ignoredBuiltDependencies.length > 0)
    )
  ) {
    // PNPM 11.0.6+ reads Rush's uppercase DIR even with the workspace lockfile pinned.
    if (major === 11 && semver.gte(version, '11.0.6')) checkPnpmConfigDir(env, cwd);
    if (tokens.some(isPnpmDirectoryOption)) {
      throw new Error(
        'Remove "--dir" or "-C" so PNPM uses the selected workspace and its build policy. ' +
          'Run the command from the project folder instead.'
      );
    }
  }
  if (
    workspace.allowBuilds ||
    workspace.onlyBuiltDependencies ||
    workspace.neverBuiltDependencies ||
    workspace.onlyBuiltDependenciesFile ||
    fallbackDenials.size
  ) {
    checkBuildSettingNames(version, env, workspace);
    if (generated) checkBuildSettingNames(version, env, generated);
  }
  let externalGrant: unknown;
  let override: boolean | undefined;
  if (major >= 11) {
    checkBuildEnvironment(version, env, workspaceFolder, cwd);
    override = getPnpmBooleanOverride(version, env.PNPM_CONFIG_DANGEROUSLY_ALLOW_ALL_BUILDS);
    // checkBuildDenials() below covers denials that PNPM cannot enforce with the blanket grant.
    if (override && getYamlSetting(workspace, version, env, 'dangerouslyAllowAllBuilds', true) === false) {
      throw new Error(
        'Remove PNPM_CONFIG_DANGEROUSLY_ALLOW_ALL_BUILDS. It overrides "dangerouslyAllowAllBuilds": false in pnpm-config.json.'
      );
    }
  } else if (
    semver.gte(version, '10.6.0') &&
    fallbackDenials.size &&
    usesPnpm10FallbackGrants(version, active)
  ) {
    const external: Settings = await readPnpmConfigFilesAsync(files);
    externalGrant = external['dangerously-allow-all-builds'];
    const grants: unknown = external['only-built-dependencies'];
    if (Array.isArray(grants)) {
      for (const denied of fallbackDenials) {
        if (
          grants.some(
            (entry) =>
              typeof entry === 'string' &&
              (semver.gte(version, '10.19.0') || !parseBuildSelector(entry).versions) &&
              InstallHelpers.doBuildSelectorsOverlap(entry, denied)
          )
        ) {
          throw new Error(
            `PNPM 10's "only-built-dependencies" in .npmrc overrides the denial for "${denied}" ` +
              'in the build policy or "ignoredBuiltDependencies". Remove the conflicting grant and use pnpm-config.json.'
          );
        }
      }
    }
  }

  // Like PNPM_CONFIG_DANGEROUSLY_ALLOW_ALL_BUILDS above, even if no denial needs the opt-out
  if (
    tokens &&
    semver.gte(version, '10.9.0') &&
    getYamlSetting(workspace, version, env, 'dangerouslyAllowAllBuilds', true) === false &&
    hasBlanketBuildOption(major, tokens)
  ) {
    throw new Error(
      'Remove the "dangerously-allow-all-builds" option. It overrides "dangerouslyAllowAllBuilds": false in pnpm-config.json.'
    );
  }
  if (semver.lt(version, '10.9.0') || !checkBuildDenials(version, workspace, generated && active)) return;
  if (unknownGrant && (unknownGrant !== 'dangerouslyAllowAllBuilds' || override !== false)) {
    throw new Error(
      `Rush cannot check "${unknownGrant}" from a config dependency in "include" before installation. ` +
        `It could override a version-specific build denial on PNPM ${version}. ` +
        'Keep the build rules in pnpm-config.json and run "rush update".'
    );
  }
  const blanket: unknown =
    override ??
    getYamlSetting(active, version, env, 'dangerouslyAllowAllBuilds', !generated) ??
    (major === 10
      ? externalGrant
      : getYamlSetting(await readPnpmConfigFilesAsync(files), version, env, 'dangerouslyAllowAllBuilds'));
  if (blanket || (tokens && hasBlanketBuildOption(major, tokens))) {
    throw new Error(
      `PNPM ${version} cannot enforce individual build denials with "dangerouslyAllowAllBuilds" enabled. ` +
        `Remove ${override ? 'PNPM_CONFIG_DANGEROUSLY_ALLOW_ALL_BUILDS' : 'the blanket grant'} ` +
        'and use per-package decisions in pnpm-config.json.'
    );
  }
}

/**
 * Reads the generated pnpm-workspace.yaml (e.g. after a "beforeInstall" hook) with its keys as written, like the
 * settings in pnpm-config.json. This module expands them once, so it can't use readWorkspaceSettingsAsync().
 */
export async function readGeneratedWorkspaceAsync(workspaceFolder: string): Promise<Settings> {
  const filename: string = `${workspaceFolder}/${RushConstants.pnpmWorkspaceFileName}`;
  return (await FileSystem.existsAsync(filename)) ? await readYamlAsync(filename) : {};
}

/** Whether the configured or generated settings can give PNPM config dependencies to install. */
export async function mayHaveConfigDependenciesAsync(
  rushConfiguration: RushConfiguration,
  subspace: Subspace
): Promise<boolean> {
  const { pnpmOptions } = getEffectivePnpmOptions(subspace, rushConfiguration);
  let generated: Settings;
  try {
    generated = await readGeneratedWorkspaceAsync(subspace.getSubspaceTempFolderPath());
  } catch {
    return true;
  }
  // An included file or an interpolated key can also declare them
  return (
    getPnpmManifestSettings(pnpmOptions).configDependencies !== undefined ||
    (rushConfiguration.packageManagerToolVersion.startsWith('10.') &&
      (await InstallHelpers.hasPackageJsonConfigDependenciesAsync(
        path.join(subspace.getSubspaceTempFolderPath(), FileConstants.PackageJson)
      ))) ||
    [pnpmOptions.pnpmWorkspaceSettings ?? {}, generated].some((settings) =>
      Object.keys(settings).some(
        (key) => key === 'configDependencies' || key === 'include' || key.includes('${')
      )
    )
  );
}

/**
 * Use the same build policy for a regular install, the approval preflight and its immediate update.
 * @param options - Set `skipBuildPolicyCheck` to only get the environment that PNPM ran with, without the checks
 * of the installation, for example to run the pnpmfile hooks after it.
 */
export async function getPnpmWorkspaceInstallEnvironmentAsync(
  rushConfiguration: RushConfiguration,
  subspace: Subspace,
  options: { debug?: boolean; suppressOutput?: boolean; terminal: ITerminal; skipBuildPolicyCheck?: boolean },
  generated?: Settings
): Promise<NodeJS.ProcessEnv> {
  const workspaceFolder: string = subspace.getSubspaceTempFolderPath();
  const env: NodeJS.ProcessEnv = InstallHelpers.getPackageManagerEnvironment(rushConfiguration, {
    ...options,
    npmrcFolder: workspaceFolder
  });
  const version: string = rushConfiguration.packageManagerToolVersion;
  const { pnpmOptions } = getEffectivePnpmOptions(subspace, rushConfiguration);
  const childEnv: NodeJS.ProcessEnv = getPnpmConfigEnvironment(
    env,
    InstallHelpers.getPackageManagerExecutionOptions(rushConfiguration)
  );
  const { skipBuildPolicyCheck = false } = options;
  if (!skipBuildPolicyCheck) {
    await checkPnpmBuildGrantsAsync(
      pnpmOptions,
      { version, env: childEnv, cwd: workspaceFolder, workspaceFolder, terminal: options.terminal },
      generated
    );
  }
  if (semver.major(version) >= 11) {
    // A "beforeInstall" hook can change the file that PNPM reads after Rush loaded the settings.
    const workspace: Settings = generated ?? pnpmOptions.pnpmWorkspaceSettings ?? {};
    // PNPM reads the generated file in its order. Rush sorts configured settings when it writes them.
    if (
      await isWorkspaceIgnoringScriptsAsync(
        workspace,
        workspaceFolder,
        version,
        childEnv,
        !generated,
        !skipBuildPolicyCheck
      )
    ) {
      env.PNPM_CONFIG_IGNORE_SCRIPTS = 'true';
    }
    if (semver.lt(version, '11.0.6') && env.PNPM_CONFIG_IGNORE_SCRIPTS !== undefined) {
      env.pnpm_config_ignore_scripts = env.PNPM_CONFIG_IGNORE_SCRIPTS;
      delete env.PNPM_CONFIG_IGNORE_SCRIPTS;
    }
  }
  return env;
}

/**
 * PNPM 11 and newer let the environment override "ignoreScripts" from pnpm-workspace.yaml. Returns whether the
 * workspace suppresses scripts, so that the caller can keep that in the environment like "rush install".
 */
export async function isWorkspaceIgnoringScriptsAsync(
  workspace: Settings,
  workspaceFolder: string,
  version: string,
  env: NodeJS.ProcessEnv,
  // Only settings that Rush has yet to write are sorted. PNPM reads an existing file in its order.
  sortKeys: boolean = false,
  // If false, an explicit override that Rush cannot check against a config dependency is only passed on.
  verifyOverride: boolean = true
): Promise<boolean> {
  if (getYamlSetting(workspace, version, env, 'ignoreScripts', sortKeys)) {
    return true;
  }
  // Only an explicit false can lift suppression. Don't load a config dependency to find out.
  if (getPnpmBooleanOverride(version, env.PNPM_CONFIG_IGNORE_SCRIPTS) !== false) {
    return false;
  }
  const { value, unknown } = await readIncludedSettingAsync(
    workspace,
    workspaceFolder,
    version,
    env,
    'ignoreScripts'
  );
  if (unknown) {
    if (!verifyOverride) {
      return false;
    }
    throw new Error(
      'Remove PNPM_CONFIG_IGNORE_SCRIPTS=false (or its npm alias). Rush cannot verify "ignoreScripts" ' +
        'from a config dependency in "include" before installation.'
    );
  }
  return !!value;
}

/**
 * "run", "exec" and scripts don't take the repository lock, but PNPM can install stale dependencies before
 * running them, and does so by default starting with PNPM 11. Returns the value to pass in the environment,
 * which also overrides a "--config.verify-deps-before-run" argument: "warn" if PNPM could install, so that
 * only Rush changes the installation, otherwise the explicit "false", "warn" or "error".
 */
export async function getVerifyDepsBeforeRunOverrideAsync(
  workspace: Settings,
  files: IPnpmConfigFileOptions,
  override: string | undefined
): Promise<'false' | 'warn' | 'error'> {
  const { env, version } = files;
  const value: unknown =
    override ??
    getYamlSetting(workspace, version, env, 'verifyDepsBeforeRun') ??
    (semver.major(version) < 11
      ? (env.NPM_CONFIG_VERIFY_DEPS_BEFORE_RUN ??
        env.npm_config_verify_deps_before_run ??
        (await readPnpmConfigFilesAsync(files))['verify-deps-before-run'])
      : getYamlSetting(await readPnpmConfigFilesAsync(files), version, env, 'verifyDepsBeforeRun')) ??
    (semver.major(version) < 11 ? false : 'install');
  return value === false || value === 'false' ? 'false' : value === 'error' ? 'error' : 'warn';
}
// Preview the file that BaseInstallManager will generate, without changing the installed .npmrc.
function getInstallNpmrc(rushConfiguration: RushConfiguration, subspace: Subspace): string {
  const lines: string[] = [];
  const append = (folder: string): void => {
    const filename: string = path.join(folder, '.npmrc');
    const text: string | undefined = FileSystem.exists(filename) ? FileSystem.readFile(filename) : undefined;
    recordPnpmConfigRead(filename, text);
    if (text !== undefined) lines.push(...text.split('\n'));
  };
  if (rushConfiguration.subspacesFeatureEnabled) {
    append(rushConfiguration.commonRushConfigFolder);
    lines.push(
      `global-pnpmfile=${subspace.getSubspaceTempFolderPath()}/${RushConstants.pnpmfileGlobalFilename}`
    );
  }
  append(subspace.getSubspaceConfigFolderPath());
  return trimNpmrcFileLines(
    lines,
    process.env,
    true,
    false,
    InstallHelpers.shouldProvideNpmrcCredentialsViaEnvironment(rushConfiguration)
  ).join('\n');
}

// Do not load a hook to inspect it. A default filename alone doesn't make it a Rush-generated shim.
function hasUnexpectedPnpmfile(folder: string, major: number): boolean {
  const changed = (filename: string, shim?: string): boolean => {
    const installed: string = path.join(folder, filename);
    const contents: Buffer | undefined = FileSystem.exists(installed)
      ? FileSystem.readFileToBuffer(installed)
      : undefined;
    recordPnpmConfigRead(installed, contents?.toString());
    return (
      contents !== undefined &&
      (!shim || !contents.equals(FileSystem.readFileToBuffer(path.join(scriptsFolderPath, shim))))
    );
  };
  return (
    (major >= 11 && changed('.pnpmfile.mjs')) ||
    changed(RushConstants.pnpmfileV6Filename, pnpmfileShimFilename) ||
    changed(RushConstants.pnpmfileGlobalFilename, subspacePnpmfileShimFilename)
  );
}

// The prompt reads .modules.yaml and writes decisions separately. Neither may be redirected away
// from the files Rush checked, even if the other still points to the selected subspace.
function checkApprovalDirectories(
  workspace: Settings,
  external: Settings,
  files: IPnpmConfigFileOptions,
  sortKeys: boolean
): void {
  const { env, version } = files;
  const major: number = semver.major(version);
  const root: string = getPnpmConfigCwd(files.workspaceFolder);
  const cwd: string = getPnpmConfigCwd(files.cwd);
  const modules: string = path.join(root, RushConstants.nodeModulesFolderName);
  const check = (key: string, value: unknown, expected: string, base: string = cwd): void => {
    if (value != null && (typeof value !== 'string' || !Path.isEqual(path.resolve(base, value), expected))) {
      throw new Error(
        `Remove "${key}" and run "rush update". PNPM can read or save approvals outside the selected workspace.`
      );
    }
  };
  const setting = (key: PnpmYamlSettingName): unknown =>
    getYamlSetting(workspace, version, env, key, sortKeys);
  if (major === 10) {
    check('lockfile-dir', external['lockfile-dir'], root);
    check('modules-dir', external['modules-dir'], modules);
  } else {
    const shared: unknown =
      getPnpmBooleanOverride(version, env.PNPM_CONFIG_SHARED_WORKSPACE_LOCKFILE) ??
      setting('sharedWorkspaceLockfile');
    if (shared === false) {
      throw new Error(
        'Enable "sharedWorkspaceLockfile" and run "rush update". Otherwise PNPM can approve builds from the current directory.'
      );
    }
    if (semver.gte(version, '11.0.6')) {
      check('PNPM_CONFIG_LOCKFILE_DIR', env.PNPM_CONFIG_LOCKFILE_DIR, root);
      check('PNPM_CONFIG_MODULES_DIR', env.PNPM_CONFIG_MODULES_DIR, modules);
    }
    if (major === 11) {
      check('settingsDir', setting('settingsDir'), root);
      check('workspaceDir', setting('workspaceDir'), root);
    }
  }
  // Only the YAML paths moved to the workspace root. Environment paths still use the launch folder.
  check('lockfileDir', setting('lockfileDir'), root, semver.gte(version, '11.28.7') ? root : cwd);
  check('modulesDir', setting('modulesDir'), modules, major >= 12 ? root : cwd);
}

async function checkScriptSettingsAsync(
  rushConfiguration: RushConfiguration,
  workspace: Settings,
  files: IPnpmConfigFileOptions,
  // Configured settings are sorted when Rush writes them. PNPM reads a generated file in its order.
  sortKeys: boolean
): Promise<boolean> {
  const { env, version } = files;
  const major: number = semver.major(version);
  // Approval must also check workspaces without any literal decisions yet.
  checkBuildSettingNames(version, env, workspace);
  if (semver.gte(version, '12.15.0') && Objects.isRecord(workspace.include)) {
    const keys: string[] = [
      'allowBuilds',
      'permissions',
      'dangerouslyAllowAllBuilds',
      'ignoreScripts',
      'lockfileDir',
      'sharedWorkspaceLockfile',
      'modulesDir',
      'pnpmfile',
      'globalPnpmfile',
      'ignorePnpmfile',
      'configDependencies'
    ];
    for (const [source, selection] of Object.entries(workspace.include)) {
      if (selection === '*') {
        const included: Settings | undefined = (
          await readLocalPnpmIncludeAsync(files.workspaceFolder, source)
        )?.settings;
        if (included && !keys.some((key) => Object.hasOwn(included, key))) continue;
      } else if (!Array.isArray(selection) || !selection.some((key) => keys.includes(key))) {
        continue;
      }
      throw new Error(
        'Rush cannot save build approvals delegated via "include". List only unrelated settings in "include" ' +
          'and manage the build policy directly in pnpm-config.json, then run "rush update".'
      );
    }
  }
  const external: Settings = await readPnpmConfigFilesAsync(files);
  checkApprovalDirectories(workspace, external, files, sortKeys);
  // PNPM 10 can copy unrelated grants from .npmrc into the answers as if the user selected them.
  const grants: unknown = external['only-built-dependencies'];
  if (
    major === 10 &&
    Array.isArray(grants) &&
    grants.length &&
    usesPnpm10FallbackGrants(version, workspace)
  ) {
    throw new Error(
      'PNPM 10 can copy "only-built-dependencies" from .npmrc into its build decisions. ' +
        'Move the intended entries to pnpm-config.json and run "rush update" before approving builds.'
    );
  }
  const getSetting = (name: PnpmYamlSettingName, npmrcName: string): unknown =>
    getYamlSetting(workspace, version, env, name, sortKeys) ??
    (major < 11 ? external[npmrcName] : getYamlSetting(external, version, env, name));
  // Expand the keys once in the order PNPM reads them, so a later duplicate "ignorePnpmfile" or
  // "configDependencies" key wins like it does in PNPM
  const hookSettings: Settings = expandYamlKeys(workspace, version, env, sortKeys);
  if (
    semver.gte(version, '10.8.0') &&
    !isPnpmfileIgnored(version, env, hookSettings, external, undefined, true) &&
    (hasConfigHooks(
      rushConfiguration,
      hookSettings,
      major === 10 ? external : {},
      major >= 11 ? { globalPnpmfile: external.globalPnpmfile } : {},
      files.workspaceFolder,
      env,
      files.cwd,
      false,
      true
    ) ||
      hasUnexpectedPnpmfile(files.workspaceFolder, major))
  ) {
    throw new Error(
      'A PNPM plugin or pnpmfile can change the build policy in an "updateConfig" hook. ' +
        'Edit the build settings in pnpm-config.json manually, or run "rush update" to refresh the generated shims.'
    );
  }
  if (
    workspace.dangerouslyAllowAllBuilds === true ||
    (getPnpmBooleanOverride(version, env.PNPM_CONFIG_DANGEROUSLY_ALLOW_ALL_BUILDS) ??
      getSetting('dangerouslyAllowAllBuilds', 'dangerously-allow-all-builds'))
  ) {
    throw new Error(
      'PNPM can run scripts regardless of individual approvals when "dangerouslyAllowAllBuilds" is enabled. ' +
        'Remove it and run "rush update" before approving builds.'
    );
  }
  const ignoreScripts: boolean =
    getPnpmBooleanOverride(version, env.PNPM_CONFIG_IGNORE_SCRIPTS, env.pnpm_config_ignore_scripts) ??
    !!getSetting('ignoreScripts', 'ignore-scripts');
  if (
    (major < 12 && ignoreScripts) ||
    (major === 10 && getSetting('ignoreDepScripts', 'ignore-dep-scripts'))
  ) {
    throw new Error(
      `PNPM ${version} can run scripts during "approve-builds" despite "ignoreScripts" or "ignoreDepScripts". ` +
        'Edit the build settings in pnpm-config.json manually instead.'
    );
  }
  return ignoreScripts;
}

/** Check explicit selections as well as what PNPM offers in the interactive prompt. */
export async function checkApprovalSelectorsAsync(
  version: string,
  workspaceFolder: string,
  denials: readonly string[],
  { operands, mayPrompt }: { operands: string[]; mayPrompt: boolean }
): Promise<void> {
  if (!denials.length) return;
  // Explicit approvals bypass PNPM's filtering of packages that were already denied.
  for (const selector of operands) {
    if (selector.startsWith('!')) continue;
    const denied: string | undefined = denials.find((entry) =>
      InstallHelpers.doBuildSelectorsOverlap(selector, entry, version)
    );
    if (denied !== undefined) {
      throw new Error(
        `Cannot approve "${selector}" because pnpm-config.json denies "${denied}". ` +
          'Remove the conflicting argument or review the denial and run "rush update" first.'
      );
    }
  }
  // PNPM 10 ignores named arguments and always uses the pending list.
  if (!mayPrompt && !version.startsWith('10.')) return;
  const modulesFolder: string = path.join(workspaceFolder, RushConstants.nodeModulesFolderName);
  const { ignoredBuilds = [] } = (await readPnpmModulesManifestAsync(modulesFolder)) ?? {};
  for (const pending of ignoredBuilds) {
    const selector: string = InstallHelpers.getPendingBuildSelector(pending, version);
    const denied: string | undefined = denials.find((entry) =>
      InstallHelpers.doBuildSelectorsOverlap(selector, entry, version)
    );
    if (denied !== undefined) {
      throw new Error(
        `PNPM offers "${selector}" for "${pending}", but pnpm-config.json denies "${denied}". ` +
          'Edit per-version decisions manually or run "rush install --purge" to clear stale pending builds.'
      );
    }
  }
}

/**
 * PNPM runs from the caller's directory with an unfiltered environment. The subsequent Rush update uses
 * the workspace root, a freshly prepared .npmrc and Rush's normal environment filtering. Check both
 * without running `pnpm config`, which can itself install config dependencies.
 */
export async function checkPnpmApprovalEnvironmentAsync(
  rushConfiguration: RushConfiguration,
  subspace: Subspace,
  terminal: ITerminal,
  command?: { cwd: string; env: NodeJS.ProcessEnv; workspace: Settings }
): Promise<boolean> {
  const version: string = rushConfiguration.packageManagerToolVersion;
  const workspaceFolder: string = subspace.getSubspaceTempFolderPath();
  const { pnpmOptions } = getEffectivePnpmOptions(subspace, rushConfiguration);
  if (semver.major(version) === 10) {
    const extra: Settings = getPnpmManifestSettings(pnpmOptions);
    const setting: string | undefined = PNPM_MANIFEST_BUILD_SETTINGS.find(
      (key) => extra[key] !== undefined && (key !== 'allowBuilds' || semver.gte(version, '10.26.0'))
    );
    if (setting) {
      throw new Error(
        `Rush cannot save approvals to "unsupportedPackageJsonSettings.pnpm.${setting}". ` +
          'Move the decisions to the dedicated PNPM settings in pnpm-config.json and run "rush update".'
      );
    }
    // Even an empty denylist permits builds outside the current allowlist.
    if (
      command?.workspace.neverBuiltDependencies !== undefined &&
      !pnpmOptions.globalNeverBuiltDependencies
    ) {
      throw new Error(
        'The generated files still specify "neverBuiltDependencies". Run "rush update" to apply the ' +
          'current build policy before approving builds.'
      );
    }
  }
  const workspace: Settings = getWorkspaceBuildSettings(pnpmOptions, version);
  const environment: NodeJS.ProcessEnv = await getPnpmWorkspaceInstallEnvironmentAsync(
    rushConfiguration,
    subspace,
    {
      suppressOutput: true,
      terminal
    }
  );
  const ignoreScripts: boolean = await checkScriptSettingsAsync(
    rushConfiguration,
    workspace,
    {
      version,
      env: getPnpmConfigEnvironment(
        environment,
        InstallHelpers.getPackageManagerExecutionOptions(rushConfiguration)
      ),
      cwd: workspaceFolder,
      workspaceFolder,
      terminal,
      npmrcText: semver.major(version) === 10 ? getInstallNpmrc(rushConfiguration, subspace) : undefined
    },
    true
  );
  if (command) {
    const env: NodeJS.ProcessEnv = getPnpmConfigEnvironment(command.env, { keepEnvironment: true });
    checkBuildEnvironment(version, env, workspaceFolder, command.cwd);
    // Starting in 11.29, approve-builds selects projects relative to config.dir, including the
    // implicit filter from recursiveInstall=false. It can record an approval without building it.
    if (semver.major(version) === 11 && semver.gte(version, '11.29.0')) checkPnpmConfigDir(env, command.cwd);
    const commandIgnoreScripts: boolean = await checkScriptSettingsAsync(
      rushConfiguration,
      command.workspace,
      {
        version,
        env,
        cwd: command.cwd,
        workspaceFolder,
        terminal
      },
      false
    );
    if (ignoreScripts !== commandIgnoreScripts) {
      throw new Error(
        'The effective "ignoreScripts" setting differs between "approve-builds" and "rush update". ' +
          'Review your PNPM configuration and run "rush update" before approving builds.'
      );
    }
  }
  // Recheck these after the asynchronous reads, even if the approvals belong to a different file.
  checkCommonPnpmSettingsUnchanged(
    rushConfiguration,
    command ? 'before PNPM could start' : 'while PNPM was running'
  );
  return ignoreScripts;
}

/** Check that the common PNPM settings that the approval environment depends on are still the loaded ones. */
export function checkCommonPnpmSettingsUnchanged(rushConfiguration: RushConfiguration, when: string): void {
  const common: PnpmOptionsConfiguration = rushConfiguration.pnpmOptions;
  if (common.jsonFilename) {
    const current: PnpmOptionsConfiguration = PnpmOptionsConfiguration.loadFromJsonFileOrThrow(
      common.jsonFilename,
      rushConfiguration.commonTempFolder
    );
    if (common.useWorkspaces !== current.useWorkspaces) {
      throw new Error(`The "useWorkspaces" setting changed ${when}.`);
    }
    if (!Objects.areDeepEqual(common.environmentVariables, current.environmentVariables)) {
      throw new Error(`The common PNPM environmentVariables changed ${when}. Review them and retry.`);
    }
  }
}
