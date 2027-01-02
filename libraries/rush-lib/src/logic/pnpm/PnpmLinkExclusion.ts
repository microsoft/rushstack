// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import { AsyncLocalStorage } from 'node:async_hooks';
import { spawn, type ChildProcess } from 'node:child_process';
import { realpathSync } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import * as semver from 'semver';

import {
  Executable,
  FileSystem,
  Import,
  type IPackageJson,
  PackageName,
  Path
} from '@rushstack/node-core-library';
import type { ITerminal } from '@rushstack/terminal';

import type { RushConfiguration } from '../../api/RushConfiguration';
import type { Subspace } from '../../api/Subspace';
import { rushLibFolderRootPath } from '../../utilities/PathConstants';
import { Utilities } from '../../utilities/Utilities';
import { isVariableSetInNpmrcFile } from '../../utilities/npmrcUtilities';
import { InstallHelpers } from '../installManager/InstallHelpers';
import { RushConstants } from '../RushConstants';
import { getEffectivePnpmOptions } from './EffectivePnpmOptions';

// JS PNPM compares the scalar strictly, but filters links by its truthiness.
// eslint-disable-next-line @rushstack/no-new-null
export type PnpmLinkExclusion = boolean | string | number | null;

const ini: typeof import('ini') = Import.lazy('ini', require);
const yaml: typeof import('js-yaml') = Import.lazy('js-yaml', require);
const settingName: 'excludeLinksFromLockfile' = 'excludeLinksFromLockfile';
const npmrcName: 'exclude-links-from-lockfile' = 'exclude-links-from-lockfile';
type Settings = Record<string, unknown>;
type IncludedSettingName =
  | typeof settingName
  | 'ignorePnpmfile'
  | 'globalPnpmfile'
  | 'pnpmfile'
  | 'ignoreScripts'
  | 'allowBuilds'
  | 'permissions'
  | 'dangerouslyAllowAllBuilds';
export type PnpmYamlSettingName =
  | IncludedSettingName
  | 'autoInstallPeers'
  | 'configDependencies'
  | 'ignoreDepScripts'
  | 'lockfileDir'
  | 'modulesDir'
  | 'settingsDir'
  | 'sharedWorkspaceLockfile'
  | 'verifyDepsBeforeRun'
  | 'workspaceDir';
class UnresolvedVariableError extends Error {}

// Rush checks the dependencies using only the catalogs and overrides that it provides to PNPM.
const RUSH_PROVIDED_SETTINGS: ReadonlyMap<string, string> = new Map([
  ['catalog', 'globalCatalogs'],
  ['catalogs', 'globalCatalogs'],
  ['overrides', 'globalOverrides']
]);

interface IIncludedSetting {
  value?: unknown;
  // The setting comes from a config dependency, which may not be installed yet.
  unknown: boolean;
  hooks: boolean;
}

/**
 * Resolve the install setting once per workspace, without running PNPM. Even `pnpm config list`
 * can install config dependencies and Node. Returns undefined if Rush cannot determine the
 * setting, for example because an updateConfig hook or a config dependency may change it.
 * PNPM itself then verifies the recorded setting during installation.
 * Standalone importer checks have no prepared .npmrc and can fall back to the recorded setting.
 * @param options - Use the inspected user global pnpmfile, or capture the input before configuration hooks.
 */
export async function getPnpmLinkExclusionAsync(
  rushConfiguration: RushConfiguration,
  subspace: Subspace,
  npmrcText?: string,
  terminal?: ITerminal,
  options: { beforeHooks?: boolean; globalPnpmfileMayUpdateConfig?: boolean } = {}
): Promise<PnpmLinkExclusion | undefined> {
  const version: string = rushConfiguration.packageManagerToolVersion;
  const major: number = semver.major(version);
  const workingDirectory: string = subspace.getSubspaceTempFolderPath();
  const env: NodeJS.ProcessEnv = getPnpmEnvironment(rushConfiguration, workingDirectory, npmrcText);
  const workspace: Settings = getPnpmWorkspaceSettings(rushConfiguration, subspace, env);
  let value: unknown;
  let npmrc: Settings = {};
  let globalSettings: Settings = {};
  if (npmrcText !== undefined && major >= 8 && (major < 12 || semver.gte(version, '12.22.0'))) {
    const settings: Settings = await readPnpmConfigFilesAsync({
      version,
      env,
      cwd: workingDirectory,
      workspaceFolder: workingDirectory,
      npmrcText,
      terminal,
      checkedSettings: `the "${settingName}" setting`
    });
    if (major < 11) {
      npmrc = settings;
      value = npmrc[npmrcName];
    } else {
      globalSettings = settings;
      value = getYamlSetting(globalSettings, version, env, settingName);
    }
  }

  const local: unknown = getYamlSetting(workspace, version, env, settingName, true, true);
  if (local !== undefined) {
    value = local;
  }
  const included: IIncludedSetting = await readIncludedSettingAsync(
    workspace,
    workingDirectory,
    version,
    env,
    settingName
  );
  if (included.value !== undefined) {
    value = included.value;
  }
  const override: boolean | undefined = getPnpmBooleanOverride(
    version,
    env.PNPM_CONFIG_EXCLUDE_LINKS_FROM_LOCKFILE
  );
  if (override !== undefined) {
    value = override;
  }
  if (value === undefined && npmrcText !== undefined) {
    value = false;
  }
  // Read everything first, so that invalid configuration is still reported.
  if (included.unknown && override === undefined) {
    return undefined;
  }
  if (!options.beforeHooks && semver.gte(version, '10.8.0')) {
    const { globalPnpmfileMayUpdateConfig } = options;
    // The prepared install has already ruled out included project hooks replacing Rush's shim.
    if (
      (globalPnpmfileMayUpdateConfig ?? included.hooks) ||
      hasConfigHooks(
        rushConfiguration,
        workspace,
        npmrc,
        globalSettings,
        workingDirectory,
        env,
        workingDirectory,
        globalPnpmfileMayUpdateConfig !== undefined,
        true
      )
    ) {
      return undefined;
    }
  }
  if (value == null || typeof value === 'boolean' || typeof value === 'string' || typeof value === 'number') {
    return value;
  }
  throw new Error(`Invalid PNPM "${settingName}" setting.`);
}

export interface IPnpmInstallSettings {
  /** Undefined if Rush cannot determine the setting. PNPM then verifies the recorded setting. */
  autoInstallPeers: boolean | undefined;
  /** The delegated .npmrc input, before workspace settings or updateConfig hooks can override it. */
  npmrcAutoInstallPeers?: unknown;
  ignorePnpmfile: boolean;
  /** The absolute path of the global pnpmfile, whose hooks PNPM runs before the project pnpmfile. */
  globalPnpmfile: string | undefined;
}

