// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import * as path from 'node:path';

import { AlreadyReportedError } from '@rushstack/node-core-library';
import { Colorize, type ITerminal, PrintUtilities } from '@rushstack/terminal';

import type { RushConfiguration } from '../api/RushConfiguration';
import type { Subspace } from '../api/Subspace';
import { RushConstants } from '../logic/RushConstants';
import { isDedupeCheck, PNPM_OPTIONS_WITH_VALUE, PNPM_SEPARATOR } from './RushPnpmCommandLineArguments';
import { checkApprovalInputs, checkCanApproveBuildsAsync } from './RushPnpmApproveBuildsUtilities';
import type { IApprovalInputs } from './RushPnpmBuildDecisions';

export const RUSH_SKIP_CHECKS_PARAMETER: string = '--rush-skip-checks';
export const BYPASS_NOTICE: string = `To bypass this check, add "${RUSH_SKIP_CHECKS_PARAMETER}" as the very first command line option.`;

export interface IPnpmCommandChecksOptions {
  commandName: string;
  pnpmArgs: string[];
  commandIndex: number;
  rushConfiguration: RushConfiguration;
  subspace: Subspace;
  terminal: ITerminal;
  approvalInputs: IApprovalInputs | undefined;
}

/**
 * Rejects or warns about the "rush-pnpm" commands that are known not to work in Rush's environment.
 *
 * @returns the patches that "pnpm patch-remove" will remove, when PNPM 10 needs them checked afterwards
 */
