// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import * as semver from 'semver';

const DISPATCH_COMMANDS: ReadonlySet<string> = new Set(['recursive', 'multi', 'm', 'pm', 'with']);
const PREFIX_FLAGS: ReadonlySet<string> = new Set([
  '--silent',
  '-s',
  '--recursive',
  '-r',
  '--no-color',
  '--stream',
  '-w',
  '--workspace-root'
]);
const SCRIPT_FLAGS: ReadonlySet<string> = new Set([
  ...PREFIX_FLAGS,
  '--aggregate-output',
  '--color',
  '--dry-run',
  '--if-present',
  '--json',
  '--no-bail',
  '--no-sort',
  '--parallel',
  '--report-summary',
  '--sequential',
  '--sort',
  '--use-stderr',
  '--yes',
  '-y'
]);
export const PNPM_OPTIONS_WITH_VALUE: ReadonlySet<string> = new Set([
  '--filter',
  '-F',
  '--filter-prod',
  '--dir',
  '-C',
  '--workspace-concurrency',
  '--reporter',
  '--loglevel'
]);
const ATTACHED_OPTION: RegExp =
  /^--(?:filter|filter-prod|dir|reporter|config\.reporter|loglevel|color|config\.color)=(?!-)/;
export const PNPM_SEPARATOR: RegExp = /^-{2,}$/;
const INFORMATIONAL_FLAG: RegExp = /^(-[hH?v]+|--(help|usage|version)(=true)?)$/;

// PNPM handles help itself for these commands. For `exec`, `test` and implicit scripts, `--help`
// can instead be forwarded to a program after PNPM has already installed its dependencies.
const MUTATING_COMMANDS: ReadonlySet<string> = new Set([
  'add',
  'install',
  'i',
  'install-test',
  'it',
  'import',
  'ci',
  'clean-install',
  'ic',
  'install-clean',
  'update',
  'up',
  'upgrade',
  'rebuild',
  'rb',
  'dedupe',
  'deploy',
  'prune',
  'link',
  'ln',
  'unlink',
  'dislink',
  'remove',
  'rm',
  'uninstall',
  'un',
  'uni',
  'patch',
  'patch-commit',
  'patch-remove',
  'approve-builds',
  'approve',
  'permissions'
]);

const QUERY_COMMANDS: ReadonlySet<string> = new Set([
  'audit',
  'bin',
  'config',
  'help',
  'ignored-builds',
  'list',
  'ls',
  'outdated',
  'peers',
  'root',
  'store',
  'why',
  'view',
  'info'
]);

export function addDefaultRecursiveFlagIfNeeded(commandName: string, args: string[]): void {
  if (
    (commandName === 'outdated' || commandName === 'why') &&
    !args.some((arg) => arg === '-r' || arg === '--recursive' || arg.startsWith('--recursive=')) &&
    !args.some((arg) => arg === '-g' || arg === '--global' || arg.startsWith('--global='))
  ) {
    args.splice(1, 0, '--recursive');
  }
}

function isAttachedFilter(arg: string, version: string): boolean {
  return arg.startsWith('-F') && arg.length > 2 && parseInt(version, 10) >= 12;
}

// Before PNPM introduced a verb it could be a project script, even with a trailing --help.
function isScript(command: string, version: string): boolean {
  if (command === 'approve' || command === 'permissions') return semver.lt(version, '12.11.0');
  if (command === 'pm' || command === 'with') return parseInt(version, 10) < 11;
  return !DISPATCH_COMMANDS.has(command) && !MUTATING_COMMANDS.has(command) && !QUERY_COMMANDS.has(command);
}

