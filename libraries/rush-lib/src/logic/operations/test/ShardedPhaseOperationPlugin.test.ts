// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import path from 'node:path';

import { JsonFile } from '@rushstack/node-core-library';
import { StringBufferTerminalProvider, Terminal } from '@rushstack/terminal';
import { CommandLineAction, CommandLineParser, type CommandLineParameter } from '@rushstack/ts-command-line';

import { RushConfiguration } from '../../../api/RushConfiguration';
import {
  CommandLineConfiguration,
  type IPhasedCommandConfig,
  type IParameterJson,
  type IPhase
} from '../../../api/CommandLineConfiguration';
import type { ICommandLineJson } from '../../../api/CommandLineJson';
import type { RushConfigurationProject } from '../../../api/RushConfigurationProject';
import { RushProjectConfiguration } from '../../../api/RushProjectConfiguration';
import { defineCustomParameters } from '../../../cli/parsing/defineCustomParameters';
import { associateParametersByPhase } from '../../../cli/parsing/associateParametersByPhase';
import {
  type ICreateOperationsContext,
  PhasedCommandHooks
} from '../../../pluginFramework/PhasedCommandHooks';
import { IS_WINDOWS } from '../../../utilities/executionUtilities';
import type { Operation } from '../Operation';
import { NullOperationRunner } from '../NullOperationRunner';
import { OperationStatus } from '../OperationStatus';
import { PhasedOperationPlugin } from '../PhasedOperationPlugin';
import { ShardedPhasedOperationPlugin } from '../ShardedPhaseOperationPlugin';
import { ShellOperationRunnerPlugin } from '../ShellOperationRunnerPlugin';

class TestCommandLineAction extends CommandLineAction {
  protected async onExecuteAsync(): Promise<void> {
    // No-op for testing
  }
}

class TestCommandLineParser extends CommandLineParser {
  public constructor() {
    super({
      toolFilename: 'test-tool',
      toolDescription: 'Test tool for parameter parsing'
    });
  }
}

const PARENT_FOLDER_ARGUMENT: string = '--shard-parent-folder=".rush/operations/build/shards/"';
const SHARD_COUNT_ARGUMENT: string = '--shard-count="2"';

/**
 * Creates the operations of shardedParameterRepo's `build` command for the given command line, and returns
 * the command of each operation, by its log filename identifier.
 */
async function getCommandsByLogFilenameIdentifierAsync(argv: string[]): Promise<Map<string, string>> {
  const repoFolder: string = path.resolve(__dirname, '../../test/shardedParameterRepo');
  const rushConfiguration: RushConfiguration = RushConfiguration.loadFromConfigurationFile(
    `${repoFolder}/rush.json`
  );
  const commandLineJson: ICommandLineJson = JsonFile.load(
    `${repoFolder}/common/config/rush/command-line.json`
  );
  const buildCommand: IPhasedCommandConfig = new CommandLineConfiguration(commandLineJson).commands.get(
    'build'
  )! as IPhasedCommandConfig;

  const projectConfigurations: ReadonlyMap<RushConfigurationProject, RushProjectConfiguration> =
    await RushProjectConfiguration.tryLoadForProjectsAsync(
      rushConfiguration.projects,
      new Terminal(new StringBufferTerminalProvider())
    );

  const parser: TestCommandLineParser = new TestCommandLineParser();
  const action: TestCommandLineAction = new TestCommandLineAction({
    actionName: 'build',
    summary: 'Test build action',
    documentation: 'Test'
  });
  parser.addAction(action);
  const customParametersMap: Map<IParameterJson, CommandLineParameter> = new Map();
  defineCustomParameters(action, buildCommand.associatedParameters, customParametersMap);
  await parser.executeWithoutErrorHandlingAsync(argv);

  const phasesMap: Map<string, IPhase> = new Map();
  for (const phase of buildCommand.phases) {
    phasesMap.set(phase.name, phase);
  }
  associateParametersByPhase(customParametersMap, phasesMap);

  const customParameters: Map<string, CommandLineParameter> = new Map();
  for (const [parameterJson, parameter] of customParametersMap) {
    customParameters.set(parameterJson.longName, parameter);
  }

  const hooks: PhasedCommandHooks = new PhasedCommandHooks();
  new PhasedOperationPlugin().apply(hooks);
  new ShardedPhasedOperationPlugin().apply(hooks);
  new ShellOperationRunnerPlugin().apply(hooks);
  const context: Pick<
    ICreateOperationsContext,
    'phaseSelection' | 'projectSelection' | 'projectConfigurations' | 'rushConfiguration' | 'customParameters'
  > = {
    phaseSelection: buildCommand.phases,
    projectSelection: new Set(rushConfiguration.projects),
    projectConfigurations,
    rushConfiguration,
    customParameters
  };
  const operations: Set<Operation> = await hooks.createOperationsAsync.promise(
    new Set(),
    context as unknown as ICreateOperationsContext
  );

  const commandsByLogFilenameIdentifier: Map<string, string> = new Map();
  for (const operation of operations) {
    commandsByLogFilenameIdentifier.set(operation.logFilenameIdentifier, operation.runner!.getConfigHash());
  }
  return commandsByLogFilenameIdentifier;
}

