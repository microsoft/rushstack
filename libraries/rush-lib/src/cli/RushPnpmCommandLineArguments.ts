// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import * as semver from 'semver';

const PERMISSIONS_MIN_VERSION: string = '12.11.0';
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

/** Commands that Rush forwards without any special handling or warning. */
export const KNOWN_SAFE_COMMANDS: ReadonlySet<string> = new Set([
  'audit',
  'exec',
  'ignored-builds',
  'list',
  'ls',
  'outdated',
  'pack',
  'peers',
  'prune',
  'publish',
  'rebuild',
  'rb',
  'root',
  'run',
  'run-script',
  'start',
  'store',
  'test',
  't',
  'why'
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

function addDefaultRecursiveFlagIfNeeded(commandName: string, args: string[]): void {
  if (
    (commandName === 'outdated' || commandName === 'why') &&
    !args.some((arg) => arg === '-r' || arg === '--recursive' || arg.startsWith('--recursive=')) &&
    !args.some((arg) => arg === '-g' || arg === '--global' || arg.startsWith('--global='))
  ) {
    args.splice(1, 0, '--recursive');
  }
}

// PNPM 12 reads the rest of a short option cluster after F as the filter, e.g. "-rFapp".
export function isAttachedFilter(arg: string, version: string): boolean {
  return parseInt(version, 10) >= 12 && /^-[sdLrqhH?vflpgSDPEOwiy]*F./.test(arg);
}

function getVerificationOption(arg: string, version: string): { key: string; value: string } | undefined {
  const match: RegExpExecArray | null = /^--config\.([^=]+)=(error|false|warn|install|prompt)$/.exec(arg);
  if (!match) return undefined;
  const [, key, value] = match;
  const rust: boolean = parseInt(version, 10) >= 12;
  const words: string = key.replace(/([a-z])([A-Z])/g, '$1-$2');
  const normalized: string = words.replace(rust ? /[^a-z0-9]+/gi : /[._-]+/g, '-').toLowerCase();
  if (normalized === 'verify-deps-before-run') return { key: rust ? normalized : key, value };
}

/** Only apply a verification override that precedes the first possible program name. */
export function getPnpmVerificationMode(
  args: readonly string[],
  commandIndex: number,
  version: string
): string | undefined {
  const major: number = parseInt(version, 10);
  if (major < 10) return undefined;
  // JS PNPM groups repeated spellings into arrays (no matching mode) before normalizing keys.
  // Rust PNPM normalizes the key first and uses the last value.
  const options: Map<string, string> = new Map();
  for (const [index, arg] of args.entries()) {
    if (index > commandIndex && !arg.startsWith('-')) {
      // getPnpmBuildArgs checks possible option values for grants. They could instead be the
      // script name, so a later --config flag must not weaken the script's verification policy.
      const previous: string = args[index - 1];
      if (
        !PNPM_OPTIONS_WITH_VALUE.has(previous) &&
        !(isPnpmFlag(previous) && takesSeparateFlagValue(previous, arg, version))
      ) {
        break;
      }
    }
    const option: { key: string; value: string } | undefined = getVerificationOption(arg, version);
    if (option) options.set(option.key, major < 12 && options.has(option.key) ? 'false' : option.value);
  }
  const mode: string | undefined = Array.from(options.values()).pop();
  return mode === 'install' || mode === 'prompt' ? undefined : mode;
}

function isPnpmFlag(arg: string): boolean {
  return PNPM_FLAGS.has(arg.replace(/^--no-/, '--').replace(/=(?:true|false)$/, ''));
}

function takesSeparateFlagValue(arg: string, next: string | undefined, version: string | undefined): boolean {
  // JS PNPM consumes optional boolean and color values. Do not assume these are script names
  // unless the selected version is known to use the Rust parser.
  const major: number | undefined = version ? parseInt(version, 10) : undefined;
  if ((major !== undefined && major >= 12) || arg.includes('=')) return false;
  // Both silent shorthands expand to --reporter=silent, not a boolean option.
  if (next === 'true' || next === 'false') return arg !== '-s' && arg !== '--silent';
  return (
    (arg === '--color' || arg === '--no-color') &&
    (next === 'always' || ((major === undefined || major === 11) && (next === 'auto' || next === 'never')))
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

// Before PNPM introduced a verb it could be a project script, even with a trailing --help.
function isScript(command: string, version: string): boolean {
  if (command === 'approve' || command === 'permissions') return semver.lt(version, PERMISSIONS_MIN_VERSION);
  if (command === 'pm' || command === 'with') return parseInt(version, 10) < 11;
  return !DISPATCH_COMMANDS.has(command) && !MUTATING_COMMANDS.has(command) && !QUERY_COMMANDS.has(command);
}

function getPnpmParserVersion(selector: string): string | undefined {
  const exact: string | null = semver.valid(selector);
  if (exact) return exact;
  if (!semver.validRange(selector)) return undefined;
  // A range such as "^12" guarantees Rust option parsing, but not support for every PNPM 12 verb.
  const minimum: semver.SemVer | null = semver.minVersion(selector);
  return minimum && minimum.major >= 12 ? minimum.version : undefined;
}

interface IPnpmDispatch {
  withIndex: number;
  selectorIndex: number;
}

/** Resolve nested dispatch prefixes without changing the arguments passed to PNPM. */
function getPnpmCommandIndex(
  args: readonly string[],
  configuredVersion: string,
  dispatches: IPnpmDispatch[]
): number {
  let selectedVersion: string | undefined = configuredVersion;
  let withIndex: number | undefined;
  let separated: boolean = false;
  for (let i: number = 0; i < args.length; i++) {
    const pnpmVersion: string = selectedVersion ?? configuredVersion;
    const arg: string = args[i];
    const next: string | undefined = args[i + 1];
    if (DISPATCH_COMMANDS.has(arg)) {
      if (isScript(arg, pnpmVersion)) return i;
      if (arg === 'with') withIndex = i;
    } else if (PNPM_SEPARATOR.test(arg)) {
      separated = true;
    } else if (!arg.startsWith('-')) {
      if (withIndex !== undefined) {
        if (arg !== 'current') {
          dispatches.push({ withIndex, selectorIndex: i });
          selectedVersion = getPnpmParserVersion(arg);
        }
        withIndex = undefined;
      } else {
        return i;
      }
    } else if (!separated && takesPrefixValue(arg, pnpmVersion) && next && !next.startsWith('-')) {
      i++;
    } else if (!separated && isPnpmFlag(arg)) {
      if (takesSeparateFlagValue(arg, next, selectedVersion)) i++;
    } else if (!separated && isInformationalFlag(arg, pnpmVersion, true)) {
      // JS PNPM reads `m --help false install` as help=false, not as a `false` command.
      if ((!selectedVersion || parseInt(pnpmVersion, 10) < 12) && (next === 'true' || next === 'false')) i++;
    } else if (
      separated ||
      !(
        ATTACHED_OPTION.test(arg) ||
        isAttachedFilter(arg, pnpmVersion) ||
        getVerificationOption(arg, pnpmVersion)
      )
    ) {
      // An unknown option might consume the next word. Do not mistake a value for the verb, or
      // let PNPM run a later verb without its Rush checks and write-back. For programs we also
      // need to know whether a later option (e.g. `git -C`) belongs to PNPM or the program.
      let program: string | undefined;
      for (const word of args.slice(i + 1)) {
        if (PROGRAM_COMMANDS.has(word)) program ??= word;
        if (MUTATING_COMMANDS.has(word) || QUERY_COMMANDS.has(word) || (program && word.startsWith('-'))) {
          const command: string = program ?? word;
          throw new Error(
            `Cannot determine how to check "${command}"; put the command first: rush-pnpm ${command} ...`
          );
        }
      }
      return 0;
    }
  }
  return 0;
}

function maySupportApproval(selector: string, since: string): boolean {
  if (semver.valid(selector)) return semver.gte(selector, since);
  // A tag or range could select a writer unless every matching version predates the verb.
  return !semver.validRange(selector) || !semver.subset(selector, `<${since}`);
}

export function isPnpmPermissionApproval(args: readonly string[], index: number, selector: string): boolean {
  return (
    (args[index] === 'approve' ||
      (args[index] === 'permissions' &&
        args.includes('approve', index + 1) &&
        !['list', 'ls', 'help'].includes(args[index + 1]))) &&
    maySupportApproval(selector, PERMISSIONS_MIN_VERSION)
  );
}

/** Resolve just the verb: skipping checks must not rewrite arguments such as `why approve-builds`. */
export function isPnpmApprovalRequest(args: readonly string[], version: string): boolean {
  const canDispatch: boolean = parseInt(version, 10) >= 11 && args.includes('with');
  if (
    !(args.includes('approve-builds') && semver.gte(version, '10.1.0')) &&
    !(args.includes('approve') && (canDispatch || semver.gte(version, PERMISSIONS_MIN_VERSION)))
  ) {
    return false;
  }
  const dispatches: IPnpmDispatch[] = [];
  const commandIndex: number = getPnpmCommandIndex(args, version, dispatches);
  let selector: string = version;
  let start: number = 0;
  for (const { withIndex, selectorIndex } of dispatches) {
    // "with" forwards only the arguments after the selector. A launcher's "--help false"
    // must not be interpreted as a child help flag by a different PNPM parser.
    const launcher: string | undefined = getPnpmParserVersion(selector);
    if (
      launcher &&
      isPnpmInformationalRequest(args.slice(start, selectorIndex), withIndex - start, launcher)
    ) {
      return false;
    }
    selector = args[selectorIndex];
    start = selectorIndex + 1;
  }
  const childArgs: readonly string[] = start ? args.slice(start) : args;
  const index: number = commandIndex - start;
  if (isPnpmPermissionApproval(childArgs, index, selector)) {
    // Only versions with native permissions can write approvals. Earlier versions in the same
    // range forward --help to a script, which is also safe to pass through unchanged.
    return !isPnpmInformationalRequest(childArgs, index, PERMISSIONS_MIN_VERSION);
  }
  if (childArgs[index] !== 'approve-builds' || !maySupportApproval(selector, '10.1.0')) return false;
  const selected: string | undefined = getPnpmParserVersion(selector);
  return !selected || !isPnpmInformationalRequest(childArgs, index, selected);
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

// Before the other queries, PNPM 12 installs missing config dependencies and updates the lockfile.
const QUERIES_WITHOUT_CONFIG_DEPENDENCIES: ReadonlySet<string> = new Set([
  'bin',
  'config',
  'help',
  'ignored-builds',
  'info',
  'root',
  'store',
  'view'
]);

export interface IPnpmQuery {
  args: readonly string[];
  lock: 'always' | 'ifConfigDependencies' | 'never';
  /** Both the launcher and a version selected by "with" can install before running the query. */
  versions?: ReadonlySet<string>;
}

export function parsePnpmCommand(
  args: string[],
  version: string
): { commandIndex: number; commandName: string | undefined; query: IPnpmQuery | undefined } {
  const dispatches: IPnpmDispatch[] = [];
  const commandIndex: number = getPnpmCommandIndex(args, version, dispatches);
  const dispatchedVersions: string[] = dispatches.map(({ selectorIndex }) => args[selectorIndex]);
  const otherVersion: string | undefined = dispatchedVersions.find((selector) => selector !== version);
  if (commandIndex && otherVersion && !QUERY_COMMANDS.has(args[commandIndex])) {
    throw new Error(
      `Rush checks "${args[commandIndex]}" only for PNPM ${version}; remove "with ${otherVersion}".`
    );
  }
  const commandName: string | undefined = isPnpmInformationalRequest(args, commandIndex, version)
    ? undefined
    : args[commandIndex];
  if (commandName && !commandIndex) addDefaultRecursiveFlagIfNeeded(commandName, args);
  const query: IPnpmQuery | undefined = getPnpmQuery(
    commandName,
    args,
    version,
    commandIndex,
    dispatchedVersions
  );
  return { commandIndex, commandName, query };
}

export function isPnpmConfigRead(args: readonly string[], commandIndex: number): boolean {
  if (args[commandIndex] !== 'config') return false;
  for (let i: number = commandIndex + 1; i < args.length; i++) {
    const arg: string = args[i];
    if (arg === '--location' || PNPM_OPTIONS_WITH_VALUE.has(arg)) i++;
    else if (arg === 'get' || arg === 'list') return true;
    else if (arg === 'set' || arg === 'delete') return false;
  }
  return false;
}

/** JS PNPM can install config dependencies and load pnpmfiles even before printing help. */
export function getPnpmQuery(
  command: string | undefined,
  args: readonly string[],
  version: string,
  commandIndex: number = 0,
  dispatchedVersions?: readonly string[]
): IPnpmQuery | undefined {
  if (command && !QUERY_COMMANDS.has(command)) return undefined;
  if (dispatchedVersions?.length) {
    // Options passed to the inner command do not isolate the launcher, even with the same exact version.
    for (const selector of dispatchedVersions) {
      if (!semver.valid(selector)) {
        throw new Error(
          `Rush cannot check the build policy for "with ${selector}". Use an exact PNPM version or "with current".`
        );
      }
    }
    return { args, lock: 'always', versions: new Set([version, ...dispatchedVersions]) };
  }
  const major: number = parseInt(version, 10);
  if (major < 10) return undefined;
  // A separator before the verb can turn the query into a program, e.g. "with current -- config list".
  if (args.slice(0, commandIndex).some((arg) => PNPM_SEPARATOR.test(arg))) return { args, lock: 'always' };
  if (major >= 12) {
    return command && !QUERIES_WITHOUT_CONFIG_DEPENDENCIES.has(command)
      ? { args, lock: 'ifConfigDependencies' }
      : undefined;
  }
  // "config get" and "config list" would report Rush's isolation options as the user's settings.
  if (command && isPnpmConfigRead(args, commandIndex)) return { args, lock: 'always' };
  // "pack" and "publish" need beforePacking hooks. PNPM 10 ignores the isolation options for help flags.
  if (
    !command ||
    command === 'pack' ||
    command === 'publish' ||
    args.some((arg) => isHelpFlag(arg, version))
  ) {
    return { args, lock: 'ifConfigDependencies' };
  }
  const separator: number = args.findIndex((arg) => PNPM_SEPARATOR.test(arg));
  const end: number = separator < 0 ? args.length : separator;
  const options: string[] = ['--config.ignore-pnpmfile=true', '--config.config-dependencies='];
  return { args: [...args.slice(0, end), ...options, ...args.slice(end)], lock: 'never' };
}