/** BaseInstallManager only omits "--config.auto-install-peers" when delegating to legacy PNPM settings. */
export function usesNpmrcAutoInstallPeers(rushConfiguration: RushConfiguration, subspace: Subspace): boolean {
  return (
    rushConfiguration.pnpmOptions.autoInstallPeers === undefined &&
    semver.major(rushConfiguration.packageManagerToolVersion) < 11 &&
    isVariableSetInNpmrcFile(subspace.getSubspaceConfigFolderPath(), 'auto-install-peers', true)
  );
}

/**
 * Resolves the settings that change which dependencies PNPM reads from a manifest. Before PNPM 11, a project
 * .npmrc can set them, and Rush lets PNPM read "auto-install-peers" from .npmrc when its subspace .npmrc sets it.
 * Without a prepared .npmrc, a setting that only .npmrc can provide is unknown, and hooks are applied.
 */
export async function getPnpmInstallSettingsAsync(
  rushConfiguration: RushConfiguration,
  subspace: Subspace,
  npmrcText?: string,
  terminal?: ITerminal
): Promise<IPnpmInstallSettings> {
  const version: string = rushConfiguration.packageManagerToolVersion;
  const legacyNpmrc: boolean = semver.major(version) < 11;
  const workingDirectory: string = subspace.getSubspaceTempFolderPath();
  const env: NodeJS.ProcessEnv = getPnpmEnvironment(rushConfiguration, workingDirectory, npmrcText);
  const workspace: Settings = getPnpmWorkspaceSettings(rushConfiguration, subspace, env);
  let npmrc: Settings = {};
  if (npmrcText !== undefined && legacyNpmrc) {
    npmrc = await readPnpmConfigFilesAsync({
      version,
      env,
      cwd: workingDirectory,
      workspaceFolder: workingDirectory,
      npmrcText,
      terminal,
      checkedSettings: 'the pnpmfile and "auto-install-peers" settings'
    });
  }

  const included: IIncludedSetting = await readIncludedSettingAsync(
    workspace,
    workingDirectory,
    version,
    env,
    'ignorePnpmfile'
  );
  const ignorePnpmfile: boolean = isPnpmfileIgnored(version, env, workspace, npmrc, included, true);

  if (!ignorePnpmfile && !legacyNpmrc) {
    // A custom project pnpmfile replaces the shim that Rush uses for dependency validation.
    const project: IIncludedSetting = await readIncludedSettingAsync(
      workspace,
      workingDirectory,
      version,
      env,
      'pnpmfile'
    );
    const fromEnvironment: string | undefined = semver.gte(version, '11.0.6')
      ? env.PNPM_CONFIG_PNPMFILE
      : undefined;
    const selection: unknown =
      fromEnvironment || project.value || getYamlSetting(workspace, version, env, 'pnpmfile', true, true);
    if (selection || project.unknown) {
      const file: unknown = Array.isArray(selection) && selection.length === 1 ? selection[0] : selection;
      const shim: string = path.join(getRealFolder(workingDirectory), RushConstants.pnpmfileV6Filename);
      if (typeof file !== 'string' || !Path.isEqual(resolvePnpmfilePath(file, workingDirectory, env), shim)) {
        const source: string = fromEnvironment
          ? 'the PNPM_CONFIG_PNPMFILE environment variable'
          : 'the "pnpmfile" setting in pnpm-workspace.yaml';
        throw new Error(
          `A custom pnpmfile from ${source} would replace Rush's generated shim. ` +
            `Remove it and use the "${RushConstants.pnpmfileV6Filename}" file in the Rush configuration folder instead.`
        );
      }
    }
  }

  let autoInstallPeers: boolean | undefined;
  let npmrcAutoInstallPeers: unknown;
  if (usesNpmrcAutoInstallPeers(rushConfiguration, subspace)) {
    npmrcAutoInstallPeers = npmrc['auto-install-peers'];
    // Rush reserves "autoInstallPeers", but PNPM 10.7 also expands variables in setting names.
    const workspaceValue: unknown = getYamlSetting(workspace, version, env, 'autoInstallPeers', true, true);
    const configured: unknown = workspaceValue !== undefined ? workspaceValue : npmrcAutoInstallPeers;
    if (
      (typeof configured === 'boolean' || typeof configured === 'string') &&
      !(
        semver.gte(version, '10.8.0') &&
        hasConfigHooks(
          rushConfiguration,
          workspace,
          npmrc,
          {},
          workingDirectory,
          env,
          workingDirectory,
          false,
          true
        )
      )
    ) {
      // npm-conf parses boolean literals before interpolation, so even an interpolated "false" is truthy.
      autoInstallPeers = !!configured;
    }
  } else {
    autoInstallPeers = rushConfiguration.pnpmOptions.autoInstallPeers ?? false;
  }
  return {
    autoInstallPeers,
    npmrcAutoInstallPeers,
    ignorePnpmfile,
    globalPnpmfile: await getGlobalPnpmfileAsync(
      rushConfiguration,
      workspace,
      npmrc,
      npmrcText !== undefined,
      env,
      workingDirectory
    )
  };
}

/**
 * Resolves the global pnpmfile without loading it. Rush sets its own only for subspaces: in the generated .npmrc
 * before the subspace's own lines, or from PNPM 11 in the generated pnpm-workspace.yaml.
 */
async function getGlobalPnpmfileAsync(
  rushConfiguration: RushConfiguration,
  workspace: Settings,
  npmrc: Settings,
  prepared: boolean,
  env: NodeJS.ProcessEnv,
  workingDirectory: string
): Promise<string | undefined> {
  // This is the expanded user configuration, before Rush adds its own subspace shim.
  if (Object.hasOwn(workspace, 'globalPnpmfile')) {
    throw new Error(
      'A key in "pnpmWorkspaceSettings" in pnpm-config.json expands to "globalPnpmfile", which Rush manages. ' +
        `Use the "${RushConstants.pnpmfileV6Filename}" file in the Rush configuration folder instead.`
    );
  }
  const version: string = rushConfiguration.packageManagerToolVersion;
  const rushPnpmfile: string | undefined = rushConfiguration.subspacesFeatureEnabled
    ? path.join(workingDirectory, RushConstants.pnpmfileGlobalFilename)
    : undefined;
  let value: unknown;
  if (semver.major(version) < 11) {
    // Without a prepared .npmrc, assume that only Rush sets the global pnpmfile.
    value = prepared ? npmrc['global-pnpmfile'] : rushPnpmfile;
  } else {
    const included: IIncludedSetting = await readIncludedSettingAsync(
      workspace,
      workingDirectory,
      version,
      env,
      'globalPnpmfile'
    );
    if (rushPnpmfile && included.value !== undefined) {
      // Rush writes its own globalPnpmfile to pnpm-workspace.yaml. PNPM reports ERR_PNPM_DUPLICATE_SETTING.
      throw new Error('Multiple sources own "globalPnpmfile" in pnpm-workspace.yaml.');
    }
    // The environment overrides pnpm-workspace.yaml, which overrides the global config.yaml.
    value =
      (semver.gte(version, '11.0.6') && env.PNPM_CONFIG_GLOBAL_PNPMFILE) || included.value || rushPnpmfile;
    if (!value && prepared && (semver.major(version) === 11 || semver.gte(version, '12.22.0'))) {
      const settings: Settings = await readPnpmConfigFilesAsync({
        version,
        env,
        cwd: workingDirectory,
        workspaceFolder: workingDirectory
      });
      value = getYamlSetting(settings, version, env, 'globalPnpmfile');
    }
  }
  if (value == null || value === '') {
    return undefined;
  }
  if (typeof value !== 'string') {
    throw new Error('Invalid PNPM "globalPnpmfile" setting.');
  }
  return resolvePnpmfilePath(value, workingDirectory, env);
}

