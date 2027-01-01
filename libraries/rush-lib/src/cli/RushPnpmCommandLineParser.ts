// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import * as path from 'node:path';
import { utimes } from 'node:fs/promises';

import {
  AlreadyReportedError,
  EnvironmentMap,
  FileConstants,
  FileSystem,
  JsonFile,
  type JsonObject,
  Objects,
  Path
} from '@rushstack/node-core-library';
import {
  Colorize,
  ConsoleTerminalProvider,
  type ITerminal,
  type ITerminalProvider,
  Terminal,
  PrintUtilities
} from '@rushstack/terminal';

import { RushConfiguration } from '../api/RushConfiguration';
import { NodeJsCompatibility } from '../logic/NodeJsCompatibility';
import { RushConstants } from '../logic/RushConstants';
import { RushGlobalFolder } from '../api/RushGlobalFolder';
import { PurgeManager } from '../logic/PurgeManager';
import { acquireRepositoryLockAsync } from '../logic/RepositoryLockWait';
import {
  clearPhasedCommandEnvironment,
  hasActivePhasedCommandAsync,
  takePhasedCommandTurnAsync
} from '../logic/operations/PhasedCommandLock';
import type { IBuiltInPluginConfiguration } from '../pluginFramework/PluginLoader/BuiltInPluginLoader';
import type { BaseInstallManager } from '../logic/base/BaseInstallManager';
import type { IInstallManagerOptions } from '../logic/base/BaseInstallManagerTypes';
import { Utilities } from '../utilities/Utilities';
import { getNpmrcEnvironmentVariables, normalizePnpmEnvironmentVariables } from '../utilities/npmrcUtilities';
import { InstallHelpers } from '../logic/installManager/InstallHelpers';
import type { Subspace } from '../api/Subspace';
import {
  keepUnchangedPatchPaths,
  normalizePatchedDependencies,
  type PnpmBuildSetting,
  PnpmOptionsConfiguration
} from '../logic/pnpm/PnpmOptionsConfiguration';
import {
  getEffectiveAllowBuilds,
  getEffectivePatchedDependencies,
  getEffectivePnpmOptions,
  getOtherSubspacesSharingPnpmConfig,
  mayIncludePatchedDependencies,
  type PnpmCatalogs
} from '../logic/pnpm/EffectivePnpmOptions';
import { PnpmWorkspaceFile } from '../logic/pnpm/PnpmWorkspaceFile';
import { getYamlSetting } from '../logic/pnpm/PnpmLinkExclusion';
import { PNPM_WORKSPACE_YAML_FORMAT } from '../logic/pnpm/PnpmYamlCommon';
import {
  excludeRushWorkspaceFromPack,
  getPnpmWorkspaceArgument,
  PNPM_OPTIONS_WITH_VALUE,
  PNPM_SEPARATOR
} from './RushPnpmWorkspaceArguments';
import {
  applyWorkspaceCatalogChanges,
  checkPatchOverrides,
  checkPnpm10PatchRemovalAsync,
  deletePatchFilesAsync,
  getChangedProtectedPatchKeysAsync,
  getPatchFileHash,
  getPatchFileKey,
  getPnpmPatchRefreshFlag,
  getReferencedPatchFiles,
  invalidateInstallationAsync,
  type IRushPnpmRollback,
  keepIncludedPatchFilesAsync,
  markPnpmPatchRefreshPendingAsync,
  readPatchFilesAsync,
  readProtectedPatchFilesAsync,
  readRushPnpmRollbackAsync,
  readWorkspaceCatalogsAsync,
  recoverInterruptedPatchFilesAsync,
  reportIncludedPatchFiles,
  reportKeptPatchFiles,
  restoreProtectedPatchFilesAsync,
  restoreRushPnpmRollbackAsync,
  retireInterruptedCommandAsync,
  RUSH_PNPM_ROLLBACK_FILENAME,
  saveRushPnpmRollbackAsync,
  setRushPnpmLockOwner,
  tryReadFileAsync,
  wereBuildDecisionsSaved,
  withPhasedPackLockAsync,
  withRushPnpmLockAsync,
  writeFileAtomicallyAsync,
  writePatchFilesAsync
} from '../logic/pnpm/RushPnpmSyncState';
import { EnvironmentVariableNames } from '../api/EnvironmentConfiguration';
import { initializeDotEnv } from '../logic/dotenv';
import {
  type IApprovalContext,
  type IApprovalInputs,
  readApprovalInputs,
  type IBuildPolicySnapshot,
  type IBuildDecisions,
  type IUnsavedDecisions,
  getStringArray,
  getNeverBuiltDependenciesConflictMessage,
  getUnsavedDecisionsErrorAsync,
  getRestoredDecisionsWarning,
  getUnrestoredDecisionsWarning,
  getNewBuildDecisions,
  readBuildPolicySnapshotAsync,
  getApproveBuildsPnpmOptionsOrThrow,
  getBuildSettingsToUpdate,
  checkApprovalInputs,
  checkApprovalContext,
  getLegacyBuildDecisions,
  mergeAllowBuildsDecisions,
  checkCanSaveDecisions,
  checkApprovalCommandAsync,
  checkSavedApprovalEnvironmentAsync,
  checkCanApproveBuildsAsync,
  EMPTY_BUILD_POLICY_SNAPSHOT,
  getRuntimeSettingsAdviceAsync,
  readUnsavedDecisionsAsync
} from './RushPnpmApproveBuildsUtilities';

const RUSH_SKIP_CHECKS_PARAMETER: string = '--rush-skip-checks';
const RUSH_PNPM_RECURSIVE_DEFAULT_COMMANDS: Set<string> = new Set(['outdated', 'why']);
const RUSH_PNPM_DISPATCH_COMMANDS: Set<string> = new Set(['recursive', 'multi', 'm', 'pm', 'with']);
const RUSH_PNPM_CATALOG_COMMANDS: Set<string> = new Set(['update', 'up', 'upgrade']);
const INFORMATIONAL_FLAG: RegExp = /^(-[hH?v]+|--(help|usage|version)(=true)?)$/;
const RUSH_PNPM_SUBSPACE_CONFIG_COMMANDS: Set<string> = new Set([
  'patch-commit',
  'patch-remove',
  'approve-builds'
]);
function _isSyncedCommand(arg: string): boolean {
  return RUSH_PNPM_CATALOG_COMMANDS.has(arg) || RUSH_PNPM_SUBSPACE_CONFIG_COMMANDS.has(arg);
}
const PNPM_PREFIX_FLAGS: Set<string> = new Set([
  '--silent',
  '-s',
  '--recursive',
  '-r',
  '--no-color',
  '--stream',
  '-w',
  '--workspace-root'
]);
// PNPM writes a patch with the current time, so a patch with this modification time was not written.
const PATCH_WRITE_SENTINEL_TIME: number = Date.UTC(2000, 0, 1);

// Resolve dispatch prefixes without changing the arguments passed to PNPM.
function _getCommandIndex(args: readonly string[], pnpmVersion: string): number {
  const major: number = parseInt(pnpmVersion, 10);
  // Don't reinterpret ambiguous options when the dispatcher could invoke a synchronized command.
  const allowPackSyntax: boolean = args.includes('pack') && !args.some(_isSyncedCommand);
  let index: number = 0;
  let separated: boolean = false;
  let expectVersion: boolean = false;
  let otherVersion: string | undefined;
  while (index < args.length) {
    const { arg, option } = getPnpmWorkspaceArgument(args[index], major, allowPackSyntax);
    if ((arg === 'pm' || arg === 'with') && major < 11) {
      // Older PNPM versions can resolve these as project scripts.
      return index;
    }
    // PNPM can reinterpret a value such as "-C" as another option, or "=--" as a separator.
    // Leave ambiguous operands to the unresolved-command check below.
    const operand: string | undefined = args[index + 1];
    if (
      (PNPM_OPTIONS_WITH_VALUE.has(arg) ||
        (option && option.name !== 'flags' && option.value === undefined)) &&
      (PNPM_SEPARATOR.test(operand) || !operand?.startsWith('-') || (allowPackSyntax && operand === '-'))
    ) {
      index += PNPM_SEPARATOR.test(operand) ? 1 : 2;
    } else if (PNPM_PREFIX_FLAGS.has(arg)) {
      // PNPM accepts an explicit boolean, including after a shorthand such as "-w true".
      index += operand === 'true' || operand === 'false' ? 2 : 1;
    } else if (
      RUSH_PNPM_DISPATCH_COMMANDS.has(arg) ||
      (option && option.value !== undefined && !option.value.startsWith('-')) ||
      (allowPackSyntax &&
        (option?.name === 'flags' ||
          arg === '--yes' ||
          (major < 12 && (option?.name === 'dir' || arg === '--reporter')))) ||
      // PNPM prints help or its version for these, even before a nested command.
      (!separated && INFORMATIONAL_FLAG.test(arg)) ||
      /^--(?:filter|filter-prod|reporter|config\.reporter|loglevel|color|config\.color)=(?!-)/.test(arg)
    ) {
      expectVersion ||= arg === 'with';
      index++;
    } else if (PNPM_SEPARATOR.test(arg)) {
      separated = true;
      index++;
    } else if (expectVersion && !arg.startsWith('-')) {
      // PNPM parses options before the version of "with <version> <command>".
      expectVersion = false;
      if (arg !== 'current' && arg !== pnpmVersion) otherVersion ??= arg;
      index++;
    } else if (!arg.startsWith('-')) {
      // Another PNPM version can save its changes in settings that this version does not read.
      if (otherVersion && _isSyncedCommand(arg)) {
        throw new Error(
          `Rush synchronizes "${arg}" only for PNPM ${pnpmVersion}; remove "with ${otherVersion}".`
        );
      }
      return index;
    } else {
      // A dispatcher can forward the verb even after "--". Only the unresolved suffix is
      // ambiguous: filter values and arguments of an already resolved command are not verbs.
      // An unfamiliar option could also hide "pack", which must not reach the generated workspace.
      const ambiguous: string | undefined = args
        .slice(index)
        .find((a) => a === 'pack' || _isSyncedCommand(a));
      if (ambiguous) {
        throw new Error(
          `Cannot determine how to ${ambiguous === 'pack' ? 'check' : 'synchronize'} "${ambiguous}"; put each command before its options, e.g. "rush-pnpm ${ambiguous} ..." or, to run a script, "rush-pnpm m run --parallel ${ambiguous}"`
        );
      }
      return 0;
    }
  }
  return 0;
}

