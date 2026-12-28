// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import fs from 'node:fs';
import os from 'node:os';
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
  repoFolder: string,
  behavior: IPhase['missingScriptBehavior'],
  options: {
    removeShardScript?: boolean;
    bScripts?: Record<string, string>;
    cCollator?: string;
    shellCommand?: string;
    projectNames?: string[];
  } = {}
): Promise<Set<Operation>> {
  function write(relativePath: string, value: object): void {
    const filename: string = path.join(repoFolder, relativePath);
    fs.mkdirSync(path.dirname(filename), { recursive: true });
    fs.writeFileSync(filename, JSON.stringify(value));
  }

  write('rush.json', {
    rushVersion: '5.162.0',
    pnpmVersion: '8.15.9',
    nodeSupportedVersionRange: '>=20.0.0',
    projects: ['a', 'b', 'c'].map((name) => ({ packageName: name, projectFolder: name }))
  });
  for (const name of ['a', 'b', 'c']) {
    write(`${name}/config/rig.json`, { rigPackageName: 'test-sharding-rig' });
  }
  write('a/package.json', {
    name: 'a',
    version: '1.0.0',
    scripts: {
      '_phase:test': 'echo collate a',
      '_phase:test:shard': options.removeShardScript ? undefined : 'echo shard a'
    }
  });
  write('b/package.json', {
    name: 'b',
    version: '1.0.0',
    scripts: options.bScripts,
    dependencies: { a: '1.0.0' }
  });
  write('c/package.json', {
    name: 'c',
    version: '1.0.0',
    scripts: { '_phase:test': options.cCollator, '_phase:test:shard': 'echo shard c' },
    dependencies: { b: '1.0.0' }
  });
  write('node_modules/test-sharding-rig/package.json', { name: 'test-sharding-rig', version: '1.0.0' });
  write('node_modules/test-sharding-rig/profiles/default/config/rush-project.json', {
    operationSettings: [{ operationName: '_phase:test', sharding: { count: 2 } }]
  });
  const rushConfiguration: RushConfiguration = RushConfiguration.loadFromConfigurationFile(
    path.join(repoFolder, 'rush.json')
  );
  const commandLineConfiguration: CommandLineConfiguration = new CommandLineConfiguration({
    commands: [
      {
        name: 'test',
        commandKind: 'phased',
        summary: 'Run tests',
        safeForSimultaneousRushProcesses: false,
        enableParallelism: true,
        phases: ['_phase:test']
      }
    ],
    phases: [
      { name: '_phase:test', dependencies: { upstream: ['_phase:test'] }, missingScriptBehavior: behavior }
    ]
  });
  const testCommand: IPhasedCommandConfig = commandLineConfiguration.commands.get(
    'test'
  )! as IPhasedCommandConfig;
  const phase: IPhase = commandLineConfiguration.phases.get('_phase:test')!;
  phase.shellCommand = options.shellCommand;

  const projectConfigurations: ReadonlyMap<RushConfigurationProject, RushProjectConfiguration> =
    await RushProjectConfiguration._tryLoadForProjectsUncachedAsync(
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
    let repoFolder: string;
    beforeEach(() => {
      repoFolder = fs.mkdtempSync(path.join(os.tmpdir(), 'rush-sharding-rig-'));
    });
    afterEach(() => {
      fs.rmSync(repoFolder, { recursive: true, force: true });
    });

    it.each(['silent', 'log'] as const)(
      'honors missingScriptBehavior %s without changing the dependency graph',
      async (behavior: IPhase['missingScriptBehavior']) => {
        const operations: Set<Operation> = await createSharedRigOperationsAsync(repoFolder, behavior);
        const byProjectAndIdentifier: Map<string, Operation> = new Map(
          Array.from(operations, (operation) => [
            `${operation.associatedProject.packageName}/${operation.logFilenameIdentifier}`,
            operation
          ])
        );

        // A project that does not implement the phase has exactly one no-op operation.
        expect([...byProjectAndIdentifier.keys()].sort()).toEqual([
          'a/_phase_test_collate',
          'a/_phase_test_pre-shard',
          'a/_phase_test_shard_1',
          'a/_phase_test_shard_2',
          'b/_phase_test',
          'c/_phase_test_collate',
          'c/_phase_test_pre-shard',
          'c/_phase_test_shard_1',
          'c/_phase_test_shard_2'
        ]);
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

    it.each([false, true])(
      'opts out with an explicitly empty phase script in error mode (empty shard: %s)',
      async (emptyShard) => {
        const bScripts: Record<string, string> = { '_phase:test': '' };
        if (emptyShard) {
          bScripts['_phase:test:shard'] = '';
        }
        const operations: Set<Operation> = await createSharedRigOperationsAsync(repoFolder, 'error', {
          bScripts,
          cCollator: ''
        });
        const bOperations: Operation[] = [...operations].filter(
          (operation) => operation.associatedProject.packageName === 'b'
        );
        expect(bOperations.map((operation) => operation.logFilenameIdentifier)).toEqual(['_phase_test']);
        expect(bOperations[0].runner).toBeInstanceOf(NullOperationRunner);
        const cOperations: Operation[] = [...operations].filter(
          (operation) => operation.associatedProject.packageName === 'c'
        );
        expect(cOperations.map((operation) => operation.logFilenameIdentifier).sort()).toEqual([
          '_phase_test_collate',
          '_phase_test_pre-shard',
          '_phase_test_shard_1',
          '_phase_test_shard_2'
        ]);
        expect(
          cOperations.find((operation) => operation.logFilenameIdentifier === '_phase_test_collate')!.isNoOp
        ).toBe(true);
        expect(cOperations.filter((operation) => !operation.isNoOp)).toHaveLength(2);
      }
    );

    it.each(['silent', 'log'] as const)(
      'does not expand an empty shard without a collator in %s mode',
      async (behavior) => {
        const operations: Set<Operation> = await createSharedRigOperationsAsync(repoFolder, behavior, {
          bScripts: { '_phase:test:shard': '' },
          projectNames: ['b']
        });
        const bOperations: Operation[] = [...operations].filter(
          (operation) => operation.associatedProject.packageName === 'b'
        );
        expect(bOperations.map((operation) => operation.logFilenameIdentifier)).toEqual(['_phase_test']);
        expect(bOperations[0].runner).toMatchObject({
          result: OperationStatus.NoOp,
          silent: behavior === 'silent'
        });
      }
    );

    it('still rejects an empty shard without a phase script in error mode', async () => {
      await expect(
        createSharedRigOperationsAsync(repoFolder, 'error', {
          bScripts: { '_phase:test:shard': '' },
          projectNames: ['b']
        })
      ).rejects.toThrow("The project 'b' does not define a '_phase:test' command");
    });

    it('preserves a collator with an explicitly empty shard script', async () => {
      const operations: Set<Operation> = await createSharedRigOperationsAsync(repoFolder, 'error', {
        bScripts: { '_phase:test': 'echo collate b', '_phase:test:shard': '' },
        projectNames: ['b']
      });
      const bOperations: Operation[] = [...operations].filter(
        (operation) => operation.associatedProject.packageName === 'b'
      );
      expect(bOperations.map((operation) => operation.logFilenameIdentifier).sort()).toEqual([
        '_phase_test_collate',
        '_phase_test_pre-shard',
        '_phase_test_shard_1',
        '_phase_test_shard_2'
      ]);
      expect(
        bOperations
          .filter((operation) => !operation.isNoOp)
          .map((operation) => operation.logFilenameIdentifier)
      ).toEqual(['_phase_test_collate']);
    });

    it('still rejects a nonempty shard without a collator in error mode', async () => {
      await expect(
        createSharedRigOperationsAsync(repoFolder, 'error', { projectNames: ['c'] })
      ).rejects.toThrow("The project 'c' does not define a '_phase:test' command");
    });

    it('still rejects missing phase scripts in error mode', async () => {
      await expect(
        createSharedRigOperationsAsync(repoFolder, 'error', { projectNames: ['a', 'b'] })
      ).rejects.toThrow("The project 'b' does not define a '_phase:test' command");
    });

    it.each(['silent', 'log', 'error'] as const)(
      'still rejects a collator without a shard script in %s mode',
      async (behavior: IPhase['missingScriptBehavior']) => {
        await expect(
          createSharedRigOperationsAsync(repoFolder, behavior, { removeShardScript: true })
        ).rejects.toThrow("The project 'a' does not define a '_phase:test:shard' command");
      }
    );

    it('still requires a shard script when shellCommand supplies the collator', async () => {
      await expect(
        createSharedRigOperationsAsync(repoFolder, 'silent', { shellCommand: 'echo collate' })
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