/**
 * Resolves a pnpmfile path like PNPM: "~/" from the home folder, and a relative path from the canonical
 * workspace folder, even when Rush runs PNPM through a symlink or junction.
 */
export function resolvePnpmfilePath(value: string, workingDirectory: string, env: NodeJS.ProcessEnv): string {
  if (/^~[\\/]/.test(value)) {
    return path.resolve(
      env[process.platform === 'win32' ? 'USERPROFILE' : 'HOME'] || os.homedir(),
      value.slice(2)
    );
  }
  return path.isAbsolute(value) ? path.resolve(value) : path.resolve(getRealFolder(workingDirectory), value);
}

export function getPnpmEnvironment(
  rushConfiguration: RushConfiguration,
  workingDirectory: string,
  npmrcText: string | undefined
): NodeJS.ProcessEnv {
  const environment: NodeJS.ProcessEnv = InstallHelpers.getPackageManagerEnvironment(rushConfiguration, {
    suppressOutput: true,
    npmrcFolder: npmrcText === undefined ? undefined : workingDirectory
  });
  return getPnpmConfigEnvironment(
    environment,
    InstallHelpers.getPackageManagerExecutionOptions(rushConfiguration)
  );
}

/** Read the configured settings in the order in which Rush writes them to pnpm-workspace.yaml. */
export function getPnpmWorkspaceSettings(
  rushConfiguration: RushConfiguration,
  subspace: Subspace,
  env?: NodeJS.ProcessEnv
): Settings {
  const version: string = rushConfiguration.packageManagerToolVersion;
  if (semver.lt(version, '10.6.0')) {
    return {};
  }
  const { pnpmWorkspaceSettings = {} } = getEffectivePnpmOptions(subspace, rushConfiguration).pnpmOptions;
  const folder: string = subspace.getSubspaceTempFolderPath();
  const workspace: Settings = expandPnpmWorkspaceKeys(pnpmWorkspaceSettings, rushConfiguration, folder, {
    sortKeys: true,
    env
  });
  return resolveLocalPnpmConfig(workspace, version, folder);
}

function getConfigPaths(
  version: string,
  env: NodeJS.ProcessEnv,
  workingDirectory: string
): { cwd: string; home: string; configDir: string } {
  const home: string = env[process.platform === 'win32' ? 'USERPROFILE' : 'HOME'] || os.homedir();
  const cwd: string = getPnpmConfigCwd(workingDirectory);
  return { cwd, home, configDir: path.resolve(cwd, getConfigDir(version, env, home)) };
}

export interface IPnpmRegistryContext {
  rushConfiguration: RushConfiguration;
  subspace: Subspace;
  npmrcText?: string;
}

/** Resolve the configuration dependencies and their registries without installing any packages. */
export function resolveLocalPnpmConfig(workspace: Settings = {}, version: string, folder: string): Settings {
  if (!workspace.include) {
    return workspace;
  }
  const settings: Settings = { ...workspace };
  for (const { source, localYaml, all, names } of getIncludedSources(workspace, version)) {
    if (!localYaml) {
      continue;
    }
    const keys: string[] = ['configDependencies', 'registry', 'registries'].filter(
      (key) => all || names.includes(key)
    );
    if (keys.length > 0) {
      const file: string = path.resolve(getRealFolder(folder), source);
      const included: Settings = parseYamlSettings(FileSystem.readFile(file), file);
      for (const key of keys) {
        // An explicit list claims the whole setting, even if the file doesn't define it.
        if (!all || Object.hasOwn(included, key)) {
          if (Object.hasOwn(settings, key)) {
            throw new Error(`Multiple sources own "${key}" in pnpm-workspace.yaml.`);
          }
          settings[key] = included[key];
        }
      }
    }
  }
  return settings;
}

