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
import { getEffectiveAllowBuilds, getEffectivePnpmOptions } from './EffectivePnpmOptions';
import {
  getPnpmBooleanOverride,
  getPnpmConfigCwd,
  getPnpmConfigEnvironment,
  getYamlSetting,
  hasConfigHooks,
  type IPnpmConfigFileOptions,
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

function getWorkspaceBuildSettings(options: PnpmOptionsConfiguration, version: string): Settings {
  if (semver.major(version) >= 11) {
    return { ...options.pnpmWorkspaceSettings, allowBuilds: getEffectiveAllowBuilds(options) };
  }
  const extra: Settings = getPnpmManifestSettings(options);
  return {
    configDependencies: extra.configDependencies,
    onlyBuiltDependenciesFile: extra.onlyBuiltDependenciesFile,
    ...options.pnpmWorkspaceSettings,
    ignoredBuiltDependencies: getPnpm10IgnoredBuilds(options),
    allowBuilds: options.globalAllowBuilds ?? extra.allowBuilds,
    onlyBuiltDependencies: options.globalOnlyBuiltDependencies ?? extra.onlyBuiltDependencies,
    neverBuiltDependencies: options.globalNeverBuiltDependencies ?? extra.neverBuiltDependencies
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

/** Use the same build policy for a regular install, the approval preflight and its immediate update. */
export async function getPnpmWorkspaceInstallEnvironmentAsync(
  rushConfiguration: RushConfiguration,
  subspace: Subspace,
  options: { debug?: boolean; suppressOutput?: boolean; terminal: ITerminal }
): Promise<NodeJS.ProcessEnv> {
  const workspaceFolder: string = subspace.getSubspaceTempFolderPath();
  const env: NodeJS.ProcessEnv = InstallHelpers.getPackageManagerEnvironment(rushConfiguration, {
    ...options,
    npmrcFolder: workspaceFolder
  });
  const version: string = rushConfiguration.packageManagerToolVersion;
  const { pnpmOptions } = getEffectivePnpmOptions(subspace, rushConfiguration);
  const workspace: Settings = getWorkspaceBuildSettings(pnpmOptions, version);
  if (semver.major(version) >= 11) {
    const childEnv: NodeJS.ProcessEnv = getPnpmConfigEnvironment(
      env,
      InstallHelpers.getPackageManagerExecutionOptions(rushConfiguration)
    );
    checkBuildEnvironment(version, childEnv, workspaceFolder, workspaceFolder);
    // On PNPM 11 and early 12 the blanket switch takes precedence even over explicit denials.
    if (
      getPnpmBooleanOverride(version, childEnv.PNPM_CONFIG_DANGEROUSLY_ALLOW_ALL_BUILDS) &&
      (workspace.allowBuilds ||
        workspace.permissions ||
        getYamlSetting(workspace, version, childEnv, 'dangerouslyAllowAllBuilds', true) === false)
    ) {
      throw new Error(
        'Remove PNPM_CONFIG_DANGEROUSLY_ALLOW_ALL_BUILDS. It can bypass the individual build decisions in pnpm-config.json.'
      );
    }
    if (getYamlSetting(workspace, version, childEnv, 'ignoreScripts', true)) {
      env.PNPM_CONFIG_IGNORE_SCRIPTS = 'true';
    }
  } else if (
    semver.gte(version, '10.6.0') &&
    Array.isArray(workspace.ignoredBuiltDependencies) &&
    workspace.ignoredBuiltDependencies.length &&
    usesPnpm10FallbackGrants(version, workspace)
  ) {
    const external: Settings = await readPnpmConfigFilesAsync({
      version,
      env: getPnpmConfigEnvironment(env, InstallHelpers.getPackageManagerExecutionOptions(rushConfiguration)),
      cwd: workspaceFolder,
      workspaceFolder,
      terminal: options.terminal
    });
    const grants: unknown = external['only-built-dependencies'];
    if (Array.isArray(grants)) {
      for (const denied of workspace.ignoredBuiltDependencies) {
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

async function checkScriptSettingsAsync(
  rushConfiguration: RushConfiguration,
  workspace: Settings,
  files: IPnpmConfigFileOptions
): Promise<boolean> {
  const { env, version } = files;
  const major: number = semver.major(version);
  if (semver.gte(version, '12.15.0') && Objects.isRecord(workspace.include)) {
    const keys: string[] = [
      'allowBuilds',
      'permissions',
      'dangerouslyAllowAllBuilds',
      'ignoreScripts',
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
  if (major === 10) {
    // PNPM chooses the manifest for write-back before reading the YAML, but can then read pending
    // builds from the YAML's lockfileDir. Both must refer to the workspace that Rush snapshots.
    for (const directory of [
      external['lockfile-dir'],
      getYamlSetting(workspace, version, env, 'lockfileDir', true)
    ]) {
      if (
        directory != null &&
        (typeof directory !== 'string' ||
          !Path.isEqual(
            path.resolve(getPnpmConfigCwd(files.cwd), directory),
            getPnpmConfigCwd(files.workspaceFolder)
          ))
      ) {
        throw new Error(
          'PNPM 10 can read or save approvals in another workspace. Remove "lockfile-dir" from .npmrc ' +
            'or the environment and "lockfileDir" from workspace settings, then run "rush update".'
        );
      }
    }
  }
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
  const getSetting = (name: string, npmrcName: string): unknown =>
    getYamlSetting(workspace, version, env, name, true) ??
    (major < 11 ? external[npmrcName] : getYamlSetting(external, version, env, name));
  // Global config.yaml may specify globalPnpmfile, but not a project's pnpmfile or ignorePnpmfile.
  const ignorePnpmfile: unknown =
    getPnpmBooleanOverride(version, env.PNPM_CONFIG_IGNORE_PNPMFILE) ??
    getYamlSetting(workspace, version, env, 'ignorePnpmfile', true) ??
    (major === 10 && external['ignore-pnpmfile']);
  if (
    semver.gte(version, '10.8.0') &&
    !ignorePnpmfile &&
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
    getPnpmBooleanOverride(version, env.PNPM_CONFIG_IGNORE_SCRIPTS) ??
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
    // Both environments use the common options, even when the approvals belong to a subspace.
    const common: PnpmOptionsConfiguration = rushConfiguration.pnpmOptions;
    if (common.jsonFilename) {
      const current: PnpmOptionsConfiguration = PnpmOptionsConfiguration.loadFromJsonFileOrThrow(
        common.jsonFilename,
        rushConfiguration.commonTempFolder
      );
      if (!Objects.areDeepEqual(common.environmentVariables, current.environmentVariables)) {
        throw new Error(
          'The common PNPM environmentVariables changed before PNPM could start. Review them and retry.'
        );
      }
    }
  }
  return ignoreScripts;
}