export async function checkPnpmCommandAsync(
  options: IPnpmCommandChecksOptions
): Promise<Set<string> | undefined> {
  const { commandName, pnpmArgs, commandIndex, rushConfiguration, subspace, terminal, approvalInputs } =
    options;
  const version: string = rushConfiguration.packageManagerToolVersion;
  let pnpm10PatchRemovalTargets: Set<string> | undefined;

  // Warn about commands known not to work
  /* eslint-disable no-fallthrough */
  switch (commandName) {
    // Blocked
    case 'import': {
      terminal.writeErrorLine(
        PrintUtilities.wrapWords(
          `Error: The "pnpm ${commandName}" command is known to be incompatible with Rush's environment.`
        ) + '\n'
      );
      terminal.writeLine(Colorize.cyan(BYPASS_NOTICE));
      throw new AlreadyReportedError();
    }

    // Show warning for install commands
    case 'add':
    case 'install':
    /* synonym */
    case 'i':
    case 'install-test':
    /* synonym */
    case 'it':
    // PNPM 11 and newer remove node_modules and install again
    case 'clean-install':
    /* synonyms */
    case 'install-clean':
    case 'ic':
    case 'ci': {
      terminal.writeErrorLine(
        PrintUtilities.wrapWords(
          `Error: The "pnpm ${commandName}" command is incompatible with Rush's environment.` +
            ` Use the "rush install" or "rush update" commands instead.`
        ) + '\n'
      );
      terminal.writeLine(Colorize.cyan(BYPASS_NOTICE));
      throw new AlreadyReportedError();
    }

    // Show warning
    case 'dedupe':
    // Rewrites node_modules/.modules.yaml and the virtual store
    case 'fetch':
    case 'link':
    /* synonym */
    case 'ln':
    case 'remove':
    /* synonym */
    case 'rm':
    case 'unlink':
    case 'update':
    case 'upgrade':
    /* synonym */
    case 'up': {
      // Only "dedupe --check" leaves the generated lockfile and installation alone.
      if (isDedupeCheck(pnpmArgs, commandIndex)) break;
      terminal.writeWarningLine(
        PrintUtilities.wrapWords(
          `Warning: The "pnpm ${commandName}" command makes changes that may invalidate Rush's workspace state.`
        ) + '\n'
      );
      terminal.writeWarningLine(`==> Consider running "rush install" or "rush update" afterwards.\n`);
      break;
    }

    // Know safe after validation
    case 'patch': {
      const semver: typeof import('semver') = await import('semver');
      /**
       * If you were to accidentally attempt to use rush-pnpm patch with a pnpmVersion < 7.4.0, pnpm patch may fallback to the system patch command.
       * For instance, /usr/bin/patch which may just hangs forever
       * So, erroring out the command if the pnpm version is < 7.4.0
       */
      if (semver.lt(rushConfiguration.packageManagerToolVersion, '7.4.0')) {
        terminal.writeErrorLine(
          PrintUtilities.wrapWords(
            `Error: The "pnpm patch" command is added after pnpm@7.4.0.` +
              ` Please update "pnpmVersion" >= 7.4.0 in ${RushConstants.rushJsonFilename} file and run "rush update" to use this command.`
          ) + '\n'
        );
        throw new AlreadyReportedError();
      }
      break;
    }
    case 'patch-commit': {
      const pnpmOptionsJsonFilename: string = path.join(
        rushConfiguration.commonRushConfigFolder,
        RushConstants.pnpmConfigFilename
      );
      if (rushConfiguration.rushConfigurationJson.pnpmOptions) {
        terminal.writeErrorLine(
          PrintUtilities.wrapWords(
            `Error: The "pnpm patch-commit" command is incompatible with specifying "pnpmOptions" in ${RushConstants.rushJsonFilename} file.` +
              ` Please move the content of "pnpmOptions" in ${RushConstants.rushJsonFilename} file to ${pnpmOptionsJsonFilename}`
          ) + '\n'
        );
        throw new AlreadyReportedError();
      }
      // Rush copies the patches that PNPM writes to its generated folder into the subspace's patches folder.
      const separator: number = pnpmArgs.findIndex((arg) => PNPM_SEPARATOR.test(arg));
      const patchesDirOption: string | undefined = (
        separator < 0 ? pnpmArgs : pnpmArgs.slice(0, separator)
      ).find((arg) => {
        if (!arg.startsWith('--')) return false;
        const name: string = arg
          .slice(2)
          .split('=', 1)[0]
          .toLowerCase()
          .replace(/^config\./, '');
        // Older PNPM versions also accept abbreviations of long option names.
        return name === 'patchesdir' || (name.length >= 3 && 'patches-dir'.startsWith(name));
      });
      if (patchesDirOption) {
        terminal.writeErrorLine(
          PrintUtilities.wrapWords(
            `Error: The "${patchesDirOption}" option is not supported by "rush-pnpm patch-commit".` +
              ` Rush saves patches in this folder: ${subspace.getSubspacePnpmPatchesFolderPath()}`
          ) + '\n'
        );
        throw new AlreadyReportedError();
      }
      break;
    }
    case 'patch-remove': {
      const semver: typeof import('semver') = await import('semver');
      /**
       * The "patch-remove" command was introduced in pnpm version 8.5.0
       */
      if (semver.lt(rushConfiguration.packageManagerToolVersion, '8.5.0')) {
        terminal.writeErrorLine(
          PrintUtilities.wrapWords(
            `Error: The "pnpm patch-remove" command is added after pnpm@8.5.0.` +
              ` Please update "pnpmVersion" >= 8.5.0 in ${RushConstants.rushJsonFilename} file and run "rush update" to use this command.`
          ) + '\n'
        );
        throw new AlreadyReportedError();
      }
      if (semver.major(rushConfiguration.packageManagerToolVersion) === 10) {
        pnpm10PatchRemovalTargets = new Set(getPnpmOperands(pnpmArgs, commandIndex));
      }
      break;
    }
    case 'approve':
    case 'permissions': {
      if (
        (commandName === 'approve' ||
          (pnpmArgs.includes('approve', commandIndex + 1) &&
            !['list', 'ls', 'help'].includes(pnpmArgs[commandIndex + 1]))) &&
        (await import('semver')).gte(version, '12.11.0')
      ) {
        throw new Error(
          'This command writes permissions to generated files. Use "rush-pnpm approve-builds" for builds ' +
            'or edit "pnpmWorkspaceSettings.permissions" in pnpm-config.json and run "rush update".'
        );
      }
      break;
    }
    case 'approve-builds': {
      checkApprovalInputs(approvalInputs, rushConfiguration.rushJsonFile, 'before PNPM could start');
      const semver: typeof import('semver') = await import('semver');
      if (semver.lt(rushConfiguration.packageManagerToolVersion, '10.1.0')) {
        terminal.writeErrorLine(
          PrintUtilities.wrapWords(
            `Error: The "pnpm approve-builds" command is added after pnpm@10.1.0.` +
              ` Please update "pnpmVersion" >= 10.1.0 in ${RushConstants.rushJsonFilename} file and run "rush update" to use this command.`
          ) + '\n'
        );
        throw new AlreadyReportedError();
      }
      const pnpmOptionsJsonFilename: string = path.join(
        rushConfiguration.commonRushConfigFolder,
        RushConstants.pnpmConfigFilename
      );
      if (rushConfiguration.rushConfigurationJson.pnpmOptions) {
        terminal.writeErrorLine(
          PrintUtilities.wrapWords(
            `Error: The "pnpm approve-builds" command is incompatible with specifying "pnpmOptions" in ${RushConstants.rushJsonFilename} file.` +
              ` Please move the content of "pnpmOptions" in ${RushConstants.rushJsonFilename} file to ${pnpmOptionsJsonFilename}`
          ) + '\n'
        );
        throw new AlreadyReportedError();
      }
      // Reject before PNPM runs, because it would run the approved build scripts without Rush recording them
      await checkCanApproveBuildsAsync(subspace, rushConfiguration, semver, pnpmOptionsJsonFilename);
      break;
    }

    // Recognized commands that do not require special handling here
    case 'audit':
    case 'bin':
    case 'config':
    case 'exec':
    case 'help':
    case 'ignored-builds':
    case 'info':
    case 'licenses':
    case 'list':
    /* synonym */
    case 'la':
    case 'll':
    case 'ls':
    case 'outdated':
    case 'pack':
    case 'peers':
    case 'prune':
    case 'publish':
    case 'rebuild':
    /* synonym */
    case 'rb':
    case 'root':
    case 'run':
    case 'run-script':
    case 'start':
    case 'store':
    case 'test':
    /* synonym */
    case 't':
    case 'view':
    case 'why': {
      break;
    }

    // Unknown
    default: {
      terminal.writeErrorLine(
        PrintUtilities.wrapWords(
          `Error: The "pnpm ${commandName}" command has not been tested with Rush's environment. It may be incompatible.`
        ) + '\n'
      );
      terminal.writeLine(Colorize.cyan(BYPASS_NOTICE));
    }
  }
  /* eslint-enable no-fallthrough */
  return pnpm10PatchRemovalTargets;
}

/** Returns the arguments of a PNPM command that are not options or the values of options. */
export function getPnpmOperands(pnpmArgs: readonly string[], commandIndex: number): string[] {
  const operands: string[] = [];
  for (let i: number = commandIndex + 1; i < pnpmArgs.length; i++) {
    const arg: string = pnpmArgs[i];
    if (PNPM_OPTIONS_WITH_VALUE.has(arg)) {
      i++;
    } else if (!arg.startsWith('-')) {
      operands.push(arg);
    }
  }
  return operands;
}
