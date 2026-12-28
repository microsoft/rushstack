// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import type { IOperationSettings, RushProjectConfiguration } from '../../api/RushProjectConfiguration';
import type {
  ICreateOperationsContext,
  IPhasedCommandPlugin,
  PhasedCommandHooks
} from '../../pluginFramework/PhasedCommandHooks';
import { RushConstants } from '../RushConstants';
import { NullOperationRunner } from './NullOperationRunner';
import { Operation } from './Operation';
import { OperationStatus } from './OperationStatus';
import {
  getCustomParameterValuesByOperation,
  type ICustomParameterValuesForOperation,
  getDisplayName,
  initializeShellOperationRunner
} from './ShellOperationRunnerPlugin';

export const PLUGIN_NAME: 'ShardedPhasedOperationPlugin' = 'ShardedPhasedOperationPlugin';

// eslint-disable-next-line @typescript-eslint/typedef
const TemplateStrings = {
  SHARD_INDEX: '{shardIndex}',
  SHARD_COUNT: '{shardCount}',
  PHASE_NAME: '{phaseName}'
} as const;

// eslint-disable-next-line @typescript-eslint/typedef
const TemplateStringRegexes = {
  SHARD_INDEX: new RegExp(TemplateStrings.SHARD_INDEX, 'g'),
  SHARD_COUNT: new RegExp(TemplateStrings.SHARD_COUNT, 'g'),
  PHASE_NAME: new RegExp(TemplateStrings.PHASE_NAME, 'g')
} as const;

/**
 * Phased command that shards a phase into multiple operations.
 */
export class ShardedPhasedOperationPlugin implements IPhasedCommandPlugin {
  public apply(hooks: PhasedCommandHooks): void {
    hooks.createOperationsAsync.tap(PLUGIN_NAME, spliceShards);
  }
}

