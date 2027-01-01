// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

import * as semver from 'semver';

import {
  FileConstants,
  FileSystem,
  type IPackageJson,
  JsonFile,
  Objects,
  Path
} from '@rushstack/node-core-library';
import { ConsoleTerminalProvider } from '@rushstack/terminal';

import type { ILastInstallFlagJson } from '../../api/LastInstallFlag';
import type { RushConfiguration } from '../../api/RushConfiguration';
import type { Subspace } from '../../api/Subspace';
import { Utilities } from '../../utilities/Utilities';
import { RushConstants } from '../RushConstants';
import type { IInstallManagerOptions } from '../base/BaseInstallManagerTypes';
import { getPnpmWorkspaceInstallEnvironmentAsync } from '../pnpm/PnpmBuildPolicy';
import { PnpmfileConfiguration } from '../pnpm/PnpmfileConfiguration';
import {
  getPnpmConfigEnvironment,
  getRealFolder,
  type IPnpmRegistryContext,
  isPnpmfileSetting,
  isPnpmPlugin,
  isUserPnpmfile,
  readIncludedSettingAsync,
  resolvePnpmfilePath
} from '../pnpm/PnpmLinkExclusion';
import { PnpmLockfileEditor, type IPnpmYamlCodec } from '../pnpm/PnpmLockfileEditor';
import type { PnpmShrinkwrapFile } from '../pnpm/PnpmShrinkwrapFile';
import { InstallHelpers, type IPnpmLockfileSettingSources } from './InstallHelpers';

export type ConfigDependencyState = 'current' | 'missing' | 'outdated';

/** Identify only patches that PNPM installs itself, including through an alias of the workspace, by provider. */
export function getConfigDependencyPatches(
  folder: string,
  dependencies: Record<string, unknown> | undefined,
  patches: Record<string, string> | undefined
): Map<string, string> {
  const files: Map<string, string> = new Map();
  if (dependencies && patches) {
    const packages: [string, string][] = Object.entries(dependencies).map(([name, specifier]) => {
      const pin: unknown = Objects.isRecord(specifier) ? specifier.integrity : specifier;
      const version: string = typeof pin === 'string' ? `@${pin.split('+')[0]}` : '';
      return [getRealFolder(path.join(folder, 'node_modules', '.pnpm-config', name)), name + version];
    });
    for (const file of Object.values(patches)) {
      const absolute: string = path.resolve(folder, file);
      const real: string = getRealFolder(absolute);
      const provider: [string, string] | undefined = packages.find(([dependency]) =>
        Path.isUnder(real, dependency)
      );
      if (provider) {
        files.set(absolute, provider[1]);
      }
    }
  }
  return files;
}

export function isMissingConfigImport(
  error: unknown,
  subspace: Subspace,
  configDependencies: Record<string, unknown>
): boolean {
  if (!Objects.isRecord(error) || typeof error.message !== 'string') {
    return false;
  }
  let importer: unknown;
  let request: string | undefined;
  if (error.code === 'MODULE_NOT_FOUND') {
    importer = Array.isArray(error.requireStack) && error.requireStack[0];
    request = /^Cannot find module '(.+)'/.exec(error.message)?.[1];
  } else if (error.code === 'ERR_MODULE_NOT_FOUND') {
    // An ES module reports the resolved path (or a bare package name) and its importer only in the message.
    const match: RegExpExecArray | null =
      /^Cannot find (?:module|package) '(.+)' imported from ([^\r\n]+)/.exec(error.message);
    request = match?.[1];
    importer = match?.[2]?.startsWith('file:') ? fileURLToPath(match[2]) : match?.[2];
  }
  if (typeof importer !== 'string' || !request) {
    return false;
  }
  // Compare real paths, since either path can use a symlink or (on Windows) a short folder name.
  const folder: string = path.join(
    getRealFolder(subspace.getSubspaceTempFolderPath()),
    'node_modules',
    '.pnpm-config'
  );
  const importerFolder: string = getRealFolder(path.dirname(importer));
  const realImporter: string = path.join(importerFolder, path.basename(importer));
  const requestedPath: string | undefined =
    path.isAbsolute(request) || request.startsWith('.')
      ? getRealFolder(path.resolve(importerFolder, request))
      : undefined;
  for (const name of Object.keys(configDependencies)) {
    const dependency: string = path.join(folder, name);
    // PNPM 12 links each configuration dependency to its global virtual store.
    const roots: string[] = [dependency, getRealFolder(dependency)];
    if (roots.some((root) => Path.isUnder(realImporter, root))) {
      // The hook file can survive a partial install even when its manifest and helpers are missing.
      let manifest: IPackageJson;
      try {
        manifest = JsonFile.load(path.join(dependency, FileConstants.PackageJson));
      } catch (manifestError) {
        // Only a missing manifest warrants a retry. Otherwise report the original hook import error.
        return FileSystem.isNotExistError(manifestError);
      }
      // A broken relative import inside an installed package is a hook error, not a bootstrap request.
      // A partial restore can omit a bundled dependency or an optional child but keep the manifest.
      if (
        !requestedPath &&
        Object.keys({ ...manifest.dependencies, ...manifest.optionalDependencies }).some(
          (child) => request === child || request.startsWith(`${child}/`)
        )
      ) {
        return true;
      }
    } else if (requestedPath && roots.some((root) => Path.isUnderOrEqual(requestedPath, root))) {
      return true;
    }
  }
  return false;
}