function _isInformationalRequest(args: readonly string[], commandIndex: number): boolean {
  for (let i: number = 0; i < commandIndex; i++) {
    // Everything after "--" is an argument: "pm -- approve-builds pkg --help" approves "--help".
    if (PNPM_SEPARATOR.test(args[i])) return false;
    if (PNPM_OPTIONS_WITH_VALUE.has(args[i]) && !PNPM_SEPARATOR.test(args[i + 1])) {
      i++;
    } else if (INFORMATIONAL_FLAG.test(args[i])) {
      return true;
    }
  }
  // An option operand such as "approve-builds --loglevel -v" is not a version request.
  // Leave less familiar spellings to PNPM and compare its actual settings before syncing.
  for (let i: number = commandIndex + 1; i < args.length; i++) {
    const arg: string = args[i];
    // PNPM can split "--reporter=--loglevel" and consume the following "--help" as an operand.
    if (PNPM_SEPARATOR.test(arg) || arg.includes('=-')) return false;
    if (PNPM_OPTIONS_WITH_VALUE.has(arg)) {
      // Depending on the option, PNPM may parse an option-like operand as another option or a separator.
      if (args[i + 1]?.startsWith('-')) return false;
      i++;
    } else if (INFORMATIONAL_FLAG.test(arg)) {
      return i === args.length - 1;
    } else if (arg.startsWith('-') && !arg.includes('=')) {
      return false;
    }
  }
  return false;
}

function _hasRecursiveFlag(pnpmArgs: string[]): boolean {
  return pnpmArgs.some((arg) => arg === '-r' || arg === '--recursive' || arg.startsWith('--recursive='));
}

function _hasGlobalFlag(pnpmArgs: string[]): boolean {
  return pnpmArgs.some((arg) => arg === '-g' || arg === '--global' || arg.startsWith('--global='));
}

function _addDefaultRecursiveFlagIfNeeded(commandName: string, pnpmArgs: string[]): void {
  if (
    RUSH_PNPM_RECURSIVE_DEFAULT_COMMANDS.has(commandName) &&
    !_hasRecursiveFlag(pnpmArgs) &&
    !_hasGlobalFlag(pnpmArgs)
  ) {
    pnpmArgs.splice(1, 0, '--recursive');
  }
}

/**
 * Options for RushPnpmCommandLineParser
 */
export interface IRushPnpmCommandLineParserOptions {
  alreadyReportedNodeTooNewError?: boolean;
  builtInPluginConfigurations?: IBuiltInPluginConfiguration[];
  terminalProvider?: ITerminalProvider;
}

/**
 * Controlled dependencies for exercising execution and synchronization in unit tests.
 * @internal
 */
export interface IRushPnpmCommandLineParserTestOptions {
  commandName: string;
  doRushUpdateAsync: () => Promise<void>;
  rushConfiguration: RushConfiguration;
  subspace: Subspace;
  terminal: ITerminal;
}

function _reportError(error: Error, terminal: ITerminal, debugEnabled: boolean): void {
  if (!(error instanceof AlreadyReportedError)) {
    const prefix: string = 'ERROR: ';
    terminal.writeErrorLine('\n' + PrintUtilities.wrapWords(prefix + error.message));
  }

  if (debugEnabled) {
    // If catchSyncErrors() called this, then show a call stack similar to what Node.js
    // would show for an uncaught error
    terminal.writeErrorLine('\n' + error.stack);
  }
}

function _reportErrorAndSetExitCode(error: Error, terminal: ITerminal, debugEnabled: boolean): never {
  _reportError(error, terminal, debugEnabled);
  process.exit(process.exitCode ?? 1);
}

export class RushPnpmCommandLineParser {
  readonly #terminal: ITerminal;
  readonly #rushConfiguration: RushConfiguration;
  readonly #pnpmArgs: string[];
  #commandName: string | undefined;
  // The position of the command verb in #pnpmArgs, after any options or dispatch prefixes.
  #commandIndex: number = 0;
  readonly #debugEnabled: boolean;
  #subspace: Subspace;
  readonly #doRushUpdateAsyncOverride: (() => Promise<void>) | undefined;
  // The generated build settings as they were before PNPM ran "approve-builds"
  #approveBuildsBaseline: IBuildPolicySnapshot | undefined;
  #approvalIgnoreScripts: boolean = false;
  #approvalInputs: IApprovalInputs | undefined;
  #mayHaveChangedOutputs: boolean = false;
  #rollback: IRushPnpmRollback | undefined;
  // The settings are saved, so the record of the command must not be restored, but it stays until the command ends.
  #rollbackRetired: boolean = false;
  #pnpm10PatchRemovalTargets: Set<string> | undefined;
  #holdsInstallLock: boolean = false;
  // The times that Rush replaced to detect whether PNPM rewrote each patch, by path: [atime, mtime, sentinel].
  #patchWriteTimes: Record<string, [number, number, number]> | undefined;
  // The patch mappings that pnpm-config.json had before PNPM ran, to detect edits saved while it ran.
  #savedPatchedDependencies: Record<string, string> | undefined;
  // The committed patch files before PNPM ran, to detect edits made while it ran.
  #committedPatchFiles: Record<string, string> | undefined;
  // The committed patch files that this command rewrote, until it saves the mappings that refer to them.
  #unsavedPatchFiles: Record<string, string> | undefined;
  // PNPM answers some help requests that Rush cannot distinguish from a command without writing anything.
  #mayRequestHelp: boolean = false;

  private constructor(
    options: IRushPnpmCommandLineParserOptions,
    terminal: ITerminal,
    debugEnabled: boolean,
    testOptions?: IRushPnpmCommandLineParserTestOptions
  ) {
    this.#debugEnabled = debugEnabled;
    this.#terminal = terminal;
    this.#doRushUpdateAsyncOverride = testOptions?.doRushUpdateAsync;

    if (testOptions) {
      this.#rushConfiguration = testOptions.rushConfiguration;
      this.#pnpmArgs = [];
      this.#commandName = testOptions.commandName;
      this.#subspace = testOptions.subspace;
      if (this.#commandName === 'approve-builds') {
        this.#approvalInputs = readApprovalInputs(this.#rushConfiguration.rushJsonFile);
      }
      return;
    }

    // Are we in a Rush repo?
    const rushJsonFilePath: string | undefined = RushConfiguration.tryFindRushJsonLocation({
      // showVerbose is false because the logging message may break JSON output
      showVerbose: false
    });

    initializeDotEnv(terminal, rushJsonFilePath);

    // Reading the project manifests can take long enough for the repository configuration to change.
    this.#pnpmArgs = process.argv.slice(process.argv[2] === '--subspace' ? 4 : 2);
    // The command can follow a prefix such as "pm" or "recursive", which resolves differently for each PNPM
    // version. That is not known yet, and an unneeded snapshot is harmless, so take one whenever it could be needed.
    if (rushJsonFilePath && this.#pnpmArgs.includes('approve-builds')) {
      this.#approvalInputs = readApprovalInputs(rushJsonFilePath);
    }

    const rushConfiguration: RushConfiguration | undefined = rushJsonFilePath
      ? RushConfiguration.loadFromConfigurationFile(rushJsonFilePath)
      : undefined;

    NodeJsCompatibility.warnAboutCompatibilityIssues({
      isRushLib: true,
      alreadyReportedNodeTooNewError: !!options.alreadyReportedNodeTooNewError,
      rushConfiguration
    });

    if (!rushConfiguration) {
      throw new Error(
        'The "rush-pnpm" command must be executed in a folder that is under a Rush workspace folder'
      );
    }
    this.#rushConfiguration = rushConfiguration;

    if (rushConfiguration.packageManager !== 'pnpm') {
      throw new Error(
        `The "rush-pnpm" command requires your ${RushConstants.rushJsonFilename} to be configured to use the PNPM package manager`
      );
    }

    if (!rushConfiguration.pnpmOptions.useWorkspaces) {
      const pnpmConfigFilename: string =
        rushConfiguration.pnpmOptions.jsonFilename || RushConstants.rushJsonFilename;
      throw new Error(
        `The "rush-pnpm" command requires the "useWorkspaces" setting to be enabled in ${pnpmConfigFilename}`
      );
    }

    let subspaceName: string = 'default';

    if (process.argv.indexOf('--subspace') >= 0) {
      if (process.argv[2] !== '--subspace') {
        throw new Error(
          'If you want to specify a subspace, you should place "--subspace <subspace_name>" immediately after the "rush-pnpm" command'
        );
      }

      subspaceName = process.argv[3];
    }

    const subspace: Subspace = rushConfiguration.getSubspace(subspaceName);
    this.#subspace = subspace;

    const workspaceFolder: string = subspace.getSubspaceTempFolderPath();
    const workspaceFilePath: string = `${workspaceFolder}/${RushConstants.pnpmWorkspaceFileName}`;

    if (!FileSystem.exists(workspaceFilePath)) {
      this.#terminal.writeErrorLine('Error: The PNPM workspace file has not been generated:');
      this.#terminal.writeErrorLine(`  ${workspaceFilePath}\n`);
      this.#terminal.writeLine(Colorize.cyan(`Do you need to run "rush install" or "rush update"?`));
      throw new AlreadyReportedError();
    }

    if (!FileSystem.exists(rushConfiguration.packageManagerToolFilename)) {
      this.#terminal.writeErrorLine('Error: The PNPM local binary has not been installed yet.');
      this.#terminal.writeLine('\n' + Colorize.cyan(`Do you need to run "rush install" or "rush update"?`));
      throw new AlreadyReportedError();
    }
  }

  public static async initializeAsync(
    options: IRushPnpmCommandLineParserOptions
  ): Promise<RushPnpmCommandLineParser> {
    const debugEnabled: boolean = process.argv.indexOf('--debug') >= 0;
    const verboseEnabled: boolean = process.argv.indexOf('--verbose') >= 0;
    const localTerminalProvider: ITerminalProvider =
      options.terminalProvider ??
      new ConsoleTerminalProvider({
        debugEnabled,
        verboseEnabled
      });
    const terminal: ITerminal = new Terminal(localTerminalProvider);

    try {
      const rushPnpmCommandLineParser: RushPnpmCommandLineParser = new RushPnpmCommandLineParser(
        options,
        terminal,
        debugEnabled
      );
      await rushPnpmCommandLineParser.#validatePnpmUsageAsync(rushPnpmCommandLineParser.#pnpmArgs);
      return rushPnpmCommandLineParser;
    } catch (error) {
      _reportErrorAndSetExitCode(error as Error, terminal, debugEnabled);
    }
  }

