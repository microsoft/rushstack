// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import type { ChildProcess, SpawnOptions } from 'node:child_process';
import { once } from 'node:events';
import { StringDecoder } from 'node:string_decoder';

import type {
  IAfterExecuteEventMessage,
  IRequestRunEventMessage,
  ISyncEventMessage,
  IRunCommandMessage,
  IExitCommandMessage
} from '@rushstack/operation-graph';
import { TerminalProviderSeverity, type ITerminal, type ITerminalProvider } from '@rushstack/terminal';

import type { IPhase } from '../../api/CommandLineConfiguration';
import { EnvironmentConfiguration } from '../../api/EnvironmentConfiguration';
import type { RushConfigurationProject } from '../../api/RushConfigurationProject';
import { Utilities } from '../../utilities/Utilities';
import type { IOperationRunner, IOperationRunnerContext, IOperationLastState } from './IOperationRunner';
import { OperationError } from './OperationError';
import { OperationStatus } from './OperationStatus';

export interface IIPCOperationRunnerOptions {
  phase: IPhase;
  project: RushConfigurationProject;
  name: string;
  initialCommand: string;
  incrementalCommand: string | undefined;
  /**
   * The package.json script that the initial command comes from, which is reported to the command as the
   * `npm_lifecycle_event` environment variable. Leave it undefined if the command is not a package.json script.
   */
  initialLifecycleEvent?: string;
  /**
   * Like `initialLifecycleEvent`, for the incremental command.
   */
  incrementalLifecycleEvent?: string;
  commandForHash: string;
  ignoredParameterValues: ReadonlyArray<string>;
  /** Explicit daemon Node descriptors must negotiate IPC instead of succeeding as one-shot shell commands. */
  requireIpc?: boolean;
  /**
   * Optional process factory for an explicit IPC executable. Receives the native lifecycle
   * environment, stdio and process-group options; the default preserves shell command execution.
   */
  spawn?: (command: string, args: ReadonlyArray<string>, options: SpawnOptions) => ChildProcess;
}

function isAfterExecuteEventMessage(message: unknown): message is IAfterExecuteEventMessage {
  return (
    !!message &&
    typeof message === 'object' &&
    (message as IAfterExecuteEventMessage).event === 'after-execute'
  );
}

function isRequestRunEventMessage(message: unknown): message is IRequestRunEventMessage {
  return (
    !!message && typeof message === 'object' && (message as IRequestRunEventMessage).event === 'requestRun'
  );
}

function isSyncEventMessage(message: unknown): message is ISyncEventMessage {
  return !!message && typeof message === 'object' && (message as ISyncEventMessage).event === 'sync';
}

/**
 * Runner that hosts a long-lived process to which it communicates via IPC.
 */
export class IPCOperationRunner implements IOperationRunner {
  public readonly name: string;
  public readonly cacheable: boolean = false;
  public readonly reportTiming: boolean = true;
  public readonly silent: boolean = false;
  public readonly warningsAreAllowed: boolean;

  readonly #rushProject: RushConfigurationProject;
  readonly #initialCommand: string;
  readonly #incrementalCommand: string | undefined;
  readonly #initialLifecycleEvent: string | undefined;
  readonly #incrementalLifecycleEvent: string | undefined;
  readonly #commandForHash: string;
  readonly #ignoredParameterValues: ReadonlyArray<string>;
  readonly #spawn: IIPCOperationRunnerOptions['spawn'];
  readonly #requireIpc: boolean;

  #ipcProcess: ChildProcess | undefined;
  #processReadyPromise: Promise<void> | undefined;
  #processClosedPromise: Promise<void> | undefined;
  #residentMemoryBytes: number | undefined;
  #closing: boolean = false;

  public constructor(options: IIPCOperationRunnerOptions) {
    const {
      name,
      phase: { allowWarningsOnSuccess = false },
      project,
      initialCommand,
      incrementalCommand,
      initialLifecycleEvent,
      incrementalLifecycleEvent,
      commandForHash,
      ignoredParameterValues
    } = options;
    this.name = name;
    this.warningsAreAllowed =
      EnvironmentConfiguration.allowWarningsInSuccessfulBuild || allowWarningsOnSuccess;
    this.#rushProject = project;
    this.#initialCommand = initialCommand;
    this.#incrementalCommand = incrementalCommand;
    this.#initialLifecycleEvent = initialLifecycleEvent;
    this.#incrementalLifecycleEvent = incrementalLifecycleEvent;
    this.#commandForHash = commandForHash;

    this.#ignoredParameterValues = ignoredParameterValues;
    this.#spawn = options.spawn;
    this.#requireIpc = options.requireIpc ?? false;
  }

