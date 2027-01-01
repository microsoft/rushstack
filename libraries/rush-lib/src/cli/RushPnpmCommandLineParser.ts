// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import * as fs from 'node:fs';
import * as path from 'node:path';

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
import type { RushConfigurationProject } from '../api/RushConfigurationProject';
import { NodeJsCompatibility } from '../logic/NodeJsCompatibility';
import { RushConstants } from '../logic/RushConstants';
import { RushGlobalFolder } from '../api/RushGlobalFolder';
import { PurgeManager } from '../logic/PurgeManager';
import { acquireRepositoryLockAsync } from '../logic/RepositoryLockWait';
import type { IBuiltInPluginConfiguration } from '../pluginFramework/PluginLoader/BuiltInPluginLoader';
import type { BaseInstallManager } from '../logic/base/BaseInstallManager';
import type { IInstallManagerOptions } from '../logic/base/BaseInstallManagerTypes';
import { Utilities } from '../utilities/Utilities';
import { getNpmrcEnvironmentVariables, normalizePnpmEnvironmentVariables } from '../utilities/npmrcUtilities';
import { InstallHelpers } from '../logic/installManager/InstallHelpers';
import type { Subspace } from '../api/Subspace';
import {
  getOnlyBuiltDependenciesFile,
  getPnpmBuildPolicySources,
  type PnpmBuildSetting,
  type PnpmOptionsConfiguration
} from '../logic/pnpm/PnpmOptionsConfiguration';
import {
  getCommonPnpmConfigFilePath,
  getEffectiveAllowBuilds,
  getEffectivePnpmOptions,
  getOtherSubspacesSharingPnpmConfig,
  mergePnpmCatalogs,
  type PnpmCatalogs
} from '../logic/pnpm/EffectivePnpmOptions';
import { PnpmWorkspaceFile } from '../logic/pnpm/PnpmWorkspaceFile';
import {
  checkApprovalSelectorsAsync,
  checkBuildDenials,
  checkBuildSettingsUnchanged,
  checkPnpmApprovalEnvironmentAsync,
  checkPnpmBuildGrantsAsync,
  isPnpmBlanketBuildOption,
  isPnpmDirectoryOption
} from '../logic/pnpm/PnpmBuildPolicy';
import { getPnpmConfigEnvironment, getYamlSetting } from '../logic/pnpm/PnpmLinkExclusion';
import { EnvironmentVariableNames } from '../api/EnvironmentConfiguration';
import { initializeDotEnv } from '../logic/dotenv';
import {
  addDefaultRecursiveFlagIfNeeded,
  getPnpmBuildArgs,
  getPnpmCommandIndex,
  isPnpmInformationalRequest,
  PNPM_OPTIONS_WITH_VALUE,
  PNPM_SEPARATOR
} from './RushPnpmCommandLineArguments';

const RUSH_SKIP_CHECKS_PARAMETER: string = '--rush-skip-checks';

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

