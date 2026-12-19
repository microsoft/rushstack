// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import { fork, type ChildProcess } from 'node:child_process';
import * as os from 'node:os';
import * as path from 'node:path';

import * as semver from 'semver';

import { Executable, FileSystem, Import, JsonFile, PackageName, Path } from '@rushstack/node-core-library';
import type { ITerminal } from '@rushstack/terminal';

import type { RushConfiguration } from '../../api/RushConfiguration';
import type { Subspace } from '../../api/Subspace';
import { assetsFolderPath } from '../../utilities/PathConstants';
import { Utilities } from '../../utilities/Utilities';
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
class UnresolvedVariableError extends Error {}

/**
 * Resolve the install setting once per workspace. Even `pnpm config list` can install config
 * dependencies and Node, and PNPM 10 reports rawConfig rather than the option used for installs.
 * Standalone importer checks have no prepared .npmrc and can fall back to the recorded setting.
 */
export async function getPnpmLinkExclusionAsync(
  rushConfiguration: RushConfiguration,
  subspace: Subspace,
  npmrcText?: string,
  terminal?: ITerminal
): Promise<PnpmLinkExclusion | undefined> {
  const version: string = rushConfiguration.packageManagerToolVersion;
  const major: number = semver.major(version);
  const workingDirectory: string = subspace.getSubspaceTempFolderPath();
  const environment: NodeJS.ProcessEnv = InstallHelpers.getPackageManagerEnvironment(rushConfiguration, {
    suppressOutput: true,
    npmrcFolder: npmrcText === undefined ? undefined : workingDirectory
  });
  const executionOptions: ReturnType<typeof InstallHelpers.getPackageManagerExecutionOptions> =
    InstallHelpers.getPackageManagerExecutionOptions(rushConfiguration);
  const env: NodeJS.ProcessEnv = executionOptions.keepEnvironment
    ? environment
    : Utilities.createEnvironmentForRushCommand({
        initialEnvironment: environment,
        preserveNpmUserConfig: executionOptions.preserveNpmUserConfig
      });

  const workspace: Settings = semver.gte(version, '10.6.0')
    ? (getEffectivePnpmOptions(subspace, rushConfiguration).pnpmOptions.pnpmWorkspaceSettings ?? {})
    : {};
  const home: string = env[process.platform === 'win32' ? 'USERPROFILE' : 'HOME'] || os.homedir();
  const configDir: string = path.resolve(workingDirectory, getConfigDir(version, env, home));
  let value: unknown;
  let npmrc: Settings = {};
  if (npmrcText !== undefined && major >= 8) {
    if (major < 11) {
      npmrc = await readNpmrcAsync(npmrcText, env, version, workingDirectory, home, configDir, terminal);
      value = npmrc[npmrcName];
    } else if (major === 11 || semver.gte(version, '12.22.0')) {
      const globalFile: string = path.join(configDir, 'config.yaml');
      if (await FileSystem.existsAsync(globalFile)) {
        value = getYamlSetting(await readYamlAsync(globalFile), version, env);
      }
    }
  }

  // Rush sorts top-level workspace keys before PNPM expands them. The last spelling wins.
  const local: unknown = getYamlSetting(workspace, version, env, true);
  if (local !== undefined) {
    value = local;
  }
  if (workspace.include && semver.gte(version, '12.15.0')) {
    const included: unknown = await readIncludedSettingAsync(workspace, workingDirectory, version, env);
    if (included !== undefined) {
      value = included;
    }
  }
  // Rush normalizes both prefixes to uppercase. Earlier PNPM 11 enumerates only lowercase keys.
  if (semver.gte(version, '11.0.6')) {
    const override: string | undefined = env.PNPM_CONFIG_EXCLUDE_LINKS_FROM_LOCKFILE;
    if (override === 'true' || override === 'false') {
      value = override === 'true';
    }
  }
  if (value === undefined && npmrcText !== undefined) {
    value = false;
  }
  if (npmrcText !== undefined && major === 10 && semver.gte(version, '10.8.0')) {
    value = await applyConfigHooksAsync(workspace, npmrc, value, workingDirectory, version, env);
  }
  if (value == null || typeof value === 'boolean' || typeof value === 'string' || typeof value === 'number') {
    return value;
  }
  throw new Error(`Invalid PNPM "${settingName}" setting.`);
}

