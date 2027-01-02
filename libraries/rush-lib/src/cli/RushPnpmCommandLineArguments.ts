// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import * as semver from 'semver';

const DISPATCH_COMMANDS: ReadonlySet<string> = new Set(['recursive', 'multi', 'm', 'pm', 'with']);
const PROGRAM_COMMANDS: ReadonlySet<string> = new Set(['run', 'run-script', 'exec']);
// These flags can precede the verb in `m --no-bail run ...` as well as the script name.
const PNPM_FLAGS: ReadonlySet<string> = new Set([
  '--aggregate-output',
  '--bail',
  '--color',
  '--dry-run',
  '--if-present',
  '--json',
  '--parallel',
  '--recursive',
  '-r',
  '--report-summary',
  '--sequential',
  '--shell-mode',
  '-c',
  '--silent',
  '-s',
  '--sort',
  '--stream',
  '--use-stderr',
  '--workspace-root',
  '-w',
  '--yes',
  '-y'
]);
export const PNPM_OPTIONS_WITH_VALUE: ReadonlySet<string> = new Set([
  '--filter',
  '-F',
  '--filter-prod',
  '--dir',
  '-C',
  '--prefix',
  '--workspace-concurrency',
  '--reporter',
  '--loglevel'
]);
const ATTACHED_OPTION: RegExp =
  /^--(?:filter|filter-prod|dir|workspace-concurrency|reporter|config\.reporter|loglevel|color|config\.color)=(?!-)/;
export const PNPM_SEPARATOR: RegExp = /^-{2,}$/;
// Exact flags that cannot turn a preceding JS PNPM help or version flag off again
const FLAGS_KEEPING_HELP: ReadonlySet<string> = new Set([
  ...PNPM_FLAGS,
  '--save-dev',
  '-D',
  '--save-prod',
  '-P',
  '--save-optional',
  '-O',
  '--save-exact',
  '-E',
  '--save-peer',
  '--global',
  '-g',
  '--frozen-lockfile',
  '--prod',
  '--dev'
]);

// PNPM can save the changes of these commands in settings that Rush must synchronize.
const SYNCED_COMMANDS: ReadonlySet<string> = new Set([
  'update',
  'up',
  'upgrade',
  'patch-commit',
  'patch-remove',
  'approve-builds'
]);

export function isSyncedPnpmCommand(arg: string): boolean {
  return SYNCED_COMMANDS.has(arg);
}

// "pack" is a PNPM command, not a script, and does not install dependencies.
const PACK_COMMAND: string = 'pack';

export type DirectorySetting = 'dir' | 'prefix' | 'config.prefix';

export interface IPnpmWorkspaceOption {
  name: DirectorySetting | 'filter' | 'flags';
  value?: string;
  flags?: string;
}

// JS PNPM also clusters flags after multiple dashes. PNPM expands a cluster only if every letter is a
// shorthand of that version; otherwise it reads the whole cluster as one unknown boolean option. "y" became
// a shorthand in PNPM 11.0.0-alpha.8, and no other letter differs between 8.x and 11.x. In Rust PNPM's pack CLI,
// -h, -r, -w and -y take no value; -C and -F consume the rest of the cluster or the following argument.
const JS_SHORT_FLAGS: RegExp = /^-+([sdLrqhH?vflpgSDPEOwi]*)([CF]?)$/;
const JS_SHORT_FLAGS_WITH_YES: RegExp = /^-+([sdLrqhH?vflpgSDPEOwiy]*)([CF]?)$/;
const RUST_SHORT_FLAGS: RegExp = /^-([hrwy]*)(?:([CF])(.*))?$/;
export const JS_EMPTY_STRING_OPTIONS: ReadonlySet<string> = new Set([
  '--reporter',
  '--pack-destination',
  '--out'
]);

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
    // Like "-r" and "-w", an attached value, including an empty one, enables the flag unless it is exactly "false".
    if (option.startsWith('--')) {
      if (name.length >= 3 && 'recursive'.startsWith(name)) return { name: 'flags', flags: 'r', value };
      if (name.length >= 11 && 'workspace-root'.startsWith(name)) return { name: 'flags', flags: 'w', value };
    }
    if (major <= 10 && name === 'config.prefix' && value !== undefined) return { name, value };
  }
  const cluster: RegExpExecArray | null =
    major >= 12
      ? RUST_SHORT_FLAGS.exec(arg)
      : (major >= 11 ? JS_SHORT_FLAGS_WITH_YES : JS_SHORT_FLAGS).exec(option);
  if (cluster?.[2]) {
    return {
      name: cluster[2] === 'C' ? 'dir' : 'filter',
      flags: cluster[1],
      value: major < 12 ? value : cluster[3] ? cluster[3].replace(/^=/, '') : undefined
    };
  }
  if (cluster?.[1] && (value === undefined || major < 12)) {
    // JS PNPM also reads a value attached to a flag cluster, e.g. "-r=false".
    return { name: 'flags', flags: cluster[1], value };
  }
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
      } else if (option?.name !== 'flags' && !JS_EMPTY_STRING_OPTIONS.has(name)) {
        break;
      }
      arg = arg.slice(equals + 1);
      option = getPnpmWorkspaceOption(arg, major);
      flags += option?.flags ?? '';
    }
  }
  return { arg, option, flags, emptyDir };
}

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
  'fetch',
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
  'la',
  'list',
  'll',
  'ls',
  'outdated',
  // Like the queries, these never install dependencies or run their builds, only the project's own
  // lifecycle scripts. They print PNPM's help instead of running a project script of the same name.
  'pack',
  'peers',
  'publish',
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