/** Returns the installation folder of the configuration dependency containing the given path. */
export function getConfigDependencyFolder(
  subspace: Subspace,
  configDependencies: Record<string, unknown>,
  target: string
): string | undefined {
  const tempFolder: string = subspace.getSubspaceTempFolderPath();
  const getFolder = (root: string, name: string): string =>
    path.join(root, RushConstants.nodeModulesFolderName, '.pnpm-config', name);
  const realTempFolder: string = getRealFolder(tempFolder);
  const resolvedTarget: string = path.resolve(target);
  const realTarget: string = getRealFolder(resolvedTarget);
  // PNPM 12 links each configuration dependency to its global virtual store.
  for (const name of Object.keys(configDependencies)) {
    const folder: string = getFolder(tempFolder, name);
    if (
      Path.isUnder(resolvedTarget, folder) ||
      Path.isUnder(realTarget, getFolder(realTempFolder, name)) ||
      Path.isUnder(realTarget, getRealFolder(folder))
    ) {
      return folder;
    }
  }
  return undefined;
}

export async function readWorkspaceSettingsAsync(
  workspaceFilename: string
): Promise<Record<string, unknown>> {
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

/**
 * Verifies that PNPM will write the shared workspace lockfile, using the environment that the
 * installation will use. The effective configuration is not printed, since it can contain credentials.
 */
async function checkPnpmLockfileSettingsAsync(
  rushConfiguration: RushConfiguration,
  workingDirectory: string,
  environment: NodeJS.ProcessEnv,
  workspaceSettings: Record<string, unknown>,
  checkGlobalPnpmfileAsync: ((filename: string) => Promise<string | undefined>) | undefined
): Promise<void> {
  const pnpmVersion: string = rushConfiguration.packageManagerToolVersion;
  const pnpmMajor: number = semver.major(pnpmVersion);
  if (
    pnpmMajor === 10 &&
    semver.gte(pnpmVersion, '10.8.0') &&
    (await InstallHelpers.hasPackageJsonConfigDependenciesAsync(
      `${workingDirectory}/${FileConstants.PackageJson}`
    ))
  ) {
    throw new Error(
      `PNPM ${pnpmVersion} installs the "configDependencies" in the "pnpm" field of package.json when Rush ` +
        `reads its .npmrc settings. Specify them in "pnpmWorkspaceSettings" instead of ` +
        `"unsupportedPackageJsonSettings" in pnpm-config.json.`
    );
  }

  const getPnpmConfigAsync = async (extraArgs: string[]): Promise<Record<string, unknown>> => {
    const args: string[] = ['config', 'list', '--json', ...extraArgs];
    const command: string = `pnpm ${args.join(' ')}`;
    const { stdout, exitCode } = await Utilities.executeCommandAndCaptureOutputAsync({
      command: rushConfiguration.packageManagerToolFilename,
      args,
      workingDirectory,
      environment,
      ...InstallHelpers.getPackageManagerExecutionOptions(rushConfiguration),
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
  };

  // PNPM 9 to 11 load the pnpmfiles even for "pnpm config list", and PNPM 10 and 11 run their "updateConfig"
  // hooks before Rush can reject them. The ignore-pnpmfile setting prevents that but still reports the
  // pnpmfile settings. These versions reject the --ignore-pnpmfile option for this command.
  // PNPM 10 and 11 also install the config dependencies from pnpm-workspace.yaml. Clearing them doesn't
  // change the other reported settings.
  const configArgs: string[] = [
    '--config.ignore-pnpmfile=true',
    ...(pnpmMajor === 10 || pnpmMajor === 11 ? ['--config.config-dependencies='] : [])
  ];
  const settings: Record<string, unknown> = await getPnpmConfigAsync(configArgs);
  let sources: IPnpmLockfileSettingSources | undefined;
  if (pnpmMajor <= 10) {
    // PNPM 9 and 10 read some lockfile settings only from .npmrc files and environment variables, and
    // others only from pnpm-workspace.yaml. Read both, since a beforeInstall hook can edit either source.
    sources = {
      npmrcSettings: await getPnpmConfigAsync(['--ignore-workspace', ...configArgs]),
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
    environment,
    checkGlobalPnpmfileAsync
  );
  if (hookSources.length > 0) {
    throw new Error(
      `Rush cannot verify that PNPM ${pnpmVersion} will update the shared lockfile, because "updateConfig" ` +
        `hooks from ${hookSources.join(', ')} can change the lockfile settings after this check. ` +
        `Remove them before running "rush update".`
    );
  }
}

/**
 * Since PNPM 10.8, "updateConfig" hooks can change any setting after "pnpm config list" reports it.
 * Rush's generated pnpmfiles don't have this hook, so only other pnpmfiles and config dependency plugins matter.
 * PNPM loads a global pnpmfile that it doesn't ignore before the update anyway, so Rush loads it to allow
 * one without "updateConfig".
 * @param environment - The environment of the PNPM child process, which resolves a "~/" global pnpmfile path
 * @param checkGlobalPnpmfileAsync - Describes why a global pnpmfile may change the settings, or returns undefined
 * if it does not. If omitted, any global pnpmfile other than Rush's own is reported.
 */
export async function getUpdateConfigHookSourcesAsync(
  pnpmVersion: string,
  settings: Record<string, unknown>,
  workspaceSettings: Record<string, unknown>,
  workingDirectory: string,
  environment: NodeJS.ProcessEnv,
  checkGlobalPnpmfileAsync: ((filename: string) => Promise<string | undefined>) | undefined
): Promise<string[]> {
  if (semver.lt(pnpmVersion, '10.8.0')) {
    return [];
  }
  const sources: string[] = [];
  for (const [key, value] of Object.entries(settings)) {
    if (!isPnpmfileSetting(key) || !isUserPnpmfile(value, workingDirectory)) {
      continue;
    }
    const name: string = key.replace(/[-_]/g, '').toLowerCase();
    if (name === 'globalpnpmfile' && checkGlobalPnpmfileAsync && typeof value === 'string') {
      const filename: string = resolvePnpmfilePath(value, workingDirectory, environment);
      // PNPM 10.13 made explicitly configured pnpmfiles mandatory. A missing import is still an error.
      if (semver.lt(pnpmVersion, '10.13.0') && !(await FileSystem.existsAsync(filename))) {
        continue;
      }
      const reason: string | undefined = await checkGlobalPnpmfileAsync(filename);
      if (reason) {
        sources.push(`the "${key}" setting (${reason})`);
      }
    } else {
      sources.push(`the "${key}" setting`);
    }
  }
  // PNPM 10.13 added config dependency plugins. PNPM 12.15 also loads them from local includes.
  const { value: included } = await readIncludedSettingAsync(
    workspaceSettings,
    workingDirectory,
    pnpmVersion,
    environment,
    'configDependencies'
  );
  const configDependencies: unknown = included ?? workspaceSettings.configDependencies;
  if (semver.gte(pnpmVersion, '10.13.0') && configDependencies && typeof configDependencies === 'object') {
    for (const name of Object.keys(configDependencies)) {
      if (isPnpmPlugin(name)) {
        sources.push(`the "${name}" config dependency`);
      }
    }
  }
  return sources;
}

export async function isConfigDependencyMissingAsync(
  subspace: Subspace,
  configDependencies: Record<string, unknown>
): Promise<boolean> {
  const folder: string = `${subspace.getSubspaceTempFolderPath()}/${RushConstants.nodeModulesFolderName}/.pnpm-config`;
  for (const name of Object.keys(configDependencies)) {
    if (!(await FileSystem.existsAsync(`${folder}/${name}/${FileConstants.PackageJson}`))) {
      return true;
    }
  }
  return false;
}

export interface IConfigDependencyStateOptions {
  /** Whether PNPM may resolve the configuration dependencies again, as for "rush update" */
  allowShrinkwrapUpdates: boolean;
  fullUpgrade: boolean;
  /**
   * The install flag of the installation that contains the configuration dependencies. BaseInstallManager
   * moves the flag before its later checks, so read it before then.
   */
  installFlag: Partial<ILastInstallFlagJson> | undefined;
}

/**
 * "outdated" means the hook must not run before PNPM replaces a package. "missing" means a package
 * is absent, which the hook may not need.
 */
export async function getConfigDependencyStateAsync(
  context: IPnpmRegistryContext,
  configDependencies: Record<string, unknown>,
  shrinkwrapFile: PnpmShrinkwrapFile | undefined,
  { allowShrinkwrapUpdates, fullUpgrade, installFlag }: IConfigDependencyStateOptions
): Promise<ConfigDependencyState> {
  const { rushConfiguration, subspace } = context;
  const pnpmVersion: string = rushConfiguration.packageManagerToolVersion;
  // A changed specifier (including a dist-tag) can replace an otherwise matching installed resolution.
  if (
    allowShrinkwrapUpdates &&
    shrinkwrapFile?.hasOutdatedConfigDependencies(configDependencies, pnpmVersion, context)
  ) {
    return 'outdated';
  }
  const folder: string = `${subspace.getSubspaceTempFolderPath()}/${RushConstants.nodeModulesFolderName}/.pnpm-config`;
  let compareLockfile: boolean = false;
  let missing: boolean = false;
  for (const [name, specifier] of Object.entries(configDependencies)) {
    let installed: unknown;
    try {
      ({ version: installed } = await JsonFile.loadAsync(`${folder}/${name}/${FileConstants.PackageJson}`));
    } catch (error) {
      if (FileSystem.isNotExistError(error)) {
        missing = true;
        continue;
      }
      throw error;
    }
    const pin: unknown = Objects.isRecord(specifier) ? specifier.integrity : specifier;
    const range: string | undefined =
      (typeof pin === 'string' && semver.validRange(pin.split('+')[0])) || undefined;
    if (fullUpgrade && typeof pin === 'string' && !pin.includes('+') && !semver.valid(pin)) {
      // Without a lockfile, PNPM resolves a range or dist-tag again and may replace the installed package.
      return 'outdated';
    }
    const locked: string | undefined = shrinkwrapFile?.getConfigDependencyVersion(name);
    if (
      !locked &&
      allowShrinkwrapUpdates &&
      typeof pin === 'string' &&
      /\+sha\d+-/.test(pin) &&
      semver.gte(pnpmVersion, '11.0.0')
    ) {
      // Without a locked resolution, PNPM 11 and later install a pinned integrity even at the installed
      // version. Only a frozen install keeps the installed package, and it fails instead.
      return 'outdated';
    }
    if (
      typeof installed !== 'string' ||
      (range !== undefined && !semver.satisfies(installed, range)) ||
      (locked && semver.valid(locked) && installed !== locked)
    ) {
      return 'outdated';
    }
    compareLockfile ||= !!locked;
  }
  // lock.yaml omits the configuration document, and a refused install may have staged a different
  // wanted lockfile. Only a successful install can establish the previous resolution.
  if (
    compareLockfile &&
    shrinkwrapFile?.environmentIntegrity &&
    installFlag?.pnpmConfigDependenciesHash !== shrinkwrapFile.environmentIntegrity
  ) {
    return 'outdated';
  }
  return missing ? 'missing' : 'current';
}

/**
 * A hook can depend on any variable, so Rush runs it with the environment of the PNPM child process,
 * including the settings that Rush adds for the installation.
 */
export function getHookEnvironment(
  rushConfiguration: RushConfiguration,
  packageManagerEnv: NodeJS.ProcessEnv
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = getPnpmConfigEnvironment(
    { ...packageManagerEnv },
    InstallHelpers.getPackageManagerExecutionOptions(rushConfiguration)
  );
  if (ConsoleTerminalProvider.supportsColor) {
    env.FORCE_COLOR = '1';
  }
  return env;
}

/**
 * This check must not change the installation: if it fails before a beforeInstall hook runs, Rush keeps the
 * previous installation flag.
 * @param loadsPnpmfiles - Whether PNPM loads pnpmfiles, so that Rush may load them to inspect their hooks
 * @param deferredConfigDependencies - If specified, a global pnpmfile that imports one of these configuration
 * dependencies before PNPM installs it is checked after the installation instead. While PNPM is about to
 * replace one of them, the global pnpmfile is only checked after the installation.
 */
export async function validateEffectiveLockfileSettingsAsync(
  rushConfiguration: RushConfiguration,
  options: IInstallManagerOptions,
  shrinkwrapFile: PnpmShrinkwrapFile | undefined,
  installFlag: Partial<ILastInstallFlagJson> | undefined,
  loadsPnpmfiles: boolean,
  deferredConfigDependencies?: Record<string, unknown>
): Promise<NodeJS.ProcessEnv> {
  const { subspace } = options;
  const workingDirectory: string = subspace.getSubspaceTempFolderPath();
  const workspaceSettings: Record<string, unknown> = await readWorkspaceSettingsAsync(
    `${workingDirectory}/${RushConstants.pnpmWorkspaceFileName}`
  );
  const environment: NodeJS.ProcessEnv = await getPnpmWorkspaceInstallEnvironmentAsync(
    rushConfiguration,
    subspace,
    options,
    workspaceSettings
  );
  const pnpmVersion: string = rushConfiguration.packageManagerToolVersion;
  // Undefined if the pnpmfile has no "updateConfig" hook, or if Rush checks it after the installation.
  const checkedPnpmfiles: Map<string, Promise<string | undefined>> = new Map();
  const loadGlobalPnpmfileAsync = async (filename: string): Promise<string | undefined> => {
    // Check the installed packages now, since a beforeInstall plugin can restore an older one.
    if (
      deferredConfigDependencies &&
      (await getConfigDependencyStateAsync(
        { rushConfiguration, subspace },
        deferredConfigDependencies,
        shrinkwrapFile,
        {
          ...options,
          installFlag
        }
      )) === 'outdated'
    ) {
      // The pnpmfile could load a configuration package that PNPM is about to replace.
      return undefined;
    }
    try {
      return (await PnpmfileConfiguration.definesUpdateConfigHookAsync(filename, pnpmVersion, {
        cwd: workingDirectory,
        env: getHookEnvironment(rushConfiguration, environment)
      }))
        ? 'its pnpmfile defines one'
        : undefined;
    } catch (error) {
      if (deferredConfigDependencies && isMissingConfigImport(error, subspace, deferredConfigDependencies)) {
        // The check after the installation loads it before Rush accepts the installation.
        return undefined;
      }
      return `Rush cannot load its pnpmfile: ${(error as Error).message}`;
    }
  };
  const checkGlobalPnpmfileAsync = (filename: string): Promise<string | undefined> => {
    let result: Promise<string | undefined> | undefined = checkedPnpmfiles.get(filename);
    if (!result) {
      result = loadGlobalPnpmfileAsync(filename);
      checkedPnpmfiles.set(filename, result);
    }
    return result;
  };
  await checkPnpmLockfileSettingsAsync(
    rushConfiguration,
    workingDirectory,
    environment,
    workspaceSettings,
    // Don't load a pnpmfile that PNPM ignores, since it may require a config dependency that isn't installed.
    loadsPnpmfiles ? checkGlobalPnpmfileAsync : undefined
  );
  return environment;
}
