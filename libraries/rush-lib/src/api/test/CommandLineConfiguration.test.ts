// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import { RushConstants } from '../../logic/RushConstants';
import {
  type IPhasedCommandConfig,
  CommandLineConfiguration,
  type IParameterJson,
  type IPhase,
  type Command
} from '../CommandLineConfiguration';

describe(CommandLineConfiguration.name, () => {
  it('Forbids a misnamed phase', () => {
    expect(
      () =>
        new CommandLineConfiguration({
          phases: [
            {
              name: '_faze:A'
            }
          ]
        })
    ).toThrowErrorMatchingSnapshot();
    expect(
      () =>
        new CommandLineConfiguration({
          phases: [
            {
              name: '_phase:'
            }
          ]
        })
    ).toThrowErrorMatchingSnapshot();
    expect(
      () =>
        new CommandLineConfiguration({
          phases: [
            {
              name: '_phase:0'
            }
          ]
        })
    ).toThrowErrorMatchingSnapshot();
    expect(
      () =>
        new CommandLineConfiguration({
          phases: [
            {
              name: '_phase:A'
            }
          ]
        })
    ).toThrowErrorMatchingSnapshot();
    expect(
      () =>
        new CommandLineConfiguration({
          phases: [
            {
              name: '_phase:A-'
            }
          ]
        })
    ).toThrowErrorMatchingSnapshot();
  });

  it('Detects a missing phase', () => {
    expect(
      () =>
        new CommandLineConfiguration({
          commands: [
            {
              commandKind: 'phased',
              name: 'example',
              summary: 'example',
              description: 'example',
              safeForSimultaneousRushProcesses: false,

              enableParallelism: true,
              phases: ['_phase:a']
            }
          ]
        })
    ).toThrowErrorMatchingSnapshot();
  });

  it('Detects a missing phase dependency', () => {
    expect(
      () =>
        new CommandLineConfiguration({
          phases: [
            {
              name: '_phase:a',
              dependencies: {
                upstream: ['_phase:b']
              }
            }
          ]
        })
    ).toThrowErrorMatchingSnapshot();

    expect(
      () =>
        new CommandLineConfiguration({
          phases: [
            {
              name: '_phase:a',
              dependencies: {
                self: ['_phase:b']
              }
            }
          ]
        })
    ).toThrowErrorMatchingSnapshot();
  });

  it('Detects a cycle among phases', () => {
    expect(
      () =>
        new CommandLineConfiguration({
          phases: [
            {
              name: '_phase:a',
              dependencies: {
                self: ['_phase:b']
              }
            },
            {
              name: '_phase:b',
              dependencies: {
                self: ['_phase:c']
              }
            },
            {
              name: '_phase:c',
              dependencies: {
                self: ['_phase:a']
              }
            }
          ]
        })
    ).toThrowErrorMatchingSnapshot();
  });

  describe('parameters', () => {
    it('correctly populates the associatedParameters object for a parameter associated with the "build" command', () => {
      const commandLineConfiguration: CommandLineConfiguration = new CommandLineConfiguration({
        parameters: [
          {
            parameterKind: 'flag',
            longName: '--flag',
            associatedCommands: ['build'],
            description: 'flag'
          }
        ]
      });

      function validateCommandByName(commandName: string): void {
        const command: Command | undefined = commandLineConfiguration.commands.get(commandName);
        expect(command).toBeDefined();
        const parametersArray: IParameterJson[] = Array.from(command!.associatedParameters);
        expect(parametersArray).toHaveLength(1);
        expect(parametersArray[0].longName).toEqual('--flag');
      }

      validateCommandByName(RushConstants.buildCommandName);
      validateCommandByName(RushConstants.rebuildCommandName);
    });

    it('correctly populates the associatedParameters object for a parameter associated with a custom bulk command', () => {
      const commandLineConfiguration: CommandLineConfiguration = new CommandLineConfiguration({
        commands: [
          {
            commandKind: 'bulk',
            name: 'custom-bulk',
            summary: 'custom-bulk',
            enableParallelism: true,
            safeForSimultaneousRushProcesses: false
          }
        ],
        parameters: [
          {
            parameterKind: 'flag',
            longName: '--flag',
            associatedCommands: ['custom-bulk'],
            description: 'flag'
          }
        ]
      });

      const command: Command | undefined = commandLineConfiguration.commands.get('custom-bulk');
      expect(command).toBeDefined();
      const parametersArray: IParameterJson[] = Array.from(command!.associatedParameters);
      expect(parametersArray).toHaveLength(1);
      expect(parametersArray[0].longName).toEqual('--flag');
    });

    it("correctly populates the associatedParameters object for a parameter associated with a custom phased command's phase", () => {
      const commandLineConfiguration: CommandLineConfiguration = new CommandLineConfiguration({
        commands: [
          {
            commandKind: 'phased',
            name: 'custom-phased',
            summary: 'custom-phased',
            enableParallelism: true,
            safeForSimultaneousRushProcesses: false,
            phases: ['_phase:a']
          }
        ],
        phases: [
          {
            name: '_phase:a'
          }
        ],
        parameters: [
          {
            parameterKind: 'flag',
            longName: '--flag',
            associatedPhases: ['_phase:a'],
            associatedCommands: ['custom-phased'],
            description: 'flag'
          }
        ]
      });

      const command: Command | undefined = commandLineConfiguration.commands.get('custom-phased');
      expect(command).toBeDefined();
      const parametersArray: IParameterJson[] = Array.from(command!.associatedParameters);
      expect(parametersArray).toHaveLength(1);
      expect(parametersArray[0].longName).toEqual('--flag');
    });

    it('allows a parameter to only be associated with phased commands but not have any associated phases', () => {
      const commandLineConfiguration: CommandLineConfiguration = new CommandLineConfiguration({
        commands: [
          {
            commandKind: 'phased',
            name: 'custom-phased',
            summary: 'custom-phased',
            enableParallelism: true,
            safeForSimultaneousRushProcesses: false,
            phases: ['_phase:a']
          }
        ],
        phases: [
          {
            name: '_phase:a'
          }
        ],
        parameters: [
          {
            parameterKind: 'flag',
            longName: '--flag',
            associatedCommands: ['custom-phased'],
            description: 'flag'
          }
        ]
      });

      const command: Command | undefined = commandLineConfiguration.commands.get('custom-phased');
      expect(command).toBeDefined();
      const parametersArray: IParameterJson[] = Array.from(command!.associatedParameters);
      expect(parametersArray).toHaveLength(1);
      expect(parametersArray[0].longName).toEqual('--flag');
      const phase: IPhase | undefined = commandLineConfiguration.phases.get('_phase:a');
      expect(phase).toBeDefined();
      const phaseParametersArray: unknown[] = Array.from(phase!.associatedParameters);
      expect(phaseParametersArray).toHaveLength(0);
    });
  });

  describe('shellCommand in bulk command', () => {
    it('get "custom-shell-command-echo" command', () => {
      const commandLineConfiguration: CommandLineConfiguration = new CommandLineConfiguration({
        commands: [
          {
            commandKind: 'bulk',
            name: 'custom-shell-command-echo',
            summary: 'custom define bulk shellCommand echo',
            enableParallelism: true,
            safeForSimultaneousRushProcesses: false,
            shellCommand: 'echo'
          }
        ]
      });

      const command: IPhasedCommandConfig | undefined = commandLineConfiguration.commands.get(
        'custom-shell-command-echo'
      ) as IPhasedCommandConfig;
      expect(command).toBeDefined();
      expect(command?.phases).toBeDefined();
      const phase = [...command?.phases][0];
      expect(phase.name).toEqual('custom-shell-command-echo');
      expect(phase.shellCommand).toEqual('echo');
    });
  });

  describe('allowRemainderArguments configuration', () => {
    it('should accept allowRemainderArguments for bulk commands', () => {
      const commandLineConfiguration: CommandLineConfiguration = new CommandLineConfiguration({
        commands: [
          {
            commandKind: 'bulk',
            name: 'test-remainder-bulk',
            summary: 'Test bulk command with remainder arguments',
            enableParallelism: true,
            safeForSimultaneousRushProcesses: false,
            allowRemainderArguments: true
          }
        ]
      });

      const command = commandLineConfiguration.commands.get('test-remainder-bulk');
      expect(command).toBeDefined();
      expect(command?.allowRemainderArguments).toBe(true);
    });

    it('should accept allowRemainderArguments for global commands', () => {
      const commandLineConfiguration: CommandLineConfiguration = new CommandLineConfiguration({
        commands: [
          {
            commandKind: 'global',
            name: 'test-remainder-global',
            summary: 'Test global command with remainder arguments',
            shellCommand: 'echo',
            safeForSimultaneousRushProcesses: false,
            allowRemainderArguments: true
          }
        ]
      });

      const command = commandLineConfiguration.commands.get('test-remainder-global');
      expect(command).toBeDefined();
      expect(command?.allowRemainderArguments).toBe(true);
    });

    it('should accept allowRemainderArguments for phased commands', () => {
      const commandLineConfiguration: CommandLineConfiguration = new CommandLineConfiguration({
        commands: [
          {
            commandKind: 'phased',
            name: 'test-remainder-phased',
            summary: 'Test phased command with remainder arguments',
            enableParallelism: true,
            safeForSimultaneousRushProcesses: false,
            phases: ['_phase:test'],
            allowRemainderArguments: true
          }
        ],
        phases: [
          {
            name: '_phase:test'
          }
        ]
      });

      const command = commandLineConfiguration.commands.get('test-remainder-phased');
      expect(command).toBeDefined();
      expect(command?.allowRemainderArguments).toBe(true);
    });

    it('should default allowRemainderArguments to false when not specified', () => {
      const commandLineConfiguration: CommandLineConfiguration = new CommandLineConfiguration({
        commands: [
          {
            commandKind: 'global',
            name: 'test-no-remainder',
            summary: 'Test command without remainder arguments',
            shellCommand: 'echo',
            safeForSimultaneousRushProcesses: false
          }
        ]
      });

      const command = commandLineConfiguration.commands.get('test-no-remainder');
      expect(command).toBeDefined();
      expect(command?.allowRemainderArguments).toBeUndefined();
    });

    it('should work with both custom parameters and remainder arguments', () => {
      const commandLineConfiguration: CommandLineConfiguration = new CommandLineConfiguration({
        commands: [
          {
            commandKind: 'global',
            name: 'test-mixed-params',
            summary: 'Test command with both custom parameters and remainder arguments',
            shellCommand: 'echo',
            safeForSimultaneousRushProcesses: false,
            allowRemainderArguments: true
          }
        ],
        parameters: [
          {
            parameterKind: 'flag',
            longName: '--verbose',
            associatedCommands: ['test-mixed-params'],
            description: 'Enable verbose logging'
          },
          {
            parameterKind: 'string',
            longName: '--output',
            argumentName: 'PATH',
            associatedCommands: ['test-mixed-params'],
            description: 'Output file path'
          },
          {
            parameterKind: 'integer',
            longName: '--count',
            argumentName: 'NUM',
            associatedCommands: ['test-mixed-params'],
            description: 'Number of iterations'
          }
        ]
      });

      const command = commandLineConfiguration.commands.get('test-mixed-params');
      expect(command).toBeDefined();
      expect(command?.allowRemainderArguments).toBe(true);
      expect(command?.associatedParameters.size).toBe(3);
    });
  });

  describe('disableBuildCache in phased command', () => {
    const loaders: {
      loaderName: string;
      load: (jsonFilePath: string) => CommandLineConfiguration | undefined;
    }[] = [
      {
        loaderName: 'loadFromFileOrDefault',
        load: (jsonFilePath: string) => CommandLineConfiguration.loadFromFileOrDefault(jsonFilePath)
      },
      {
        loaderName: 'tryLoadFromFile',
        load: (jsonFilePath: string) => CommandLineConfiguration.tryLoadFromFile(jsonFilePath)
      }
    ];

    it.each(loaders)('is allowed by $loaderName', ({ load }) => {
      const command: IPhasedCommandConfig | undefined = load(
        `${__dirname}/jsonFiles/command-line-phased-disableBuildCache.json`
      )?.commands.get('ship') as IPhasedCommandConfig | undefined;
      expect(command?.commandKind).toEqual('phased');
      expect(command?.disableBuildCache).toEqual(true);
    });

    it.each(loaders)('does not allow other undeclared properties in $loaderName', ({ load }) => {
      expect(() => load(`${__dirname}/jsonFiles/command-line-phased-unknown-property.json`)).toThrow(
        /must NOT have additional properties: disableBuildCaches/
      );
    });
  });
});