/**
 * Creates the test operation graph for three projects inheriting the same sharding settings from a rig.
 * Project a runs both shards and collates; b depends on a and has no test scripts;
 * c depends on b and runs shards without a collator.
 */
async function createSharedRigOperationsAsync(
  behavior: IPhase['missingScriptBehavior'],
  options: {
    removeShardScript?: boolean;
    shellCommand?: string;
    projectNames?: string[];
  } = {}
): Promise<Set<Operation>> {
  const repoFolder: string = path.resolve(__dirname, '../../test/shardedRigRepo');
  const rushConfiguration: RushConfiguration = RushConfiguration.loadFromConfigurationFile(
    `${repoFolder}/rush.json`
  );
  const commandLineJson: ICommandLineJson = JsonFile.load(
    `${repoFolder}/common/config/rush/command-line.json`
  );
  const commandLineConfiguration: CommandLineConfiguration = new CommandLineConfiguration(commandLineJson);
  const testCommand: IPhasedCommandConfig = commandLineConfiguration.commands.get(
    'test'
  )! as IPhasedCommandConfig;
  const phase: IPhase = commandLineConfiguration.phases.get('_phase:test')!;
  phase.missingScriptBehavior = behavior;
  phase.shellCommand = options.shellCommand;

  if (options.removeShardScript) {
    delete rushConfiguration.projectsByName.get('a')!.packageJson.scripts!['_phase:test:shard'];
  }

  const projectConfigurations: ReadonlyMap<RushConfigurationProject, RushProjectConfiguration> =
    await RushProjectConfiguration.tryLoadForProjectsAsync(
      rushConfiguration.projects,
      new Terminal(new StringBufferTerminalProvider())
    );

  // Ensure the sharding settings are actually loaded from the rig for all three projects.
  for (const project of rushConfiguration.projects) {
    expect(
      projectConfigurations.get(project)?.operationSettingsByOperationName.get(phase.name)?.sharding?.count
    ).toBe(2);
  }

  const hooks: PhasedCommandHooks = new PhasedCommandHooks();
  new PhasedOperationPlugin().apply(hooks);
  new ShardedPhasedOperationPlugin().apply(hooks);
  new ShellOperationRunnerPlugin().apply(hooks);
  const context: Pick<
    ICreateOperationsContext,
    'phaseSelection' | 'projectSelection' | 'projectConfigurations' | 'rushConfiguration'
  > = {
    phaseSelection: testCommand.phases,
    projectSelection: new Set(
      options.projectNames?.map((name) => rushConfiguration.projectsByName.get(name)!) ??
        rushConfiguration.projects
    ),
    projectConfigurations,
    rushConfiguration
  };
  return await hooks.createOperationsAsync.promise(new Set(), context as unknown as ICreateOperationsContext);
}

