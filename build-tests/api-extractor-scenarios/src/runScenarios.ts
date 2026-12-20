// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import type { IRunScriptOptions } from '@rushstack/heft';
import { Executable, FileSystem } from '@rushstack/node-core-library';
import { runScenariosAsync } from 'run-scenarios-helpers';

export async function runAsync(runScriptOptions: IRunScriptOptions): Promise<void> {
  await runScenariosAsync(runScriptOptions, {
    libFolderPath: __dirname,
    additionalApiExtractorConfig: {
      messages: {
        extractorMessageReporting: {
          // For test purposes, write these warnings into .api.md
          // TODO: Capture the full list of warnings in the tracked test output file
          'ae-cyclic-inherit-doc': {
            logLevel: 'warning',
            addToApiReportFile: true
          },
          'ae-unresolved-link': {
            logLevel: 'warning',
            addToApiReportFile: true
          },
          'ae-unresolved-name': {
            logLevel: 'warning',
            addToApiReportFile: true
          }
        }
      }
    }
  });

  const {
    heftConfiguration,
    heftTaskSession: { logger }
  } = runScriptOptions;
  const compilerFolder: string = await heftConfiguration.rigPackageResolver.resolvePackageAsync(
    'typescript',
    logger.terminal
  );
  const consumersFolder: string = `${heftConfiguration.buildFolderPath}/consumers`;
  // Compile each consumer separately so one cannot supply another's missing augmentation.
  for (const entry of await FileSystem.readFolderItemsAsync(consumersFolder)) {
    if (entry.isFile() && entry.name.endsWith('.json')) {
      logger.terminal.writeLine(`Checking rollup consumer: ${entry.name}`);
      const { exitCode, stdout, stderr } = await Executable.waitForExitAsync(
        Executable.spawn(process.execPath, [`${compilerFolder}/bin/tsc`, '--project', entry.name], {
          currentWorkingDirectory: consumersFolder,
          stdio: ['ignore', 'pipe', 'pipe']
        }),
        { encoding: 'utf8', throwOnSignal: true }
      );
      if (exitCode !== 0) {
        logger.emitError(new Error(`${entry.name} failed (exit ${exitCode}):\n${stdout}${stderr}`));
      }
    }
  }
}