/** Resolve nested dispatch prefixes without changing the arguments passed to PNPM. */
export function getPnpmCommandIndex(args: readonly string[], pnpmVersion: string): number {
  let expectVersion: boolean = false;
  let otherVersion: string | undefined;
  let separated: boolean = false;
  for (let i: number = 0; i < args.length; i++) {
    const arg: string = args[i];
    const next: string | undefined = args[i + 1];
    if (DISPATCH_COMMANDS.has(arg)) {
      if (isScript(arg, pnpmVersion)) return i;
      expectVersion ||= arg === 'with';
    } else if (PNPM_SEPARATOR.test(arg)) {
      separated = true;
    } else if (!arg.startsWith('-')) {
      if (expectVersion) {
        expectVersion = false;
        if (arg !== 'current' && arg !== pnpmVersion) otherVersion ??= arg;
      } else {
        if (otherVersion && !QUERY_COMMANDS.has(arg)) {
          throw new Error(
            `Rush checks "${arg}" only for PNPM ${pnpmVersion}; remove "with ${otherVersion}".`
          );
        }
        return i;
      }
    } else if (!separated && PNPM_OPTIONS_WITH_VALUE.has(arg) && next && !next.startsWith('-')) {
      i++;
    } else if (!separated && PREFIX_FLAGS.has(arg)) {
      if ((next === 'true' || next === 'false') && parseInt(pnpmVersion, 10) < 12) i++;
    } else if (
      separated ||
      !(INFORMATIONAL_FLAG.test(arg) || ATTACHED_OPTION.test(arg) || isAttachedFilter(arg, pnpmVersion))
    ) {
      // An unknown option might consume the next word. Do not mistake a value for the verb, or
      // let PNPM run a later verb without its Rush checks and write-back.
      const command: string | undefined = args.slice(i).find((word) => MUTATING_COMMANDS.has(word));
      if (command) {
        throw new Error(
          `Cannot determine how to check "${command}"; put the command first: rush-pnpm ${command} ...`
        );
      }
      return 0;
    }
  }
  return 0;
}

export function isPnpmInformationalRequest(
  args: readonly string[],
  commandIndex: number,
  version: string
): boolean {
  const command: string = args[commandIndex];
  if (args.length === 1) return INFORMATIONAL_FLAG.test(command);
  const runHelp: boolean =
    command === 'run' && args.length === commandIndex + 2 && /^(-h|--help)$/.test(args[commandIndex + 1]);
  if (!runHelp && isScript(command, version)) return false;
  for (let i: number = 0; i < args.length; i++) {
    const arg: string = args[i];
    // `--` also applies before the verb in `m -- approve-builds pkg --help`. JS PNPM can split
    // `--reporter=--loglevel` and consume the following help flag as an option value.
    if (PNPM_SEPARATOR.test(arg) || arg.includes('=-')) return false;
    if (PNPM_OPTIONS_WITH_VALUE.has(arg)) {
      if (args[i + 1]?.startsWith('-')) return false;
      i++;
    } else if (INFORMATIONAL_FLAG.test(arg)) {
      return i === args.length - 1 || i < commandIndex;
    } else if (
      arg.startsWith('-') &&
      !PREFIX_FLAGS.has(arg) &&
      !ATTACHED_OPTION.test(arg) &&
      !isAttachedFilter(arg, version)
    ) {
      return false;
    }
  }
  return false;
}

/** Return the options PNPM sees, or undefined for a query that does not install dependencies. */
export function getPnpmBuildArgs(
  command: string,
  args: readonly string[],
  commandIndex: number,
  version: string
): readonly string[] | undefined {
  const forwardsArgs: boolean = isScript(command, version);
  const separator: number = args.findIndex((arg) => PNPM_SEPARATOR.test(arg));
  if (
    QUERY_COMMANDS.has(command) ||
    (command === 'permissions' && !forwardsArgs) || // Native `permissions approve` was rejected during validation.
    (command === 'dedupe' &&
      separator < 0 &&
      args.length === commandIndex + 2 &&
      args[commandIndex + 1] === '--check')
  ) {
    return undefined;
  }
  // Even a bare script name can cause PNPM to install missing dependencies first. Check the
  // environment, but don't interpret e.g. `exec git -C ...` as a PNPM directory change.
  const end: number = separator < 0 ? args.length : separator;
  if (!forwardsArgs) return args.slice(0, end);
  let i: number = Math.min(commandIndex + 1, end);
  if (['run', 'run-script', 'exec'].includes(command)) {
    for (; i < end; i++) {
      const arg: string = args[i];
      if (!arg.startsWith('-')) break;
      // An unfamiliar option (including --config.* and JS abbreviations) can consume the next
      // word. Only stop checking after a definite script name, not at a possible option value.
      const next: string | undefined = args[i + 1];
      if (
        next !== undefined &&
        !next.startsWith('-') &&
        !arg.includes('=') &&
        !isAttachedFilter(arg, version) &&
        (!SCRIPT_FLAGS.has(arg) || next === 'true' || next === 'false')
      ) {
        i++;
      }
    }
  }
  return args.slice(0, i);
}