function spliceShards(existingOperations: Set<Operation>, context: ICreateOperationsContext): Set<Operation> {
  const { rushConfiguration, projectConfigurations } = context;

  const getCustomParameterValues: (operation: Operation) => ICustomParameterValuesForOperation =
    getCustomParameterValuesByOperation();

  for (const operation of existingOperations) {
    const {
      associatedPhase: phase,
      associatedProject: project,
      settings: operationSettings,
      logFilenameIdentifier: baseLogFilenameIdentifier
    } = operation;
    if (operationSettings?.sharding && !operation.runner) {
      const { scripts } = project.packageJson;
      const commandToRun: string | undefined = phase.shellCommand ?? scripts?.[phase.name];
      const shardOperationName: string = `${phase.name}:shard`;
      const baseCommand: string | undefined = scripts?.[shardOperationName];

      // A shared rig may configure sharding for a phase that a project does not implement.
      // Let ShellOperationRunnerPlugin handle the missing scripts according to the phase's settings.
      if (commandToRun === undefined && baseCommand === undefined) {
        continue;
      }

      const { count: shards } = operationSettings.sharding;

      /**
       * A single operation to reduce the number of edges in the graph when creating shards.
       * ```
       * depA -\          /- shard 1 -\
       * depB -- > noop < -- shard 2 -- > collator (reused operation)
       * depC -/          \- shard 3 -/
       * ```
       */
      const preShardOperation: Operation = new Operation({
        phase,
        project,
        settings: operationSettings,
        runner: new NullOperationRunner({
          name: `${getDisplayName(phase, project)} - pre-shard`,
          result: OperationStatus.NoOp,
          silent: true
        }),
        logFilenameIdentifier: `${baseLogFilenameIdentifier}_pre-shard`
      });

      existingOperations.add(preShardOperation);

      for (const dependency of operation.dependencies) {
        preShardOperation.addDependency(dependency);
        operation.deleteDependency(dependency);
      }

      const outputFolderArgumentFormat: string =
        operationSettings.sharding.outputFolderArgumentFormat ??
        `--shard-output-directory=${RushConstants.projectRushFolderName}/operations/${TemplateStrings.PHASE_NAME}/shards/${TemplateStrings.SHARD_INDEX}`;

      if (!outputFolderArgumentFormat.includes('=')) {
        throw new Error(
          'sharding.outputFolderArgumentFormat must contain an "=" sign to differentiate between the key and the value'
        );
      }

      if (!outputFolderArgumentFormat.endsWith(TemplateStrings.SHARD_INDEX)) {
        throw new Error(
          `sharding.outputFolderArgumentFormat must end with ${TemplateStrings.SHARD_INDEX}, "${outputFolderArgumentFormat}"`
        );
      }

      // Replace the phase name only to begin with.
      const outputDirectoryArgument: string = outputFolderArgumentFormat.replace(
        TemplateStringRegexes.PHASE_NAME,
        baseLogFilenameIdentifier
      );

      const outputFolderWithTemplate: string = outputDirectoryArgument.substring(
        outputDirectoryArgument.indexOf('=') + 1
      );

      const parentFolder: string = outputFolderWithTemplate.substring(
        0,
        outputFolderWithTemplate.indexOf(TemplateStrings.SHARD_INDEX)
      );

      const collatorDisplayName: string = `${getDisplayName(phase, project)} - collate`;

      // Get the custom parameter values for the collator, filtered according to the operation settings
      const { parameterValues: customParameterValues, ignoredParameterValues } =
        getCustomParameterValues(operation);

      const collatorArguments: string[] = [
        `--shard-parent-folder="${parentFolder}"`,
        `--shard-count="${shards}"`
      ];

      operation.logFilenameIdentifier = `${baseLogFilenameIdentifier}_collate`;
      operation.runner = initializeShellOperationRunner({
        phase,
        project,
        displayName: collatorDisplayName,
        rushConfiguration,
        initialCommand: commandToRun,
        incrementalCommand: undefined,
        customParameterValues,
        preformattedArguments: collatorArguments,
        ignoredParameterValues
      });

      if (baseCommand === undefined) {
        throw new Error(
          `The project '${project.packageName}' does not define a '${phase.name}:shard' command in the 'scripts' section of its package.json`
        );
      }

      const shardArgumentFormat: string =
        operationSettings.sharding.shardArgumentFormat ??
        `--shard=${TemplateStrings.SHARD_INDEX}/${TemplateStrings.SHARD_COUNT}`;

      if (
        operationSettings.sharding.shardArgumentFormat &&
        !shardArgumentFormat.includes(TemplateStrings.SHARD_INDEX) &&
        !shardArgumentFormat.includes(TemplateStrings.SHARD_COUNT)
      ) {
        throw new Error(
          `'shardArgumentFormat' must contain both ${TemplateStrings.SHARD_INDEX} and ${TemplateStrings.SHARD_COUNT} to be used for sharding.`
        );
      }

      const projectConfiguration: RushProjectConfiguration | undefined = projectConfigurations.get(project);
      for (let shard: number = 1; shard <= shards; shard++) {
        const outputDirectory: string = outputFolderWithTemplate.replace(
          TemplateStringRegexes.SHARD_INDEX,
          shard.toString()
        );

        const shardOperationSettings: IOperationSettings =
          projectConfiguration?.operationSettingsByOperationName.get(shardOperationName) ??
          (operationSettings.sharding.shardOperationSettings as IOperationSettings);

        const shardOperation: Operation = new Operation({
          project,
          phase,
          settings: {
            ...shardOperationSettings,
            operationName: shardOperationName,
            outputFolderNames: [outputDirectory]
          },
          logFilenameIdentifier: `${baseLogFilenameIdentifier}_shard_${shard}`
        });

        const shardArgument: string = shardArgumentFormat
          .replace(TemplateStringRegexes.SHARD_INDEX, shard.toString())
          .replace(TemplateStringRegexes.SHARD_COUNT, shards.toString());

        const outputDirectoryArgumentWithShard: string = outputDirectoryArgument.replace(
          TemplateStringRegexes.SHARD_INDEX,
          shard.toString()
        );

        const shardArguments: string[] = [shardArgument, outputDirectoryArgumentWithShard];

        const shardDisplayName: string = `${getDisplayName(phase, project)} - shard ${shard}/${shards}`;

        shardOperation.runner = initializeShellOperationRunner({
          phase,
          project,
          initialCommand: baseCommand,
          incrementalCommand: undefined,
          customParameterValues,
          preformattedArguments: shardArguments,
          displayName: shardDisplayName,
          rushConfiguration,
          ignoredParameterValues
        });

        shardOperation.addDependency(preShardOperation);
        operation.addDependency(shardOperation);
        existingOperations.add(shardOperation);
      }
    }
  }

  return existingOperations;
}
