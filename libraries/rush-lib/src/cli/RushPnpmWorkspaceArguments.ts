// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import * as path from 'node:path';

import { FileConstants, FileSystem, JsonFile, PackageName, Path } from '@rushstack/node-core-library';

import { tryGetRealPathOfAncestor } from '../logic/installManager/PnpmConfigurationChecks';

export const PNPM_SEPARATOR: RegExp = /^-{2,}$/;
export const PNPM_OPTIONS_WITH_VALUE: Set<string> = new Set([
  '--filter',
  '-F',
  '--filter-prod',
  '--dir',
  '-C',
  '--prefix',
  '--reporter',
  '--loglevel'
]);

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

type DirectorySetting = 'dir' | 'prefix' | 'config.prefix';

interface IPnpmWorkspaceOption {
  name: DirectorySetting | 'filter' | 'flags';
  value?: string;
  flags?: string;
}

// JS PNPM also clusters flags after multiple dashes. In Rust PNPM's pack CLI, -h, -r, -w and
// -y take no value; -C and -F consume the rest of the cluster or the following argument.
const JS_SHORT_FLAGS: RegExp = /^-+([sdLrqhH?vflpgSDPEOwiy]*)([CF]?)$/;
const RUST_SHORT_FLAGS: RegExp = /^-([hrwy]*)(?:([CF])(.*))?$/;
const JS_EMPTY_STRING_OPTIONS: Set<string> = new Set(['--reporter', '--pack-destination', '--out']);

function getPnpmWorkspaceOption(arg: string, major: number): IPnpmWorkspaceOption | undefined {
  if (!arg.startsWith('-')) return undefined;
  const [option] = arg.split('=', 1);
  const value: string | undefined = arg.length === option.length ? undefined : arg.slice(option.length + 1);
  if (option === '--dir' || option === '--prefix') {
    return { name: option === '--prefix' ? 'prefix' : 'dir', value };
  }
  if (major < 12) {
    const name: string = option.replace(/^-+/, '');
    if (
      name === 'dir' ||
      name === 'C' ||
      (name === 'config.dir' && value !== undefined) ||
      (major === 11 && (name === 'config.di' || name === 'config.dir'))
    ) {
      return { name: 'dir', value };
    }
    if (name.length >= 3 && 'prefix'.startsWith(name)) {
      return { name: 'prefix', value };
    }
    if (major <= 10 && name === 'config.prefix' && value !== undefined) return { name, value };
  }
  const cluster: RegExpExecArray | null =
    major >= 12 ? RUST_SHORT_FLAGS.exec(arg) : JS_SHORT_FLAGS.exec(option);
  if (cluster?.[2]) {
    return {
      name: cluster[2] === 'C' ? 'dir' : 'filter',
      flags: cluster[1],
      value: major < 12 ? value : cluster[3] ? cluster[3].replace(/^=/, '') : undefined
    };
  }
  if (cluster?.[1] && value === undefined) return { name: 'flags', flags: cluster[1] };
}

/** Resolve workspace options both before and after the verb, without rewriting PNPM's arguments. */
export function getPnpmWorkspaceArgument(
  arg: string,
  major: number,
  pack: boolean
): { arg: string; option: IPnpmWorkspaceOption | undefined; flags: string; emptyDir: boolean } {
  let option: IPnpmWorkspaceOption | undefined = getPnpmWorkspaceOption(arg, major);
  let flags: string = option?.flags ?? '';
  let emptyDir: boolean = false;
  // Only pack interprets clustered filters and Rust's -h/-y directory prefixes here. Other
  // commands must still reject ambiguous dispatch; standalone -F is in PNPM_OPTIONS_WITH_VALUE.
  if (!pack && (option?.name === 'filter' || (major >= 12 && /[hy]/.test(flags)))) {
    option = undefined;
  }
  // nopt splits "-sC=-r" into "-sC" and "-r" and reinterprets the value as an option.
  // Other options, e.g. --loglevel and --filter, take "-r" literally.
  if (pack && major < 12) {
    while (arg.startsWith('-')) {
      const equals: number = arg.indexOf('=');
      if (equals < 0 || arg[equals + 1] !== '-' || equals + 2 === arg.length) break;
      const name: string = arg.slice(0, equals);
      if (option?.name === 'dir' && (major === 11 || !name.startsWith('--config.'))) {
        emptyDir = true;
      } else if (!JS_EMPTY_STRING_OPTIONS.has(name)) {
        break;
      }
      arg = arg.slice(equals + 1);
      option = getPnpmWorkspaceOption(arg, major);
      flags += option?.flags ?? '';
    }
  }
  return { arg, option, flags, emptyDir };
}

function getLocalPackDirectory(spec: string, cwd: string): string | undefined {
  const protocol: boolean = spec.startsWith('file:') || spec.startsWith('link:');
  let local: string = protocol ? spec.slice(5) : spec;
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
  return resolvePnpmPath(local, cwd, true);
}