function isPnpmFlag(arg: string): boolean {
  return PNPM_FLAGS.has(arg.replace(/^--no-/, '--').replace(/=(?:true|false)$/, ''));
}

function takesSeparateFlagValue(arg: string, next: string | undefined, version: string): boolean {
  // JS PNPM consumes optional boolean and color values. On Rust PNPM these can be script names.
  const major: number = parseInt(version, 10);
  if (major >= 12 || arg.includes('=')) return false;
  // Both silent shorthands expand to --reporter=silent, not a boolean option.
  if (next === 'true' || next === 'false') return arg !== '-s' && arg !== '--silent';
  return (
    (arg === '--color' || arg === '--no-color') &&
    (next === 'always' || (major === 11 && (next === 'auto' || next === 'never')))
  );
}

function takesPrefixValue(arg: string, version: string): boolean {
  // Earlier JS versions can dispatch `2` instead of `run` in `m --workspace-concurrency 2 run ...`.
  return (
    PNPM_OPTIONS_WITH_VALUE.has(arg) && (arg !== '--workspace-concurrency' || semver.gte(version, '11.29.0'))
  );
}

function isInformationalFlag(arg: string, version: string, allowVersion: boolean): boolean {
  if (parseInt(version, 10) >= 12) {
    // Rust PNPM accepts -v at the top level but not after a command such as `rebuild`.
    return /^(-h[hv]*|--help)$/.test(arg) || (allowVersion && /^(-v[hv]*|--version)$/.test(arg));
  }
  return /^(-[hH?v]+|--(help|usage|version)(=true)?)$/.test(arg);
}

function isHelpFlag(arg: string, version: string): boolean {
  return parseInt(version, 10) >= 12
    ? /^(-h[hv]*|--help)$/.test(arg)
    : /^(-[hH?v]*[hH?][hH?v]*|--(help|usage)(=true)?)$/.test(arg);
}

/**
 * JS PNPM reads `-h false` as turning help off, and the last of repeated flags wins. PNPM 9-10 then run
 * the script in `-h false task`. Rather than model every way a later option can reset the flag, only trust
 * it when plain words or known safe flags follow. Rust PNPM acts on the first informational flag.
 */
function isFinalFlag(args: readonly string[], index: number, version: string): boolean {
  return (
    parseInt(version, 10) >= 12 ||
    args
      .slice(index + 1)
      .every((arg) => (arg.startsWith('-') ? FLAGS_KEEPING_HELP.has(arg) : arg !== 'true' && arg !== 'false'))
  );
}

/** PNPM prints help for a leading help flag such as `--help add` without running the command, even a script. */
export function isPnpmLeadingHelpRequest(args: readonly string[], version: string): boolean {
  return isHelpFlag(args[0], version) && isFinalFlag(args, 0, version);
}

/**
 * Whether PNPM runs the command as a script, including "exec" and "test". Before PNPM introduced a verb it could
 * be a project script, even with a trailing --help.
 */
export function isScript(command: string, version: string): boolean {
  if (command === 'approve' || command === 'permissions') return semver.lt(version, '12.11.0');
  if (command === 'pm' || command === 'with') return parseInt(version, 10) < 11;
  return (
    command !== PACK_COMMAND &&
    !DISPATCH_COMMANDS.has(command) &&
    !MUTATING_COMMANDS.has(command) &&
    !QUERY_COMMANDS.has(command)
  );
}

// Checked with PNPM 12.31: these commands resolve dependencies, which prunes the unused patches of a section that
// is set to prune them. A frozen command such as "rebuild" fails instead, and one that only reads does nothing.
// "unlink" (also "dislink") installs again whenever there are overrides to remove, and otherwise does nothing.
const PATCH_PRUNING_COMMANDS: ReadonlySet<string> = new Set([
  'link',
  'ln',
  'unlink',
  'dislink',
  'remove',
  'rm',
  'uninstall',
  'un',
  'uni',
  'dedupe',
  'prune'
]);

