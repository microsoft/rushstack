// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import type { ILogMessageCallbackOptions } from 'pnpm-sync-lib';

import { Async, FileSystem, Import } from '@rushstack/node-core-library';
import type { ITerminal } from '@rushstack/terminal';

import { OperationStatus } from './OperationStatus';
import type { IOperationRunnerContext } from './IOperationRunner';
import type { IPhasedCommandPlugin, PhasedCommandHooks } from '../../pluginFramework/PhasedCommandHooks';
import type { OperationExecutionRecord } from './OperationExecutionRecord';
import { PnpmSyncUtilities } from '../../utilities/PnpmSyncUtilities';
import { RushConstants } from '../RushConstants';

const pnpmSyncLib: typeof import('pnpm-sync-lib') = Import.lazy('pnpm-sync-lib', require);

const PLUGIN_NAME: 'PnpmSyncCopyOperationPlugin' = 'PnpmSyncCopyOperationPlugin';

export class PnpmSyncCopyOperationPlugin implements IPhasedCommandPlugin {
  readonly #terminal: ITerminal;

  public constructor(terminal: ITerminal) {
    this.#terminal = terminal;
  }
  public apply(hooks: PhasedCommandHooks): void {
    hooks.onGraphCreatedAsync.tap(PLUGIN_NAME, (graph) => {
      graph.hooks.afterExecuteOperationAsync.tapPromise(
        PLUGIN_NAME,
        async (runnerContext: IOperationRunnerContext): Promise<void> => {
          const record: OperationExecutionRecord = runnerContext as OperationExecutionRecord;
          const {
            status,
            operation: { associatedProject: project }
          } = record;

          //skip if the phase is skipped or no operation
          if (
            status === OperationStatus.Skipped ||
            status === OperationStatus.NoOp ||
            status === OperationStatus.Failure
          ) {
            return;
          }

          const pnpmSyncJsonPath: string = `${project.projectFolder}/${RushConstants.nodeModulesFolderName}/${RushConstants.pnpmSyncFilename}`;
          if (await FileSystem.exists(pnpmSyncJsonPath)) {
            const { PackageExtractor } = await import(
              /* webpackChunkName: 'PackageExtractor' */
              '@rushstack/package-extractor'
            );
            await pnpmSyncLib.pnpmSyncCopyAsync({
              pnpmSyncJsonPath,
              ensureFolderAsync: FileSystem.ensureFolderAsync,
              forEachAsyncWithConcurrency: Async.forEachAsync,
              getPackageIncludedFiles: PackageExtractor.getPackageIncludedFilesAsync,
              logMessageCallback: (logMessageOptions: ILogMessageCallbackOptions) =>
                PnpmSyncUtilities.processLogMessage(logMessageOptions, this.#terminal)
            });
          }
        }
      );
    });
  }
}
