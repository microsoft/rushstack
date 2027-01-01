// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import { isPnpmBlanketBuildOption, isPnpmDirectoryOption } from '../logic/pnpm/PnpmBuildPolicy';
import { PNPM_OPTIONS_WITH_VALUE, PNPM_SEPARATOR } from './RushPnpmCommandLineArguments';

const APPROVAL_OPTIONS_WITH_VALUE: ReadonlySet<string> = new Set([
  ...PNPM_OPTIONS_WITH_VALUE,
  '--store-dir',
  '--state-dir',
  '--registry'
]);

const APPROVAL_POLICY_OPTIONS: ReadonlySet<string> = new Set([
  'envfile',
  'location',
  'workspacedir',
  'workspaceprefix',
  'userconfig',
  'globalconfig',
  'lockfiledir',
  'sharedworkspacelockfile',
  'modulesdir',
  'settingsdir',
  'pnpmfile',
  'globalpnpmfile',
  'ignorepnpmfile',
  'configdependencies',
  'include',
  'allowbuilds',
  'onlybuiltdependencies',
  'onlybuiltdependenciesfile',
  'ignoredbuiltdependencies',
  'neverbuiltdependencies',
  'permissions',
  'ignorescripts',
  'ignoredepscripts'
]);

/** Return the packages that `approve-builds` may approve, rejecting options that change its context. */
export function getApprovalOperands(
  args: readonly string[],
  commandIndex: number,
  version: string
): { operands: string[]; mayPrompt: boolean } {
  const operands: string[] = [];
  let mayPrompt: boolean = true;
  let ambiguous: boolean = false;
  for (let i: number = 0; i < args.length; i++) {
    const arg: string = args[i];
    if (PNPM_SEPARATOR.test(arg)) {
      operands.push(...args.slice(Math.max(i, commandIndex) + 1));
      mayPrompt &&= operands.length === 0;
      break;
    }
    if (!arg.startsWith('-')) {
      if (i <= commandIndex) continue;
      operands.push(arg);
      mayPrompt &&= ambiguous || arg === 'true' || arg === 'false';
      ambiguous = false;
      continue;
    }
    const option: string = arg.split('=', 1)[0];
    const value: string = arg.slice(option.length + 1);
    // PNPM's JS parser expands abbreviated options and clusters of short flags with any number of
    // leading dashes, renames prefix to dir, and can parse an attached value as another option.
    let name: string = option.replace(/^-+(?:no-)*(?:config\.)?(?:no-)*/i, '');
    // PNPM 12 reads the rest of a short option cluster after F as the filter, e.g. "-Fswr" filters "swr".
    const filter: boolean = parseInt(version, 10) >= 12 && /^-[sdLrqhH?vflpgSDPEOwiy]*F./.test(option);
    if (filter) name = name.slice(0, name.indexOf('F'));
    const key: string = name.split(/[.[]/, 1)[0].replace(/[-_]/g, '').toLowerCase();
    if (
      /^-[^\d]/.test(value) ||
      isPnpmDirectoryOption(option) ||
      isPnpmBlanketBuildOption(option) ||
      (/^[sdLrqhH?vflpgSDPEOCwiFy]+$/.test(name) && /[gw]/.test(name)) ||
      (key.length > 1 &&
        ['global', 'workspaceroot', 'workspacepackages', 'ignoreworkspace'].some((flag) =>
          flag.startsWith(key)
        )) ||
      ['lockfile', 'shrinkwrap'].some(
        (prefix) => key.startsWith(prefix) && `${prefix}directory`.startsWith(key)
      ) ||
      APPROVAL_POLICY_OPTIONS.has(key) ||
      APPROVAL_POLICY_OPTIONS.has(name.toLowerCase().replace(/[^a-z]/g, ''))
    ) {
      throw new Error(
        `The "${option}" option can change the workspace or its build policy. ` +
          'Run "rush-pnpm approve-builds" without this option and use the selected subspace configuration.'
      );
    }
    // Prefix options such as `m -C other` apply to PNPM, but their values aren't package names.
    if (i < commandIndex) continue;
    // For example, PNPM 11 treats "--yes=probe" as an approval of "probe".
    if (
      value &&
      value !== 'true' &&
      value !== 'false' &&
      !APPROVAL_OPTIONS_WITH_VALUE.has(option) &&
      !/^-+config\./.test(option)
    ) {
      operands.push(value);
    }
    if (APPROVAL_OPTIONS_WITH_VALUE.has(arg) && !ambiguous && !args[i + 1]?.startsWith('-')) {
      i++;
    } else {
      // A value after an unfamiliar option or "--loglevel --reporter" may be an operand, but
      // it might also be consumed, leaving PNPM to approve the pending list.
      ambiguous =
        !filter && !arg.includes('=') && !['--yes', '-y', '--silent', '--no-color', '--stream'].includes(arg);
    }
  }
  return { operands, mayPrompt };
}