  public get isActive(): boolean {
    return !!(this.#ipcProcess && this.#ipcProcess.exitCode === null && this.#ipcProcess.signalCode === null);
  }

  public get residentMemoryBytes(): number | undefined {
    return this.isActive ? this.#residentMemoryBytes : undefined;
  }

  public async executeAsync(
    context: IOperationRunnerContext,
    lastState?: IOperationLastState
  ): Promise<OperationStatus> {
    if (this.#closing) {
      // A failed close may already have sent "exit". Never send new work to that retiring child.
      await this.closeAsync();
    }
    const useIncremental: boolean = !!(lastState && this.#incrementalCommand);
    const commandToRun: string = useIncremental ? this.#incrementalCommand! : this.#initialCommand;
    const lifecycleEvent: string | undefined = useIncremental
      ? this.#incrementalLifecycleEvent
      : this.#initialLifecycleEvent;
    const invalidate: (reason: string) => void = context.getInvalidateCallback();
    return await context.runWithTerminalAsync(
      async (terminal: ITerminal, terminalProvider: ITerminalProvider): Promise<OperationStatus> => {
        let isConnected: boolean = false;
        if (!this.#ipcProcess || !this.isActive) {
          await this.#processClosedPromise;
          this.#residentMemoryBytes = undefined;
          // Log any ignored parameters
          if (this.#ignoredParameterValues.length > 0) {
            terminal.writeLine(
              `These parameters were ignored for this operation by project-level configuration: ${this.#ignoredParameterValues.join(' ')}`
            );
          }

          // Run the operation
          terminal.writeLine('Invoking: ' + commandToRun);

          const { rushConfiguration, projectFolder } = this.#rushProject;

          const { environment: initialEnvironment } = context;

          this.#ipcProcess = Utilities.executeLifecycleCommandAsync(commandToRun, {
            rushConfiguration,
            workingDirectory: projectFolder,
            initCwd: rushConfiguration.commonTempFolder,
            handleOutput: true,
            lifecycleEvent,
            environmentPathOptions: {
              includeProjectBin: true
            },
            ipc: true,
            connectSubprocessTerminator: true,
            initialEnvironment,
            spawn: this.#spawn
          });
          this.#processClosedPromise = new Promise((resolve) => this.#ipcProcess!.once('close', resolve));

          let resolveReadyPromise!: () => void;

          this.#processReadyPromise = new Promise<void>((resolve) => {
            resolveReadyPromise = resolve;
          });

          this.#ipcProcess.on('message', (message: unknown) => {
            if (isRequestRunEventMessage(message)) {
              const reason: string = message.detail
                ? `${message.requestor}: ${message.detail}`
                : message.requestor;
              invalidate(reason);
            } else if (isSyncEventMessage(message)) {
              resolveReadyPromise();
            }
          });
        } else {
          terminal.writeLine(`Connecting to existing IPC process...`);
        }
        const subProcess: ChildProcess = this.#ipcProcess;
        const requireIpc: boolean = this.#requireIpc;
        let hasWarningOrError: boolean = false;
        const stdoutDecoder: StringDecoder = new StringDecoder('utf8');
        const stderrDecoder: StringDecoder = new StringDecoder('utf8');

        function onStdout(data: Buffer): void {
          const text: string = stdoutDecoder.write(data);
          terminalProvider.write(text, TerminalProviderSeverity.log);
        }
        function onStderr(data: Buffer): void {
          const text: string = stderrDecoder.write(data);
          terminalProvider.write(text, TerminalProviderSeverity.error);
          hasWarningOrError = true;
        }

        // Hook into events, in order to get live streaming of the log
        subProcess.stdout?.on('data', onStdout);
        subProcess.stderr?.on('data', onStderr);

        const status: OperationStatus = await new Promise((resolve, reject) => {
          const finishHandler = (message: unknown): void => {
            if (isAfterExecuteEventMessage(message)) {
              const memory: number | undefined = message.residentMemoryBytes;
              this.#residentMemoryBytes =
                typeof memory === 'number' && Number.isSafeInteger(memory) && memory > 0 ? memory : undefined;
              terminal.writeLine('Received finish notification');
              subProcess.stdout?.off('data', onStdout);
              subProcess.stderr?.off('data', onStderr);
              terminalProvider.write(stdoutDecoder.end(), TerminalProviderSeverity.log);
              terminalProvider.write(stderrDecoder.end(), TerminalProviderSeverity.error);
              subProcess.off('message', finishHandler);
              subProcess.off('error', reject);
              subProcess.off('close', onExit);
              terminal.writeLine('Disconnected from IPC process');
              // These types are currently distinct but have the same underlying values
              resolve(message.status as unknown as OperationStatus);
            }
          };

          function onExit(exitCode: number | null, signal: NodeJS.Signals | null): void {
            try {
              subProcess.stdout?.off('data', onStdout);
              subProcess.stderr?.off('data', onStderr);
              terminalProvider.write(stdoutDecoder.end(), TerminalProviderSeverity.log);
              terminalProvider.write(stderrDecoder.end(), TerminalProviderSeverity.error);
              subProcess.off('message', finishHandler);
              subProcess.off('error', reject);
              subProcess.off('close', onExit);
              if (isConnected) {
                context.error = new OperationError(
                  'error',
                  'IPC process exited before reporting its operation result.'
                );
                resolve(OperationStatus.Failure);
              } else if (requireIpc) {
                context.error = new OperationError(
                  'error',
                  'The explicit daemon Node tool exited without completing IPC readiness.'
                );
                resolve(OperationStatus.Failure);
              } else if (signal) {
                context.error = new OperationError('error', `Terminated by signal: ${signal}`);
                resolve(OperationStatus.Failure);
              } else if (exitCode !== 0) {
                // Do NOT reject here immediately, give a chance for other logic to suppress the error
                context.error = new OperationError('error', `Returned error code: ${exitCode}`);
                resolve(OperationStatus.Failure);
              } else if (hasWarningOrError) {
                resolve(OperationStatus.SuccessWithWarning);
              } else {
                resolve(OperationStatus.Success);
              }
              if (requireIpc && context.error) terminal.writeErrorLine(context.error.message);
            } catch (error) {
              reject(error as OperationError);
            }
          }

          subProcess.on('message', finishHandler);
          subProcess.on('error', reject);
          subProcess.on('close', onExit);
          this.#processReadyPromise!.then(() => {
            isConnected = true;
            terminal.writeLine('Child supports IPC protocol. Sending "run" command...');
            const runCommand: IRunCommandMessage = {
              command: 'run'
            };
            subProcess.send(runCommand);
          }, reject);
        });

        if (isConnected && !context.shouldRunnerPersist) {
          await this.closeAsync();
        }

        // @rushstack/operation-graph does not currently have a concept of "Success with Warning"
        // To match existing ShellOperationRunner behavior we treat any stderr as a warning.
        return status === OperationStatus.Success && hasWarningOrError
          ? OperationStatus.SuccessWithWarning
          : status;
      },
      {
        createLogFile: true
      }
    );
  }

  public getConfigHash(): string {
    return this.#commandForHash;
  }

  public async closeAsync(): Promise<void> {
    const subProcess: ChildProcess | undefined = this.#ipcProcess;
    if (!subProcess) {
      return;
    }

    this.#closing = true;
    if (this.isActive) {
      if (!subProcess.connected) {
        throw new Error(`Cannot close the live IPC runner "${this.name}": its IPC channel is disconnected.`);
      }
      const closed: Promise<unknown> = once(subProcess, 'close');
      const exitCommand: IExitCommandMessage = {
        command: 'exit'
      };
      subProcess.send(exitCommand);
      await closed;
    }
    // Even after "exit", stdio/descendants can still be draining. Resource ownership ends at "close".
    await this.#processClosedPromise;
    this.#ipcProcess = undefined;
    this.#processReadyPromise = undefined;
    this.#processClosedPromise = undefined;
    this.#residentMemoryBytes = undefined;
    this.#closing = false;
  }
}