// Commands that PNPM 12.31 runs without resolving dependencies, although they are not known here.
const NON_PRUNING_COMMANDS: ReadonlySet<string> = new Set(['licenses', 'publish']);

/**
 * Whether the command may prune unused patches. It is in addition to "update" and the commands that save patches.
 * A script, including "exec" and "test", first verifies the installation, which PNPM may update.
 */
export function mayPrunePatchesOfPnpmCommand(command: string, version: string): boolean {
  return (
    PATCH_PRUNING_COMMANDS.has(command) || (isScript(command, version) && !NON_PRUNING_COMMANDS.has(command))
  );
}

function getUnresolvedCommandMessage(command: string): string {
  return (
    `Cannot determine how to check "${command}"; put each command before its options, e.g. ` +
    `"rush-pnpm ${command} ..."` +
    (PROGRAM_COMMANDS.has(command) ? '' : ` or, to run a script, "rush-pnpm m run --parallel ${command}"`)
  );
}

interface IPackPrefixOption {
  /** How many words after the option it consumes. */
  length: number;
  /** Whether only "pack" reads the option with a value, so that another command may read the word as the verb. */
  onlyPack: boolean;
}

/**
 * Returns how PNPM reads the option, or undefined if it is not an option that only pack interprets before
 * the verb: a directory, a clustered filter or flags, or "-C=x" and "--prefix=x".
 */
function getPackPrefixOption(
  arg: string,
  next: string | undefined,
  version: string
): IPackPrefixOption | undefined {
  const major: number = parseInt(version, 10);
  const { arg: name, option } = getPnpmWorkspaceArgument(arg, major, true);
  // PNPM can reinterpret a value such as "-C" as another option, or "=--" as a separator.
  // Only a definite value is skipped; ambiguous operands are left to the unresolved-command check.
  const takesValue: boolean = takesPrefixValue(name, version);
  if (
    (takesValue || (option && option.name !== 'flags' && option.value === undefined)) &&
    (PNPM_SEPARATOR.test(next ?? '') || !next?.startsWith('-') || next === '-')
  ) {
    if (PNPM_SEPARATOR.test(next ?? '')) return { length: 0, onlyPack: false };
    if (takesValue) return { length: 1, onlyPack: false };
    // Only pack reads a cluster such as "-rC" as an option with a value, and another command may not.
    // A synchronized command that only such an option would consume could instead be the dispatched command.
    return next !== undefined && isSyncedPnpmCommand(next) ? undefined : { length: 1, onlyPack: true };
  }
  // JS PNPM reads a following "true" or "false" as the value of a boolean option, so it is not the
  // verb, unless the cluster already has an attached value. A cluster takes the value of its last flag,
  // but -s, -d and -q expand to "--loglevel <level>".
  if (
    major < 12 &&
    (next === 'true' || next === 'false') &&
    (name === '--yes' ||
      (option?.name === 'flags' && option.value === undefined && !/[sdq]$/.test(option.flags ?? '')))
  ) {
    return { length: 1, onlyPack: false };
  }
  if (
    (option?.value !== undefined && !option.value.startsWith('-')) ||
    option?.name === 'flags' ||
    name === '--yes' ||
    (major < 12 && (option?.name === 'dir' || name === '--reporter'))
  ) {
    return { length: 0, onlyPack: false };
  }
}