/** PNPM 11+ leaves a config dependency's canonical registry URL out of the lockfile. */
export function getPnpmRegistryTarballMatcher(
  version: string,
  context?: IPnpmRegistryContext
): (name: string, packageVersion: string, tarball: string) => boolean {
  const npmRegistry: string = 'https://registry.npmjs.org/';
  const routes: Map<string, string> = new Map([
    ['default', npmRegistry],
    ['@jsr', 'https://npm.jsr.io/']
  ]);
  const serverTypes: Map<string, string> = new Map([[npmRegistry, 'npm']]);
  const normalize = (url: string): string => {
    const registry: string = URL.canParse(url) ? new URL(url).href : url;
    return registry.endsWith('/') ? registry : `${registry}/`;
  };
  if (context) {
    const { rushConfiguration, subspace, npmrcText } = context;
    const folder: string = subspace.getSubspaceTempFolderPath();
    const env: NodeJS.ProcessEnv = getPnpmEnvironment(rushConfiguration, folder, npmrcText);
    const { cwd, configDir } = getConfigPaths(version, env, folder);
    const globalFile: string = path.join(configDir, 'config.yaml');
    const globalSettings: Settings = FileSystem.exists(globalFile)
      ? parseYamlSettings(FileSystem.readFile(globalFile), globalFile)
      : {};
    const workspace: Settings = getPnpmWorkspaceSettings(rushConfiguration, subspace, env);
    const userFile: string =
      env.PNPM_CONFIG_NPMRC_AUTH_FILE ||
      env.PNPM_CONFIG_USERCONFIG ||
      (typeof globalSettings.npmrcAuthFile === 'string' && globalSettings.npmrcAuthFile) ||
      (semver.gte(version, '11.0.9') && env.NPM_CONFIG_USERCONFIG) ||
      '~/.npmrc';
    const addNpmrc = (file: string, trusted: boolean, text?: string): void => {
      if (text === undefined && !FileSystem.exists(file)) {
        return;
      }
      for (const [key, value] of Object.entries(ini.parse(text ?? FileSystem.readFile(file)))) {
        if (typeof value === 'string' && (key === 'registry' || /^@[^:]+:registry$/.test(key))) {
          const scope: string = key === 'registry' ? 'default' : key.slice(0, -':registry'.length);
          routes.set(scope, trusted || semver.lt(version, '11.5.3') ? expandSetting(value, env) : value);
        }
      }
    };
    const userPath: string = resolvePnpmfilePath(userFile, cwd, env);
    const projectPath: string = path.join(cwd, '.npmrc');
    addNpmrc(userPath, true);
    addNpmrc(path.join(configDir, 'auth.ini'), true);
    addNpmrc(projectPath, Path.isEqual(userPath, projectPath), npmrcText);

    // A scope route wins over the default registry, including a default from the environment.
    for (const settings of semver.gte(version, '11.11.0') ? [globalSettings, workspace] : [workspace]) {
      if (!isMapping(settings.registries)) {
        continue;
      }
      for (const [key, value] of Object.entries(settings.registries)) {
        if (typeof value === 'string') {
          routes.set(key, value);
        } else if (isMapping(value) && semver.gte(version, '11.23.0')) {
          // URL-keyed declarations route the bare '@' scope to the default registry.
          if (Array.isArray(value.scopes)) {
            for (const scope of value.scopes) {
              if (typeof scope === 'string') {
                routes.set(scope === '@' ? 'default' : scope, key);
              }
            }
          }
          if (
            typeof value.serverType === 'string' &&
            semver.satisfies(version, '>=11.28.12 <12 || >=12.19.0')
          ) {
            serverTypes.set(normalize(key), value.serverType);
          }
        }
      }
    }
    const registry: unknown =
      env.PNPM_CONFIG_REGISTRY ||
      (semver.gte(version, '11.10.0') && (workspace.registry ?? globalSettings.registry));
    if (typeof registry === 'string') {
      routes.set('default', registry);
    }
  }

  const withoutProtocol = (url: string): string => url.replace(/^https?:\/\//i, '');
  return (name, packageVersion, tarball) => {
    const slash: number = name.indexOf('/');
    const scope: string = slash < 0 ? 'default' : name.slice(0, slash);
    const registry: string = normalize(routes.get(scope) ?? routes.get('default')!);
    const serverType: string | undefined = serverTypes.get(registry);
    const filename: string = serverType === 'artifactory' ? name : name.slice(slash + 1);
    const suffix: string =
      serverType === 'pnpr'
        ? `${name}@${packageVersion}`
        : `${name}/-/${filename}-${packageVersion.split('+', 1)[0]}.tgz`;
    const expected: string = withoutProtocol(registry + suffix);
    const actual: string = withoutProtocol(tarball);
    if (expected === actual) {
      return true;
    }
    // From 11.23 only npm-style registries treat an encoded scope separator as canonical.
    return (
      (serverType === 'npm' || semver.lt(version, '11.23.0')) &&
      expected === actual.replace(semver.lt(version, '11.9.0') ? /%2f/g : /%2f/gi, '/')
    );
  };
}

/** Global config.yaml can supply globalPnpmfile, but cannot disable a workspace's hooks. */
export function isPnpmfileIgnored(
  version: string,
  env: NodeJS.ProcessEnv,
  workspace: Settings,
  external: Settings,
  included?: IIncludedSetting,
  keysExpanded: boolean = false
): boolean {
  const local: unknown = getYamlSetting(workspace, version, env, 'ignorePnpmfile', true, keysExpanded);
  // InstallHelpers normalizes pnpm_config_* and npm_config_* to PNPM_CONFIG_* even on POSIX.
  const override: boolean | undefined = getPnpmBooleanOverride(version, env.PNPM_CONFIG_IGNORE_PNPMFILE);
  if (included?.unknown && override === undefined) {
    // Rush would check the dependencies with hooks that PNPM might ignore, or the reverse.
    throw new Error(
      'Rush cannot determine the "ignorePnpmfile" setting that a config dependency provides through ' +
        '"include". Remove it from the list of included settings and set it in "pnpmWorkspaceSettings" instead.'
    );
  }
  // JS PNPM tests truthiness (even an interpolated "false"); PNPM 12 parses YAML booleans.
  return !!(
    override ??
    included?.value ??
    // PNPM 10 merges even a falsy null over the .npmrc value.
    (local !== undefined ? local : semver.major(version) < 11 && external['ignore-pnpmfile'])
  );
}

const pnpmfileSettings: ReadonlySet<string> = new Set(['pnpmfile', 'globalpnpmfile']);
// @pnpm/npm-conf reads an empty value of a boolean setting as true.
const booleanNpmrcSettings: ReadonlySet<string> = new Set([
  npmrcName,
  'auto-install-peers',
  'ignore-pnpmfile',
  'ignore-scripts',
  'ignore-dep-scripts',
  'dangerously-allow-all-builds'
]);

export function getPnpmBooleanOverride(
  version: string,
  value: string | undefined,
  lowercaseValue?: string
): boolean | undefined {
  // Earlier PNPM 11 enumerates only the settings that Rush explicitly forwards in lowercase.
  if (semver.lt(version, '11.0.6')) value = semver.major(version) === 11 ? lowercaseValue : undefined;
  if (semver.major(version) >= 12) value = value?.trim();
  return value === 'true' ? true : value === 'false' ? false : undefined;
}

/**
 * Apply the same filtering as Utilities.executeCommandAsync. When Windows names differ only by case,
 * Node passes the first in sorted order to child processes. URL-scoped settings keep their spelling.
 */
export function getPnpmConfigEnvironment(
  environment: NodeJS.ProcessEnv,
  {
    keepEnvironment,
    preserveNpmUserConfig
  }: ReturnType<typeof InstallHelpers.getPackageManagerExecutionOptions>
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = keepEnvironment
    ? environment
    : Utilities.createEnvironmentForRushCommand({ initialEnvironment: environment, preserveNpmUserConfig });
  if (process.platform !== 'win32') {
    return env;
  }
  const normalized: NodeJS.ProcessEnv = {};
  for (const name of Object.keys(env).sort()) {
    const key: string =
      /^p?npm_config_\/\//i.test(name) || name === 'pnpm_config_ignore_scripts' ? name : name.toUpperCase();
    if (!Object.prototype.hasOwnProperty.call(normalized, key)) {
      normalized[key] = env[name];
    }
  }
  return normalized;
}

// PNPM resolves local includes from its canonical workspace folder, which may not exist yet. Like PNPM, keep
// the path if it can't be resolved for another reason, such as EPERM on some network shares.
export function getRealFolder(folder: string): string {
  try {
    return realpathSync.native(folder);
  } catch (error) {
    const parent: string = path.dirname(folder);
    if (!FileSystem.isNotExistError(error)) {
      return folder;
    }
    return parent === folder ? folder : path.join(getRealFolder(parent), path.basename(folder));
  }
}

export function isPnpmfileSetting(key: string): boolean {
  return pnpmfileSettings.has(key.replace(/[-_]/g, '').toLowerCase());
}

/** Only Rush's generated shims are known not to have an updateConfig hook (PNPM 10.8+). */
export function isUserPnpmfile(value: unknown, cwd: string, base: string = cwd): boolean {
  if (Array.isArray(value)) {
    return value.some((file) => isUserPnpmfile(file, cwd, base));
  }
  if (!value || typeof value !== 'string') {
    return !!value;
  }
  return !getPnpmfileShimName(value, cwd, base);
}

/** The project and global shims are both generated, but only the latter rewrites subspace dependencies. */
export function getPnpmfileShimName(filename: string, cwd: string, base: string = cwd): string | undefined {
  const file: string = path.resolve(base, filename);
  // Rush writes absolute shim paths, but PNPM resolves relative settings from the physical workspace.
  const findShim = (folder: string): string | undefined =>
    [RushConstants.pnpmfileV6Filename, RushConstants.pnpmfileGlobalFilename].find((name) =>
      Path.isEqual(file, path.join(folder, name))
    );
  return findShim(cwd) ?? findShim(getRealFolder(cwd));
}

export function isPnpmPlugin(name: string): boolean {
  return (
    name.startsWith('pnpm-plugin-') || name.startsWith('@pnpm/plugin-') || name.includes('/pnpm-plugin-')
  );
}

// Send manifests over IPC: hooks can write to stdout and stderr.
const EVALUATE_PNPMFILE: string = [
  'const [loader, file, version] = process.argv.slice(1);',
  "process.once('message', manifests => {",
  '  require(loader).evaluatePnpmfileAsync(file, version, manifests).then(',
  '    result => process.send(result, () => process.exit(0)),',
  '    error => process.send(error?.stack ?? String(error), () => process.exit(1))',
  '  );',
  '});'
].join(' ');

export interface IPnpmfileEvaluation {
  mayUpdateConfig: boolean;
  manifests: IPackageJson[];
}

/**
 * An earlier subspace's install can replace a shared pnpmfile or retarget its symlink. Use one fresh
 * Node module cache for all the projects in this preparation, including for ES modules.
 */
export function evaluateGlobalPnpmfileAsync(
  rushConfiguration: RushConfiguration,
  subspace: Subspace,
  filename: string
): Promise<IPnpmfileEvaluation> {
  const folder: string = subspace.getSubspaceTempFolderPath();
  return runPnpmfileAsync(
    filename,
    rushConfiguration.packageManagerToolVersion,
    folder,
    getPnpmEnvironment(rushConfiguration, folder, ''),
    subspace.getProjects().map((project) => project.packageJsonEditor.saveToObject())
  );
}

async function runPnpmfileAsync(
  filename: string,
  pnpmVersion: string,
  workingDirectory: string,
  environment: NodeJS.ProcessEnv,
  manifests?: IPackageJson[]
): Promise<IPnpmfileEvaluation> {
  // PNPM 10.13 made explicitly configured pnpmfiles mandatory. A missing import is still an error.
  if (!(await FileSystem.existsAsync(filename))) {
    return { mayUpdateConfig: semver.gte(pnpmVersion, '10.13.0'), manifests: manifests ?? [] };
  }
  const loader: string = `${rushLibFolderRootPath}/lib-commonjs/logic/pnpm/loadPnpmfileAsync.js`;
  const output: 'ignore' | 'inherit' = manifests ? 'inherit' : 'ignore';
  const child: ChildProcess = spawn(
    process.execPath,
    ['-e', EVALUATE_PNPMFILE, loader, filename, pnpmVersion],
    {
      cwd: workingDirectory,
      env: environment,
      stdio: ['ignore', output, output, 'ipc'],
      windowsHide: true
    }
  );
  let result: IPnpmfileEvaluation | string | undefined;
  child.once('message', (message: IPnpmfileEvaluation | string) => {
    result = message;
  });
  child.once('spawn', () => child.send(manifests ?? []));
  const { exitCode, signal } = await Executable.waitForExitAsync(child);
  if (
    exitCode === 0 &&
    result &&
    typeof result !== 'string' &&
    typeof result.mayUpdateConfig === 'boolean' &&
    Array.isArray(result.manifests) &&
    result.manifests.length === (manifests?.length ?? 0)
  ) {
    return result;
  }
  if (!manifests) {
    // A failed probe cannot rule out an updateConfig hook.
    return { mayUpdateConfig: true, manifests: [] };
  }
  const reason: string =
    typeof result === 'string' ? result : `No result (exit code: ${exitCode}, signal: ${signal}).`;
  throw new Error(`Error evaluating "${filename}": ${reason}`);
}

export async function mayDefineUpdateConfigHookAsync(
  filename: string,
  pnpmVersion: string,
  workingDirectory: string,
  environment: NodeJS.ProcessEnv
): Promise<boolean> {
  return (await runPnpmfileAsync(filename, pnpmVersion, workingDirectory, environment)).mayUpdateConfig;
}

/**
 * Since PNPM 10.8, updateConfig hooks can change any setting. Rush's generated pnpmfile shims
 * have no updateConfig hook, so only other pnpmfiles and config dependency plugins matter.
 */
export function hasConfigHooks(
  rushConfiguration: RushConfiguration,
  workspace: Settings,
  npmrc: Settings,
  globalSettings: Settings,
  cwd: string,
  env: NodeJS.ProcessEnv,
  commandCwd: string = cwd,
  globalInspected: boolean = false,
  keysExpanded: boolean = false
): boolean {
  const version: string = rushConfiguration.packageManagerToolVersion;
  // Rust PNPM resolves relative environment and global pnpmfile paths from the command directory.
  const externalBase: string = semver.major(version) >= 12 ? commandCwd : cwd;
  const isHook = (key: string): boolean =>
    isPnpmfileSetting(key) && !(globalInspected && /^global/i.test(key));
  const hasUserPnpmfile = (settings: Settings, base: string, expandKeys: boolean = false): boolean =>
    Object.keys(settings).some(
      (key) => isHook(expandKeys ? expandSetting(key, env) : key) && isUserPnpmfile(settings[key], cwd, base)
    );

  const configDependencies: unknown =
    semver.major(version) >= 12
      ? workspace.configDependencies
      : getYamlSetting(workspace, version, env, 'configDependencies', true, keysExpanded);
  return (
    // The legacy .npmrc view already includes the npm_config_* environment overrides.
    hasUserPnpmfile(npmrc, cwd) ||
    hasUserPnpmfile(globalSettings, externalBase) ||
    hasUserPnpmfile(workspace, cwd, !keysExpanded && semver.satisfies(version, '>=10.7.0 <12')) ||
    Object.keys(env).some(
      (name) =>
        /^p?npm_config_(?:global_)?pnpmfile$/i.test(name) &&
        !(globalInspected && /_global_/i.test(name)) &&
        isUserPnpmfile(env[name], cwd, externalBase)
    ) ||
    (semver.gte(version, '10.13.0') &&
      isMapping(configDependencies) &&
      Object.keys(configDependencies).some(isPnpmPlugin))
  );
}

function getConfigDir(version: string, env: NodeJS.ProcessEnv, home: string): string {
  // PNPM 11.28.1 and 12.8 expand nested Windows %NAME% references in directory variables.
  const expand: (name: string) => string =
    process.platform === 'win32' && semver.satisfies(version, '>=11.28.1 <12 || >=12.8.0')
      ? (name: string): string => expandWindowsDirectory(name, env)
      : (name: string): string => env[name] ?? '';
  if (env.PNPM_CONFIG_HOME && semver.gte(version, '12.23.0')) {
    return expand('PNPM_CONFIG_HOME');
  }
  if (env.XDG_CONFIG_HOME || (env.XDG_CONFIG_HOME === '' && semver.satisfies(version, '>=12 <12.24'))) {
    return path.join(expand('XDG_CONFIG_HOME'), 'pnpm');
  }
  if (process.platform === 'win32' && env.LOCALAPPDATA) {
    return path.join(expand('LOCALAPPDATA'), 'pnpm', 'config');
  }
  return path.join(home, process.platform === 'darwin' ? 'Library/Preferences' : '.config', 'pnpm');
}

interface IWindowsVariableReference {
  name: string;
  before: string;
  after: string;
}

function findWindowsVariable(value: string): IWindowsVariableReference | undefined {
  for (let start: number = value.indexOf('%'); start !== -1; start = value.indexOf('%', start + 1)) {
    const end: number = value.indexOf('%', start + 1);
    if (end === -1) {
      return undefined;
    }
    const name: string = value.slice(start + 1, end);
    if (/^[\w\-.() ]+$/.test(name) && !name.startsWith(' ') && !name.endsWith(' ')) {
      return { name, before: value.slice(0, start), after: value.slice(end + 1) };
    }
  }
  return undefined;
}

function expandWindowsDirectory(variableName: string, env: NodeJS.ProcessEnv): string {
  let current: string = env[variableName] ?? '';
  const seen: Set<string> = new Set();
  while (findWindowsVariable(current) && !seen.has(current) && seen.size < 32) {
    seen.add(current);
    const next: string | undefined = substituteWindowsVariables(current, env);
    if (next === undefined) {
      break;
    }
    current = next;
  }
  const remaining: IWindowsVariableReference | undefined = findWindowsVariable(current);
  if (remaining) {
    throw new Error(`${variableName} contains an unexpanded environment variable: %${remaining.name}%`);
  }
  return current;
}

function substituteWindowsVariables(value: string, env: NodeJS.ProcessEnv): string | undefined {
  const maxLength: number = 32767;
  let next: string = '';
  let rest: string = value;
  let changed: boolean = false;
  let reference: IWindowsVariableReference | undefined;
  while ((reference = findWindowsVariable(rest))) {
    next += reference.before;
    rest = reference.after;
    const upperName: string = reference.name.toUpperCase();
    const key: string | undefined = Object.prototype.hasOwnProperty.call(env, reference.name)
      ? reference.name
      : Object.keys(env).find((candidate) => candidate.toUpperCase() === upperName);
    const replacement: string | undefined = key === undefined ? undefined : env[key];
    if (replacement === undefined) {
      next += `%${reference.name}%`;
      continue;
    }
    if (next.length + replacement.length > maxLength) {
      return undefined;
    }
    next += replacement;
    changed = true;
  }
  next += rest;
  return changed && next.length <= maxLength ? next : undefined;
}

function isMapping(value: unknown): value is Settings {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

export async function readYamlAsync(filename: string): Promise<Settings> {
  const text: string = await FileSystem.readFileAsync(filename);
  recordPnpmConfigRead(filename, text);
  return parseYamlSettings(text, filename);
}

/** The text of each PNPM configuration file that a check read, or undefined if the file did not exist. */
export type PnpmConfigReads = Map<string, string | undefined>;
const pnpmConfigReads: AsyncLocalStorage<PnpmConfigReads> = new AsyncLocalStorage();

/** Runs a check and records what it read from the PNPM configuration files, so that it can be repeated. */
export async function recordPnpmConfigReadsAsync(checkAsync: () => Promise<void>): Promise<PnpmConfigReads> {
  const reads: PnpmConfigReads = new Map();
  await pnpmConfigReads.run(reads, checkAsync);
  return reads;
}

export function recordPnpmConfigRead(filename: string, text: string | undefined): void {
  const reads: PnpmConfigReads | undefined = pnpmConfigReads.getStore();
  if (reads && !reads.has(filename)) reads.set(filename, text);
}

/** Returns the first recorded file that no longer has the text that the check read. */
export function findChangedPnpmConfigFile(reads: PnpmConfigReads): string | undefined {
  for (const [filename, text] of reads) {
    let current: string | undefined;
    try {
      current = FileSystem.readFile(filename);
    } catch (error) {
      if (!FileSystem.isNotExistError(error as Error)) return filename;
    }
    if (current !== text) return filename;
  }
  return undefined;
}

function parseYamlSettings(text: string, filename: string): Settings {
  let settings: unknown;
  try {
    settings = yaml.load(text) ?? {};
  } catch (error) {
    if (!(error instanceof yaml.YAMLException)) {
      throw error;
    }
    // YAML diagnostics can contain lines from a user configuration file.
    throw new Error(`Unable to parse PNPM configuration in "${filename}".`);
  }
  if (!isMapping(settings)) {
    throw new Error(`Expected a mapping in "${filename}".`);
  }
  return settings;
}

export interface IPnpmConfigFileOptions {
  version: string;
  env: NodeJS.ProcessEnv;
  cwd: string;
  workspaceFolder: string;
  npmrcText?: string;
  terminal?: ITerminal;
  checkedSettings?: string;
}

// Windows keeps the junction path; POSIX getcwd() follows symlinks before resolving "..".
export function getPnpmConfigCwd(cwd: string): string {
  return process.platform === 'win32' ? cwd : getRealFolder(cwd);
}

/** Read the sources below pnpm-workspace.yaml without invoking PNPM or installing config dependencies. */
export async function readPnpmConfigFilesAsync(options: IPnpmConfigFileOptions): Promise<Settings> {
  const { version, env } = options;
  const { cwd, home, configDir } = getConfigPaths(version, env, options.cwd);
  if (semver.major(version) < 11) {
    const workspaceFolder: string = options.cwd === options.workspaceFolder ? cwd : options.workspaceFolder;
    return await readNpmrcAsync({ ...options, cwd, workspaceFolder }, home, configDir);
  }
  const globalFile: string = path.join(configDir, 'config.yaml');
  if (await FileSystem.existsAsync(globalFile)) return await readYamlAsync(globalFile);
  recordPnpmConfigRead(globalFile, undefined);
  return {};
}

interface ILocalPnpmInclude {
  workspaceFolder: string;
  filename: string;
  settings: Settings;
}

/** Includes from config dependencies are not available until PNPM installs them. */
export async function readLocalPnpmIncludeAsync(
  cwd: string,
  source: string
): Promise<ILocalPnpmInclude | undefined> {
  if (/^\.\.?\//.test(source) && /\.ya?ml$/.test(source)) {
    const workspaceFolder: string = getRealFolder(cwd);
    const filename: string = path.resolve(workspaceFolder, source);
    return { workspaceFolder, filename, settings: await readYamlAsync(filename) };
  }
  return undefined;
}

/** Sort configured keys like PnpmWorkspaceFile, but keep the actual order of an edited YAML file. */
export function expandPnpmWorkspaceKeys(
  settings: Settings,
  rushConfiguration: RushConfiguration,
  workingDirectory: string,
  options?: { sortKeys: boolean; env?: NodeJS.ProcessEnv }
): Settings {
  const version: string = rushConfiguration.packageManagerToolVersion;
  if (
    !Object.keys(settings).some((key) => key.includes('${')) ||
    !semver.satisfies(version, '>=10.7.0 <12')
  ) {
    return settings;
  }
  const env: NodeJS.ProcessEnv = options?.env ?? getPnpmEnvironment(rushConfiguration, workingDirectory, '');
  return expandYamlKeys(settings, version, env, !!options?.sortKeys);
}

/**
 * Expands the keys once, as PNPM 10.7 through 11 do. If two keys expand to the same name, the last one wins,
 * so pass sortKeys for settings that Rush has yet to write, and false for an existing file.
 */
export function expandYamlKeys(
  settings: Settings,
  version: string,
  env: NodeJS.ProcessEnv,
  sortKeys: boolean
): Settings {
  const keys: string[] = Object.keys(settings);
  if (!keys.some((key) => key.includes('${')) || !semver.satisfies(version, '>=10.7.0 <12')) {
    return settings;
  }
  if (sortKeys) {
    keys.sort();
  }
  return Object.fromEntries(keys.map((key) => [expandSetting(key, env), settings[key]]));
}

export function getYamlSetting(
  settings: Settings,
  version: string,
  env: NodeJS.ProcessEnv,
  name: PnpmYamlSettingName,
  sortKeys: boolean = false,
  // getPnpmWorkspaceSettings() already expanded the keys. Expanding "\${X}" again would read "${X}".
  keysExpanded: boolean = false
): unknown {
  const rust: boolean = semver.major(version) >= 12;
  let value: unknown = settings[name];
  if (!keysExpanded && !rust && semver.gte(version, '10.7.0')) {
    const keys: string[] = Object.keys(settings);
    for (const key of sortKeys ? keys.sort() : keys) {
      if (expandSetting(key, env) === name) {
        value = settings[key];
      }
    }
  }
  if (typeof value === 'string' && semver.satisfies(version, '>=10.7.0 <12 || >=12.7.0')) {
    value = expandSetting(value, env, rust);
  }
  if (
    !rust ||
    [
      'globalPnpmfile',
      'pnpmfile',
      'lockfileDir',
      'modulesDir',
      'allowBuilds',
      'permissions',
      'verifyDepsBeforeRun'
    ].includes(name)
  ) {
    return value;
  }
  if (value == null || typeof value === 'boolean') {
    return value ?? undefined;
  }
  if (value !== 'true' && value !== 'false') {
    throw new Error(`PNPM requires a boolean for "pnpmWorkspaceSettings.${name}".`);
  }
  return value === 'true';
}

function getIncludedSources(
  workspace: Settings,
  version: string
): { source: string; localYaml: boolean; all: boolean; names: unknown[] }[] {
  if (!workspace.include || semver.lt(version, '12.15.0')) {
    return [];
  }
  if (!isMapping(workspace.include)) {
    throw new Error('Expected a mapping for "include" in pnpm-workspace.yaml.');
  }
  return Object.entries(workspace.include).map(([source, keys]) => ({
    source,
    localYaml: /^\.\.?\//.test(source) && /\.ya?ml$/.test(source),
    all: keys === '*',
    names: Array.isArray(keys) ? keys : []
  }));
}

export async function readIncludedSettingAsync(
  workspace: Settings,
  cwd: string,
  version: string,
  env: NodeJS.ProcessEnv,
  name: IncludedSettingName
): Promise<IIncludedSetting> {
  const result: IIncludedSetting = { unknown: false, hooks: false };
  let claimed: boolean = false;
  const claim = (): void => {
    if (claimed || Object.hasOwn(workspace, name)) {
      throw new Error(`Multiple sources own "${name}" in pnpm-workspace.yaml.`);
    }
    claimed = true;
  };
  for (const { source, all, names } of getIncludedSources(workspace, version)) {
    checkIncludedSettings(source, names);
    const hook: unknown = names.find((key) => key === 'pnpmfile' || key === 'globalPnpmfile');
    if (hook && !/^\.\.?\//.test(source)) {
      // PNPM reports ERR_PNPM_INVALID_WORKSPACE_INCLUDE, since a config dependency can't select hooks.
      throw new Error(`"${hook}" cannot be delegated to the config dependency "${source}".`);
    }
    const owns: boolean = all || names.includes(name);
    // PNPM merges these maps before selecting either name from an included file.
    const pairedBuildSetting: boolean =
      (name === 'permissions' && names.includes('allowBuilds')) ||
      (name === 'allowBuilds' && names.includes('permissions'));
    const pnpmfiles: boolean =
      name === settingName && (all || names.some((key) => typeof key === 'string' && isPnpmfileSetting(key)));
    if (!owns && !pnpmfiles && !pairedBuildSetting) {
      continue;
    }
    const included: ILocalPnpmInclude | undefined = await readLocalPnpmIncludeAsync(cwd, source);
    if (included) {
      const { workspaceFolder, filename, settings } = included;
      if (all) {
        checkIncludedSettings(source, Object.keys(settings));
      }
      if (
        Object.keys(settings).some(
          (key) => isPnpmfileSetting(key) && (all || names.includes(key)) && settings[key] != null
        )
      ) {
        result.hooks = true;
      }
      if ((owns && !all) || ((all || pairedBuildSetting) && Object.hasOwn(settings, name))) {
        claim();
        const setting: unknown = settings[name];
        const value: unknown =
          name === 'pnpmfile' && Array.isArray(setting) && setting.length === 1 ? setting[0] : setting;
        if ((name === 'globalPnpmfile' || name === 'pnpmfile') && typeof value === 'string' && value) {
          // PNPM treats "$" and "~" literally here and doesn't rebase those paths from the included file.
          const base: string = /^([\\/~$]|[a-z]:)/i.test(value) ? workspaceFolder : path.dirname(filename);
          result.value = path.resolve(base, value);
        } else {
          result.value = getYamlSetting(settings, version, env, name);
        }
      }
    } else if (
      PackageName.isValidName(source) &&
      isMapping(workspace.configDependencies) &&
      Object.hasOwn(workspace.configDependencies, source)
    ) {
      if (all) {
        throw new Error(`The config dependency "${source}" must be delegated a list of settings, not "*".`);
      }
      // Never install config dependencies while validating. PNPM checks their settings itself.
      result.hooks ||= pnpmfiles;
      if (owns) {
        claim();
        result.unknown = true;
      }
    } else if (owns) {
      throw new Error(`Invalid PNPM configuration source for "${name}".`);
    }
  }
  return result;
}

/** Rush checks dependencies with its own catalogs and overrides, so no included file can provide them. */
function checkIncludedSettings(source: string, keys: unknown[]): void {
  for (const key of keys) {
    const alternative: string | undefined =
      typeof key === 'string' ? RUSH_PROVIDED_SETTINGS.get(key.split('.', 1)[0]) : undefined;
    if (alternative) {
      throw new Error(
        `The "${key}" setting cannot be included from "${source}" in pnpm-workspace.yaml, ` +
          `because Rush provides it to PNPM. Use "${alternative}" in pnpm-config.json instead.`
      );
    }
  }
}

// @pnpm/npm-conf decodes quoted JSON, then boolean literals, and then substitutes variables.
// An interpolated "false" is a string.
function parseNpmrcFields(fields: Settings, env: NodeJS.ProcessEnv): Settings {
  const parsed: Settings = Object.create(null);
  for (const [rawKey, rawValue] of Object.entries(fields)) {
    const key: string = expandSetting(rawKey, env);
    let value: unknown = rawValue;
    if (typeof rawValue === 'string') {
      let text: string = rawValue.trim();
      if (/^".*"$/.test(text)) {
        try {
          text = JSON.parse(text);
        } catch {
          // Do not expose the value, which might be a credential.
          throw new Error(`Unable to parse the PNPM "${key}" setting.`);
        }
      }
      if (text === 'true' || text === 'false' || text === 'null') {
        value = JSON.parse(text);
      } else if (text === 'undefined') {
        value = undefined;
      } else if (!text && booleanNpmrcSettings.has(key)) {
        value = true;
      } else {
        value = expandSetting(text, env);
      }
    }
    parsed[key] = value;
  }
  return parsed;
}

// @pnpm/npm-conf looks up a project independently of NPM_CONFIG_WORKSPACE_DIR.
function getNpmrcProjectFolder(cwd: string): string {
  let folder: string = cwd;
  while (path.basename(folder) === RushConstants.nodeModulesFolderName) {
    folder = path.dirname(folder);
  }
  if (folder !== cwd) return folder;
  const markers: string[] = [
    RushConstants.nodeModulesFolderName,
    'package.json',
    'package.json5',
    'package.yaml',
    RushConstants.pnpmWorkspaceFileName
  ];
  while (path.dirname(folder) !== folder) {
    if (markers.some((marker) => FileSystem.exists(path.join(folder, marker)))) return folder;
    folder = path.dirname(folder);
  }
  return cwd;
}

async function readNpmrcAsync(
  options: IPnpmConfigFileOptions,
  home: string,
  configDir: string
): Promise<Settings> {
  const { npmrcText: projectText, version, env, cwd, workspaceFolder, terminal, checkedSettings } = options;
  const overrides: Settings = Object.create(null);
  for (const [name, value] of Object.entries(env)) {
    if (value && /^npm_config_/i.test(name)) {
      const key: string = name.slice('npm_config_'.length).toLowerCase().replace(/_/g, '-');
      overrides[key] = key === 'hoist-pattern' || key === 'public-hoist-pattern' ? [value] : value;
    }
  }
  // Invalid environment overrides are fatal, but a bad file is skipped as a whole.
  const environment: Settings = parseNpmrcFields(overrides, env);
  const readAsync = async (filename: string, text?: string): Promise<Settings> => {
    try {
      let fileText: string | undefined = text;
      if (fileText === undefined) {
        fileText = await FileSystem.readFileAsync(filename);
        recordPnpmConfigRead(filename, fileText);
      }
      return parseNpmrcFields(ini.parse(fileText), env);
    } catch (error) {
      if (FileSystem.isNotExistError(error)) recordPnpmConfigRead(filename, undefined);
      if (error instanceof UnresolvedVariableError) {
        terminal?.writeWarningLine(`Ignoring "${filename}" because an environment variable is undefined.`);
      } else if (!FileSystem.isNotExistError(error) && error.code !== 'EISDIR') {
        terminal?.writeWarningLine(
          `Unable to read "${filename}" while checking ${checkedSettings ?? 'PNPM settings'}.`
        );
      }
      return {};
    }
  };
  const resolve = (value: unknown, fallback: string): string =>
    typeof value !== 'string' || !value
      ? fallback
      : /^~[\\/]/.test(value)
        ? path.resolve(home, value.slice(2))
        : path.resolve(cwd, value);

  const projectFolder: string = projectText === undefined ? getNpmrcProjectFolder(cwd) : cwd;
  const project: Settings = await readAsync(path.join(projectFolder, '.npmrc'), projectText);
  const prefix: string = resolve(
    environment['workspace-prefix'] ?? project['workspace-prefix'],
    workspaceFolder
  );
  const workspace: Settings = Path.isEqual(prefix, projectFolder)
    ? {}
    : await readAsync(path.join(prefix, '.npmrc'));
  const local: Settings = { ...workspace, ...project, ...environment };
  // npm-conf 3.0.3 snapshots trusted paths before loading the project and workspace.
  const trustedPaths: boolean = semver.gte(version, '10.34.3');
  const userPath: string = resolve(
    (trustedPaths ? environment : local).userconfig,
    path.join(home, '.npmrc')
  );
  const user: Settings = await readAsync(userPath);
  const paths: Settings = trustedPaths ? environment : { ...user, ...local };
  const nodeDir: string = path.dirname(process.execPath);
  const nodePrefix: string =
    process.platform === 'win32' ? nodeDir : path.join(env.DESTDIR || '', path.dirname(nodeDir));
  const globalPrefix: string = resolve(paths.prefix, env.PREFIX || nodePrefix);
  const globalPath: string = resolve(paths.globalconfig, path.resolve(cwd, globalPrefix, 'etc/npmrc'));
  return {
    ...(await readAsync(path.join(configDir, 'rc'))),
    ...(await readAsync(globalPath)),
    ...user,
    ...local
  };
}

export function expandSetting(value: string, env: NodeJS.ProcessEnv, rust: boolean = false): string {
  return value.replace(/(\\*)\$\{([^${}]+)\}/g, (token: string, escapes: string, expression: string) => {
    const prefix: string = escapes.slice(0, Math.floor(escapes.length / 2));
    if (escapes.length % 2) {
      return prefix + token.slice(escapes.length);
    }
    const optional: boolean = rust && /^[^?-]+\?$/.test(expression);
    const match: RegExpMatchArray | null = expression.match(
      rust ? /^(?<name>[^:-]+)(?::?-(?<fallback>.*))?$/ : /^(?<name>[^:-]+)(?::?-(?<fallback>.+))?$/
    );
    const name: string = optional ? expression.slice(0, -1) : (match?.groups?.name ?? expression);
    const fallback: string | undefined = optional ? '' : match?.groups?.fallback;
    // A copied environment loses the case-insensitive lookup of Windows process.env.
    let replacement: string | undefined = Object.prototype.hasOwnProperty.call(env, name)
      ? env[name]
      : undefined;
    if (replacement === undefined && process.platform === 'win32') {
      const upperName: string = name.toUpperCase();
      const key: string | undefined = Object.keys(env).find(
        (candidate) => candidate.toUpperCase() === upperName
      );
      replacement = key === undefined ? undefined : env[key];
    }
    if (replacement === undefined || (replacement === '' && expression.startsWith(`${name}:-`))) {
      replacement = fallback;
    }
    if (replacement === undefined) {
      throw new UnresolvedVariableError('Unable to resolve an environment variable in PNPM configuration.');
    }
    return prefix + replacement;
  });
}