describe(ShardedPhasedOperationPlugin.name, () => {
  describe('with shared sharding settings from a rig', () => {
    it.each(['silent', 'log'] as const)(
      'honors missingScriptBehavior %s without changing the dependency graph',
      async (behavior: IPhase['missingScriptBehavior']) => {
        const operations: Set<Operation> = await createSharedRigOperationsAsync(behavior);
        const byProjectAndIdentifier: Map<string, Operation> = new Map(
          Array.from(operations, (operation) => [
            `${operation.associatedProject.packageName}/${operation.logFilenameIdentifier}`,
            operation
          ])
        );

        // A project that does not implement the phase has exactly one no-op operation.
        expect(operations.size).toBe(9);
        const missing: Operation = byProjectAndIdentifier.get('b/_phase_test')!;
        expect(missing.runner).toBeInstanceOf(NullOperationRunner);
        expect(missing.runner).toMatchObject({
          result: OperationStatus.NoOp,
          silent: behavior === 'silent'
        });

        for (const projectName of ['a', 'c']) {
          const preShard: Operation = byProjectAndIdentifier.get(`${projectName}/_phase_test_pre-shard`)!;
          const collator: Operation = byProjectAndIdentifier.get(`${projectName}/_phase_test_collate`)!;
          const shards: Operation[] = [1, 2].map(
            (shard) => byProjectAndIdentifier.get(`${projectName}/_phase_test_shard_${shard}`)!
          );
          expect(preShard.isNoOp).toBe(true);
          expect(preShard.consumers).toEqual(new Set(shards));
          expect(collator.dependencies).toEqual(new Set(shards));
          expect(collator.runner!.getConfigHash()).toBe(
            projectName === 'a'
              ? 'echo collate a --shard-parent-folder=".rush/operations/_phase_test/shards/" --shard-count="2"'
              : ''
          );
          expect(collator.isNoOp).toBe(projectName === 'c');
          for (const [index, shard] of shards.entries()) {
            expect(shard.dependencies).toEqual(new Set([preShard]));
            expect(shard.consumers).toEqual(new Set([collator]));
            expect(shard.runner!.getConfigHash()).toBe(
              `echo shard ${projectName} --shard=${index + 1}/2 --shard-output-directory=.rush/operations/_phase_test/shards/${index + 1}`
            );
          }
        }

        const upstreamCollator: Operation = byProjectAndIdentifier.get('a/_phase_test_collate')!;
        const downstreamPreShard: Operation = byProjectAndIdentifier.get('c/_phase_test_pre-shard')!;
        expect(missing.dependencies).toEqual(new Set([upstreamCollator]));
        expect(upstreamCollator.consumers).toEqual(new Set([missing]));
        expect(missing.consumers).toEqual(new Set([downstreamPreShard]));
        expect(downstreamPreShard.dependencies).toEqual(new Set([missing]));
      }
    );

    it('still rejects missing phase scripts in error mode', async () => {
      await expect(createSharedRigOperationsAsync('error', { projectNames: ['a', 'b'] })).rejects.toThrow(
        "The project 'b' does not define a '_phase:test' command"
      );
    });

    it.each(['silent', 'log', 'error'] as const)(
      'still rejects a collator without a shard script in %s mode',
      async (behavior: IPhase['missingScriptBehavior']) => {
        await expect(createSharedRigOperationsAsync(behavior, { removeShardScript: true })).rejects.toThrow(
          "The project 'a' does not define a '_phase:test:shard' command"
        );
      }
    );

    it('still requires a shard script when shellCommand supplies the collator', async () => {
      await expect(
        createSharedRigOperationsAsync('silent', { shellCommand: 'echo collate' })
      ).rejects.toThrow("The project 'b' does not define a '_phase:test:shard' command");
    });
  });

  it('S1: leaves the commands of a value that needs no quoting as they were', async () => {
    const commands: Map<string, string> = await getCommandsByLogFilenameIdentifierAsync([
      'build',
      '--pattern',
      'abc'
    ]);

    expect(commands).toEqual(
      new Map([
        ['build_pre-shard', ''],
        ['build_collate', `echo collate a --pattern abc ${PARENT_FOLDER_ARGUMENT} ${SHARD_COUNT_ARGUMENT}`],
        [
          'build_shard_1',
          'echo shard a --pattern abc --shard=1/2 --shard-output-directory=.rush/operations/build/shards/1'
        ],
        [
          'build_shard_2',
          'echo shard a --pattern abc --shard=2/2 --shard-output-directory=.rush/operations/build/shards/2'
        ]
      ])
    );
  });

  describe('with a value that the shell would parse', () => {
    const quotedPattern: string = IS_WINDOWS ? '"a|b"' : "'a|b'";
    let commands: Map<string, string>;

    beforeAll(async () => {
      commands = await getCommandsByLogFilenameIdentifierAsync(['build', '--pattern', 'a|b']);
    });

    it("S2: quotes the value in the collator's command, but not the collator's arguments", () => {
      expect(commands.get('build_collate')).toEqual(
        `echo collate a --pattern ${quotedPattern} ${PARENT_FOLDER_ARGUMENT} ${SHARD_COUNT_ARGUMENT}`
      );
    });

    it.each([1, 2])(
      "S3: quotes the value in shard %s's command, but not the shard's arguments",
      (shard: number) => {
        expect(commands.get(`build_shard_${shard}`)).toEqual(
          `echo shard a --pattern ${quotedPattern} --shard=${shard}/2 --shard-output-directory=.rush/operations/build/shards/${shard}`
        );
      }
    );
  });
});