/** Resolve nested dispatch prefixes without changing the arguments passed to PNPM. */
export function getPnpmCommandIndex(args: readonly string[], pnpmVersion: string): number {
  // Only pack interprets clustered filters and directory options here. Those that could consume the
  // dispatched command of a synchronized command stay ambiguous, but a name that is only an argument of
  // "pack", e.g. "--pack-destination update", is not a command.
  const packSyntax: boolean = args.includes(PACK_COMMAND);
  let expectVersion: boolean = false;
  let otherVersion: string | undefined;
  let separated: boolean = false;
  // Whether an option that only "pack" reads with a value consumed a word, which another command could read as
  // the verb, so that the dispatched command is not what it seems.
  let consumedByPackOnlyOption: boolean = false;
  for (let i: number = 0; i < args.length; i++) {
    const arg: string = args[i];
    const next: string | undefined = args[i + 1];
    const packOption: IPackPrefixOption | undefined =
      !separated && packSyntax && arg.startsWith('-')
        ? getPackPrefixOption(arg, next, pnpmVersion)
        : undefined;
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
        // The guard of "pack" checks the arguments as the configured version reads them, and another version
        // reads them differently, for example a directory operand.
        if (otherVersion && (!QUERY_COMMANDS.has(arg) || arg === PACK_COMMAND)) {
          throw new Error(
            `Rush checks "${arg}" only for PNPM ${pnpmVersion}; remove "with ${otherVersion}".`
          );
        }
        // Another command reads the word that the option consumed as the verb, so that command could run instead
        // of this one, and Rush would check the wrong one.
        if (consumedByPackOnlyOption && isSyncedPnpmCommand(arg)) {
          throw new Error(getUnresolvedCommandMessage(arg));
        }
        return i;
      }
    } else if (packOption) {
      consumedByPackOnlyOption ||= packOption.onlyPack;
      i += packOption.length;
    } else if (!separated && takesPrefixValue(arg, pnpmVersion) && next && !next.startsWith('-')) {
      i++;
    } else if (!separated && isPnpmFlag(arg)) {
      if (takesSeparateFlagValue(arg, next, pnpmVersion)) i++;
    } else if (!separated && isInformationalFlag(arg, pnpmVersion, true)) {
      // JS PNPM reads `m --help false install` as help=false, not as a `false` command.
      if (parseInt(pnpmVersion, 10) < 12 && (next === 'true' || next === 'false')) i++;
    } else if (separated || !(ATTACHED_OPTION.test(arg) || isAttachedFilter(arg, pnpmVersion))) {
      // An unknown option might consume the next word. Do not mistake a value for the verb, or
      // let PNPM run a later verb without its Rush checks and write-back. For programs we also
      // need to know whether a later option (e.g. `git -C`) belongs to PNPM or the program.
      // An unfamiliar option could also hide "pack", which must not reach the generated workspace.
      let program: string | undefined;
      for (const word of args.slice(i + 1)) {
        if (PROGRAM_COMMANDS.has(word)) program ??= word;
        if (word === PACK_COMMAND || MUTATING_COMMANDS.has(word) || (program && word.startsWith('-'))) {
          throw new Error(getUnresolvedCommandMessage(word === PACK_COMMAND ? word : (program ?? word)));
        }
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
  if (args.length === 1) return isInformationalFlag(command, version, true);
  const runHelp: boolean =
    (command === 'run' || command === 'run-script') &&
    args.length === commandIndex + 2 &&
    /^(-h|--help)$/.test(args[commandIndex + 1]);
  for (let i: number = 0; i < args.length; i++) {
    // `m --help run task` asks PNPM for help, but `m run task --help` runs the script.
    if (i === commandIndex && !runHelp && isScript(command, version)) return false;
    const arg: string = args[i];
    // `--` also applies before the verb in `m -- approve-builds pkg --help`. JS PNPM can split
    // `--reporter=--loglevel` and consume the following help flag as an option value.
    if (PNPM_SEPARATOR.test(arg) || arg.includes('=-')) return false;
    if (PNPM_OPTIONS_WITH_VALUE.has(arg)) {
      if (args[i + 1]?.startsWith('-')) return false;
      i++;
    } else if (
      isInformationalFlag(arg, version, i < commandIndex || command === 'pm' || command === 'with')
    ) {
      return (i === args.length - 1 || i < commandIndex) && isFinalFlag(args, i, version);
    } else if (
      arg.startsWith('-') &&
      !isPnpmFlag(arg) &&
      !ATTACHED_OPTION.test(arg) &&
      !isAttachedFilter(arg, version)
    ) {
      return false;
    }
  }
  return false;
}

/**
 * Whether the arguments are exactly "dedupe --check", which only reports whether deduplication would change
 * the lockfile instead of installing.
 */
export function isDedupeCheck(args: readonly string[], commandIndex: number): boolean {
  return (
    args[commandIndex] === 'dedupe' &&
    args.length === commandIndex + 2 &&
    args[commandIndex + 1] === '--check' &&
    !args.some((arg) => PNPM_SEPARATOR.test(arg))
  );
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
    command === PACK_COMMAND ||
    (command === 'permissions' && !forwardsArgs) || // Native `permissions approve` was rejected during validation.
    isDedupeCheck(args, commandIndex)
  ) {
    return undefined;
  }
  // Even a bare script name can cause PNPM to install missing dependencies first. Check the
  // environment, but don't interpret e.g. `exec git -C ...` as a PNPM directory change.
  const end: number = separator < 0 ? args.length : separator;
  if (!forwardsArgs) return args.slice(0, end);
  let i: number = Math.min(commandIndex + 1, end);
  if (PROGRAM_COMMANDS.has(command)) {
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
        (!isPnpmFlag(arg) || takesSeparateFlagValue(arg, next, version))
      ) {
        i++;
      }
    }
  }
  return args.slice(0, i);
}