function getApprovalOperands(
  args: readonly string[],
  commandIndex: number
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
    const name: string = option.replace(/^-+(?:no-)*(?:config\.)?(?:no-)*/i, '');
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
      ambiguous = !arg.includes('=') && !['--yes', '-y', '--silent', '--no-color', '--stream'].includes(arg);
    }
  }
  return { operands, mayPrompt };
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
  #commandIndex: number = 0;
  #commandName: string | undefined;
  readonly #debugEnabled: boolean;
  #subspace: Subspace;
  readonly #doRushUpdateAsyncOverride: (() => Promise<void>) | undefined;
  // The generated build settings as they were before PNPM ran "approve-builds"
  #approveBuildsBaseline: IBuildPolicySnapshot | undefined;
  #approvalIgnoreScripts: boolean = false;
  readonly #approvalInputs: IApprovalInputs | undefined;
  #approvalMayHaveChangedOutputs: boolean = false;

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
    testOptions?: Pick<IRushPnpmCommandLineParserTestOptions, 'rushConfiguration' | 'subspace'>
  ): Promise<void> {
    const terminal: Terminal = new Terminal(new ConsoleTerminalProvider());
    const rushConfiguration: RushConfiguration =
      testOptions?.rushConfiguration ?? Object.create(RushConfiguration.prototype);
    const subspace: Subspace = testOptions?.subspace ?? Object.create(null);
    const parser: RushPnpmCommandLineParser = new RushPnpmCommandLineParser({}, terminal, false, {
      commandName: testOptions && pnpmArgs.includes('approve-builds') ? 'approve-builds' : '',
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
  public static async _runForTestingAsync(testOptions: IRushPnpmCommandLineParserTestOptions): Promise<void> {
    const parser: RushPnpmCommandLineParser = new RushPnpmCommandLineParser(
      {},
      testOptions.terminal,
      false,
      testOptions
    );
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
      if (this.#commandName !== 'approve-builds') {
        await this.#executeAndSyncAsync();
        return;
      }

      // Even "rush install --check-only" regenerates the files in which PNPM records its answers.
      const { lock } = await acquireRepositoryLockAsync({
        lockFolder: this.#rushConfiguration.commonTempFolder,
        wait: undefined,
        terminal: this.#terminal
      });
      if (!lock) {
        throw new Error('Another Rush command is already running in this repository.');
      }
      try {
        // The settings are merged with what the file has at this point, which the answers of PNPM must not
        // overwrite if the file is changed while PNPM waits for them, so load them before PNPM runs
        this.#subspace.getPnpmOptions();
        // The generated files can be out of date, so only what PNPM changes counts as its decisions
        this.#approveBuildsBaseline = await this.#readBuildPolicySnapshotAsync(
          this.#subspace.getSubspaceTempFolderPath()
        );
        await this.#executeAndSyncAsync();
      } finally {
        // The daemon uses a leftover lock file to invalidate its incremental builds. Preserve
        // that signal from earlier native commands as well as from this approval and update.
        lock.release(!lock.dirtyWhenAcquired && !this.#approvalMayHaveChangedOutputs);
      }
    } catch (error) {
      // PNPM may have succeeded, but the command also needs to record and apply its decisions.
      process.exitCode = 1;
      _reportError(error as Error, this.#terminal, this.#debugEnabled);
    }
  }

  async #executeAndSyncAsync(): Promise<void> {
    await this.#executeAsync();
    if (process.exitCode === 0) {
      await this.#postExecuteAsync();
    } else if (this.#commandName === 'approve-builds' && this.#approveBuildsBaseline) {
      await this.#reportUnsavedDecisionsAsync(this.#approveBuildsBaseline);
    }
  }

  // PNPM records an approval before it runs the build script, and does not ask about the package again after the
  // script fails, so the decisions must be reported even though PNPM failed.
  async #reportUnsavedDecisionsAsync(baseline: IBuildPolicySnapshot): Promise<void> {
    try {
      const folder: string = this.#subspace.getSubspaceTempFolderPath();
      const snapshot: IBuildPolicySnapshot = await this.#readBuildPolicySnapshotAsync(folder);
      const version: string = this.#rushConfiguration.packageManagerToolVersion;
      // PNPM 12 exits 2 on usage errors. JS PNPM can return 2 from a rebuild without changing policy.
      if (process.exitCode === 2 && version.startsWith('12.') && Objects.areDeepEqual(baseline, snapshot)) {
        this.#approvalMayHaveChangedOutputs = false;
      }
      const { pnpmOptions, canReportApprovals } = await this.#loadPolicyForAdviceAsync();
      const extensionAdvice: string | undefined = getPackageExtensionsAdvice(snapshot, pnpmOptions);
      if (extensionAdvice) {
        this.#terminal.writeWarningLine(extensionAdvice);
      }
      const ignored: string[] = getStringArray(pnpmOptions?.pnpmWorkspaceSettings?.ignoredBuiltDependencies);
      const advice: string = getUnsavedDecisionsAdvice(
        getNewBuildDecisions(baseline, snapshot, ignored),
        pnpmOptions,
        this.#getBuildSettingsToUpdate(
          pnpmOptions ?? this.#getApproveBuildsPnpmOptionsOrThrow(),
          await import('semver')
        ),
        canReportApprovals,
        version
      );
      if (advice) {
        this.#terminal.writeWarningLine(`PNPM failed, so Rush did not save its decisions.  ${advice}`);
      }
    } catch (error) {
      this.#terminal.writeWarningLine(
        `PNPM failed, and Rush could not determine which decisions it recorded: ${(error as Error).message}`
      );
    }
  }

  async #loadPolicyForAdviceAsync(): Promise<{
    pnpmOptions: PnpmOptionsConfiguration | undefined;
    canReportApprovals: boolean;
  }> {
    let pnpmOptions: PnpmOptionsConfiguration | undefined;
    try {
      const current: RushConfiguration = RushConfiguration.loadFromConfigurationFile(
        this.#rushConfiguration.rushJsonFile
      );
      const subspace: Subspace = current.getSubspace(this.#subspace.subspaceName);
      pnpmOptions = subspace.getPnpmOptions();
      if (!pnpmOptions) throw new Error(`${subspace.getPnpmConfigFilePath()} does not exist.`);
      // A project move can prevent saving without changing how PNPM interprets the recorded selectors.
      this.#checkApprovalToolchain(current);
      const ignoreScripts: boolean = await checkPnpmApprovalEnvironmentAsync(
        current,
        subspace,
        this.#terminal
      );
      return { pnpmOptions, canReportApprovals: ignoreScripts === this.#approvalIgnoreScripts };
    } catch (error) {
      this.#terminal.writeWarningLine(
        `Rush could not check the current build policy: ${(error as Error).message}`
      );
      return { pnpmOptions, canReportApprovals: false };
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
    const version: string = this.#rushConfiguration.packageManagerToolVersion;

    if (pnpmArgs.length === 1 && isPnpmInformationalRequest(pnpmArgs, 0, version)) return;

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

      this.#commandIndex = getPnpmCommandIndex(pnpmArgs, version);
      if (isPnpmInformationalRequest(pnpmArgs, this.#commandIndex, version)) return;
      const commandName: string = pnpmArgs[this.#commandIndex];
      this.#commandName = commandName;
      if (!this.#commandIndex) addDefaultRecursiveFlagIfNeeded(commandName, pnpmArgs);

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
        /* synonym */
        case 'upgrade':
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
          break;
        }
        case 'approve':
        case 'permissions': {
          if (
            (commandName === 'approve' ||
              (pnpmArgs.includes('approve', this.#commandIndex + 1) &&
                !['list', 'ls', 'help'].includes(pnpmArgs[this.#commandIndex + 1]))) &&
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
          this.#checkApprovalInputs('before PNPM could start');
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
          const pnpmOptions: PnpmOptionsConfiguration = this.#getApproveBuildsPnpmOptionsOrThrow();
          // PNPM 12.11 and newer record the decisions in "permissions" if pnpm-workspace.yaml has that setting, and
          // its rules take precedence over "allowBuilds", so Rush could neither find nor apply what it saves
          if (
            semver.gte(this.#rushConfiguration.packageManagerToolVersion, '12.11.0') &&
            pnpmOptions.pnpmWorkspaceSettings &&
            Object.hasOwn(pnpmOptions.pnpmWorkspaceSettings, 'permissions')
          ) {
            throw new Error(
              `The "rush-pnpm approve-builds" command cannot save the decisions of PNPM because "permissions" ` +
                `is set in "pnpmWorkspaceSettings" in ${pnpmOptions.jsonFilename ?? pnpmOptionsJsonFilename}, ` +
                'where PNPM would record them instead of "allowBuilds".  Edit the build rules in "permissions" ' +
                'yourself, or migrate the rules to "globalAllowBuilds", remove "permissions" and run "rush update".'
            );
          }
          const settings: PnpmBuildSetting[] = this.#getBuildSettingsToUpdate(pnpmOptions, semver);
          this.#throwIfSharedBuildConfig(settings, this.#rushConfiguration);
          await pnpmOptions._checkCanSaveAsync();
          const { globalOnlyBuiltDependencies, globalNeverBuiltDependencies } = pnpmOptions;
          if (settings.includes('globalAllowBuilds')) {
            if (globalOnlyBuiltDependencies || globalNeverBuiltDependencies) {
              // The legacy lists become "globalAllowBuilds" entries, which fails if another file defines them
              await pnpmOptions._checkGlobalAllowBuildsUpdateAsync(getEffectiveAllowBuilds(pnpmOptions));
            }
          } else {
            // PNPM 10 with the legacy lists: the approvals are added to "globalOnlyBuiltDependencies"
            if (globalNeverBuiltDependencies && !globalOnlyBuiltDependencies) {
              throw new Error(getNeverBuiltDependenciesConflictMessage());
            }
            await pnpmOptions._checkGlobalOnlyBuiltDependenciesUpdateAsync(globalOnlyBuiltDependencies ?? []);
          }
          break;
        }

        // Known safe
        case 'audit':
        case 'exec':
        case 'ignored-builds':
        case 'list':
        /* synonym */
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

  async #executeAsync(): Promise<void> {
    const rushConfiguration: RushConfiguration = this.#rushConfiguration;
    const workspaceFolder: string = this.#subspace.getSubspaceTempFolderPath();
    const version: string = rushConfiguration.packageManagerToolVersion;
    const isPnpm11OrNewer: boolean = parseInt(version, 10) >= 11;
    const npmConfigAliases: Map<string, string> = new Map();
    const pnpmEnvironmentMap: EnvironmentMap = new EnvironmentMap(
      isPnpm11OrNewer ? normalizePnpmEnvironmentVariables(process.env, npmConfigAliases) : process.env
    );

    if (rushConfiguration.pnpmOptions.pnpmStorePath) {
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

    // Pin the selected subspace after applying overrides. Newer PNPM prefers its own spelling.
    pnpmEnvironmentMap.set('NPM_CONFIG_WORKSPACE_DIR', workspaceFolder);
    if (isPnpm11OrNewer) {
      pnpmEnvironmentMap.set('PNPM_CONFIG_WORKSPACE_DIR', workspaceFolder);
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
    const workingDirectory: string = process.cwd();
    if (this.#commandName === 'approve-builds') {
      if (this.#approveBuildsBaseline) {
        this.#approvalIgnoreScripts = await checkPnpmApprovalEnvironmentAsync(
          rushConfiguration,
          this.#subspace,
          this.#terminal,
          {
            cwd: workingDirectory,
            env: environment,
            workspace: this.#approveBuildsBaseline.workspace
          }
        );
        const semver: typeof import('semver') = await import('semver');
        const denials: string[] = this.#checkInstalledBuildPolicy(this.#approveBuildsBaseline, semver);
        await checkApprovalSelectorsAsync(
          version,
          workspaceFolder,
          denials,
          getApprovalOperands(this.#pnpmArgs, this.#commandIndex)
        );
        // PNPM 10 requires an absolute path to load the generated shim even for an equivalent relative root.
        if (!isPnpm11OrNewer) environment.NPM_CONFIG_LOCKFILE_DIR = workspaceFolder;
        const pnpmOptions: PnpmOptionsConfiguration = this.#getApproveBuildsPnpmOptionsOrThrow();
        const settings: PnpmBuildSetting[] = this.#getBuildSettingsToUpdate(pnpmOptions, semver);
        checkBuildSettingsUnchanged(pnpmOptions, 'before PNPM could start');
        // Another subspace may have started to inherit the policy since the check during initialization.
        this.#throwIfSharedBuildConfig(settings, this.#rushConfiguration);
      }
      this.#checkApprovalInputs('before PNPM could start');
      // PNPM may run a pending build even if it fails or the approval was already in the generated policy.
      this.#approvalMayHaveChangedOutputs = true;
    } else if (this.#commandName) {
      const buildArgs: readonly string[] | undefined = getPnpmBuildArgs(
        this.#commandName,
        this.#pnpmArgs,
        this.#commandIndex,
        version
      );
      if (buildArgs) {
        const { pnpmOptions } = getEffectivePnpmOptions(this.#subspace, rushConfiguration);
        await checkPnpmBuildGrantsAsync(
          pnpmOptions,
          {
            version,
            env: getPnpmConfigEnvironment(environment, { keepEnvironment: true }),
            cwd: workingDirectory,
            workspaceFolder,
            terminal: this.#terminal
          },
          (await this.#readBuildPolicySnapshotAsync(workspaceFolder)).workspace,
          buildArgs
        );
      }
    }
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

      // A process terminated by a signal has no exit code.
      process.exitCode = exitCode ?? 1;
    } catch (e) {
      if (this.#commandName === 'approve-builds') {
        throw e;
      }
      this.#terminal.writeDebugLine(`Error: ${e}`);
    }
  }

  async #postExecuteAsync(): Promise<void> {
    const commandName: string | undefined = this.#commandName;
    if (!commandName) {
      return;
    }

    const subspaceTempFolder: string = this.#subspace.getSubspaceTempFolderPath();

    switch (commandName) {
      case 'patch-remove':
      case 'patch-commit': {
        // why need to throw error when pnpm-config.json not exists?
        // 1. pnpm-config.json is required for `rush-pnpm patch-commit`. Rush writes the patched dependency to the pnpm-config.json when finishes.
        // 2. we can not fallback to use Monorepo config folder (common/config/rush) due to that this command is intended to apply to input subspace only.
        //    It will produce unexpected behavior if we use the fallback.
        if (this.#subspace.getPnpmOptions() === undefined) {
          const subspaceConfigFolder: string = this.#subspace.getSubspaceConfigFolderPath();
          this.#terminal.writeErrorLine(
            `The "rush-pnpm patch-commit" command cannot proceed without a pnpm-config.json file.` +
              `  Create one in this folder: ${subspaceConfigFolder}`
          );
          break;
        }

        const pnpmOptions: PnpmOptionsConfiguration | undefined = this.#subspace.getPnpmOptions();
        const pnpmVersion: string = this.#rushConfiguration.packageManagerToolVersion;
        const semver: typeof import('semver') = await import('semver');

        let newGlobalPatchedDependencies: Record<string, string> | undefined;
        if (semver.gte(pnpmVersion, '11.0.0')) {
          // PNPM 11+ stores patchedDependencies in pnpm-workspace.yaml instead of the package.json "pnpm" field
          const workspaceFile: PnpmWorkspaceFile | undefined = await PnpmWorkspaceFile.tryLoadAsync(
            `${subspaceTempFolder}/${RushConstants.pnpmWorkspaceFileName}`
          );
          newGlobalPatchedDependencies = workspaceFile?.patchedDependencies;
        } else {
          // PNPM 10.x and earlier store patchedDependencies in the package.json "pnpm" field
          // Example: "C:\MyRepo\common\temp\package.json"
          const commonPackageJsonFilename: string = `${subspaceTempFolder}/${FileConstants.PackageJson}`;
          const commonPackageJson: JsonObject = JsonFile.load(commonPackageJsonFilename);
          newGlobalPatchedDependencies = commonPackageJson?.pnpm?.patchedDependencies;
        }

        const currentGlobalPatchedDependencies: Record<string, string> | undefined =
          pnpmOptions?.globalPatchedDependencies;

        if (!Objects.areDeepEqual(currentGlobalPatchedDependencies, newGlobalPatchedDependencies)) {
          const commonTempPnpmPatchesFolder: string = `${subspaceTempFolder}/${RushConstants.pnpmPatchesFolderName}`;
          const rushPnpmPatchesFolder: string = this.#subspace.getSubspacePnpmPatchesFolderPath();

          // Copy (or delete) common\temp\subspace\patches\ --> common\config\pnpm-patches\ OR common\config\rush\pnpm-patches\
          if (FileSystem.exists(commonTempPnpmPatchesFolder)) {
            FileSystem.ensureEmptyFolder(rushPnpmPatchesFolder);
            // eslint-disable-next-line no-console
            console.log(`Copying ${commonTempPnpmPatchesFolder}`);
            // eslint-disable-next-line no-console
            console.log(`  --> ${rushPnpmPatchesFolder}`);
            FileSystem.copyFiles({
              sourcePath: commonTempPnpmPatchesFolder,
              destinationPath: rushPnpmPatchesFolder
            });
          } else {
            if (FileSystem.exists(rushPnpmPatchesFolder)) {
              // eslint-disable-next-line no-console
              console.log(`Deleting ${rushPnpmPatchesFolder}`);
              FileSystem.deleteFolder(rushPnpmPatchesFolder);
            }
          }

          // Update patchedDependencies to pnpm configuration file
          pnpmOptions?.updateGlobalPatchedDependencies(newGlobalPatchedDependencies);

          // Rerun installation to update
          await this.#doRushUpdateAsync();

          this.#terminal.writeWarningLine(
            `Rush refreshed the ${RushConstants.pnpmConfigFilename}, shrinkwrap file and patch files under the ` +
              `"${commonTempPnpmPatchesFolder}" folder.\n` +
              '  Please commit this change to Git.'
          );
        }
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
        const { pnpmOptions, pnpmConfigFilePath } = getEffectivePnpmOptions(
          this.#subspace,
          this.#rushConfiguration
        );
        if (pnpmOptions.jsonFilename === undefined) {
          // The legacy "pnpmOptions" field in rush.json does not support catalogs
          break;
        }

        const workspaceYamlFilename: string = `${subspaceTempFolder}/pnpm-workspace.yaml`;
        const yamlModule: typeof import('js-yaml') = await import('js-yaml');
        const workspaceYamlContent: string = await FileSystem.readFileAsync(workspaceYamlFilename);
        const workspaceYaml: IPnpmWorkspaceYamlCatalogs = (yamlModule.load(workspaceYamlContent) ??
          {}) as IPnpmWorkspaceYamlCatalogs;
        const currentGlobalCatalogs: PnpmCatalogs | undefined = pnpmOptions.globalCatalogs;
        let newGlobalCatalogs: PnpmCatalogs | undefined = getCatalogsFromWorkspaceYaml(workspaceYaml);

        // This subspace's workspace can't show which entries other subspaces sharing the file use,
        // so never remove any
        const subspacesSharingPnpmConfig: Subspace[] = getOtherSubspacesSharingPnpmConfig(
          this.#subspace,
          this.#rushConfiguration
        );
        if (subspacesSharingPnpmConfig.length > 0) {
          newGlobalCatalogs = mergePnpmCatalogs(currentGlobalCatalogs, newGlobalCatalogs);
        }

        if (!Objects.areDeepEqual(currentGlobalCatalogs, newGlobalCatalogs)) {
          await pnpmOptions.updateGlobalCatalogsAsync(newGlobalCatalogs);
          await this.#doRushUpdateAsync();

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

  /**
   * Requires a local pnpm-config.json instead of falling back to the common file.
   * File identity is checked separately before each write since links can change during the prompt.
   */
  #getApproveBuildsPnpmOptionsOrThrow(): PnpmOptionsConfiguration {
    const subspace: Subspace = this.#subspace;
    const pnpmOptions: PnpmOptionsConfiguration | undefined = subspace.getPnpmOptions();
    if (pnpmOptions) {
      return pnpmOptions;
    }

    const subspaceConfigFolder: string = subspace.getSubspaceConfigFolderPath();
    if (!this.#rushConfiguration.subspacesFeatureEnabled) {
      throw new Error(
        `The "rush-pnpm approve-builds" command cannot proceed without a pnpm-config.json file.` +
          `  Create one in this folder: ${subspaceConfigFolder}`
      );
    }

    const { pnpmConfigFilePath } = getEffectivePnpmOptions(subspace, this.#rushConfiguration);
    const otherSubspaces: Subspace[] = getOtherSubspacesSharingPnpmConfig(subspace, this.#rushConfiguration);
    const sharedWith: string =
      otherSubspaces.length > 0
        ? `also used by the ${otherSubspaces.map((otherSubspace) => `"${otherSubspace.subspaceName}"`).join(', ')} subspace`
        : 'shared by the subspaces that have no pnpm-config.json of their own';
    throw new Error(
      `The "rush-pnpm approve-builds" command cannot proceed because the "${subspace.subspaceName}" subspace ` +
        `has no pnpm-config.json file of its own. It uses ${pnpmConfigFilePath}, which is ${sharedWith}, ` +
        `so approving build scripts would also allow them in those subspaces.` +
        `  To record the approvals for this subspace only, create a pnpm-config.json file in this folder: ` +
        subspaceConfigFolder
    );
  }

  #getBuildSettingsToUpdate(
    pnpmOptions: PnpmOptionsConfiguration,
    semver: typeof import('semver')
  ): PnpmBuildSetting[] {
    const version: string = this.#rushConfiguration.packageManagerToolVersion;
    const { globalOnlyBuiltDependencies, globalNeverBuiltDependencies } = pnpmOptions;
    if (
      semver.lt(version, '11.0.0') &&
      (semver.lt(version, '10.26.0') || globalOnlyBuiltDependencies || globalNeverBuiltDependencies)
    ) {
      return this.#rushConfiguration.pnpmOptions.useWorkspaces && semver.gte(version, '10.6.0')
        ? ['globalOnlyBuiltDependencies', 'ignoredBuiltDependencies']
        : ['globalOnlyBuiltDependencies'];
    }

    // Migrating a legacy list also removes it from every configuration that inherits it.
    const settings: PnpmBuildSetting[] = ['globalAllowBuilds'];
    if (globalOnlyBuiltDependencies) {
      settings.push('globalOnlyBuiltDependencies');
    }
    if (globalNeverBuiltDependencies) {
      settings.push('globalNeverBuiltDependencies');
    }
    return settings;
  }

  #throwIfSharedBuildConfig(
    settings: readonly PnpmBuildSetting[],
    rushConfiguration: RushConfiguration
  ): void {
    if (!rushConfiguration.subspacesFeatureEnabled && !this.#rushConfiguration.subspacesFeatureEnabled) {
      return;
    }

    const subspace: Subspace = rushConfiguration.getSubspace(this.#subspace.subspaceName);
    const filename: string = subspace.getPnpmConfigFilePath();
    if (!Path.isEqual(filename, this.#subspace.getPnpmConfigFilePath())) {
      throw new Error(
        `The configuration folder for "${subspace.subspaceName}" changed while PNPM was running.`
      );
    }

    // stat follows symlinks and also identifies hard links. Check the current paths, not cached subspace
    // settings: another subspace can start or stop using the common fallback while PNPM waits for answers.
    const owner: fs.BigIntStats = fs.statSync(filename, { bigint: true });
    const isOwner = (source: string, file: fs.BigIntStats): boolean => {
      if (hasFileId(owner) && hasFileId(file)) {
        return file.dev === owner.dev && file.ino === owner.ino;
      }
      if (Path.isEqual(fs.realpathSync.native(filename), fs.realpathSync.native(source))) {
        return true;
      }
      if (owner.nlink > 1n && file.nlink > 1n && owner.size === file.size) {
        throw new Error(
          `Cannot determine whether ${filename} and ${source} are hard links to the same file ` +
            'because the file system does not provide file IDs. Use a separate pnpm-config.json file.'
        );
      }
      return false;
    };
    const sharesPolicy = (configPath: string): boolean | undefined => {
      try {
        for (const source of getPnpmBuildPolicySources(configPath, settings)) {
          const file: fs.BigIntStats | undefined = fs.statSync(source, {
            bigint: true,
            throwIfNoEntry: false
          });
          if (!file) {
            if (source === configPath) {
              return undefined;
            }
            throw new Error(`${source} does not exist.`);
          }
          if (isOwner(source, file)) {
            return true;
          }
        }
      } catch (error) {
        throw new Error(
          `Build approvals are blocked until the configuration in ${configPath} is fixed. ` +
            `Rush cannot rule out a shared build policy: ${(error as Error).message}`
        );
      }
      return false;
    };
    const common: boolean = sharesPolicy(getCommonPnpmConfigFilePath(rushConfiguration)) ?? false;
    const sharedWith: string[] = [];
    if (common) {
      sharedWith.push('the common configuration');
    }
    for (const other of rushConfiguration.subspaces) {
      if (other !== subspace && (sharesPolicy(other.getPnpmConfigFilePath()) ?? common)) {
        sharedWith.push(`the "${other.subspaceName}" subspace`);
      }
    }
    if (sharedWith.length > 0) {
      throw new Error(
        `The "rush-pnpm approve-builds" command cannot proceed because the "${this.#subspace.subspaceName}" ` +
          `subspace shares ${filename} with ${sharedWith.join(', ')}. ` +
          'Use a separate pnpm-config.json file whose build settings are not inherited by other subspaces.'
      );
    }
  }

  async #readBuildPolicySnapshotAsync(subspaceTempFolder: string): Promise<IBuildPolicySnapshot> {
    // PNPM 10 records its answers as lists in the "pnpm" field of package.json
    // Example: "C:\MyRepo\common\temp\package.json"
    const commonPackageJsonFilename: string = `${subspaceTempFolder}/${FileConstants.PackageJson}`;
    const pnpmSection: JsonObject | undefined = (await FileSystem.existsAsync(commonPackageJsonFilename))
      ? (await JsonFile.loadAsync(commonPackageJsonFilename))?.pnpm
      : undefined;

    // PNPM 10 also copies the lists of pnpm-workspace.yaml (generated from "pnpmWorkspaceSettings") into the ones
    // that it writes to package.json, and those copies are not decisions either
    const workspaceYamlFilename: string = `${subspaceTempFolder}/${RushConstants.pnpmWorkspaceFileName}`;
    let workspaceYaml: unknown;
    if (await FileSystem.existsAsync(workspaceYamlFilename)) {
      const yamlModule: typeof import('js-yaml') = await import('js-yaml');
      workspaceYaml = yamlModule.load(await FileSystem.readFileAsync(workspaceYamlFilename));
    }
    const yamlSettings: Record<string, unknown> = Objects.isRecord(workspaceYaml) ? workspaceYaml : {};
    const { packageExtensions } = yamlSettings;
    const entries: Record<string, unknown> | undefined = Objects.isRecord(yamlSettings.allowBuilds)
      ? yamlSettings.allowBuilds
      : undefined;
    const allowBuilds: Record<string, boolean> = {};
    for (const [packageName, allowed] of Object.entries(entries ?? {})) {
      // PNPM 11 marks the packages that it has not asked about yet with a "set this to true or false" string
      if (typeof allowed === 'boolean') {
        allowBuilds[packageName] = allowed;
      }
    }
    const workspaceIgnored: string[] | undefined =
      yamlSettings.ignoredBuiltDependencies === undefined
        ? undefined
        : getStringArray(yamlSettings.ignoredBuiltDependencies);
    return {
      allowBuilds,
      hasAllowBuilds: !!entries,
      hasManifestAllowBuilds: pnpmSection?.allowBuilds !== undefined,
      hasPermissions: Object.prototype.hasOwnProperty.call(yamlSettings, 'permissions'),
      // PNPM 10's package.json lists (including empty ones) supersede lists from .npmrc.
      workspace: this.#rushConfiguration.packageManagerToolVersion.startsWith('10.')
        ? { ...pnpmSection, ...yamlSettings }
        : yamlSettings,
      hasOnlyBuiltDependenciesFile:
        yamlSettings.onlyBuiltDependenciesFile !== undefined ||
        (parseInt(this.#rushConfiguration.packageManagerToolVersion, 10) === 10 &&
          pnpmSection?.onlyBuiltDependenciesFile !== undefined),
      projectScopedOptionalPeers: yamlSettings.projectScopedOptionalPeers === true,
      workspaceIgnored,
      onlyBuiltDependencies: Array.from(
        new Set([
          ...getStringArray(pnpmSection?.onlyBuiltDependencies),
          ...getStringArray(yamlSettings.onlyBuiltDependencies)
        ])
      ),
      ignoredBuiltDependencies: Array.from(
        new Set([...getStringArray(pnpmSection?.ignoredBuiltDependencies), ...(workspaceIgnored ?? [])])
      ),
      packageExtensions: Objects.isRecord(packageExtensions) ? packageExtensions : {}
    };
  }

  async #syncApprovedBuildsAsync(subspaceTempFolder: string): Promise<void> {
    const pnpmOptions: PnpmOptionsConfiguration = this.#getApproveBuildsPnpmOptionsOrThrow();
    const semver: typeof import('semver') = await import('semver');
    const settings: PnpmBuildSetting[] = this.#getBuildSettingsToUpdate(pnpmOptions, semver);
    // Only what PNPM changed counts: the generated files can be out of date, for example when the settings in
    // pnpm-config.json changed since the last install, and must not bring back what was removed from it.
    // The packages that "pnpmWorkspaceSettings" ignores are already recorded, and stay where they are.
    const ignoredByWorkspaceSettings: string[] = getStringArray(
      pnpmOptions.pnpmWorkspaceSettings?.ignoredBuiltDependencies
    );
    const snapshot: IBuildPolicySnapshot = await this.#readBuildPolicySnapshotAsync(subspaceTempFolder);
    const decisions: IBuildDecisions = getNewBuildDecisions(
      this.#approveBuildsBaseline,
      snapshot,
      ignoredByWorkspaceSettings
    );
    let changed: boolean;
    try {
      changed = await this.#persistBuildDecisionsAsync(
        pnpmOptions,
        settings,
        decisions,
        ignoredByWorkspaceSettings
      );
    } catch (error) {
      // A conflict can stop the whole batch before the first save. Report the other decisions too.
      const { pnpmOptions: current, canReportApprovals } = await this.#loadPolicyForAdviceAsync();
      const advice: string = getUnsavedDecisionsAdvice(
        decisions,
        current,
        current ? this.#getBuildSettingsToUpdate(current, semver) : settings,
        canReportApprovals,
        this.#rushConfiguration.packageManagerToolVersion
      );
      throw new Error(
        [(error as Error).message, advice, getPackageExtensionsAdvice(snapshot, current)]
          .filter(Boolean)
          .join('  ')
      );
    }

    // A previous attempt may already have saved the decisions but left the runtime settings in the YAML.
    if (snapshot.projectScopedOptionalPeers || Object.keys(snapshot.packageExtensions).length > 0) {
      const extensionAdvice: string | undefined = getPackageExtensionsAdvice(
        snapshot,
        (await this.#loadPolicyForAdviceAsync()).pnpmOptions
      );
      if (extensionAdvice) {
        throw new Error(
          (changed ? 'Rush saved the build decisions.  ' : '') +
            `Rush stopped before regenerating ${RushConstants.pnpmWorkspaceFileName}.  ${extensionAdvice}`
        );
      }
    }
    if (!changed) {
      return;
    }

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

  async #persistBuildDecisionsAsync(
    pnpmOptions: PnpmOptionsConfiguration,
    settings: readonly PnpmBuildSetting[],
    decisions: IBuildDecisions,
    ignoredByWorkspaceSettings: readonly string[]
  ): Promise<boolean> {
    const { globalOnlyBuiltDependencies, globalNeverBuiltDependencies } = pnpmOptions;
    const configFilename: string = RushConstants.pnpmConfigFilename;
    const version: string = this.#rushConfiguration.packageManagerToolVersion;
    // PNPM runs the build scripts of a package that an approval selects, even when an ignored entry selects it too
    const isIgnoredByWorkspaceSettings: (selector: string) => boolean = (selector: string) =>
      ignoredByWorkspaceSettings.some((entry: string) =>
        InstallHelpers.doBuildSelectorsOverlap(selector, entry, version)
      );

    if (!settings.includes('globalAllowBuilds')) {
      // PNPM 10.x with the legacy lists records its answers in onlyBuiltDependencies and ignoredBuiltDependencies
      // in package.json. Add them to the lists in pnpm-config.json, and never remove or change one that is there.
      const currentOnly: string[] = globalOnlyBuiltDependencies ?? [];
      const currentNever: string[] = globalNeverBuiltDependencies ?? [];
      const approvals: string[] = [];
      for (const packageName of decisions.approved) {
        if (currentNever.includes(packageName)) {
          this.#terminal.writeWarningLine(
            `PNPM recorded "${packageName}": true, but "globalNeverBuiltDependencies" in ${configFilename} ` +
              `denies it.  Rush kept the denial.`
          );
        } else if (isIgnoredByWorkspaceSettings(packageName)) {
          this.#terminal.writeWarningLine(
            `PNPM recorded "${packageName}": true, but "ignoredBuiltDependencies" in "pnpmWorkspaceSettings" ` +
              `in ${configFilename} denies it.  Rush kept the denial.`
          );
        } else if (!currentOnly.includes(packageName)) {
          approvals.push(packageName);
        }
      }
      const denials: string[] = decisions.denied.filter((packageName) => !currentNever.includes(packageName));
      InstallHelpers.checkPnpm10BuildConflicts([...currentOnly, ...approvals], denials, configFilename);

      if (approvals.length > 0 && globalNeverBuiltDependencies && !globalOnlyBuiltDependencies) {
        throw new Error(getNeverBuiltDependenciesConflictMessage());
      }

      if (denials.length && !settings.includes('ignoredBuiltDependencies')) {
        throw new Error('Rush could not save the denials. No build decisions were saved.');
      }
      if (!approvals.length && !denials.length) return false;

      await this.#checkCanSaveDecisionsAsync(pnpmOptions, settings);
      if (denials.length) {
        await pnpmOptions._addIgnoredBuiltDependenciesAsync(
          denials,
          approvals.length ? [...currentOnly, ...approvals] : undefined
        );
      } else {
        await pnpmOptions.updateGlobalOnlyBuiltDependenciesAsync([...currentOnly, ...approvals]);
      }
      return true;
    }

    // PNPM 11+ ignores the legacy lists in pnpm-config.json, so Rush installed them as allowBuilds entries
    // and PNPM approved against those. Saving allowBuilds replaces the lists.
    const currentAllowBuilds: Record<string, boolean> | undefined = getEffectiveAllowBuilds(pnpmOptions);

    // The entries in pnpm-config.json win over what PNPM recorded, and approving never removes one, so a
    // mismatch cannot make the policy less restrictive.
    const approvedAllowBuilds: Record<string, boolean> = {};
    for (const [packageName, allowed] of Object.entries(currentAllowBuilds ?? {})) {
      approvedAllowBuilds[packageName] = allowed;
    }
    // A broader or differently qualified approval, such as "pkg@file:../pkg.tgz" for a denied "pkg", would let
    // PNPM run what the denial selects
    const getOverlappingDenial = (selector: string): string | undefined =>
      Object.entries(currentAllowBuilds ?? {}).find(
        ([entry, allowed]: [string, boolean]) =>
          !allowed && InstallHelpers.doBuildSelectorsOverlap(selector, entry, version)
      )?.[0];
    const newDecisions: IBuildDecisions = { approved: [], denied: [] };
    for (const [packageNames, allowed] of [
      [decisions.approved, true],
      [decisions.denied, false]
    ] as const) {
      for (const packageName of packageNames) {
        if (!Object.prototype.hasOwnProperty.call(approvedAllowBuilds, packageName)) {
          const denial: string | undefined = allowed ? getOverlappingDenial(packageName) : undefined;
          if (denial !== undefined) {
            this.#terminal.writeWarningLine(
              `PNPM recorded "${packageName}": true, but "${denial}": false in "globalAllowBuilds" in ` +
                `${configFilename} denies it.  Rush kept the denial.`
            );
          } else if (allowed && isIgnoredByWorkspaceSettings(packageName)) {
            this.#terminal.writeWarningLine(
              `PNPM recorded "${packageName}": true, but "ignoredBuiltDependencies" in "pnpmWorkspaceSettings" ` +
                `in ${configFilename} denies it.  Rush kept the denial.`
            );
          } else {
            approvedAllowBuilds[packageName] = allowed;
            (allowed ? newDecisions.approved : newDecisions.denied).push(packageName);
          }
        } else if (approvedAllowBuilds[packageName] !== allowed) {
          if (!allowed) {
            throw new Error(
              `PNPM denied "${packageName}", but ${configFilename} allows it. Resolve the conflict before updating.`
            );
          }
          this.#terminal.writeWarningLine(
            `PNPM recorded "${packageName}": true, but "globalAllowBuilds" in ${configFilename} ` +
              'denies it.  Rush kept the denial.'
          );
        }
      }
    }

    if (parseInt(version, 10) === 10) {
      InstallHelpers.checkPnpm10BuildConflicts(
        Object.keys(approvedAllowBuilds).filter((selector) => approvedAllowBuilds[selector]),
        newDecisions.denied,
        configFilename
      );
    } else {
      checkBuildDenials(version, { allowBuilds: approvedAllowBuilds });
    }
    const hasDecisions: boolean = newDecisions.approved.length > 0 || newDecisions.denied.length > 0;
    if (hasDecisions) {
      await this.#checkCanSaveDecisionsAsync(pnpmOptions, settings);
      await pnpmOptions.updateGlobalAllowBuildsAsync(approvedAllowBuilds);
    }
    return hasDecisions;
  }

  /**
   * PNPM can rebuild already approved packages without prompting. Check for obsolete approvals as well as
   * missing denials before PNPM starts.
   */
  #checkInstalledBuildPolicy(installed: IBuildPolicySnapshot, semver: typeof import('semver')): string[] {
    const pnpmOptions: PnpmOptionsConfiguration = this.#getApproveBuildsPnpmOptionsOrThrow();
    const version: string = this.#rushConfiguration.packageManagerToolVersion;
    if (
      (pnpmOptions.pnpmWorkspaceSettings?.ignoreScripts ?? false) !==
      (installed.workspace.ignoreScripts ?? false)
    ) {
      throw new Error(
        'The generated pnpm-workspace.yaml does not match "pnpmWorkspaceSettings.ignoreScripts". ' +
          'Run "rush update" before approving builds.'
      );
    }
    if (installed.hasManifestAllowBuilds && semver.satisfies(version, '>=10.26.0 <11')) {
      throw new Error(
        'The generated package.json still contains "allowBuilds". Move the decisions to "globalAllowBuilds" ' +
          'in pnpm-config.json and run "rush update" before approving builds.'
      );
    }
    if (installed.hasOnlyBuiltDependenciesFile || getOnlyBuiltDependenciesFile(pnpmOptions) !== undefined) {
      throw new Error(
        'Rush cannot reconcile build decisions with "onlyBuiltDependenciesFile". Review the file, migrate its ' +
          'approvals to pnpm-config.json, remove the setting and run "rush update" before approving builds.'
      );
    }
    if (installed.hasPermissions && semver.gte(version, '12.11.0')) {
      throw new Error(
        `PNPM would still record build decisions in "permissions" in the generated ` +
          `${RushConstants.pnpmWorkspaceFileName} instead of "allowBuilds".  Run "rush update" to apply the ` +
          'current settings, then run "rush-pnpm approve-builds" again.'
      );
    }
    const currentAllowBuilds: Record<string, boolean> | undefined = getEffectiveAllowBuilds(pnpmOptions);
    const denials: string[] = [];
    const missing: string[] = [];
    if (this.#getBuildSettingsToUpdate(pnpmOptions, semver).includes('globalAllowBuilds')) {
      for (const [selector, allowed] of Object.entries(currentAllowBuilds ?? {})) {
        if (!allowed) {
          denials.push(selector);
          if (installed.allowBuilds[selector] !== false) {
            missing.push(`"${selector}": false`);
          }
        }
      }
    }
    // PNPM 10 applies YAML after package.json. Even an empty YAML list overrides its counterpart, and
    // converting allowBuilds creates both lists. Check the effective denials, not just the union.
    const usesAllowBuilds: boolean = installed.hasAllowBuilds && semver.gte(version, '10.26.0');
    const isPnpm10: boolean = semver.lt(version, '11.0.0');
    if (this.#rushConfiguration.pnpmOptions.useWorkspaces && semver.gte(version, '10.6.0') && isPnpm10) {
      const ignored: string[] =
        installed.workspaceIgnored ?? (usesAllowBuilds ? [] : installed.ignoredBuiltDependencies);
      for (const selector of getStringArray(pnpmOptions.pnpmWorkspaceSettings?.ignoredBuiltDependencies)) {
        denials.push(selector);
        if (!ignored.includes(selector) && !(usesAllowBuilds && installed.allowBuilds[selector] === false)) {
          missing.push(`"${selector}" in "ignoredBuiltDependencies"`);
        }
      }
    }
    if (missing.length > 0) {
      throw new Error(
        `The files that Rush generated for PNPM do not include the denials ${missing.join(', ')} of ` +
          `${RushConstants.pnpmConfigFilename} yet, so PNPM could run those build scripts.  Run "rush install" ` +
          'or "rush update" to apply the current settings, then run "rush-pnpm approve-builds" again.'
      );
    }
    // Even shadowed package.json entries count: PNPM can record the same answer without changing the file.
    const installedApprovals: string[] = isPnpm10 ? [...installed.onlyBuiltDependencies] : [];
    const installedDenials: string[] = isPnpm10 ? [...installed.ignoredBuiltDependencies] : [];
    if (usesAllowBuilds) {
      for (const [selector, allowed] of Object.entries(installed.allowBuilds)) {
        (allowed ? installedApprovals : installedDenials).push(selector);
      }
    }
    const staleApproval: string | undefined = installedApprovals.find(
      (selector) => currentAllowBuilds?.[selector] !== true
    );
    const stale: string | undefined =
      staleApproval ?? installedDenials.find((selector) => !denials.includes(selector));
    if (stale !== undefined) {
      throw new Error(
        `The generated files still ${staleApproval !== undefined ? 'approve' : 'deny'} "${stale}", but ${RushConstants.pnpmConfigFilename} does not.  ` +
          (getPackageExtensionsAdvice(installed, pnpmOptions) ??
            'Run "rush update" before running "rush-pnpm approve-builds" again.')
      );
    }
    if (isPnpm10 && currentAllowBuilds) {
      InstallHelpers.checkPnpm10BuildConflicts(
        Object.keys(currentAllowBuilds).filter((selector) => currentAllowBuilds[selector]),
        denials,
        RushConstants.pnpmConfigFilename
      );
    }
    return denials;
  }

  #checkApprovalInputs(when: 'before PNPM could start' | 'while PNPM was running'): void {
    if (!this.#approvalInputs) {
      throw new Error('Missing the repository configuration snapshot for "approve-builds".');
    }
    const { rushJson, subspacesJson } = readApprovalInputs(this.#rushConfiguration.rushJsonFile);
    if (!this.#approvalInputs.rushJson.equals(rushJson)) {
      throw new Error(`${RushConstants.rushJsonFilename} changed ${when}.`);
    }
    const previous: Buffer | undefined = this.#approvalInputs.subspacesJson;
    if (previous ? !subspacesJson?.equals(previous) : subspacesJson !== undefined) {
      throw new Error(`${RushConstants.subspacesConfigFilename} changed ${when}.`);
    }
  }

  #checkApprovalToolchain(current: RushConfiguration): void {
    const original: RushConfiguration = this.#rushConfiguration;
    if (
      current.rushConfigurationJson.rushVersion !== original.rushConfigurationJson.rushVersion ||
      current.packageManager !== original.packageManager ||
      current.packageManagerToolVersion !== original.packageManagerToolVersion
    ) {
      throw new Error(
        `The Rush version or package manager in ${RushConstants.rushJsonFilename} changed while PNPM was running.`
      );
    }
    if (current.pnpmOptions.useWorkspaces !== original.pnpmOptions.useWorkspaces) {
      throw new Error('The "useWorkspaces" setting changed while PNPM was running.');
    }
  }

  async #checkApprovalContextAsync(current: RushConfiguration): Promise<void> {
    this.#checkApprovalToolchain(current);
    const subspace: Subspace = current.getSubspace(this.#subspace.subspaceName);
    const projects: readonly RushConfigurationProject[] = this.#subspace.getProjects();
    if (
      projects.length !== subspace.getProjects().length ||
      projects.some(({ packageName, projectFolder }) => {
        const project: RushConfigurationProject | undefined = current.getProjectByName(packageName);
        return project?.subspace !== subspace || project.projectFolder !== projectFolder;
      })
    ) {
      throw new Error(
        `The projects or their folders in "${subspace.subspaceName}" changed while PNPM was running.`
      );
    }
    const ignoreScripts: boolean = await checkPnpmApprovalEnvironmentAsync(current, subspace, this.#terminal);
    if (ignoreScripts !== this.#approvalIgnoreScripts) {
      throw new Error(
        'The effective "ignoreScripts" setting changed. Review the build settings before updating.'
      );
    }
    this.#checkApprovalInputs('while PNPM was running');
  }

  async #checkCanSaveDecisionsAsync(
    pnpmOptions: PnpmOptionsConfiguration,
    settings: readonly PnpmBuildSetting[]
  ): Promise<void> {
    this.#checkApprovalInputs('while PNPM was running');
    const current: RushConfiguration = RushConfiguration.loadFromConfigurationFile(
      this.#rushConfiguration.rushJsonFile
    );
    checkBuildSettingsUnchanged(pnpmOptions, 'while PNPM was running');
    await this.#checkApprovalContextAsync(current);
    // Do not leave an asynchronous policy read between checking the owner and starting the save.
    this.#throwIfSharedBuildConfig(settings, current);
    checkBuildSettingsUnchanged(pnpmOptions, 'while PNPM was running');
  }

  async #doRushUpdateAsync(): Promise<void> {
    if (this.#doRushUpdateAsyncOverride) {
      await this.#doRushUpdateAsyncOverride();
      return;
    }

    this.#terminal.writeLine();
    this.#terminal.writeLine(Colorize.green('Running "rush update"'));
    this.#terminal.writeLine();

    // Reload after saving so both the new policy and any catalog or injected manifest edits reach install.
    let rushConfiguration: RushConfiguration = this.#rushConfiguration;
    let subspace: Subspace = this.#subspace;
    if (this.#commandName === 'approve-builds') {
      rushConfiguration = RushConfiguration.loadFromConfigurationFile(rushConfiguration.rushJsonFile);
      subspace = rushConfiguration.getSubspace(subspace.subspaceName);
      try {
        await this.#checkApprovalContextAsync(rushConfiguration);
      } catch (error) {
        throw new Error(
          `Rush saved the build decisions. Resolve this problem before running "rush update": ${(error as Error).message}`
        );
      }
    }
    const rushGlobalFolder: RushGlobalFolder = new RushGlobalFolder();
    const purgeManager: PurgeManager = new PurgeManager(rushConfiguration, rushGlobalFolder);
    const installManagerOptions: IInstallManagerOptions = {
      debug: this.#debugEnabled,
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

interface IApprovalInputs {
  rushJson: Buffer;
  subspacesJson: Buffer | undefined;
}

// The first snapshot precedes RushConfiguration itself, so derive the common folder from rush.json.
function readApprovalInputs(rushJsonFile: string): IApprovalInputs {
  const rushJson: Buffer = FileSystem.readFileToBuffer(rushJsonFile);
  const commonRushConfigFolder: string = path.join(
    path.dirname(rushJsonFile),
    RushConstants.commonFolderName,
    'config',
    'rush'
  );
  let subspacesJson: Buffer | undefined;
  try {
    subspacesJson = FileSystem.readFileToBuffer(
      path.join(commonRushConfigFolder, RushConstants.subspacesConfigFilename)
    );
  } catch (error) {
    if (!FileSystem.isNotExistError(error as Error)) {
      throw error;
    }
  }
  return { rushJson, subspacesJson };
}

interface IPnpmWorkspaceYamlCatalogs {
  catalog?: Record<string, string>;
  catalogs?: PnpmCatalogs;
}

/**
 * The build settings that Rush generated for PNPM.
 */
interface IBuildPolicySnapshot {
  /** The boolean entries of "allowBuilds" in pnpm-workspace.yaml */
  allowBuilds: Record<string, boolean>;
  hasAllowBuilds: boolean;
  hasManifestAllowBuilds: boolean;
  /** Even an empty "permissions" map changes where PNPM records decisions. */
  hasPermissions: boolean;
  workspace: Record<string, unknown>;
  hasOnlyBuiltDependenciesFile: boolean;
  projectScopedOptionalPeers: boolean;
  /** The list in pnpm-workspace.yaml, before merging package.json entries for decision detection. */
  workspaceIgnored?: string[];
  onlyBuiltDependencies: string[];
  ignoredBuiltDependencies: string[];
  /** "packageExtensions" in pnpm-workspace.yaml */
  packageExtensions: Record<string, unknown>;
}

interface IBuildDecisions {
  approved: string[];
  denied: string[];
}

// Some Windows network file systems return zero or all ones instead of a file ID.
function hasFileId(file: fs.BigIntStats): boolean {
  return file.dev > 0n && file.ino > 0n && file.ino !== 0xffffffffffffffffn;
}

function getStringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === 'string') : [];
}

// PNPM 12.30+ can add an optional "node" peer before rebuilding. Rush regenerates these entries on update.
function getPackageExtensionsAdvice(
  snapshot: IBuildPolicySnapshot,
  pnpmOptions: PnpmOptionsConfiguration | undefined
): string | undefined {
  const changedExtensions: Record<string, unknown> = {};
  for (const [selector, extension] of Object.entries(snapshot.packageExtensions)) {
    if (!Objects.areDeepEqual(pnpmOptions?.globalPackageExtensions?.[selector], extension)) {
      changedExtensions[selector] = extension;
    }
  }
  const advice: string[] = [];
  if (Object.keys(changedExtensions).length > 0) {
    advice.push(
      `Review the unsaved "packageExtensions" and merge ${JSON.stringify(changedExtensions)} into "globalPackageExtensions".`
    );
  }
  if (
    snapshot.projectScopedOptionalPeers &&
    pnpmOptions?.pnpmWorkspaceSettings?.projectScopedOptionalPeers !== true
  ) {
    advice.push('Set "projectScopedOptionalPeers": true in "pnpmWorkspaceSettings".');
  }
  if (advice.length > 0) {
    return `${advice.join('  ')}  Make these changes in ${pnpmOptions?.jsonFilename ?? RushConstants.pnpmConfigFilename}, then run "rush update".`;
  }
}

function getNeverBuiltDependenciesConflictMessage(): string {
  return (
    `Cannot record an approval in ${RushConstants.pnpmConfigFilename}, because PNPM 10 rejects ` +
    `"globalNeverBuiltDependencies" together with "globalOnlyBuiltDependencies".  Move the packages of ` +
    `"globalNeverBuiltDependencies" into "globalAllowBuilds" with the value false (PNPM 10.26.0 or newer) or ` +
    `into "ignoredBuiltDependencies" in "pnpmWorkspaceSettings", and remove "globalNeverBuiltDependencies".`
  );
}

// PNPM already recorded its decisions in the files that Rush generated, so running "rush-pnpm approve-builds"
// again may not ask about the same packages
function getUnsavedDecisionsAdvice(
  { approved, denied }: IBuildDecisions,
  pnpmOptions: PnpmOptionsConfiguration | undefined,
  settings: readonly PnpmBuildSetting[],
  canReportApprovals: boolean,
  pnpmVersion: string
): string {
  // The current policy may have changed while PNPM was prompting. Never advise overriding a denial.
  const current: Record<string, boolean> | undefined = pnpmOptions && getEffectiveAllowBuilds(pnpmOptions);
  const configuredDenials: Set<string> = new Set(
    getStringArray(pnpmOptions?.pnpmWorkspaceSettings?.ignoredBuiltDependencies)
  );
  for (const [selector, allowed] of Object.entries(current ?? {})) {
    if (!allowed) configuredDenials.add(selector);
  }
  const denials: string[] = denied.filter((name) => !configuredDenials.has(name));
  const blocked: string[] = [...configuredDenials, ...denials];
  const hasPermissions: boolean = pnpmOptions?.pnpmWorkspaceSettings?.permissions !== undefined;
  const approvals: string[] =
    pnpmOptions &&
    !hasPermissions &&
    canReportApprovals &&
    getOnlyBuiltDependenciesFile(pnpmOptions) === undefined
      ? approved.filter(
          (name) =>
            current?.[name] !== true &&
            !blocked.some((entry) => InstallHelpers.doBuildSelectorsOverlap(name, entry, pnpmVersion))
        )
      : [];
  if (!approvals.length && !denials.length) {
    return '';
  }
  const instructions: string[] = [];
  if (hasPermissions) {
    instructions.push(
      `Review the denials for ${JSON.stringify(denials)} in "pnpmWorkspaceSettings.permissions".`
    );
  } else if (settings.includes('globalAllowBuilds')) {
    const entries: string[] = [
      ...approvals.map((name) => `${JSON.stringify(name)}: true`),
      ...denials.map((name) => `${JSON.stringify(name)}: false`)
    ];
    instructions.push(`PNPM recorded ${entries.join(', ')}.  Add these entries to "globalAllowBuilds".`);
    if (settings.length > 1) {
      instructions.push('Migrate the existing legacy lists to that map first.');
    }
  } else {
    const names = (list: string[]): string => list.map((name) => JSON.stringify(name)).join(', ');
    if (approvals.length) {
      instructions.push(`Add ${names(approvals)} to "globalOnlyBuiltDependencies".`);
    }
    if (denials.length) {
      instructions.push(
        `Add ${names(denials)} to "pnpmWorkspaceSettings.ignoredBuiltDependencies" ` +
          '(requires "useWorkspaces" and PNPM 10.6.0 or newer).'
      );
    }
  }
  return `${instructions.join('  ')}  Use only this subspace's own ${RushConstants.pnpmConfigFilename}; PNPM may not ask again.`;
}

/**
 * Returns the decisions that PNPM made while "approve-builds" ran, which are the settings that are new or
 * different afterwards. The unchanged ones come from the settings that Rush generated, whose values are not
 * decisions, and can be out of date. PNPM 10 also writes the settings that it read from "allowBuilds" to the lists
 * in package.json, so those are not decisions either.
 */
function getNewBuildDecisions(
  before: IBuildPolicySnapshot | undefined,
  after: IBuildPolicySnapshot,
  alreadyIgnored: readonly string[]
): IBuildDecisions {
  const approved: Set<string> = new Set();
  const denied: Set<string> = new Set();
  for (const [packageName, allowed] of Object.entries(after.allowBuilds)) {
    if (before?.allowBuilds[packageName] !== allowed) {
      (allowed ? approved : denied).add(packageName);
    }
  }
  for (const packageName of after.onlyBuiltDependencies) {
    if (!before?.onlyBuiltDependencies.includes(packageName) && before?.allowBuilds[packageName] !== true) {
      approved.add(packageName);
    }
  }
  for (const packageName of after.ignoredBuiltDependencies) {
    if (
      !before?.ignoredBuiltDependencies.includes(packageName) &&
      before?.allowBuilds[packageName] !== false
    ) {
      denied.add(packageName);
    }
  }

  return {
    // A package that PNPM both approved and denied stays denied
    approved: Array.from(approved).filter((packageName) => !denied.has(packageName)),
    denied: Array.from(denied).filter((packageName) => !alreadyIgnored.includes(packageName))
  };
}

/**
 * Rush writes "catalogs", but PNPM may add default catalog entries to the top-level "catalog" field.
 */
function getCatalogsFromWorkspaceYaml(workspaceYaml: IPnpmWorkspaceYamlCatalogs): PnpmCatalogs | undefined {
  const { catalog, catalogs } = workspaceYaml;
  if (!catalog) {
    return catalogs;
  }

  return { ...catalogs, default: { ...catalogs?.default, ...catalog } };
}
