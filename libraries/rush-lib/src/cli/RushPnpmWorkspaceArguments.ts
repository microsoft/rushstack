// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import { realpathSync } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import { FileConstants, FileSystem, JsonFile, PackageName, Path } from '@rushstack/node-core-library';

import {
  type DirectorySetting,
  getPnpmWorkspaceArgument,
  JS_EMPTY_STRING_OPTIONS,
  PNPM_OPTIONS_WITH_VALUE,
  PNPM_SEPARATOR
} from './RushPnpmCommandLineArguments';

const PACK_OPTIONS_WITH_VALUE: Set<string> = new Set([
  '--pack-destination',
  '--out',
  '--pack-gzip-level',
  '--env-file',
  '--store-dir',
  '--state-dir',
  '--npmrc-auth-file',
  '--userconfig',
  '--workspace-packages',
  '--registry',
  '--https-proxy',
  '--http-proxy',
  '--no-proxy',
  '--test-pattern',
  '--changed-files-ignore-pattern',
  '--workspace-concurrency'
]);

// PNPM 12 reads only true, false, 1 and 0 in any case as an attached value, and rejects any other.
const RUST_BOOLEAN_FLAG: RegExp = /^--(recursive|workspace-root)(?:=(.*))?$/;
const RUST_NEGATED_FLAG: RegExp = /^--no-(recursive|workspace-root)(?:=(.*))?$/;
const JS_NEGATED_FLAG: RegExp = /^--((?:no-)+)([^=]+)(?:=(.*))?$/i;

function readRustBoolean(value: string | undefined): boolean | undefined {
  const lower: string | undefined = value?.toLowerCase();
  if (lower === undefined || lower === 'true' || lower === '1') return true;
  if (lower === 'false' || lower === '0') return false;
}

/**
 * Replaces a negated flag with the flag and a value that means the same, because only a value on the flag
 * itself is read below. PNPM 12 resolves "--no-NAME=true" to "--no-NAME" and "--no-NAME=false" to "--NAME".
 * JS PNPM counts every "no-" prefix: an odd number negates the flag, and a following or attached "true" or
 * "false" is its value, which "no-" inverts.
 */
function resolveNegatedFlag(arg: string, next: string | undefined, major: number): string {
  if (major >= 12) {
    const match: RegExpExecArray | null = RUST_NEGATED_FLAG.exec(arg);
    const value: boolean | undefined = match ? readRustBoolean(match[2]) : undefined;
    return match && value !== undefined ? `--${match[1]}=${!value}` : arg;
  }
  const match: RegExpExecArray | null = JS_NEGATED_FLAG.exec(arg);
  if (!match) return arg;
  const word: string | undefined = match[3] ?? next;
  const negated: boolean = (match[1].length / 3) % 2 === 1;
  const resolved: string = `--${match[2]}=${negated ? word === 'false' : word !== 'false'}`;
  // Leave the other options alone, e.g. "--no-optional".
  return getPnpmWorkspaceArgument(resolved, major, true).option?.name === 'flags' ? resolved : arg;
}

/**
 * Like getPnpmWorkspaceArgument, but also resolves a negated flag, including one that nopt splits off the
 * value of another flag, e.g. "-r=--no-recursive". The flags of the earlier chained options still apply.
 */
function getPackArgument(
  current: string,
  next: string | undefined,
  major: number
): ReturnType<typeof getPnpmWorkspaceArgument> {
  const parsed: ReturnType<typeof getPnpmWorkspaceArgument> = getPnpmWorkspaceArgument(current, major, true);
  const resolved: string = resolveNegatedFlag(parsed.arg, next, major);
  if (resolved === parsed.arg) return parsed;
  const negated: ReturnType<typeof getPnpmWorkspaceArgument> = getPnpmWorkspaceArgument(
    resolved,
    major,
    true
  );
  return { ...negated, flags: parsed.flags + negated.flags, emptyDir: parsed.emptyDir };
}