function getConfigDir(version: string, env: NodeJS.ProcessEnv, home: string): string {
  if (env.PNPM_CONFIG_HOME && semver.gte(version, '12.23.0')) {
    return env.PNPM_CONFIG_HOME;
  }
  const expand = (dir: string): string =>
    process.platform === 'win32' && semver.major(version) === 11
      ? dir.replace(/%([^%]+)%/g, (match, key: string) => env[key.toUpperCase()] ?? match)
      : dir;
  if (env.XDG_CONFIG_HOME || (env.XDG_CONFIG_HOME === '' && semver.satisfies(version, '>=12 <12.24'))) {
    return path.join(expand(env.XDG_CONFIG_HOME), 'pnpm');
  }
  if (process.platform === 'win32' && env.LOCALAPPDATA) {
    return path.join(expand(env.LOCALAPPDATA), 'pnpm', 'config');
  }
  return path.join(home, process.platform === 'darwin' ? 'Library/Preferences' : '.config', 'pnpm');
}

function isMapping(value: unknown): value is Settings {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

async function readYamlAsync(filename: string): Promise<Settings> {
  const text: string = await FileSystem.readFileAsync(filename);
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

function getYamlSetting(
  settings: Settings,
  version: string,
  env: NodeJS.ProcessEnv,
  sortKeys: boolean = false
): unknown {
  const rust: boolean = semver.major(version) >= 12;
  let value: unknown = settings[settingName];
  if (!rust && semver.gte(version, '10.7.0')) {
    const keys: string[] = Object.keys(settings);
    for (const key of sortKeys ? keys.sort() : keys) {
      if (expandSetting(key, env) === settingName) {
        value = settings[key];
      }
    }
  }
  if (typeof value === 'string' && semver.satisfies(version, '>=10.7.0 <12 || >=12.7.0')) {
    value = expandSetting(value, env, rust);
  }
  if (!rust) {
    return value;
  }
  if (value == null || typeof value === 'boolean') {
    return value ?? undefined;
  }
  if (value !== 'true' && value !== 'false') {
    throw new Error(`PNPM requires a boolean for "pnpmWorkspaceSettings.${settingName}".`);
  }
  return value === 'true';
}

async function readIncludedSettingAsync(
  workspace: Settings,
  cwd: string,
  version: string,
  env: NodeJS.ProcessEnv
): Promise<unknown> {
  if (!isMapping(workspace.include)) {
    throw new Error('Expected a mapping for "include" in pnpm-workspace.yaml.');
  }
  let value: unknown;
  let claimed: boolean = false;
  for (const [source, keys] of Object.entries(workspace.include)) {
    if (keys !== '*' && !(Array.isArray(keys) && keys.includes(settingName))) {
      continue;
    }
    let filename: string;
    if (/^\.\.?\//.test(source) && /\.ya?ml$/.test(source)) {
      filename = path.resolve(cwd, source);
    } else if (
      PackageName.isValidName(source) &&
      isMapping(workspace.configDependencies) &&
      Object.hasOwn(workspace.configDependencies, source)
    ) {
      const folder: string = path.join(cwd, 'node_modules/.pnpm-config', source);
      const manifest: { pnpm?: { config?: string } } = await JsonFile.loadAsync(
        path.join(folder, 'package.json')
      );
      const config: string | undefined = manifest.pnpm?.config;
      if (!config || !Path.isUnder(path.resolve(folder, config), folder) || !/\.ya?ml$/.test(config)) {
        throw new Error(`Invalid pnpm.config for "${source}".`);
      }
      filename = path.resolve(folder, config);
    } else {
      throw new Error(`Invalid PNPM configuration source for "${settingName}".`);
    }
    const settings: Settings = await readYamlAsync(filename);
    if (keys === '*' && !Object.hasOwn(settings, settingName)) {
      continue;
    }
    if (claimed || Object.hasOwn(workspace, settingName)) {
      throw new Error(`Multiple sources own "${settingName}" in pnpm-workspace.yaml.`);
    }
    claimed = true;
    value = getYamlSetting(settings, version, env);
  }
  return value;
}

// @pnpm/npm-conf parses boolean literals before substitution. An interpolated "false" is a string.
function parseNpmrcFields(fields: Settings, env: NodeJS.ProcessEnv): Settings {
  const parsed: Settings = Object.create(null);
  for (const [rawKey, rawValue] of Object.entries(fields)) {
    const key: string = expandSetting(rawKey, env);
    let value: unknown = rawValue;
    if (typeof rawValue === 'string') {
      const text: string = rawValue.trim();
      if (text === 'true' || text === 'false' || text === 'null') {
        value = JSON.parse(text);
      } else if (text === 'undefined') {
        value = undefined;
      } else if (!text && (key === npmrcName || key === 'ignore-pnpmfile')) {
        value = true;
      } else {
        value = expandSetting(text, env);
      }
    }
    parsed[key] = value;
  }
  return parsed;
}

async function readNpmrcAsync(
  projectText: string,
  env: NodeJS.ProcessEnv,
  version: string,
  cwd: string,
  home: string,
  configDir: string,
  terminal: ITerminal | undefined
): Promise<Settings> {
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
      return parseNpmrcFields(ini.parse(text ?? (await FileSystem.readFileAsync(filename))), env);
    } catch (error) {
      if (error instanceof UnresolvedVariableError) {
        terminal?.writeWarningLine(`Ignoring "${filename}" because an environment variable is undefined.`);
      } else if (!FileSystem.isNotExistError(error) && error.code !== 'EISDIR') {
        terminal?.writeWarningLine(`Unable to read "${filename}" while checking "${settingName}".`);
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

  const project: Settings = await readAsync(path.join(cwd, '.npmrc'), projectText);
  const prefix: string = resolve(environment['workspace-prefix'] ?? project['workspace-prefix'], cwd);
  const workspace: Settings = Path.isEqual(prefix, cwd) ? {} : await readAsync(path.join(prefix, '.npmrc'));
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

/** PNPM 10 runs updateConfig after merging the workspace settings, without updating rawConfig. */
async function applyConfigHooksAsync(
  workspace: Settings,
  npmrc: Settings,
  value: unknown,
  cwd: string,
  version: string,
  env: NodeJS.ProcessEnv
): Promise<unknown> {
  if (workspace.ignorePnpmfile ?? npmrc['ignore-pnpmfile']) {
    return value;
  }
  const files: Set<string> = new Set();
  if (typeof npmrc['global-pnpmfile'] === 'string') {
    const file: string = path.resolve(cwd, npmrc['global-pnpmfile']);
    // Rush's generated subspace shim has no updateConfig hook.
    if (!Path.isEqual(file, path.join(cwd, RushConstants.pnpmfileGlobalFilename))) {
      files.add(file);
    }
  }
  const { configDependencies } = workspace;
  if (isMapping(configDependencies) && semver.gte(version, '10.13.0')) {
    for (const name of Object.keys(configDependencies).sort()) {
      if (
        !PackageName.isValidName(name) ||
        !(
          name.startsWith('pnpm-plugin-') ||
          name.startsWith('@pnpm/plugin-') ||
          (semver.gte(version, '10.15.0') && name.includes('/pnpm-plugin-'))
        )
      ) {
        continue;
      }
      // Only use an already installed, matching plugin. Never reconcile node_modules during a check.
      const folder: string = path.join(cwd, 'node_modules/.pnpm-config', name);
      const manifestPath: string = path.join(folder, 'package.json');
      const spec: unknown = configDependencies[name];
      if (typeof spec === 'string' && (await FileSystem.existsAsync(manifestPath))) {
        const manifest: { name: string; version: string } = await JsonFile.loadAsync(manifestPath);
        if (manifest.name === name && spec.startsWith(`${manifest.version}+`)) {
          files.add(path.join(folder, 'pnpmfile.cjs'));
        }
      }
    }
  }
  if (typeof npmrc.pnpmfile === 'string') {
    files.add(path.resolve(cwd, npmrc.pnpmfile));
  }
  if (!files.size) {
    return value;
  }
  // Use the install cwd and environment without changing Rush's process or logging hook output.
  const child: ChildProcess = fork(path.join(assetsFolderPath, 'pnpm-update-config.cjs'), [], {
    cwd,
    env,
    execArgv: [],
    stdio: 'ignore'
  });
  let result: unknown;
  child.once('message', (message: unknown) => {
    result = message;
  });
  child.send({
    files: [...files],
    config: { ...workspace, dir: cwd, workspaceDir: cwd, excludeLinksFromLockfile: value }
  });
  const { exitCode } = await Executable.waitForExitAsync(child);
  if (exitCode !== 0 || !isMapping(result)) {
    throw new Error(`Unable to check "${settingName}" using the PNPM updateConfig hook.`);
  }
  return result[settingName] === undefined ? false : result[settingName];
}

function expandSetting(value: string, env: NodeJS.ProcessEnv, supportOptional: boolean = false): string {
  return value.replace(/(\\*)\$\{([^${}]+)\}/g, (token: string, escapes: string, expression: string) => {
    const prefix: string = escapes.slice(0, Math.floor(escapes.length / 2));
    if (escapes.length % 2) {
      return prefix + token.slice(escapes.length);
    }
    const optional: boolean = supportOptional && /^[^?-]+\?$/.test(expression);
    const match: RegExpMatchArray | null = expression.match(/^(?<name>[^:-]+)(?::?-(?<fallback>.+))?$/);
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