/**
 * On Windows, "X:rest" starts from the current folder if it is on drive X, even with --dir, and
 * otherwise from the root: PNPM doesn't receive the current folders of other drives. A physical
 * path follows junctions and symlinks before "..", like PNPM 12's operands and --dir on POSIX.
 */
function resolvePnpmPath(local: string, base: string, physical: boolean): string {
  if (process.platform === 'win32') {
    local = local.replace(/\\/g, '/');
    const drive: string | undefined = /^[a-z]:(?!\/)/i.exec(local)?.[0];
    if (drive) {
      const cwd: string = process.cwd();
      base = cwd.slice(0, 2).toLowerCase() === drive.toLowerCase() ? cwd : `${drive}\\`;
      local = local.slice(2);
    }
  }
  if (!physical) return getPackDirectory(path.resolve(base, local));
  const { root } = path.parse(local);
  let folder: string = path.resolve(base, root);
  for (const part of local.slice(root.length).split('/')) {
    folder = part === '..' ? path.dirname(getPackDirectory(folder)) : path.join(folder, part);
  }
  return getPackDirectory(folder);
}

function getPackDirectory(folder: string): string {
  // Unlike Node, Windows drops one period that ends a folder name, and all periods and spaces that
  // end the path, e.g. "temp." and "temp\...", except in a "\\?\" path.
  const normalized: string =
    process.platform === 'win32' && !folder.startsWith('\\\\?\\')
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

/**
 * --dir wins over --prefix in PNPM 12 and recent JS versions, but not in older ones, e.g. PNPM 10.27,
 * so check both for JS PNPM. On POSIX, PNPM follows symlinks before ".." in --dir and in PNPM 12's --prefix.
 */
function getPackWorkingDirectories(
  directories: Partial<Record<DirectorySetting, string>>,
  major: number
): string[] {
  const { dir, prefix } = directories;
  const posix: boolean = process.platform !== 'win32';
  const folders: string[] = [];
  if (dir !== undefined) folders.push(resolvePnpmPath(dir, process.cwd(), posix));
  if (prefix !== undefined && (dir === undefined || major < 12)) {
    folders.push(resolvePnpmPath(prefix, process.cwd(), posix && major >= 12));
  }
  return folders.length
    ? folders
    : [resolvePnpmPath(directories['config.prefix'] ?? '.', process.cwd(), false)];
}

/**
 * Recursive pack includes the generated workspace root even with --no-include-workspace-root.
 * It contains Rush's private inputs and locks that Windows won't let PNPM open.
 */
export function excludeRushWorkspaceFromPack(
  args: string[],
  commandIndex: number,
  folder: string,
  major: number
): void {
  let recursiveCommand: boolean = false;
  let recursiveFlag: boolean = false;
  let workspaceRoot: boolean = false;
  const directories: Partial<Record<DirectorySetting, string>> = {};
  const packages: string[] = [];
  const filters: Map<string, number> = new Map();
  let i: number = 0;
  for (; i < args.length; i++) {
    const { arg, option, flags, emptyDir } = getPnpmWorkspaceArgument(args[i], major, true);
    if (emptyDir) directories.dir = '';
    if (PNPM_SEPARATOR.test(arg)) {
      if (i < commandIndex) continue;
      packages.push(...args.slice(i + 1));
      break;
    }
    if (major >= 12 && flags.includes('h')) return;
    if (flags.includes('r')) recursiveFlag = true;
    if (flags.includes('w')) workspaceRoot = true;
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
    } else if (arg === '-r' || arg === '--recursive' || arg === '--recursive=true') {
      recursiveFlag = args[i + 1] !== 'false';
    } else if (arg === '--no-recursive' || arg === '--recursive=false') {
      recursiveFlag = false;
    } else if (arg === '-w' || arg === '--workspace-root' || arg === '--workspace-root=true') {
      workspaceRoot = args[i + 1] !== 'false';
    } else if (arg === '--no-workspace-root' || arg === '--workspace-root=false') {
      workspaceRoot = false;
    } else if (major < 12 && arg.startsWith('--workspace-r') && '--workspace-root'.startsWith(arg)) {
      workspaceRoot = true;
    } else if (i > commandIndex && !arg.startsWith('-')) {
      packages.push(arg);
    }
  }
  const recursive: boolean = recursiveCommand || recursiveFlag || filters.size > 0;
  const root: string = getPackDirectory(folder);
  // PNPM 12 can also pack several local directories instead of the selected one, including after "--".
  const targets: string[] = major >= 12 && packages.length ? packages : ['.'];
  // -w adds the root back even after an explicit exclusion, and adding a filter to a root-only
  // pack can unexpectedly pack every other project instead.
  if (
    workspaceRoot ||
    (!recursive &&
      getPackWorkingDirectories(directories, major).some((cwd) =>
        targets.some((spec) => {
          const local: string | undefined = getLocalPackDirectory(spec, cwd);
          return local !== undefined && Path.isEqual(local, root);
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