function getLocalPackDirectory(
  spec: string,
  cwd: string,
  major: number,
  environment: NodeJS.ProcessEnv
): string | undefined {
  const protocol: boolean = spec.startsWith('file:') || spec.startsWith('link:');
  let local: string = protocol ? spec.slice(5) : spec;
  // PNPM 12 expands "~/" before anything else, so the operand doesn't depend on the directory.
  if (local.startsWith('~/'))
    return resolvePnpmPath(local.slice(2), getHomeDirectory(environment), true, major);
  // PNPM treats these as paths, not URLs: percent escapes stay literal. On Windows a slash before
  // a drive makes the path drive-relative, except in a UNC prefix, whose server can't be a drive.
  const win32: boolean = process.platform === 'win32';
  if (win32) {
    local = local.replace(/\\/g, '/');
    if (/^\/\/[a-z]:/i.test(local)) return undefined;
    local = local.replace(/^(?:\/|\/{3,})([a-z]:)\/*/i, '$1');
  }
  // PNPM 12 reads an operand that starts with a period or a drive as a path, e.g. "...".
  if (!protocol && !path.isAbsolute(local) && !local.startsWith('.') && !(win32 && /^[a-z]:/i.test(local))) {
    return undefined;
  }
  return resolvePnpmPath(local, cwd, true, major);
}

/**
 * On Windows, "X:rest" starts from the current folder if it is on drive X, even with --dir, and
 * otherwise from the root: PNPM doesn't receive the current folders of other drives. A physical
 * path follows junctions and symlinks before "..", like PNPM 12's operands and --dir on POSIX.
 * JS PNPM keeps periods and spaces that end a name, like Node, but PNPM 12 drops them on Windows.
 */
function resolvePnpmPath(local: string, base: string, physical: boolean, major: number): string {
  const win32: boolean = process.platform === 'win32';
  if (win32) {
    local = local.replace(/\\/g, '/');
    const drive: string | undefined = /^[a-z]:(?!\/)/i.exec(local)?.[0];
    if (drive) {
      const cwd: string = process.cwd();
      base = cwd.slice(0, 2).toLowerCase() === drive.toLowerCase() ? cwd : `${drive}\\`;
      local = local.slice(2);
    }
  }
  const windowsNames: boolean = win32 && major >= 12;
  if (!physical) return getPackDirectory(path.resolve(base, local), windowsNames);
  const { root } = path.parse(local);
  let folder: string = path.resolve(base, root);
  for (const part of local.slice(root.length).split('/')) {
    // PNPM 12 drops all periods and spaces that end each name of a local path, even in a "\\?\" path.
    folder =
      part === '..'
        ? path.dirname(getPackDirectory(folder))
        : path.join(folder, windowsNames ? part.replace(/[. ]+$/, '') : part);
  }
  return getPackDirectory(folder);
}

/**
 * Resolves the nearest existing ancestor, so that a missing path uses the same spelling as real paths.
 * Unlike the install checks, a path that can't be read is an error: PNPM would not pack there either.
 */
function tryGetRealPathOfAncestor(target: string): string {
  try {
    return realpathSync.native(target);
  } catch (error) {
    if (!FileSystem.isNotExistError(error)) {
      throw error;
    }
  }
  const parent: string = path.dirname(target);
  return parent === target ? target : path.join(tryGetRealPathOfAncestor(parent), path.basename(target));
}

function getPackDirectory(folder: string, windowsNames: boolean = false): string {
  // Unlike Node, Windows drops one period that ends a folder name, and all periods and spaces that
  // end the path, e.g. "temp." and "temp\...", except in a "\\?\" path.
  const normalized: string =
    windowsNames && !folder.startsWith('\\\\?\\')
      ? folder.replace(/([^\\/.])\.(?=[\\/])/g, '$1').replace(/[. ]+$/, '')
      : folder;
  try {
    return tryGetRealPathOfAncestor(normalized);
  } catch (error) {
    const { code, message } = error as NodeJS.ErrnoException;
    if (!code) throw error;
    const hint: string = code === 'EACCES' || code === 'EPERM' ? '. Check its permissions' : '';
    throw new Error(`Cannot check the pack directory "${folder}"${hint}: ${message}`);
  }
}

// Like process.env, which ignores case on Windows.
function getEnvironmentVariable(environment: NodeJS.ProcessEnv, name: string): string | undefined {
  if (process.platform !== 'win32') return environment[name];
  const upperName: string = name.toUpperCase();
  const key: string | undefined = Object.keys(environment).find((k) => k.toUpperCase() === upperName);
  return key === undefined ? undefined : environment[key];
}

/**
 * Like PNPM's envReplace, which reads "${NAME}", "${NAME-default}" and "${NAME:-default}", where the latter
 * also replaces an empty value. An odd number of backslashes escapes it. PNPM fails for an undefined variable.
 */
function replaceEnvironmentVariables(value: string, getValue: (name: string) => string | undefined): string {
  return value.replace(/(?<!\\)(\\*)\$\{([^${}]+)\}/g, (expression: string, escape: string, name: string) => {
    if (escape.length % 2) return expression.slice((escape.length + 1) / 2);
    const match: RegExpExecArray | null = /([^:-]+)(:?)-(.+)/.exec(name);
    let replacement: string | undefined = getValue(match ? match[1] : name);
    if (match && (replacement === undefined || (!replacement && match[2]))) replacement = match[3];
    return replacement === undefined ? expression : escape.slice(escape.length / 2) + replacement;
  });
}

function getHomeDirectory(environment: NodeJS.ProcessEnv): string {
  // os.homedir() reads USERPROFILE on Windows, and PNPM 9 and 10 also assign it to HOME.
  return (
    getEnvironmentVariable(environment, process.platform === 'win32' ? 'USERPROFILE' : 'HOME') || os.homedir()
  );
}

/**
 * JS PNPM trims values and resolves "~/" in --prefix from the home folder. PNPM 9 and 10 read
 * --config.prefix like a setting from .npmrc, which can also be a JSON string or use environment variables.
 */
function getJsPnpmDirectory(name: DirectorySetting, value: string, environment: NodeJS.ProcessEnv): string {
  value = value.trim();
  if (name === 'dir') return value;
  const win32: boolean = process.platform === 'win32';
  const home: string = getHomeDirectory(environment);
  if (name === 'config.prefix') {
    if (/^".*"$/.test(value)) {
      try {
        value = JSON.parse(value);
      } catch {
        return value; // PNPM fails.
      }
    }
    value = replaceEnvironmentVariables(value, (variable: string) =>
      (win32 ? variable.toUpperCase() : variable) === 'HOME'
        ? home
        : getEnvironmentVariable(environment, variable)
    );
  }
  if (!(win32 ? /^~[\\/]/ : /^~\//).test(value)) return value;
  const rest: string = value.slice(2);
  // Like Node, resolve a drive-relative path on another drive from that drive instead.
  const drive: string | undefined = win32 ? /^[a-z]:(?![\\/])/i.exec(rest)?.[0] : undefined;
  return drive && drive.toLowerCase() !== home.slice(0, 2).toLowerCase() ? rest : path.resolve(home, rest);
}

/**
 * --dir wins over --prefix in PNPM 12 and recent JS versions, but not in older ones, e.g. PNPM 10.27,
 * so check both for JS PNPM. On POSIX, PNPM follows symlinks before ".." in --dir and in PNPM 12's --prefix.
 * Without them, PNPM 11.0.6 and later read the directory from PNPM_CONFIG_DIR or pnpm_config_dir as is,
 * matching case. Earlier versions only read the latter, which Rush renames, so also check the current folder.
 */
function getPackWorkingDirectories(
  directories: Partial<Record<DirectorySetting, string>>,
  major: number,
  environment: NodeJS.ProcessEnv
): string[] {
  const [dir, prefix, configPrefix] = (['dir', 'prefix', 'config.prefix'] as const).map((name) => {
    const value: string | undefined = directories[name];
    return value === undefined || major >= 12 ? value : getJsPnpmDirectory(name, value, environment);
  });
  const posix: boolean = process.platform !== 'win32';
  const folders: string[] = [];
  if (dir !== undefined) folders.push(resolvePnpmPath(dir, process.cwd(), posix, major));
  if (prefix !== undefined && (dir === undefined || major < 12)) {
    folders.push(resolvePnpmPath(prefix, process.cwd(), posix && major >= 12, major));
  }
  if (folders.length) return folders;
  const values: string[] = [configPrefix ?? '.'];
  if (major === 11) {
    for (const [name, value] of Object.entries(environment)) {
      if (value !== undefined && (name === 'PNPM_CONFIG_DIR' || name === 'pnpm_config_dir')) {
        values.push(value);
      }
    }
  }
  return values.map((value) => resolvePnpmPath(value, process.cwd(), false, major));
}

/**
 * Recursive pack includes the generated workspace root even with --no-include-workspace-root.
 * It contains Rush's private inputs and locks that Windows won't let PNPM open. The environment
 * is PNPM's, which can also select the directory to pack. The workspaces of the other subspaces are
 * just as private, and a local directory can name any of them.
 */
export function excludeRushWorkspaceFromPack(
  args: string[],
  commandIndex: number,
  folder: string,
  major: number,
  environment: NodeJS.ProcessEnv = process.env,
  otherWorkspaceFolders: readonly string[] = []
): void {
  let recursiveCommand: boolean = false;
  let recursiveFlag: boolean = false;
  let workspaceRoot: boolean = false;
  const directories: Partial<Record<DirectorySetting, string>> = {};
  const packages: string[] = [];
  const filters: Map<string, number> = new Map();
  let i: number = 0;
  for (; i < args.length; i++) {
    const { arg, option, flags, emptyDir } = getPackArgument(args[i], args[i + 1], major);
    if (emptyDir) directories.dir = '';
    if (PNPM_SEPARATOR.test(arg)) {
      if (i < commandIndex) continue;
      packages.push(...args.slice(i + 1));
      break;
    }
    if (major >= 12 && flags.includes('h')) return;
    const rustFlag: RegExpExecArray | null = major >= 12 ? RUST_BOOLEAN_FLAG.exec(arg) : null;
    const rustEnabled: boolean | undefined = rustFlag ? readRustBoolean(rustFlag[2]) : undefined;
    // JS PNPM gives a following or attached "false" to the last flag of a cluster, except -s, -d and -q.
    const disabled: string =
      major < 12 &&
      option?.name === 'flags' &&
      (option.value ?? args[i + 1]) === 'false' &&
      !/[sdq]$/.test(option.flags ?? '')
        ? flags.slice(-1)
        : '';
    const enabled: string = disabled ? flags.slice(0, -1) : flags;
    if (enabled.includes('r')) recursiveFlag = true;
    if (disabled === 'r') recursiveFlag = false;
    if (enabled.includes('w')) workspaceRoot = true;
    if (disabled === 'w') workspaceRoot = false;
    if (option && option.name !== 'flags') {
      let { value } = option;
      if (value === undefined) {
        const next: string | undefined = args[i + 1];
        const nextIsOption: boolean = next !== '-' && !!next?.startsWith('-');
        if (major >= 12 && (next === undefined || nextIsOption)) return; // PNPM rejects a missing value.
        if (option.name === 'dir' && nextIsOption) {
          directories.dir = '';
          continue;
        }
        if (next === undefined || PNPM_SEPARATOR.test(next)) break;
        value = args[++i];
      }
      if (option.name === 'filter') filters.set('--filter', i + 1);
      else directories[option.name] = value;
      continue;
    }
    if (PNPM_OPTIONS_WITH_VALUE.has(arg) || PACK_OPTIONS_WITH_VALUE.has(arg)) {
      if (args[i + 1] === undefined || PNPM_SEPARATOR.test(args[i + 1])) break;
      if (major < 12 && JS_EMPTY_STRING_OPTIONS.has(arg) && args[i + 1].startsWith('-')) continue;
      i++;
    }
    if (/^--filter-prod(?:=|$)/.test(arg)) {
      filters.set('--filter-prod', i + 1);
    } else if (/^--filter(?:=|$)|^-F/.test(arg)) {
      filters.set('--filter', i + 1);
    } else if (i < commandIndex && (arg === 'recursive' || arg === 'multi' || arg === 'm')) {
      // The dispatcher still runs recursively with "recursive pack --recursive=false".
      recursiveCommand = true;
    } else if (rustFlag && rustEnabled !== undefined) {
      if (rustFlag[1] === 'recursive') recursiveFlag = rustEnabled;
      else workspaceRoot = rustEnabled;
    } else if (i > commandIndex && !arg.startsWith('-')) {
      packages.push(arg);
    }
  }
  const recursive: boolean = recursiveCommand || recursiveFlag || filters.size > 0;
  const roots: string[] = [folder, ...otherWorkspaceFolders].map((workspace) => getPackDirectory(workspace));
  // PNPM 12 can also pack several local directories instead of the selected one, including after "--".
  const targets: string[] = major >= 12 && packages.length ? packages : ['.'];
  // -w adds the root back even after an explicit exclusion, and adding a filter to a root-only
  // pack can unexpectedly pack every other project instead.
  if (
    workspaceRoot ||
    (!recursive &&
      getPackWorkingDirectories(directories, major, environment).some((cwd) =>
        targets.some((spec) => {
          const local: string | undefined = getLocalPackDirectory(spec, cwd, major, environment);
          return local !== undefined && roots.some((root) => Path.isEqual(local, root));
        })
      ))
  ) {
    throw new Error('Cannot pack the generated Rush workspace. Run "rush-pnpm pack" from a project instead.');
  }
  if (!recursive) return;
  if (!filters.size) {
    filters.set('--filter', i);
  }
  const filename: string = `${folder}/${FileConstants.PackageJson}`;
  if (!FileSystem.exists(filename)) return;
  const { name } = JsonFile.load(filename);
  if (typeof name !== 'string' || !PackageName.isValidName(name)) {
    throw new Error(`Cannot exclude the generated workspace from "pnpm pack": invalid name in ${filename}.`);
  }
  // PNPM 10 combines --filter and --filter-prod selections separately. PNPM 12 can discard a prefix
  // filter if another is passed after the verb. Follow each last selector in its own argument group.
  for (const [option, index] of [...filters].sort((a, b) => b[1] - a[1])) {
    args.splice(index, 0, `${option}=!${name}`);
  }
}