  /**
   * Exercises argument validation without invoking the side-effectful constructor.
   * @internal
   */
  public static async _validatePnpmUsageForTestingAsync(
    pnpmArgs: string[],
    testOptions: Partial<
      Pick<IRushPnpmCommandLineParserTestOptions, 'rushConfiguration' | 'subspace' | 'terminal'>
    > = {}
  ): Promise<void> {
    const terminal: ITerminal = testOptions.terminal ?? new Terminal(new ConsoleTerminalProvider());
    const rushConfiguration: RushConfiguration =
      testOptions.rushConfiguration ?? Object.create(RushConfiguration.prototype);
    const subspace: Subspace = testOptions.subspace ?? Object.create(null);
    const parser: RushPnpmCommandLineParser = new RushPnpmCommandLineParser({}, terminal, false, {
      commandName: pnpmArgs[0] ?? '',
      doRushUpdateAsync: async () => {},
      rushConfiguration,
      subspace,
      terminal
    });
    await parser.#validatePnpmUsageAsync(pnpmArgs);
  }

  /**
   * Exercises the whole command, including the synchronization that follows it, with controlled dependencies.
   * @internal
   */
  public static async _runForTestingAsync(
    testOptions: IRushPnpmCommandLineParserTestOptions,
    args: string[] = []
  ): Promise<void> {
    const parser: RushPnpmCommandLineParser = new RushPnpmCommandLineParser(
      {},
      testOptions.terminal,
      false,
      testOptions
    );
    parser.#commandName = undefined;
    parser.#pnpmArgs.push(testOptions.commandName, ...args);
    // As in the constructor, the command can follow a prefix such as "pm" or "recursive"
    if (!parser.#approvalInputs && parser.#pnpmArgs.includes('approve-builds')) {
      parser.#approvalInputs = readApprovalInputs(testOptions.rushConfiguration.rushJsonFile);
    }
    try {
      await parser.#validatePnpmUsageAsync(parser.#pnpmArgs);
    } catch (error) {
      // As in initializeAsync(), which reports the error and exits
      process.exitCode = 1;
      _reportError(error as Error, testOptions.terminal, false);
      return;
    }
    await parser.executeAsync();
  }

  /**
   * Exercises post-execution synchronization with controlled dependencies.
   * @internal
   */
  public static async _postExecuteForTestingAsync(
    testOptions: IRushPnpmCommandLineParserTestOptions
  ): Promise<void> {
    const parser: RushPnpmCommandLineParser = new RushPnpmCommandLineParser(
      {},
      testOptions.terminal,
      false,
      testOptions
    );
    await parser.#postExecuteAsync();
  }

  /**
   * Exercises package-manager execution with controlled dependencies.
   * @internal
   */
  public static async _executeForTestingAsync(
    testOptions: IRushPnpmCommandLineParserTestOptions
  ): Promise<void> {
    const parser: RushPnpmCommandLineParser = new RushPnpmCommandLineParser(
      {},
      testOptions.terminal,
      false,
      testOptions
    );
    await parser.#executeAsync();
  }

  public async executeAsync(): Promise<void> {
    // Node.js can sometimes accidentally terminate with a zero exit code  (e.g. for an uncaught
    // promise exception), so we start with the assumption that the exit code is 1
    // and set it to 0 only on success.
    process.exitCode = 1;
    try {
      // Even "dedupe --check" can remove installed packages, and "build --help" can run a script.
      if (this.#pnpmArgs.length === 1 && ['-v', '--version', '-h', '--help'].includes(this.#pnpmArgs[0])) {
        await this.#executeAsync();
        return;
      }

      // Rush installs can temporarily stage another variant's lockfiles, and even "rush install --check-only"
      // regenerates the files in which PNPM records its answers to "approve-builds". Hold the same lock
      // through both PNPM and any Rush update triggered by synchronizing its changes.
      const folder: string = this.#rushConfiguration.commonTempFolder;
      const isPack: boolean = (this.#commandName ?? this.#pnpmArgs[0]) === 'pack';
      const endTurn: (() => void) | undefined = isPack ? await takePhasedCommandTurnAsync(folder) : undefined;
      try {
        const { lock } = await acquireRepositoryLockAsync({
          lockFolder: folder,
          wait: undefined,
          terminal: this.#terminal
        });
        if (!lock) {
          // Phased commands already hold this repository's lock while packing projects in parallel.
          if (isPack && (await hasActivePhasedCommandAsync(folder))) {
            await withPhasedPackLockAsync(folder, (token) => this.#executeAsync(token));
            return;
          }
          throw new Error('Another Rush command is already running in this repository.');
        }
        try {
          await withRushPnpmLockAsync(folder, async () => {
            this.#holdsInstallLock = true;
            try {
              if (this.#commandName && RUSH_PNPM_SUBSPACE_CONFIG_COMMANDS.has(this.#commandName)) {
                // Refuse before PNPM mutates the workspace if Rush cannot save its decisions. For
                // "approve-builds", the settings are also merged with what the file has at this point, which
                // the answers of PNPM must not overwrite if the file is changed while PNPM waits for them, so
                // load them before PNPM runs
                this.#getRequiredPnpmOptions();
              }
              await this.#executeAndSyncAsync();
            } finally {
              this.#holdsInstallLock = false;
            }
          });
        } finally {
          // The daemon uses a leftover lock file to invalidate its incremental builds. Preserve
          // that signal from earlier native commands as well as from this command and its update.
          lock.release(!lock.dirtyWhenAcquired && !this.#mayHaveChangedOutputs);
        }
      } finally {
        endTurn?.();
      }
    } catch (error) {
      // PNPM may have succeeded, but the command also needs to record and apply its decisions.
      process.exitCode = 1;
      _reportError(error as Error, this.#terminal, this.#debugEnabled);
    }
  }

  #getRequiredPnpmOptions(): PnpmOptionsConfiguration {
    // Patches and approvals apply only to this subspace, not to every subspace sharing the fallback.
    const pnpmOptions: PnpmOptionsConfiguration | undefined = this.#subspace.getPnpmOptions();
    if (!pnpmOptions) {
      throw new Error(
        `The "rush-pnpm ${this.#commandName}" command cannot proceed without a pnpm-config.json file.` +
          `  Create one in this folder: ${this.#subspace.getSubspaceConfigFolderPath()}`
      );
    }
    return pnpmOptions;
  }

  async #saveRollbackAsync(rollback: IRushPnpmRollback): Promise<void> {
    // The repository lock serializes writers. Only publish a complete snapshot, including when
    // recording the intended approval immediately before pnpm-config.json is saved.
    await saveRushPnpmRollbackAsync(this.#subspace.getSubspaceTempFolderPath(), rollback);
    this.#rollback = rollback;
  }

  /**
   * Rush publishes patch files before the mappings that refer to them, and deletes files only afterward. PNPM may
   * also have deleted a protected file that a saved mapping still refers to, or rewritten one, which Rush keeps.
   */
  async #recoverPatchFilesAsync(rollback: IRushPnpmRollback): Promise<void> {
    if (!rollback.publishingPatchFiles?.length && !rollback.protectedPatchFiles) return;
    const tempFolder: string = this.#subspace.getSubspaceTempFolderPath();
    const options: PnpmOptionsConfiguration = this.#loadLatestPnpmOptions(
      this.#getRequiredPnpmOptions(),
      tempFolder
    );
    const major: number = parseInt(this.#rushConfiguration.packageManagerToolVersion, 10);
    await recoverInterruptedPatchFilesAsync(
      this.#terminal,
      tempFolder,
      this.#subspace.getSubspacePnpmPatchesFolderPath(),
      rollback,
      getEffectivePatchedDependencies(options, major),
      mayIncludePatchedDependencies(options, major),
      this.#rushConfiguration.variants
    );
  }

  /** Restores the committed files that this command rewrote, if it failed before saving the mappings. */
  async #revertUnsavedPatchFilesAsync(): Promise<void> {
    const unsaved: Record<string, string> | undefined = this.#unsavedPatchFiles;
    this.#unsavedPatchFiles = undefined;
    const folder: string = this.#subspace.getSubspacePnpmPatchesFolderPath();
    for (const [name, contents] of Object.entries(unsaved ?? {})) {
      const original: string | undefined = this.#committedPatchFiles?.[name];
      // Keep an edit made after this command wrote the file.
      if (original !== undefined && (await tryReadFileAsync(`${folder}/${name}`)) === contents) {
        await writeFileAtomicallyAsync(`${folder}/${name}`, original, (current) => current === contents);
      }
    }
  }

  /** The committed patch files that these mappings refer to, directly or through their generated copies. */
  #getReferencedPatchFiles(
    patchedDependencies: Record<string, string> | undefined,
    directOnly?: boolean
  ): Set<string> {
    return getReferencedPatchFiles(
      this.#subspace.getSubspaceTempFolderPath(),
      this.#subspace.getSubspacePnpmPatchesFolderPath(),
      patchedDependencies,
      directOnly
    );
  }

