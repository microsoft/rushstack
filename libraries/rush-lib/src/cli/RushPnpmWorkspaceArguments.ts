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

export interface IPnpmDirectoryOption {
  name: 'dir' | 'prefix' | 'config.prefix';
  value?: string;
  flags?: string;
}

// JS PNPM clusters short flags even after multiple dashes. In Rust PNPM, -C consumes the remainder.
const JS_SHORT_FLAGS: RegExp = /^-+([sdLrqhH?vflpgSDPEOwiFy]+)(C?)$/;
const RUST_DIRECTORY: RegExp = /^-([rw]*)C(.*)$/;

/** Resolve directory options both before and after the verb, without rewriting PNPM's arguments. */
export function getPnpmDirectoryOption(arg: string, major: number): IPnpmDirectoryOption | undefined {
  if (!arg.startsWith('-')) return undefined;
  if (major >= 12) {
    const cluster: RegExpExecArray | undefined = RUST_DIRECTORY.exec(arg) ?? undefined;
    if (cluster) {
      return { name: 'dir', flags: cluster[1], value: cluster[2] ? cluster[2].replace(/^=/, '') : undefined };
    }
  }
  const [option] = arg.split('=', 1);
  const value: string | undefined = arg.length === option.length ? undefined : arg.slice(option.length + 1);
  if (option === '--dir' || option === '-C' || option === '--prefix') {
    return { name: option === '--prefix' ? 'prefix' : 'dir', value };
  }
  if (major < 12) {
    const cluster: RegExpExecArray | undefined = JS_SHORT_FLAGS.exec(option) ?? undefined;
    if (cluster?.[2]) return { name: 'dir', flags: cluster[1], value };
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
}

function getLocalPackPath(spec: string): string | undefined {
  if (spec.startsWith('file:') || spec.startsWith('link:')) return spec.slice(5);
  if (path.isAbsolute(spec) || /^\.\.?(?:[\\/]|$)/.test(spec)) return spec;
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
  const directories: Partial<Record<IPnpmDirectoryOption['name'], string>> = {};
  const packages: string[] = [];
  const filters: Map<string, number> = new Map();
  let i: number = 0;
  for (; i < args.length; i++) {
    const arg: string = args[i];
    if (PNPM_SEPARATOR.test(arg)) {
      if (i < commandIndex) continue;
      packages.push(...args.slice(i + 1));
      break;
    }
    const option: IPnpmDirectoryOption | undefined = getPnpmDirectoryOption(arg, major);
    if (option) {
      if (option.flags?.includes('r')) recursiveFlag = true;
      if (option.flags?.includes('w')) workspaceRoot = true;
      directories[option.name] = option.value ?? args[++i];
      continue;
    }
    if (PNPM_OPTIONS_WITH_VALUE.has(arg) || PACK_OPTIONS_WITH_VALUE.has(arg)) {
      if (!args[i + 1] || PNPM_SEPARATOR.test(args[i + 1])) break;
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
    } else if (arg.startsWith('-')) {
      const flags: string | undefined =
        major < 12 ? JS_SHORT_FLAGS.exec(arg)?.[1] : /^-([rw]+)$/.exec(arg)?.[1];
      if (flags?.includes('r')) recursiveFlag = true;
      if (
        flags?.includes('w') ||
        (major < 12 && arg.startsWith('--workspace-r') && '--workspace-root'.startsWith(arg))
      ) {
        workspaceRoot = true;
      }
    } else if (i > commandIndex) {
      packages.push(arg);
    }
  }
  const recursive: boolean = recursiveCommand || recursiveFlag || filters.size > 0;
  // --dir wins over --prefix regardless of their order. PNPM 12 can also pack several local
  // directories instead of the selected working directory, including after "--".
  const cwd: string = path.resolve(
    directories.dir ?? directories.prefix ?? directories['config.prefix'] ?? '.'
  );
  const root: string = tryGetRealPathOfAncestor(folder);
  const targets: string[] = major >= 12 && packages.length ? packages : ['.'];
  // -w adds the root back even after an explicit exclusion, and adding a filter to a root-only
  // pack can unexpectedly pack every other project instead.
  if (
    workspaceRoot ||
    (!recursive &&
      targets.some((spec) => {
        const local: string | undefined = getLocalPackPath(spec);
        return local !== undefined && Path.isEqual(tryGetRealPathOfAncestor(path.resolve(cwd, local)), root);
      }))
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
