// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import * as os from 'node:os';
import * as path from 'node:path';

import * as semver from 'semver';

import { FileSystem } from '@rushstack/node-core-library';

import type { RushConfiguration } from '../../api/RushConfiguration';
import type { Subspace } from '../../api/Subspace';
import { Utilities } from '../../utilities/Utilities';
import { InstallHelpers } from '../installManager/InstallHelpers';
import { getEffectivePnpmOptions } from './EffectivePnpmOptions';

// JS PNPM compares the scalar strictly, but filters links by its truthiness.
// eslint-disable-next-line @rushstack/no-new-null
export type PnpmLinkExclusion = boolean | string | number | null;

/** Check for additional config sources, not their contents or their relative precedence. */
function hasExternalSettings(
  env: NodeJS.ProcessEnv,
  workingDirectory: string,
  major: number,
  npmrcText: string
): boolean {
  const home: string = env[process.platform === 'win32' ? 'USERPROFILE' : 'HOME'] || os.homedir();
  const exists = (...segments: string[]): boolean =>
    FileSystem.exists(path.resolve(workingDirectory, ...segments));
  if (major < 11) {
    const nodeFolder: string = path.dirname(process.execPath);
    const prefix: string =
      env.PREFIX || (process.platform === 'win32' ? nodeFolder : path.dirname(nodeFolder));
    if (
      /exclude-links-from-lockfile|userconfig|globalconfig|^\s*prefix\s*=|^[^=\n]*\$\{/im.test(npmrcText) ||
      Object.keys(env).some((key) =>
        /^npm_config_(?:userconfig|globalconfig|prefix|exclude[-_]links[-_]from[-_]lockfile)$/i.test(key)
      ) ||
      exists(home, '.npmrc') ||
      exists(prefix, 'etc', 'npmrc') ||
      env.DESTDIR
    ) {
      return true;
    }
  }

  const filename: string = major < 11 ? 'rc' : 'config.yaml';
  // Let PNPM resolve custom locations, including Windows %VAR% paths and version-specific defaults.
  if (env.PNPM_CONFIG_HOME !== undefined || env.XDG_CONFIG_HOME === '') {
    return true;
  }
  if (env.XDG_CONFIG_HOME) {
    return env.XDG_CONFIG_HOME.includes('%') || exists(env.XDG_CONFIG_HOME, 'pnpm', filename);
  }
  if (process.platform === 'win32' && env.LOCALAPPDATA) {
    return env.LOCALAPPDATA.includes('%') || exists(env.LOCALAPPDATA, 'pnpm', 'config', filename);
  }
  return exists(home, process.platform === 'darwin' ? 'Library/Preferences' : '.config', 'pnpm', filename);
}

/** Resolve the setting once per generated workspace. Standalone importer checks have no prepared .npmrc. */
export async function getPnpmLinkExclusionAsync(
  rushConfiguration: RushConfiguration,
  subspace: Subspace,
  npmrcText?: string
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

  if (
    major >= 8 &&
    npmrcText !== undefined &&
    (executionOptions.keepEnvironment || hasExternalSettings(env, workingDirectory, major, npmrcText))
  ) {
    // A stale lock can agree with the built-in default. Query even in that case. Unlike "config get",
    // "config list --json" preserves the distinction between false and "false" on PNPM 8 and 9.
    const { stdout, exitCode } = await Utilities.executeCommandAndCaptureOutputAsync({
      command: rushConfiguration.packageManagerToolFilename,
      args: ['config', 'list', '--json'],
      workingDirectory,
      environment,
      ...executionOptions,
      captureExitCodeAndSignal: true
    });
    if (exitCode !== 0) {
      throw new Error('Unable to check excludeLinksFromLockfile: "pnpm config list --json" failed.');
    }
    let settings: Record<string, unknown>;
    try {
      settings = JSON.parse(stdout);
    } catch {
      // Never include configuration output in errors; it may contain credentials.
      throw new Error('Unable to parse the output of "pnpm config list --json".');
    }
    if (!settings || typeof settings !== 'object' || Array.isArray(settings)) {
      throw new Error('Expected a configuration object from "pnpm config list --json".');
    }
    const value: unknown = settings[major < 11 ? 'exclude-links-from-lockfile' : 'excludeLinksFromLockfile'];
    if (value === undefined) {
      return false;
    }
    if (
      value === null ||
      typeof value === 'boolean' ||
      typeof value === 'string' ||
      typeof value === 'number'
    ) {
      return value;
    }
    throw new Error('Invalid excludeLinksFromLockfile setting from "pnpm config list --json".');
  }

  let workspace: unknown = semver.gte(version, '10.6.0')
    ? getEffectivePnpmOptions(subspace, rushConfiguration).pnpmOptions.pnpmWorkspaceSettings
        ?.excludeLinksFromLockfile
    : undefined;
  if (typeof workspace === 'string' && semver.satisfies(version, '>=10.7.0 <12 || >=12.7.0')) {
    workspace = expandWorkspaceSetting(workspace, env, major >= 12);
  }
  if (major >= 12 && workspace !== undefined && typeof workspace !== 'boolean') {
    if (workspace !== 'true' && workspace !== 'false') {
      throw new Error('PNPM requires a boolean for "pnpmWorkspaceSettings.excludeLinksFromLockfile".');
    }
    workspace = workspace === 'true';
  }
  // Rush normalizes both prefixes to uppercase. Earlier PNPM 11 enumerates only lowercase keys.
  if (semver.gte(version, '11.0.6')) {
    const override: string | undefined = env.PNPM_CONFIG_EXCLUDE_LINKS_FROM_LOCKFILE;
    if (override === 'true' || override === 'false') {
      return override === 'true';
    }
  }
  if (typeof workspace === 'boolean' || typeof workspace === 'string' || typeof workspace === 'number') {
    return workspace;
  }
  return npmrcText === undefined ? undefined : false;
}

function expandWorkspaceSetting(value: string, env: NodeJS.ProcessEnv, supportOptional: boolean): string {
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
      throw new Error(
        'Unable to resolve an environment variable in the PNPM "excludeLinksFromLockfile" setting.'
      );
    }
    return prefix + replacement;
  });
}