  /**
   * PNPM rewrites the patch of a committed edit even if it is unchanged. Replace the modification times of
   * the patches so that a rewrite is evident regardless of the timestamp resolution.
   */
  async #markPatchWriteTimesAsync(files: readonly string[]): Promise<void> {
    const times: Record<string, [number, number, number]> = {};
    this.#patchWriteTimes = times;
    for (const file of files) {
      const { atimeMs, mtimeMs } = await FileSystem.getStatisticsAsync(file);
      await utimes(file, atimeMs / 1000, PATCH_WRITE_SENTINEL_TIME / 1000);
      times[file] = [atimeMs, mtimeMs, (await FileSystem.getStatisticsAsync(file)).mtimeMs];
    }
  }

  /** Restores the times of the patches that PNPM did not rewrite, and returns whether it rewrote any. */
  async #restorePatchWriteTimesAsync(): Promise<boolean> {
    const times: Record<string, [number, number, number]> | undefined = this.#patchWriteTimes;
    this.#patchWriteTimes = undefined;
    if (!times) return false;
    let rewritten: boolean = false;
    for (const [file, [atimeMs, mtimeMs, sentinel]] of Object.entries(times)) {
      let current: number;
      try {
        current = (await FileSystem.getStatisticsAsync(file)).mtimeMs;
      } catch (error) {
        if (FileSystem.isNotExistError(error)) continue;
        throw error;
      }
      if (current !== sentinel) {
        rewritten = true;
      } else {
        await utimes(file, atimeMs / 1000, mtimeMs / 1000);
      }
    }
    return rewritten;
  }

  async #recoverInterruptedCommandAsync(): Promise<void> {
    const folder: string = this.#subspace.getSubspaceTempFolderPath();
    const interrupted: IRushPnpmRollback | undefined = await readRushPnpmRollbackAsync(folder);
    if (!interrupted) return;

    if (
      interrupted.allowBuilds ||
      interrupted.onlyBuiltDependencies ||
      interrupted.ignoredBuiltDependencies ||
      interrupted.patchFiles
    ) {
      const options: PnpmOptionsConfiguration = this.#loadLatestPnpmOptions(
        this.#getRequiredPnpmOptions(),
        folder
      );
      if (wereBuildDecisionsSaved(interrupted, options)) {
        await retireInterruptedCommandAsync(folder);
        this.#terminal.writeWarningLine(
          'Build decisions were saved before interruption. Run "rush update" to apply them.'
        );
        return;
      }
      if (interrupted.patchFiles) {
        // A direct mapping and a generated copy may share the same deleted committed patch.
        // PNPM may have rewritten a protected patch, which the retry keeps, before Rush marked the lockfiles.
        await this.#recoverPatchFilesAsync(interrupted);
        // The save may have added or removed mappings and files before the journal was retired.
        // Use the committed state for both, including a retry that changes a patch back.
        interrupted.patchFiles =
          (await readPatchFilesAsync(this.#subspace.getSubspacePnpmPatchesFolderPath())) ?? {};
        const major: number = parseInt(this.#rushConfiguration.packageManagerToolVersion, 10);
        const patches: Record<string, string> | undefined = getEffectivePatchedDependencies(options, major);
        if (major >= 11) {
          const yaml: typeof import('js-yaml') = await import('js-yaml');
          const file: string = RushConstants.pnpmWorkspaceFileName;
          const workspace: JsonObject = (yaml.load(interrupted.files[file]) as JsonObject) ?? {};
          workspace.patchedDependencies = patches;
          interrupted.files[file] = yaml.dump(workspace, PNPM_WORKSPACE_YAML_FORMAT);
        } else {
          const file: string = FileConstants.PackageJson;
          const manifest: JsonObject = JsonFile.parseString(interrupted.files[file]);
          (manifest.pnpm ??= {}).patchedDependencies = patches;
          interrupted.files[file] = JsonFile.stringify(manifest, { ignoreUndefinedValues: true });
        }
      }
    }
    await restoreRushPnpmRollbackAsync(folder, interrupted);
    await retireInterruptedCommandAsync(folder);
    this.#terminal.writeWarningLine(
      'Rush discarded the unsaved PNPM changes of an interrupted "rush-pnpm" command. Run it again if needed.'
    );
  }

  async #executeAndSyncAsync(): Promise<void> {
    const commandName: string | undefined = this.#commandName;
    const folder: string = this.#subspace.getSubspaceTempFolderPath();
    await this.#recoverInterruptedCommandAsync();

    const rollback: IRushPnpmRollback = { files: {} };
    let before: IPnpmSyncSettings | undefined;
    let retriedPatches: string[] | undefined;
    if (commandName && RUSH_PNPM_CATALOG_COMMANDS.has(commandName)) {
      const originalWorkspace: string = await FileSystem.readFileAsync(
        `${folder}/${RushConstants.pnpmWorkspaceFileName}`
      );
      rollback.files[RushConstants.pnpmWorkspaceFileName] = originalWorkspace;
      before = { catalogs: await readWorkspaceCatalogsAsync(originalWorkspace) };
    } else if (commandName && RUSH_PNPM_SUBSPACE_CONFIG_COMMANDS.has(commandName)) {
      if (commandName === 'approve-builds') {
        // Compare with the restored inputs, not answers left by an interrupted attempt.
        this.#approveBuildsBaseline = await readBuildPolicySnapshotAsync(
          folder,
          this.#rushConfiguration.packageManagerToolVersion
        );
      } else {
        before = await this.#readPatchSettingsAsync();
        const targets: ReadonlySet<string> | undefined = this.#pnpm10PatchRemovalTargets;
        if (targets?.size && !this.#mayRequestHelp) {
          // Refuse explicit targets before PNPM deletes the generated patches or runs an install.
          await checkPnpm10PatchRemovalAsync(folder, Object.keys(before.patchedDependencies ?? {}), targets);
          const next: Record<string, string> = { ...before.patchedDependencies };
          for (const target of targets) delete next[target];
          checkPatchOverrides(this.#getRequiredPnpmOptions(), 10, folder, before.patchedDependencies, next);
        }
      }
      const files: string[] = [RushConstants.pnpmWorkspaceFileName, FileConstants.PackageJson];
      if (commandName === 'approve-builds') {
        // PNPM removes approved packages from the pending list here.
        files.push(`${RushConstants.nodeModulesFolderName}/${RushConstants.pnpmModulesFilename}`);
      } else {
        rollback.patchFiles = before?.patchFiles ?? {};
        // PNPM deletes the file of a patch that it removes, wherever the mapping points.
        const protectedPatchFiles: Record<string, string> | undefined = await readProtectedPatchFilesAsync(
          folder,
          before?.patchedDependencies
        );
        if (protectedPatchFiles) rollback.protectedPatchFiles = protectedPatchFiles;
        this.#savedPatchedDependencies =
          normalizePatchedDependencies(
            this.#loadLatestPnpmOptions(this.#getRequiredPnpmOptions(), folder).globalPatchedDependencies,
            folder
          ) ?? {};
        this.#committedPatchFiles =
          (await readPatchFilesAsync(this.#subspace.getSubspacePnpmPatchesFolderPath())) ?? {};
        if (
          commandName === 'patch-commit' &&
          (await FileSystem.existsAsync(
            getPnpmPatchRefreshFlag(folder, process.env[EnvironmentVariableNames.RUSH_VARIANT]).path
          ))
        ) {
          // Only a retry of a commit whose refresh did not finish needs to know whether PNPM wrote a patch.
          const generated: string = path.join(folder, RushConstants.pnpmPatchesFolderName);
          retriedPatches = [
            ...Object.keys(before?.patchFiles ?? {}).map((name) => path.join(generated, name)),
            ...Object.keys(protectedPatchFiles ?? {})
          ];
        }
      }
      for (const file of files) {
        const contents: string | undefined = await tryReadFileAsync(`${folder}/${file}`);
        if (contents === undefined) {
          (rollback.absentFiles ??= []).push(file);
        } else {
          rollback.files[file] = contents;
        }
      }
    }
    // "approve-builds" has no settings baseline here, but its generated files still need the journal
    const tracked: boolean = !!before || commandName === 'approve-builds';
    if (tracked) await this.#saveRollbackAsync(rollback);

    let completed: boolean = false;
    let unsaved: IUnsavedDecisions | undefined;
    try {
      if (retriedPatches) await this.#markPatchWriteTimesAsync(retriedPatches);
      await this.#executeAsync();
      if (process.exitCode === 0) {
        await this.#postExecuteAsync(before);
        completed = true;
      } else if (commandName === 'approve-builds' && this.#approveBuildsBaseline) {
        // Read before restoring the generated files. PNPM records an approval before it runs the build script.
        unsaved = await readUnsavedDecisionsAsync(
          this.#approveBuildsBaseline,
          this.#subspace,
          this.#rushConfiguration,
          this.#terminal,
          this.#approvalIgnoreScripts
        );
      }
    } finally {
      // A failure can follow PNPM's changes to the installation, also after the saved settings retired the journal.
      if (!completed && tracked && this.#mayHaveChangedOutputs) await invalidateInstallationAsync(folder);
      await this.#restorePatchWriteTimesAsync();
      if (this.#rollback || this.#rollbackRetired) {
        if (this.#rollback && !completed) {
          let restored: boolean = false;
          try {
            await this.#revertUnsavedPatchFilesAsync();
            await this.#recoverPatchFilesAsync(this.#rollback);
            // An install that regenerated the inputs meanwhile recorded the newer settings.
            const recorded: IRushPnpmRollback = (await readRushPnpmRollbackAsync(folder)) ?? this.#rollback;
            await restoreRushPnpmRollbackAsync(folder, recorded);
            restored = true;
          } finally {
            // PNPM does not ask about a package again while the generated files keep its decision.
            if (!restored && unsaved?.advice) {
              this.#terminal.writeWarningLine(getUnrestoredDecisionsWarning(unsaved.advice));
            }
          }
        }
        await FileSystem.deleteFileAsync(`${folder}/${RUSH_PNPM_ROLLBACK_FILENAME}`);
      }
    }
    if (unsaved?.restoredAdvice) {
      this.#terminal.writeWarningLine(getRestoredDecisionsWarning(unsaved.restoredAdvice));
    }
  }

  async #validatePnpmUsageAsync(pnpmArgs: string[]): Promise<void> {
    if (pnpmArgs[0] === RUSH_SKIP_CHECKS_PARAMETER) {
      pnpmArgs.shift();
      // Ignore other checks
      return;
    }

    if (pnpmArgs.length === 0) {
      return;
    }
    const firstArg: string = pnpmArgs[0];

    if (INFORMATIONAL_FLAG.test(firstArg) && pnpmArgs.length === 1) {
      return;
    }

    const BYPASS_NOTICE: string = `To bypass this check, add "${RUSH_SKIP_CHECKS_PARAMETER}" as the very first command line option.`;

    if (!/^[a-z]+([a-z0-9\-])*$/.test(firstArg)) {
      // We can't parse this CLI syntax
      this.#terminal.writeErrorLine(
        `Warning: The "rush-pnpm" wrapper expects a command verb before "${firstArg}"\n`
      );
      this.#terminal.writeLine(Colorize.cyan(BYPASS_NOTICE));
      throw new AlreadyReportedError();
    } else {
      // Also accept SKIP_RUSH_CHECKS_PARAMETER immediately after the command verb
      if (pnpmArgs[1] === RUSH_SKIP_CHECKS_PARAMETER) {
        pnpmArgs.splice(1, 1);
        return;
      }

      if (pnpmArgs.indexOf(RUSH_SKIP_CHECKS_PARAMETER) >= 0) {
        // We do not attempt to parse PNPM's complete CLI syntax, so we cannot be sure how to interpret
        // strings that appear outside of the specific patterns that this parser recognizes
        this.#terminal.writeErrorLine(
          PrintUtilities.wrapWords(
            `Error: The "${RUSH_SKIP_CHECKS_PARAMETER}" option must be the first parameter for the "rush-pnpm" command.`
          )
        );
        throw new AlreadyReportedError();
      }

      const commandIndex: number = _getCommandIndex(
        pnpmArgs,
        this.#rushConfiguration.packageManagerToolVersion
      );
      if (_isInformationalRequest(pnpmArgs, commandIndex)) {
        return;
      }
      // Older PNPM parsers accept abbreviated long names as well as clustered flags, "-h=true", and
      // clusters after two dashes. This only skips PNPM 10's early removal checks, which PNPM's own help
      // output must not fail; the removal is still checked after PNPM runs.
      this.#mayRequestHelp = pnpmArgs.some((arg) => {
        const [option] = arg.split('=', 1);
        return (
          /^--?[a-zA-Z?]*[hH?v][a-zA-Z?]*$/.test(option) ||
          (option.length > 2 && ['--help', '--usage', '--version'].some((flag) => flag.startsWith(option)))
        );
      });
      const commandName: string = pnpmArgs[commandIndex];
      this.#commandName = commandName;
      this.#commandIndex = commandIndex;
      if (commandIndex === 0) {
        _addDefaultRecursiveFlagIfNeeded(commandName, pnpmArgs);
      }

      // Warn about commands known not to work
      /* eslint-disable no-fallthrough */
      switch (commandName) {
        // Blocked
        case 'import': {
          this.#terminal.writeErrorLine(
            PrintUtilities.wrapWords(
              `Error: The "pnpm ${commandName}" command is known to be incompatible with Rush's environment.`
            ) + '\n'
          );
          this.#terminal.writeLine(Colorize.cyan(BYPASS_NOTICE));
          throw new AlreadyReportedError();
        }

        // Show warning for install commands
        case 'add':
        case 'install':
        /* synonym */
        case 'i':
        case 'install-test':
        /* synonym */
        case 'it': {
          this.#terminal.writeErrorLine(
            PrintUtilities.wrapWords(
              `Error: The "pnpm ${commandName}" command is incompatible with Rush's environment.` +
                ` Use the "rush install" or "rush update" commands instead.`
            ) + '\n'
          );
          this.#terminal.writeLine(Colorize.cyan(BYPASS_NOTICE));
          throw new AlreadyReportedError();
        }

        // Show warning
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
          this.#terminal.writeWarningLine(
            PrintUtilities.wrapWords(
              `Warning: The "pnpm ${commandName}" command makes changes that may invalidate Rush's workspace state.`
            ) + '\n'
          );
          this.#terminal.writeWarningLine(
            `==> Consider running "rush install" or "rush update" afterwards.\n`
          );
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
          if (semver.lt(this.#rushConfiguration.packageManagerToolVersion, '7.4.0')) {
            this.#terminal.writeErrorLine(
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
            this.#rushConfiguration.commonRushConfigFolder,
            RushConstants.pnpmConfigFilename
          );
          if (this.#rushConfiguration.rushConfigurationJson.pnpmOptions) {
            this.#terminal.writeErrorLine(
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
            this.#terminal.writeErrorLine(
              PrintUtilities.wrapWords(
                `Error: The "${patchesDirOption}" option is not supported by "rush-pnpm patch-commit".` +
                  ` Rush saves patches in this folder: ${this.#subspace.getSubspacePnpmPatchesFolderPath()}`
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
          if (semver.lt(this.#rushConfiguration.packageManagerToolVersion, '8.5.0')) {
            this.#terminal.writeErrorLine(
              PrintUtilities.wrapWords(
                `Error: The "pnpm patch-remove" command is added after pnpm@8.5.0.` +
                  ` Please update "pnpmVersion" >= 8.5.0 in ${RushConstants.rushJsonFilename} file and run "rush update" to use this command.`
              ) + '\n'
            );
            throw new AlreadyReportedError();
          }
          if (semver.major(this.#rushConfiguration.packageManagerToolVersion) === 10) {
            this.#pnpm10PatchRemovalTargets = new Set(_getOperands(pnpmArgs, commandIndex));
          }
          break;
        }
        case 'approve-builds': {
          checkApprovalInputs(
            this.#approvalInputs,
            this.#rushConfiguration.rushJsonFile,
            'before PNPM could start'
          );
          const semver: typeof import('semver') = await import('semver');
          if (semver.lt(this.#rushConfiguration.packageManagerToolVersion, '10.1.0')) {
            this.#terminal.writeErrorLine(
              PrintUtilities.wrapWords(
                `Error: The "pnpm approve-builds" command is added after pnpm@10.1.0.` +
                  ` Please update "pnpmVersion" >= 10.1.0 in ${RushConstants.rushJsonFilename} file and run "rush update" to use this command.`
              ) + '\n'
            );
            throw new AlreadyReportedError();
          }
          const pnpmOptionsJsonFilename: string = path.join(
            this.#rushConfiguration.commonRushConfigFolder,
            RushConstants.pnpmConfigFilename
          );
          if (this.#rushConfiguration.rushConfigurationJson.pnpmOptions) {
            this.#terminal.writeErrorLine(
              PrintUtilities.wrapWords(
                `Error: The "pnpm approve-builds" command is incompatible with specifying "pnpmOptions" in ${RushConstants.rushJsonFilename} file.` +
                  ` Please move the content of "pnpmOptions" in ${RushConstants.rushJsonFilename} file to ${pnpmOptionsJsonFilename}`
              ) + '\n'
            );
            throw new AlreadyReportedError();
          }
          // Reject before PNPM runs, because it would run the approved build scripts without Rush recording them
          await checkCanApproveBuildsAsync(
            this.#subspace,
            this.#rushConfiguration,
            semver,
            pnpmOptionsJsonFilename
          );
          break;
        }

        // Recognized commands that do not require special handling here
        case 'audit':
        case 'bin':
        case 'config':
        case 'dedupe':
        case 'exec':
        case 'help':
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
          this.#terminal.writeErrorLine(
            PrintUtilities.wrapWords(
              `Error: The "pnpm ${commandName}" command has not been tested with Rush's environment. It may be incompatible.`
            ) + '\n'
          );
          this.#terminal.writeLine(Colorize.cyan(BYPASS_NOTICE));
        }
      }
      /* eslint-enable no-fallthrough */
    }
  }

  async #executeAsync(packToken?: string): Promise<void> {
    const rushConfiguration: RushConfiguration = this.#rushConfiguration;
    const workspaceFolder: string = this.#subspace.getSubspaceTempFolderPath();
    const version: string = rushConfiguration.packageManagerToolVersion;
    const major: number = parseInt(version, 10);
    const isPnpm11OrNewer: boolean = major >= 11;
    const npmConfigAliases: Map<string, string> = new Map();
    const pnpmEnvironmentMap: EnvironmentMap = new EnvironmentMap(
      isPnpm11OrNewer ? normalizePnpmEnvironmentVariables(process.env, npmConfigAliases) : process.env
    );
    pnpmEnvironmentMap.set('NPM_CONFIG_WORKSPACE_DIR', workspaceFolder);

    if (rushConfiguration.pnpmOptions.pnpmStorePath) {
      // Unlike the workspace directory, the store, cache and state settings need the PNPM prefix on 11+.
      const pnpmConfigPrefix: string = isPnpm11OrNewer ? 'PNPM_CONFIG_' : 'NPM_CONFIG_';
      pnpmEnvironmentMap.set(`${pnpmConfigPrefix}STORE_DIR`, rushConfiguration.pnpmOptions.pnpmStorePath);
      pnpmEnvironmentMap.set(`${pnpmConfigPrefix}CACHE_DIR`, rushConfiguration.pnpmOptions.pnpmStorePath);
      pnpmEnvironmentMap.set(`${pnpmConfigPrefix}STATE_DIR`, rushConfiguration.pnpmOptions.pnpmStorePath);
    }

    if (rushConfiguration.pnpmOptions.environmentVariables) {
      const environmentVariables: NonNullable<PnpmOptionsConfiguration['environmentVariables']> =
        isPnpm11OrNewer
          ? normalizePnpmEnvironmentVariables(
              rushConfiguration.pnpmOptions.environmentVariables,
              npmConfigAliases
            )
          : rushConfiguration.pnpmOptions.environmentVariables;
      for (const [envKey, { value: envValue, override }] of Object.entries(environmentVariables)) {
        if (override || pnpmEnvironmentMap.get(envKey) === undefined) {
          pnpmEnvironmentMap.set(envKey, envValue);
        }
      }
    }

    if (isPnpm11OrNewer) {
      // Match "rush install"'s CLI override even if the environment requests a different value.
      pnpmEnvironmentMap.set(
        'PNPM_CONFIG_AUTO_INSTALL_PEERS',
        String(rushConfiguration.pnpmOptions.autoInstallPeers ?? false)
      );
      if (
        this.#approveBuildsBaseline &&
        getYamlSetting(
          this.#approveBuildsBaseline.workspace,
          version,
          pnpmEnvironmentMap.toObject(),
          'ignoreScripts',
          true
        )
      ) {
        pnpmEnvironmentMap.set('PNPM_CONFIG_IGNORE_SCRIPTS', 'true');
      }
    }

    // Tools launched by PNPM (e.g. `rush-pnpm exec npm`) still read the original npm names.
    // Restore them after merging so a legacy alias cannot bypass an override.
    for (const [npmName, pnpmName] of npmConfigAliases) {
      const value: string | undefined = pnpmEnvironmentMap.get(pnpmName);
      if (value !== undefined) {
        pnpmEnvironmentMap.set(npmName, value);
      }
    }
    // PNPM 11.0.0-5 enumerates only lowercase names.
    if (isPnpm11OrNewer && (await import('semver')).lt(version, '11.0.6')) {
      for (const setting of ['AUTO_INSTALL_PEERS', 'STORE_DIR', 'CACHE_DIR', 'STATE_DIR', 'IGNORE_SCRIPTS']) {
        const key: string = `PNPM_CONFIG_${setting}`;
        const value: string | undefined = pnpmEnvironmentMap.get(key);
        if (value !== undefined) {
          pnpmEnvironmentMap.unset(key);
          pnpmEnvironmentMap.set(key.toLowerCase(), value);
        }
      }
    }

    // Provide any credentials that "rush install" moved out of the generated .npmrc file.
    // See the "provideNpmrcCredentialsViaEnvironment" experiment.
    if (InstallHelpers.shouldProvideNpmrcCredentialsViaEnvironment(rushConfiguration)) {
      const npmrcEnvironmentVariables: Record<string, string> | undefined = getNpmrcEnvironmentVariables({
        npmrcFolder: workspaceFolder,
        supportEnvVarFallbackSyntax: rushConfiguration.isPnpm
      });
      for (const [envKey, envValue] of Object.entries(npmrcEnvironmentVariables ?? {})) {
        pnpmEnvironmentMap.set(envKey, envValue);
      }
    }

    let onStdoutStreamChunk: ((chunk: string) => string | void) | undefined;
    switch (this.#commandName) {
      case 'patch': {
        // Replace `pnpm patch-commit` with `rush-pnpm patch-commit` when running
        // `pnpm patch` to avoid the `pnpm patch` command being suggested in the output
        onStdoutStreamChunk = (stdoutChunk: string) => {
          return stdoutChunk.replace(
            /pnpm patch-commit/g,
            `rush-pnpm --subspace ${this.#subspace.subspaceName} patch-commit`
          );
        };

        break;
      }
    }

    const environment: NodeJS.ProcessEnv = pnpmEnvironmentMap.toObject();
    clearPhasedCommandEnvironment(environment);
    const workingDirectory: string = process.cwd();
    if (this.#commandName === 'pack') {
      excludeRushWorkspaceFromPack(this.#pnpmArgs, this.#commandIndex, workspaceFolder, major, environment);
    }
    if (this.#commandName === 'approve-builds') {
      if (this.#approveBuildsBaseline) {
        // Configured environment variables must not redirect approval to another subspace.
        environment.NPM_CONFIG_WORKSPACE_DIR = workspaceFolder;
        this.#approvalIgnoreScripts = await checkApprovalCommandAsync(
          this.#approveBuildsBaseline,
          { args: this.#pnpmArgs, commandIndex: this.#commandIndex, cwd: workingDirectory, env: environment },
          { rushConfiguration, subspace: this.#subspace, approvalInputs: this.#approvalInputs },
          this.#terminal
        );
        // PNPM 10 requires an absolute path to load the generated shim even for an equivalent relative root.
        if (!isPnpm11OrNewer) environment.NPM_CONFIG_LOCKFILE_DIR = workspaceFolder;
      }
      checkApprovalInputs(
        this.#approvalInputs,
        this.#rushConfiguration.rushJsonFile,
        'before PNPM could start'
      );
    }
    if (this.#holdsInstallLock || packToken) {
      // A Rush command that PNPM runs, such as through "exec", must not wait for this process to finish.
      setRushPnpmLockOwner(environment, rushConfiguration.commonTempFolder, packToken);
    }
    // A failed PNPM command can also have modified node_modules, for example by running build scripts.
    this.#mayHaveChangedOutputs = true;
    try {
      const { exitCode } = await Utilities.executeCommandAsync({
        command: rushConfiguration.packageManagerToolFilename,
        args: this.#pnpmArgs,
        workingDirectory,
        environment,
        keepEnvironment: true,
        useShell: InstallHelpers.getPackageManagerExecutionOptions(rushConfiguration).useShell,
        onStdoutStreamChunk,
        captureExitCodeAndSignal: true
      });

      if (typeof exitCode === 'number') {
        process.exitCode = exitCode;
      } else {
        // If the exit code is not a number, the process was terminated by a signal
        process.exitCode = 1;
      }
    } catch (e) {
      if (this.#commandName === 'approve-builds') {
        throw e;
      }
      this.#terminal.writeDebugLine(`Error: ${e}`);
    }
  }

  async #readPatchSettingsAsync(): Promise<IPnpmSyncSettings> {
    const folder: string = this.#subspace.getSubspaceTempFolderPath();
    // Editing an existing patch changes only the contents of its file.
    const patches: string = `${folder}/${RushConstants.pnpmPatchesFolderName}`;
    const patchFiles: Record<string, string> | undefined = await readPatchFilesAsync(patches);
    if (parseInt(this.#rushConfiguration.packageManagerToolVersion, 10) >= 11) {
      const workspace: PnpmWorkspaceFile | undefined = await PnpmWorkspaceFile.tryLoadAsync(
        `${folder}/${RushConstants.pnpmWorkspaceFileName}`
      );
      if (!workspace) {
        throw new Error(`PNPM did not generate ${RushConstants.pnpmWorkspaceFileName} in ${folder}.`);
      }
      return {
        patchedDependencies: normalizePatchedDependencies(workspace.patchedDependencies, folder),
        patchFiles
      };
    }
    const packageJson: JsonObject = JsonFile.load(`${folder}/${FileConstants.PackageJson}`);
    return {
      patchedDependencies: normalizePatchedDependencies(packageJson.pnpm?.patchedDependencies, folder),
      patchFiles
    };
  }

  #loadLatestPnpmOptions(
    pnpmOptions: PnpmOptionsConfiguration,
    tempFolder: string
  ): PnpmOptionsConfiguration {
    // Other edits may have been saved while PNPM was running. Apply this command's changes on top of them.
    return pnpmOptions.jsonFilename
      ? PnpmOptionsConfiguration.loadFromJsonFileOrThrow(pnpmOptions.jsonFilename, tempFolder)
      : pnpmOptions;
  }

  async #postExecuteAsync(before?: IPnpmSyncSettings): Promise<void> {
    const commandName: string | undefined = this.#commandName;
    if (!commandName) {
      return;
    }

    const subspaceTempFolder: string = this.#subspace.getSubspaceTempFolderPath();

    switch (commandName) {
      case 'patch-remove':
      case 'patch-commit': {
        const { patchedDependencies: written, patchFiles } = await this.#readPatchSettingsAsync();
        const pnpmOptions: PnpmOptionsConfiguration = this.#loadLatestPnpmOptions(
          this.#getRequiredPnpmOptions(),
          subspaceTempFolder
        );
        const current: Record<string, string> | undefined = normalizePatchedDependencies(
          pnpmOptions.globalPatchedDependencies,
          subspaceTempFolder
        );
        // Edits saved while PNPM ran must not be mistaken for the starting point of its changes.
        const base: Record<string, string> | undefined = this.#savedPatchedDependencies ?? current;
        const previous: Record<string, string> | undefined = before ? before.patchedDependencies : current;
        const patchedDependencies: Record<string, string> | undefined = keepUnchangedPatchPaths(
          written,
          previous,
          subspaceTempFolder
        );
        const variant: string | undefined = process.env[EnvironmentVariableNames.RUSH_VARIANT];
        const changedDirectPatches: Set<string> = await getChangedProtectedPatchKeysAsync(
          subspaceTempFolder,
          this.#rollback?.protectedPatchFiles,
          patchedDependencies
        );
        if (
          before &&
          Objects.areDeepEqual(previous, patchedDependencies) &&
          Objects.areDeepEqual(before.patchFiles, patchFiles) &&
          !changedDirectPatches.size
        ) {
          // Retrying a commit whose lockfile refresh did not finish produces the same patch.
          if (
            commandName === 'patch-commit' &&
            (await FileSystem.existsAsync(getPnpmPatchRefreshFlag(subspaceTempFolder, variant).path))
          ) {
            // PNPM answers help requests and rejects unknown edits without writing the patch.
            if (await this.#restorePatchWriteTimesAsync()) {
              await this.#doRushUpdateAsync();
            } else {
              this.#terminal.writeWarningLine(
                'A previous PNPM patch change has not been applied to the shrinkwrap file yet.' +
                  '  Run "rush update" to apply it.'
              );
            }
          }
          break;
        }

        const pnpmMajor: number = parseInt(this.#rushConfiguration.packageManagerToolVersion, 10);
        const wasRemoved = (key: string): boolean =>
          !patchedDependencies || !Object.hasOwn(patchedDependencies, key);
        if (this.#pnpm10PatchRemovalTargets) {
          // PNPM can prompt for targets or interpret help flags as selectors. Check the actual removal.
          const keys: string[] = Object.keys(previous ?? {});
          await checkPnpm10PatchRemovalAsync(subspaceTempFolder, keys, new Set(keys.filter(wasRemoved)));
        }
        const rushPnpmPatchesFolder: string = this.#subspace.getSubspacePnpmPatchesFolderPath();
        checkPatchOverrides(pnpmOptions, pnpmMajor, subspaceTempFolder, previous, patchedDependencies);
        // Settings on the command line, in the environment or in the workspace can change where PNPM writes
        // patches. Rush publishes only the folder that it generates, so check where PNPM actually wrote them.
        const generatedPatchesFolder: string = path.join(
          subspaceTempFolder,
          RushConstants.pnpmPatchesFolderName
        );
        const getGeneratedPatchFile = (file: string): string | undefined => {
          const resolved: string = path.resolve(subspaceTempFolder, file);
          const name: string = path.relative(generatedPatchesFolder, resolved);
          // An install copies only the files directly in the folder.
          return Path.isUnder(resolved, generatedPatchesFolder) && !name.includes(path.sep)
            ? getPatchFileKey(name)
            : undefined;
        };
        const generatedFiles: Set<string> = new Set(Object.keys(patchFiles ?? {}).map(getPatchFileKey));
        const unmanaged: string[] = Object.entries(patchedDependencies ?? {}).flatMap(([name, file]) => {
          const generatedFile: string | undefined = getGeneratedPatchFile(file);
          return previous?.[name] === file || (generatedFile && generatedFiles.has(generatedFile))
            ? []
            : [`"${name}": "${file}"`];
        });
        for (const [name, contents] of Object.entries(patchFiles ?? {})) {
          if (name.includes('/') && before?.patchFiles?.[name] !== contents) unmanaged.push(`"${name}"`);
        }
        if (unmanaged.length) {
          throw new Error(
            `PNPM saved patches outside the folder that Rush publishes, or in a subfolder of it ` +
              `(${generatedPatchesFolder}): ${unmanaged.join(', ')}. Remove any "patches-dir" or "patchesDir" ` +
              'setting from the command line, the environment and the PNPM configuration, then run the command again.'
          );
        }
        const changes: Map<string, string | undefined> = new Map();
        for (const [name, file] of Object.entries(previous ?? {})) {
          if (wasRemoved(name) && base?.[name] === file) {
            changes.set(name, undefined);
          }
        }
        for (const [name, file] of Object.entries(patchedDependencies ?? {})) {
          if (previous?.[name] !== file && base?.[name] !== file) changes.set(name, file);
        }
        const publishing: string[] = Object.keys({ ...before?.patchFiles, ...patchFiles }).filter(
          (name) => before?.patchFiles?.[name] !== patchFiles?.[name]
        );
        // Rewriting a file changes the patch of each mapping that refers to it, even if the mapping is unchanged.
        const publishingKeys: Set<string> = new Set(publishing.map(getPatchFileKey));
        const affected: Map<string, string | undefined> = new Map(changes);
        for (const [name, file] of Object.entries(patchedDependencies ?? {})) {
          const generatedFile: string | undefined = getGeneratedPatchFile(file);
          if (
            changedDirectPatches.has(name) ||
            (generatedFile !== undefined && publishingKeys.has(generatedFile))
          ) {
            affected.set(name, file);
          }
        }
        const checkConflicts = (
          saved: Record<string, string> | undefined,
          configFile: string | undefined,
          editedFiles: readonly string[] = []
        ): void => {
          const conflicts: string[] = [...affected].flatMap(([name, file]) => {
            const latest: string | undefined = saved && Object.hasOwn(saved, name) ? saved[name] : undefined;
            const original: string | undefined = base && Object.hasOwn(base, name) ? base[name] : undefined;
            return latest !== original && latest !== file ? [name] : [];
          });
          if (conflicts.length) {
            throw new Error(
              `The patches of ${conflicts.map((name) => `"${name}"`).join(', ')} changed in ` +
                `${configFile ?? RushConstants.pnpmConfigFilename} while "rush-pnpm" was running.` +
                ' Run the command again.'
            );
          }
          if (editedFiles.length) {
            throw new Error(
              `The patch files ${editedFiles.map((name) => `"${name}"`).join(', ')} changed in ` +
                `${rushPnpmPatchesFolder} while "rush-pnpm" was running. Run the command again.`
            );
          }
        };
        // Publishing replaces committed files, so check for concurrent edits before publishing anything.
        // PNPM deletes the committed file that a removed mapping refers to directly.
        const deletedByPnpm: Set<string> = this.#getReferencedPatchFiles(
          Object.fromEntries(Object.entries(previous ?? {}).filter(([name]) => wasRemoved(name))),
          true
        );
        const editedFiles: string[] = [];
        for (const name of this.#committedPatchFiles ? publishing : []) {
          const contents: string | undefined = await tryReadFileAsync(`${rushPnpmPatchesFolder}/${name}`);
          if (contents === undefined && deletedByPnpm.has(getPatchFileKey(name))) continue;
          if (contents !== this.#committedPatchFiles?.[name]) editedFiles.push(name);
        }
        checkConflicts(
          normalizePatchedDependencies(
            this.#loadLatestPnpmOptions(this.#getRequiredPnpmOptions(), subspaceTempFolder)
              .globalPatchedDependencies,
            subspaceTempFolder
          ),
          pnpmOptions.jsonFilename,
          editedFiles
        );
        if (this.#rollback && publishing.length) {
          const changedPatchFiles: string[] = publishing.filter(
            (name) => this.#committedPatchFiles?.[name] !== undefined && patchFiles?.[name] !== undefined
          );
          // Recovery deletes an unpublished file only if it still has these contents.
          const publishingPatchFileHashes: Record<string, string> = {};
          for (const name of publishing) {
            const contents: string | undefined = patchFiles?.[name] ?? this.#committedPatchFiles?.[name];
            if (contents !== undefined) publishingPatchFileHashes[name] = getPatchFileHash(contents);
          }
          await this.#saveRollbackAsync({
            ...this.#rollback,
            publishingPatchFiles: publishing,
            publishingPatchFileHashes,
            ...(changedPatchFiles.length ? { changedPatchFiles } : {})
          });
        }
        if (before) {
          // The patches are shared by every variant, so all of their lockfiles become stale.
          await markPnpmPatchRefreshPendingAsync(subspaceTempFolder, this.#rushConfiguration.variants);
        }
        // A saved mapping must never refer to a missing patch file.
        this.#unsavedPatchFiles = Object.fromEntries(
          publishing.flatMap((name) => (patchFiles?.[name] === undefined ? [] : [[name, patchFiles[name]]]))
        );
        await writePatchFilesAsync(
          rushPnpmPatchesFolder,
          before?.patchFiles,
          patchFiles,
          this.#committedPatchFiles
        );
        // Other settings may have been saved meanwhile. Reload them, and save without yielding.
        const latest: PnpmOptionsConfiguration = this.#loadLatestPnpmOptions(
          this.#getRequiredPnpmOptions(),
          subspaceTempFolder
        );
        const latestCurrent: Record<string, string> | undefined = normalizePatchedDependencies(
          latest.globalPatchedDependencies,
          subspaceTempFolder
        );
        checkConflicts(latestCurrent, latest.jsonFilename);
        checkPatchOverrides(latest, pnpmMajor, subspaceTempFolder, previous, patchedDependencies);
        const updated: Record<string, string> = { ...latestCurrent };
        for (const [name, file] of changes) {
          if (file === undefined) {
            delete updated[name];
          } else {
            updated[name] = file;
          }
        }
        if (!Objects.areDeepEqual(latestCurrent ?? {}, updated)) {
          latest.updateGlobalPatchedDependencies(Object.keys(updated).length ? updated : undefined);
        }
        this.#unsavedPatchFiles = undefined;
        // Another mapping may share a removed patch file.
        const saved: Record<string, string> | undefined = getEffectivePatchedDependencies(latest, pnpmMajor);
        const referenced: Set<string> = this.#getReferencedPatchFiles(saved);
        const includesPatches: boolean = mayIncludePatchedDependencies(latest, pnpmMajor);
        if (includesPatches) {
          const removed: string[] = Object.keys(before?.patchFiles ?? {}).filter(
            (name) => !Object.hasOwn(patchFiles ?? {}, name)
          );
          await keepIncludedPatchFilesAsync(this.#terminal, rushPnpmPatchesFolder, removed, referenced);
        }
        reportKeptPatchFiles(
          this.#terminal,
          rushPnpmPatchesFolder,
          await deletePatchFilesAsync(
            rushPnpmPatchesFolder,
            before?.patchFiles,
            patchFiles,
            referenced,
            this.#committedPatchFiles
          ),
          'while "rush-pnpm" was running'
        );
        reportIncludedPatchFiles(
          this.#terminal,
          await restoreProtectedPatchFilesAsync(
            subspaceTempFolder,
            rushPnpmPatchesFolder,
            this.#rollback?.protectedPatchFiles,
            saved,
            undefined,
            includesPatches
          )
        );

        await this.#doRushUpdateAsync();

        this.#terminal.writeWarningLine(
          `Rush refreshed the ${RushConstants.pnpmConfigFilename}, shrinkwrap file and patch files under the ` +
            `"${rushPnpmPatchesFolder}" folder.\n` +
            '  Please commit this change to Git.'
        );
        break;
      }
      case 'approve-builds': {
        await this.#syncApprovedBuildsAsync(subspaceTempFolder);
        break;
      }
      case 'update':
      case 'upgrade':
      case 'up': {
        // When "pnpm up" / "pnpm update" runs, PNPM writes any updated catalog versions to the
        // generated "catalogs" section of common/temp/<subspace>/pnpm-workspace.yaml. That file is
        // regenerated on every install, so the updated versions must be synced back to the
        // "globalCatalogs" field of pnpm-config.json for the change to be persisted.
        const { pnpmOptions: loadedPnpmOptions, pnpmConfigFilePath } = getEffectivePnpmOptions(
          this.#subspace,
          this.#rushConfiguration
        );
        if (loadedPnpmOptions.jsonFilename === undefined) {
          // The legacy "pnpmOptions" field in rush.json does not support catalogs
          break;
        }
        const newGlobalCatalogs: PnpmCatalogs | undefined = await readWorkspaceCatalogsAsync(
          await FileSystem.readFileAsync(`${subspaceTempFolder}/${RushConstants.pnpmWorkspaceFileName}`)
        );
        // Load other settings after the last asynchronous read, since they may have been saved meanwhile.
        const pnpmOptions: PnpmOptionsConfiguration = this.#loadLatestPnpmOptions(
          loadedPnpmOptions,
          loadedPnpmOptions === this.#subspace.getPnpmOptions()
            ? subspaceTempFolder
            : this.#rushConfiguration.commonTempFolder
        );

        const currentGlobalCatalogs: PnpmCatalogs | undefined = pnpmOptions.globalCatalogs;
        const previousCatalogs: PnpmCatalogs | undefined = before ? before.catalogs : currentGlobalCatalogs;
        if (Objects.areDeepEqual(previousCatalogs, newGlobalCatalogs)) {
          break;
        }

        // A workspace cannot tell us which entries other subspaces sharing the file still use.
        const subspacesSharingPnpmConfig: Subspace[] = getOtherSubspacesSharingPnpmConfig(
          this.#subspace,
          this.#rushConfiguration
        );
        const updatedCatalogs: PnpmCatalogs | undefined = applyWorkspaceCatalogChanges(
          currentGlobalCatalogs,
          previousCatalogs,
          newGlobalCatalogs,
          subspacesSharingPnpmConfig.length > 0
        );
        const configChanged: boolean = !Objects.areDeepEqual(currentGlobalCatalogs, updatedCatalogs);
        if (configChanged) {
          await pnpmOptions.updateGlobalCatalogsAsync(updatedCatalogs);
        }
        // A previous attempt may have saved the configuration but failed to refresh the lockfile.
        await this.#doRushUpdateAsync();

        if (configChanged) {
          this.#terminal.writeWarningLine(
            `Rush refreshed the ${RushConstants.pnpmConfigFilename} and shrinkwrap file.\n` +
              '  Please commit this change to Git.'
          );

          if (subspacesSharingPnpmConfig.length > 0) {
            // Their lockfiles still have the old catalogs, so their next "rush install" would fail
            const updateCommands: string[] = subspacesSharingPnpmConfig.map(
              (subspace: Subspace) => `    rush update --subspace ${subspace.subspaceName}`
            );
            this.#terminal.writeWarningLine(
              `The catalogs were updated in ${pnpmConfigFilePath}, which is also used by other subspaces.\n` +
                '  Run these commands to update their shrinkwrap files, then commit those changes to Git:\n' +
                updateCommands.join('\n')
            );
          }
        }
        break;
      }
    }
  }

  async #syncApprovedBuildsAsync(subspaceTempFolder: string): Promise<void> {
    const pnpmOptions: PnpmOptionsConfiguration = getApproveBuildsPnpmOptionsOrThrow(
      this.#subspace,
      this.#rushConfiguration
    );
    const semver: typeof import('semver') = await import('semver');
    const settings: PnpmBuildSetting[] = getBuildSettingsToUpdate(
      this.#rushConfiguration,
      pnpmOptions,
      semver
    );
    // Only what PNPM changed counts: the generated files can be out of date, for example when the settings in
    // pnpm-config.json changed since the last install, and must not bring back what was removed from it.
    // The packages that "pnpmWorkspaceSettings" ignores are already recorded, and stay where they are.
    const ignoredByWorkspaceSettings: string[] = getStringArray(
      pnpmOptions.pnpmWorkspaceSettings?.ignoredBuiltDependencies
    );
    const baseline: IBuildPolicySnapshot = this.#approveBuildsBaseline ?? EMPTY_BUILD_POLICY_SNAPSHOT;
    const snapshot: IBuildPolicySnapshot = await readBuildPolicySnapshotAsync(
      subspaceTempFolder,
      this.#rushConfiguration.packageManagerToolVersion
    );
    const decisions: IBuildDecisions = getNewBuildDecisions(baseline, snapshot, ignoredByWorkspaceSettings);
    const context: IApprovalContext = {
      rushConfiguration: this.#rushConfiguration,
      subspace: this.#subspace,
      approvalInputs: this.#approvalInputs
    };
    let changed: boolean;
    try {
      changed = await this.#persistBuildDecisionsAsync(pnpmOptions, settings, decisions, context);
    } catch (e) {
      const error: Error = e as Error;
      throw await getUnsavedDecisionsErrorAsync(
        error,
        decisions,
        snapshot,
        settings,
        context,
        this.#terminal,
        semver,
        this.#approvalIgnoreScripts
      );
    }

    const extensionAdvice: string | undefined = await getRuntimeSettingsAdviceAsync(
      snapshot,
      context,
      this.#terminal,
      this.#approvalIgnoreScripts
    );
    if (extensionAdvice) {
      // The saved decisions retire the rollback, which keeps PNPM's files for the user to compare.
      if (changed) this.#retireRollback();
      throw new Error(
        (changed ? 'Rush saved the build decisions.  ' : '') +
          `Rush stopped before regenerating ${RushConstants.pnpmWorkspaceFileName}.  ${extensionAdvice}`
      );
    }
    if (!changed) {
      return;
    }

    // The decisions are saved, so this retires the rollback. A failed install keeps the new pending list.
    await this.#doRushUpdateAsync();
    const legacy: boolean = !settings.includes('globalAllowBuilds');
    if (!legacy) {
      const workspaceYamlFilename: string = `${subspaceTempFolder}/${RushConstants.pnpmWorkspaceFileName}`;
      const installed: PnpmWorkspaceFile | undefined =
        await PnpmWorkspaceFile.tryLoadAsync(workspaceYamlFilename);
      for (const [packageName, allowed] of Object.entries(pnpmOptions.globalAllowBuilds ?? {})) {
        if (installed?.allowBuilds?.[packageName] !== allowed) {
          throw new Error(
            `Rush saved "${packageName}": ${allowed} in ${RushConstants.pnpmConfigFilename}, but the installation ` +
              `did not apply it to ${workspaceYamlFilename}.`
          );
        }
      }
    }

    this.#terminal.writeWarningLine(
      `Rush refreshed the ${RushConstants.pnpmConfigFilename} and shrinkwrap file.\n  Please commit this change to Git.` +
        (legacy
          ? '\n  PNPM 10 applies the legacy lists of a package that is already installed only after ' +
            '"rush install --purge"; migrate to "globalAllowBuilds" with PNPM 10.26.0 or newer to avoid that.'
          : '')
    );
  }

  /** Returns whether it saved any decisions. A stop after a save must not restore their pending builds. */
  async #persistBuildDecisionsAsync(
    pnpmOptions: PnpmOptionsConfiguration,
    settings: readonly PnpmBuildSetting[],
    decisions: IBuildDecisions,
    context: IApprovalContext
  ): Promise<boolean> {
    const { globalOnlyBuiltDependencies, globalNeverBuiltDependencies } = pnpmOptions;
    const ignored: string[] = getStringArray(pnpmOptions.pnpmWorkspaceSettings?.ignoredBuiltDependencies);
    if (!settings.includes('globalAllowBuilds')) {
      // PNPM 10.x with the legacy lists records its answers in onlyBuiltDependencies and ignoredBuiltDependencies
      // in package.json. Add them to the lists in pnpm-config.json, and never remove or change one that is there.
      const currentOnly: string[] = globalOnlyBuiltDependencies ?? [];
      const { approvals, denials } = getLegacyBuildDecisions(
        decisions,
        currentOnly,
        globalNeverBuiltDependencies ?? [],
        ignored,
        this.#terminal
      );
      if (approvals.length > 0 && globalNeverBuiltDependencies && !globalOnlyBuiltDependencies) {
        throw new Error(getNeverBuiltDependenciesConflictMessage());
      }

      const recordDenials: boolean = denials.length > 0 && settings.includes('ignoredBuiltDependencies');
      if (this.#rollback && (approvals.length > 0 || recordDenials)) {
        const intent: IRushPnpmRollback = { ...this.#rollback };
        // Only this command's approvals: others may be removed later without unsaving them.
        if (approvals.length > 0) intent.onlyBuiltDependencies = approvals;
        if (recordDenials) intent.ignoredBuiltDependencies = denials;
        await this.#saveRollbackAsync(intent);
      }

      // The two lists are saved separately. Until the first write succeeds, neither group is persisted.
      if (approvals.length > 0) {
        checkCanSaveDecisions(pnpmOptions, settings, context);
        await pnpmOptions.updateGlobalOnlyBuiltDependenciesAsync([...currentOnly, ...approvals]);
      }
      if (recordDenials) {
        // "globalNeverBuiltDependencies" cannot be combined with "globalOnlyBuiltDependencies" in PNPM 10.
        // The install decides whether the settings apply, and it uses the setting of the whole repository.
        checkCanSaveDecisions(pnpmOptions, settings, context);
        await pnpmOptions._addIgnoredBuiltDependenciesAsync(denials);
      } else if (denials.length > 0) {
        // The saved approvals retire the rollback, as for the "packageExtensions" stop.
        if (approvals.length > 0) this.#retireRollback();
        throw new Error(
          (approvals.length > 0 ? 'Rush saved the approvals.  ' : '') + 'Rush could not save the denials.'
        );
      }
      return approvals.length > 0 || denials.length > 0;
    }

    // PNPM 11+ ignores the legacy lists in pnpm-config.json, so Rush installed them as allowBuilds entries
    // and PNPM approved against those. Saving allowBuilds replaces the lists.
    const currentAllowBuilds: Record<string, boolean> | undefined = getEffectiveAllowBuilds(pnpmOptions);
    // The entries in pnpm-config.json win over what PNPM recorded, and approving never removes one, so a
    // mismatch cannot make the policy less restrictive.
    const { approvedAllowBuilds, newDecisions } = mergeAllowBuildsDecisions(
      decisions,
      currentAllowBuilds,
      ignored,
      this.#terminal,
      parseInt(this.#rushConfiguration.packageManagerToolVersion, 10) === 10
    );
    const hasDecisions: boolean = newDecisions.approved.length > 0 || newDecisions.denied.length > 0;
    if (hasDecisions) {
      if (this.#rollback) {
        await this.#saveRollbackAsync({
          ...this.#rollback,
          allowBuilds: Object.fromEntries(
            Object.entries(approvedAllowBuilds).filter(
              ([name]) => !currentAllowBuilds || !Object.hasOwn(currentAllowBuilds, name)
            )
          )
        });
      }
      checkCanSaveDecisions(pnpmOptions, settings, context);
      await pnpmOptions.updateGlobalAllowBuildsAsync(approvedAllowBuilds);
    }
    return hasDecisions;
  }

  // Patches and decisions are now persisted. A later failure must not undo their generated inputs or resurrect an
  // obsolete pending-build list. The record stays until the command finishes, which first invalidates the installation
  // if it fails, so that a process stopped before then is recovered from the saved settings.
  #retireRollback(): void {
    if (this.#rollback && this.#commandName && RUSH_PNPM_SUBSPACE_CONFIG_COMMANDS.has(this.#commandName)) {
      this.#rollback = undefined;
      this.#rollbackRetired = true;
    }
  }

  async #doRushUpdateAsync(): Promise<void> {
    this.#retireRollback();
    if (this.#doRushUpdateAsyncOverride) {
      await this.#doRushUpdateAsyncOverride();
      return;
    }

    this.#terminal.writeLine();
    this.#terminal.writeLine(Colorize.green('Running "rush update"'));
    this.#terminal.writeLine();

    // Use the saved configuration, including the new policy and edits that other processes made while PNPM was running.
    const rushConfiguration: RushConfiguration = RushConfiguration.loadFromConfigurationFile(
      this.#rushConfiguration.rushJsonFile
    );
    if (this.#commandName === 'approve-builds') {
      checkApprovalContext(rushConfiguration, {
        rushConfiguration: this.#rushConfiguration,
        subspace: this.#subspace,
        approvalInputs: this.#approvalInputs
      });
      await checkSavedApprovalEnvironmentAsync(
        rushConfiguration,
        this.#subspace.subspaceName,
        this.#terminal,
        this.#approvalIgnoreScripts
      );
    }
    const subspace: Subspace = rushConfiguration.getSubspace(this.#subspace.subspaceName);
    const rushGlobalFolder: RushGlobalFolder = new RushGlobalFolder();
    const purgeManager: PurgeManager = new PurgeManager(rushConfiguration, rushGlobalFolder);
    const installManagerOptions: IInstallManagerOptions = {
      debug: this.#debugEnabled,
      rushPnpmContext: 'follow-up',
      allowShrinkwrapUpdates: true,
      bypassPolicy: false,
      noLink: false,
      fullUpgrade: false,
      recheckShrinkwrap: true,
      networkConcurrency: undefined,
      offline: false,
      collectLogFile: false,
      variant: process.env[EnvironmentVariableNames.RUSH_VARIANT], // For `rush-pnpm`, only use the env var
      maxInstallAttempts: RushConstants.defaultMaxInstallAttempts,
      pnpmFilterArgumentValues: [],
      selectedProjects: new Set(rushConfiguration.projects),
      checkOnly: false,
      subspace,
      terminal: this.#terminal
    };

    const installManagerFactoryModule: typeof import('../logic/InstallManagerFactory') = await import(
      /* webpackChunkName: 'InstallManagerFactory' */
      '../logic/InstallManagerFactory'
    );
    const installManager: BaseInstallManager =
      await installManagerFactoryModule.InstallManagerFactory.getInstallManagerAsync(
        rushConfiguration,
        rushGlobalFolder,
        purgeManager,
        installManagerOptions
      );
    try {
      await installManager.doInstallAsync();
    } finally {
      await purgeManager.startDeleteAllAsync();
    }
  }
}

interface IPnpmSyncSettings {
  catalogs?: PnpmCatalogs;
  patchedDependencies?: Record<string, string>;
  patchFiles?: Record<string, string>;
}

function _getOperands(pnpmArgs: readonly string[], commandIndex: number): string[] {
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
