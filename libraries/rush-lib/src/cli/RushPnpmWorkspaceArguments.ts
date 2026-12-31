// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import { FileConstants, FileSystem, JsonFile, PackageName, Path } from '@rushstack/node-core-library';

export const PNPM_SEPARATOR: RegExp = /^-{2,}$/;
export const PNPM_OPTIONS_WITH_VALUE: Set<string> = new Set([
  '--filter',
  '-F',
  '--filter-prod',
  '--dir',
  '-C',
  '--reporter',
  '--loglevel'
]);

/**
 * Recursive pack includes the generated workspace root even with --no-include-workspace-root.
 * It contains Rush's private inputs and locks that Windows won't let PNPM open.
 */
export function excludeRushWorkspaceFromPack(args: string[], commandIndex: number, folder: string): void {
  let recursiveCommand: boolean = false;
  let recursiveFlag: boolean = false;
  let workspaceRoot: boolean = false;
  let directory: string = process.cwd();
  const filters: Map<string, number> = new Map();
  let i: number = 0;
  for (; i < args.length && !PNPM_SEPARATOR.test(args[i]); i++) {
    const arg: string = args[i];
    if (PNPM_OPTIONS_WITH_VALUE.has(arg)) {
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
    } else if (arg === '-C' || arg === '--dir') {
      directory = args[i];
    } else if (arg.startsWith('--dir=')) {
      directory = arg.slice('--dir='.length);
    }
  }
  const recursive: boolean = recursiveCommand || recursiveFlag || filters.size > 0;
  // -w adds the root back even after an explicit exclusion, and adding a filter to a root-only
  // pack can unexpectedly pack every other project instead.
  if (workspaceRoot || (!recursive && Path.isEqual(directory, folder))) {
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
