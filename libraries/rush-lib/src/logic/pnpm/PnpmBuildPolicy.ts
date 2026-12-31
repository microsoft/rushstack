// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import * as path from 'node:path';

import * as semver from 'semver';

import { FileSystem, Objects, Path } from '@rushstack/node-core-library';
import type { ITerminal } from '@rushstack/terminal';

import type { RushConfiguration } from '../../api/RushConfiguration';
import type { Subspace } from '../../api/Subspace';
import { trimNpmrcFileLines } from '../../utilities/npmrcUtilities';
import {
  pnpmfileShimFilename,
  scriptsFolderPath,
  subspacePnpmfileShimFilename
} from '../../utilities/PathConstants';
import { InstallHelpers } from '../installManager/InstallHelpers';
import { RushConstants } from '../RushConstants';
import { readPnpmModulesManifestAsync } from './checkExternalVirtualStoreLayout';
import { getEffectiveAllowBuilds, getEffectivePnpmOptions } from './EffectivePnpmOptions';
import {
  expandSetting,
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
  readPnpmConfigFilesAsync
} from './PnpmLinkExclusion';
import {
  getPnpm10IgnoredBuilds,
  getPnpmManifestSettings,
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

function getWorkspaceBuildSettings(
  options: PnpmOptionsConfiguration,
  version: string,
  generated?: Settings
): Settings {
  if (semver.major(version) >= 11) {
    return generated ?? { ...options.pnpmWorkspaceSettings, allowBuilds: getEffectiveAllowBuilds(options) };
  }
  // PNPM 10 layers the YAML over package.json. A hook can remove a YAML setting that masked .npmrc
  // without removing the manifest's lists. Keep checking denials from both sources.
  const extra: Settings = getPnpmManifestSettings(options);
  const ignoredBuiltDependencies: unknown[] = getPnpm10IgnoredBuilds(options);
  if (Array.isArray(generated?.ignoredBuiltDependencies)) {
    ignoredBuiltDependencies.push(...generated.ignoredBuiltDependencies);
  }
  return {
    configDependencies: extra.configDependencies,
    onlyBuiltDependenciesFile: extra.onlyBuiltDependenciesFile,
    onlyBuiltDependencies: options.globalOnlyBuiltDependencies ?? extra.onlyBuiltDependencies,
    neverBuiltDependencies: options.globalNeverBuiltDependencies ?? extra.neverBuiltDependencies,
    ...(generated ?? options.pnpmWorkspaceSettings),
    allowBuilds: (generated ? generated.allowBuilds : options.globalAllowBuilds) ?? extra.allowBuilds,
    ignoredBuiltDependencies
  };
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

function hasDenialsAtRisk(version: string, workspace: Settings): boolean {
  const { allowBuilds, permissions, neverBuiltDependencies, ignoredBuiltDependencies } = workspace;
  if (
    semver.gte(version, '10.26.0') &&
    Objects.isRecord(allowBuilds) &&
    Object.values(allowBuilds).includes(false)
  ) {
    return true;
  }
  if (semver.major(version) === 10) {
    // PNPM 10.27 started checking the blanket switch before neverBuiltDependencies.
    if (Array.isArray(neverBuiltDependencies) && neverBuiltDependencies.length > 0) {
      return semver.gte(version, '10.27.0');
    }
    return Array.isArray(ignoredBuiltDependencies) && ignoredBuiltDependencies.length > 0;
  }
  return (
    semver.gte(version, '12.11.0') &&
    Objects.isRecord(permissions) &&
    Object.values(permissions).some((entry) => Objects.isRecord(entry) && entry.build === false)
  );
}

// CLI options can introduce a grant. Don't depend on them to mask an unsafe configuration:
// early PNPM 12 ignores --config overrides, and JS PNPM may consume a switch as another option's value.
function hasBlanketBuildOption(major: number, args: readonly string[]): boolean {
  let seen: boolean = false;
  for (const [index, arg] of args.entries()) {
    if (arg === '--') break;
    if (!arg.startsWith('-')) continue;
    const option: string = arg.split('=', 1)[0];
    // PNPM accepts punctuation as word separators in --config.<setting> names.
    const name: string = option
      .replace(/^-+(?:config\.)?/i, '')
      .replace(/[^a-z]/gi, '')
      .toLowerCase();
    if (name !== 'dangerouslyallowallbuilds') continue;
    const value: string = arg === option ? (args[index + 1] ?? '') : arg.slice(option.length + 1);
    if (major < 12) {
      // JS PNPM treats "0", "FALSE", and even [false, false] from a repeated option as truthy.
      if (seen || value !== 'false') return true;
      seen = true;
    } else if (!/^(?:0|false)$/i.test(value)) {
      return true;
    }
  }
  return false;
}

/** Check the effective blanket grant against both Rush's policy and the workspace PNPM will read. */
export async function checkPnpmBuildGrantsAsync(
  pnpmOptions: PnpmOptionsConfiguration,
  files: IPnpmConfigFileOptions,
  generated?: Settings,
  args?: readonly string[]
): Promise<void> {
  const { version, env, workspaceFolder, cwd } = files;
  const major: number = semver.major(version);
  const workspace: Settings = getWorkspaceBuildSettings(pnpmOptions, version);
  const active: Settings = generated ? getWorkspaceBuildSettings(pnpmOptions, version, generated) : workspace;
  if (
    workspace.allowBuilds ||
    workspace.onlyBuiltDependencies ||
    workspace.neverBuiltDependencies ||
    workspace.onlyBuiltDependenciesFile ||
    (Array.isArray(active.ignoredBuiltDependencies) && active.ignoredBuiltDependencies.length)
  ) {
    checkBuildSettingNames(version, env, workspace);
    if (generated) checkBuildSettingNames(version, env, generated);
  }
  let externalGrant: unknown;
  let override: boolean | undefined;
  if (major >= 11) {
    checkBuildEnvironment(version, env, workspaceFolder, cwd);
    override = getPnpmBooleanOverride(version, env.PNPM_CONFIG_DANGEROUSLY_ALLOW_ALL_BUILDS);
    if (
      override &&
      (workspace.allowBuilds ||
        workspace.permissions ||
        getYamlSetting(workspace, version, env, 'dangerouslyAllowAllBuilds', true) === false)
    ) {
      throw new Error(
        'Remove PNPM_CONFIG_DANGEROUSLY_ALLOW_ALL_BUILDS. It can bypass the individual build decisions in pnpm-config.json.'
      );
    }
  } else if (
    semver.gte(version, '10.6.0') &&
    Array.isArray(active.ignoredBuiltDependencies) &&
    active.ignoredBuiltDependencies.length &&
    usesPnpm10FallbackGrants(version, active)
  ) {
    const external: Settings = await readPnpmConfigFilesAsync(files);
    externalGrant = external['dangerously-allow-all-builds'];
    const grants: unknown = external['only-built-dependencies'];
    if (Array.isArray(grants)) {
      for (const denied of active.ignoredBuiltDependencies) {
        if (
          typeof denied === 'string' &&
          grants.some(
            (entry) => typeof entry === 'string' && InstallHelpers.doBuildSelectorsOverlap(entry, denied)
          )
        ) {
          throw new Error(
            `PNPM 10 would run scripts for "${denied}" because "only-built-dependencies" in .npmrc ` +
              'overrides "ignoredBuiltDependencies". Remove the conflicting grant and use pnpm-config.json.'
          );
        }
      }
    }
  }

  // PNPM 12.12 and newer treat explicit denials as exceptions to the workspace's blanket grant.
  if (
    semver.lt(version, '10.9.0') ||
    semver.gte(version, '12.12.0') ||
    (!hasDenialsAtRisk(version, workspace) && !(generated && hasDenialsAtRisk(version, active)))
  ) {
    return;
  }
  const blanket: unknown =
    override ??
    getYamlSetting(active, version, env, 'dangerouslyAllowAllBuilds', true) ??
    (major === 10
      ? externalGrant
      : getYamlSetting(await readPnpmConfigFilesAsync(files), version, env, 'dangerouslyAllowAllBuilds'));
  if (blanket || (args && hasBlanketBuildOption(major, args))) {
    throw new Error(
      `PNPM ${version} cannot enforce individual build denials with "dangerouslyAllowAllBuilds" enabled. ` +
        'Remove the blanket grant and use per-package decisions in pnpm-config.json.'
    );
  }
}

/** Use the same build policy for a regular install, the approval preflight and its immediate update. */
export async function getPnpmWorkspaceInstallEnvironmentAsync(
  rushConfiguration: RushConfiguration,
  subspace: Subspace,
  options: { debug?: boolean; suppressOutput?: boolean; terminal: ITerminal },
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
  await checkPnpmBuildGrantsAsync(
    pnpmOptions,
    { version, env: childEnv, cwd: workspaceFolder, workspaceFolder, terminal: options.terminal },
    generated
  );
  if (semver.major(version) >= 11) {
    const workspace: Settings = pnpmOptions.pnpmWorkspaceSettings ?? {};
    if (getYamlSetting(workspace, version, childEnv, 'ignoreScripts', true)) {
      env.PNPM_CONFIG_IGNORE_SCRIPTS = 'true';
    } else if (getPnpmBooleanOverride(version, childEnv.PNPM_CONFIG_IGNORE_SCRIPTS) === false) {
      // Only an explicit false can lift suppression. Don't load a config dependency to find out.
      const { value, unknown } = await readIncludedSettingAsync(
        workspace,
        workspaceFolder,
        version,
        childEnv,
        'ignoreScripts'
      );
      if (unknown) {
        throw new Error(
          'Remove PNPM_CONFIG_IGNORE_SCRIPTS=false (or its npm alias). Rush cannot verify "ignoreScripts" ' +
            'from a config dependency in "include" before installation.'
        );
      }
      if (value) env.PNPM_CONFIG_IGNORE_SCRIPTS = 'true';
    }
    if (semver.lt(version, '11.0.6') && env.PNPM_CONFIG_IGNORE_SCRIPTS !== undefined) {
      env.pnpm_config_ignore_scripts = env.PNPM_CONFIG_IGNORE_SCRIPTS;
      delete env.PNPM_CONFIG_IGNORE_SCRIPTS;
    }
  }
  return env;
}

// Preview the file that BaseInstallManager will generate, without changing the installed .npmrc.
function getInstallNpmrc(rushConfiguration: RushConfiguration, subspace: Subspace): string {
  const lines: string[] = [];
  const append = (folder: string): void => {
    const filename: string = path.join(folder, '.npmrc');
    if (FileSystem.exists(filename)) lines.push(...FileSystem.readFile(filename).split('\n'));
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
  const changed = (filename: string, shim: string): boolean => {
    const installed: string = path.join(folder, filename);
    return (
      FileSystem.exists(installed) &&
      !FileSystem.readFileToBuffer(installed).equals(
        FileSystem.readFileToBuffer(path.join(scriptsFolderPath, shim))
      )
    );
  };
  return (
    (major >= 11 && FileSystem.exists(path.join(folder, '.pnpmfile.mjs'))) ||
    changed(RushConstants.pnpmfileV6Filename, pnpmfileShimFilename) ||
    changed(RushConstants.pnpmfileGlobalFilename, subspacePnpmfileShimFilename)
  );
}

// The prompt reads .modules.yaml and writes decisions separately. Neither may be redirected away
// from the files Rush checked, even if the other still points to the selected subspace.
function checkApprovalDirectories(
  workspace: Settings,
  external: Settings,
  files: IPnpmConfigFileOptions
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
  const setting = (key: PnpmYamlSettingName): unknown => getYamlSetting(workspace, version, env, key, true);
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
  files: IPnpmConfigFileOptions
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
        const included: Settings | undefined = await readLocalPnpmIncludeAsync(files.workspaceFolder, source);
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
  checkApprovalDirectories(workspace, external, files);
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
    getYamlSetting(workspace, version, env, name, true) ??
    (major < 11 ? external[npmrcName] : getYamlSetting(external, version, env, name));
  if (
    semver.gte(version, '10.8.0') &&
    !isPnpmfileIgnored(version, env, workspace, external) &&
    (hasConfigHooks(
      rushConfiguration,
      workspace,
      major === 10 ? external : {},
      major >= 11 ? { globalPnpmfile: external.globalPnpmfile } : {},
      files.workspaceFolder,
      env,
      files.cwd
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
      InstallHelpers.doBuildSelectorsOverlap(selector, entry)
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
      InstallHelpers.doBuildSelectorsOverlap(selector, entry)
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
  const ignoreScripts: boolean = await checkScriptSettingsAsync(rushConfiguration, workspace, {
    version,
    env: getPnpmConfigEnvironment(
      environment,
      InstallHelpers.getPackageManagerExecutionOptions(rushConfiguration)
    ),
    cwd: workspaceFolder,
    workspaceFolder,
    terminal,
    npmrcText: semver.major(version) === 10 ? getInstallNpmrc(rushConfiguration, subspace) : undefined
  });
  if (command) {
    const env: NodeJS.ProcessEnv = getPnpmConfigEnvironment(command.env, { keepEnvironment: true });
    checkBuildEnvironment(version, env, workspaceFolder, command.cwd);
    const commandIgnoreScripts: boolean = await checkScriptSettingsAsync(
      rushConfiguration,
      command.workspace,
      {
        version,
        env,
        cwd: command.cwd,
        workspaceFolder,
        terminal
      }
    );
    if (ignoreScripts !== commandIgnoreScripts) {
      throw new Error(
        'The effective "ignoreScripts" setting differs between "approve-builds" and "rush update". ' +
          'Review your PNPM configuration and run "rush update" before approving builds.'
      );
    }
  }
  // Recheck these after the asynchronous reads, even if the approvals belong to a different file.
  const common: PnpmOptionsConfiguration = rushConfiguration.pnpmOptions;
  if (common.jsonFilename) {
    const current: PnpmOptionsConfiguration = PnpmOptionsConfiguration.loadFromJsonFileOrThrow(
      common.jsonFilename,
      rushConfiguration.commonTempFolder
    );
    const when: string = command ? 'before PNPM could start' : 'while PNPM was running';
    if (common.useWorkspaces !== current.useWorkspaces) {
      throw new Error(`The "useWorkspaces" setting changed ${when}.`);
    }
    if (!Objects.areDeepEqual(common.environmentVariables, current.environmentVariables)) {
      throw new Error(`The common PNPM environmentVariables changed ${when}. Review them and retry.`);
    }
  }
  return ignoreScripts;
}
