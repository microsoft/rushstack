// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import { realpathSync } from 'node:fs';
import { symlink } from 'node:fs/promises';
import * as path from 'node:path';

import { Async, FileSystem, JsonFile, LockFile } from '@rushstack/node-core-library';
import { StringBufferTerminalProvider, Terminal } from '@rushstack/terminal';

import { RushConfiguration } from '../../api/RushConfiguration';
import type { Subspace } from '../../api/Subspace';
import { RushPnpmCommandLineParser } from '../RushPnpmCommandLineParser';
import { excludeRushWorkspaceFromPack } from '../RushPnpmWorkspaceArguments';
import { InstallHelpers } from '../../logic/installManager/InstallHelpers';
import { PnpmOptionsConfiguration } from '../../logic/pnpm/PnpmOptionsConfiguration';
import {
  beginPhasedExecutionAsync,
  setPhasedCommandEnvironment,
  setPhasedCommandTurnEnvironment
} from '../../logic/operations/PhasedCommandLock';
import type { IOperationGraph } from '../../logic/operations/IOperationGraph';
import {
  isRushPnpmLockHeldByParent,
  publishRegeneratedInputsAsync,
  withRushPnpmLockAsync
} from '../../logic/pnpm/RushPnpmSyncState';
import { Utilities, type IExecuteCommandOptions } from '../../utilities/Utilities';

// How a process that this one starts sees the lock marker, with this process as its parent.
function isLockHeldForChild(environment: NodeJS.ProcessEnv, folder: string): boolean {
  const owners: [number, ...string[]][] = JSON.parse(environment._RUSH_PNPM_LOCK_OWNER ?? '[]');
  return isRushPnpmLockHeldByParent(folder, {
    _RUSH_PNPM_LOCK_OWNER: JSON.stringify(
      owners.map(([pid, ...owner]) => [pid === process.pid ? process.ppid : pid, ...owner])
    )
  });
}

async function validatePnpmArgsAsync(
  pnpmArgs: string[],
  provider: StringBufferTerminalProvider = new StringBufferTerminalProvider()
): Promise<string[]> {
  await RushPnpmCommandLineParser._validatePnpmUsageForTestingAsync(pnpmArgs, {
    terminal: new Terminal(provider)
  });
  return pnpmArgs;
}

const SUBSPACE_TEMP_FOLDER: string = '/repo/common/temp';
const POST_EXECUTE_TEST_FOLDER: string = path.resolve(__dirname, '../../../temp/rush-pnpm-post-execute-test');
const POST_EXECUTE_TEMP_FOLDER: string = `${POST_EXECUTE_TEST_FOLDER}/common/temp`;
const POST_EXECUTE_PATCHES_FOLDER: string = `${POST_EXECUTE_TEST_FOLDER}/common/config/rush/pnpm-patches`;

function createPostExecuteOptions(options: {
  commandName: string;
  pnpmVersion: string;
  globalPatchedDependencies: Record<string, string> | undefined;
  updateGlobalPatchedDependencies: jest.Mock;
  doRushUpdateAsync: jest.Mock;
}): Parameters<typeof RushPnpmCommandLineParser._postExecuteForTestingAsync>[0] {
  const terminal: Terminal = new Terminal(new StringBufferTerminalProvider());
  return {
    commandName: options.commandName,
    rushConfiguration: { packageManagerToolVersion: options.pnpmVersion } as RushConfiguration,
    terminal,
    doRushUpdateAsync: options.doRushUpdateAsync,
    subspace: {
      getSubspaceTempFolderPath: () => POST_EXECUTE_TEMP_FOLDER,
      getSubspaceConfigFolderPath: () => `${POST_EXECUTE_TEST_FOLDER}/common/config/rush`,
      getSubspacePnpmPatchesFolderPath: () => POST_EXECUTE_PATCHES_FOLDER,
      getPnpmOptions: () => ({
        globalPatchedDependencies: options.globalPatchedDependencies,
        updateGlobalPatchedDependencies: options.updateGlobalPatchedDependencies
      })
    } as unknown as Subspace
  };
}

describe(RushPnpmCommandLineParser.name, () => {
  it('accepts peers check without an unknown command diagnostic', async () => {
    const writeErrorLine: jest.SpyInstance = jest.spyOn(Terminal.prototype, 'writeErrorLine');
    try {
      await expect(validatePnpmArgsAsync(['peers', 'check'])).resolves.toEqual(['peers', 'check']);
      expect(writeErrorLine).not.toHaveBeenCalled();
    } finally {
      writeErrorLine.mockRestore();
    }
  });

  it('adds recursive mode to workspace query commands by default', async () => {
    await expect(validatePnpmArgsAsync(['outdated'])).resolves.toEqual(['outdated', '--recursive']);
    await expect(validatePnpmArgsAsync(['why', '@rushstack/node-core-library'])).resolves.toEqual([
      'why',
      '--recursive',
      '@rushstack/node-core-library'
    ]);
  });

  it('does not duplicate explicit recursive flags', async () => {
    await expect(validatePnpmArgsAsync(['outdated', '-r'])).resolves.toEqual(['outdated', '-r']);
    await expect(
      validatePnpmArgsAsync(['why', '--recursive', '@rushstack/node-core-library'])
    ).resolves.toEqual(['why', '--recursive', '@rushstack/node-core-library']);
  });

  it('does not force recursive mode for global outdated checks', async () => {
    await expect(validatePnpmArgsAsync(['outdated', '--global'])).resolves.toEqual(['outdated', '--global']);
  });

  it.each([
    'pm --unknown approve-builds',
    'recursive --unknown value up',
    'm --unknown patch-commit',
    'pm --unknown -- patch-remove',
    'pm --dir -C . approve-builds --all',
    'pm --loglevel=-- approve-builds esbuild --help',
    'recursive --dir=-C . update'
  ])('refuses to guess the command to synchronize in %s', async (command) => {
    await expect(validatePnpmArgsAsync(command.split(' '))).rejects.toThrow('put the command first');
  });

  it.each(['pm -yC../other approve-builds --all', 'pm -yF one patch-commit dir', 'pm -yF pack update'])(
    'does not apply pack-specific prefix parsing to %s',
    async (command) => {
      await expect(
        RushPnpmCommandLineParser._validatePnpmUsageForTestingAsync(command.split(' '), {
          rushConfiguration: { packageManagerToolVersion: '12.30.1' } as RushConfiguration,
          terminal: new Terminal(new StringBufferTerminalProvider())
        })
      ).rejects.toThrow('put the command first');
    }
  );

  it.each([
    ['with 10.27.0 patch-commit edit', 'with 10.27.0'],
    ['with --silent latest approve-builds --all', 'with latest'],
    ['with 12 up', 'with 12']
  ])(
    'refuses %s, which another PNPM version can save where Rush does not read it',
    async (command, prefix) => {
      const rushConfiguration = { packageManagerToolVersion: '12.24.0' } as RushConfiguration;
      await expect(
        RushPnpmCommandLineParser._validatePnpmUsageForTestingAsync(command.split(' '), {
          rushConfiguration,
          terminal: new Terminal(new StringBufferTerminalProvider())
        })
      ).rejects.toThrow(`only for PNPM 12.24.0; remove "${prefix}"`);
    }
  );

  it.each(['with current up', 'with 12.24.0 up', 'with 10.27.0 list'])('forwards %s', async (command) => {
    const rushConfiguration = { packageManagerToolVersion: '12.24.0' } as RushConfiguration;
    const args: string[] = command.split(' ');
    await RushPnpmCommandLineParser._validatePnpmUsageForTestingAsync(args, {
      rushConfiguration,
      terminal: new Terminal(new StringBufferTerminalProvider())
    });
    expect(args).toEqual(command.split(' '));
  });

  it.each([
    'recursive --filter update list',
    'pm help update',
    'pm up --filter update',
    'pm -w list --filter update',
    'pm --help patch-remove',
    'recursive --help update'
  ])('forwards %s without interpreting option values or command arguments as verbs', async (command) => {
    const provider = new StringBufferTerminalProvider();
    await expect(validatePnpmArgsAsync(command.split(' '), provider)).resolves.toEqual(command.split(' '));
    if (command.startsWith('pm up ')) {
      expect(provider.getWarningOutput()).toContain('The "pnpm up" command makes changes');
    }
  });

  it('does not mistake script arguments for commands that need synchronization', async () => {
    const args = ['run', 'task', '--', 'up', '--version'];
    await expect(validatePnpmArgsAsync([...args])).resolves.toEqual(args);
  });
});

describe(`${RushPnpmCommandLineParser.name} package manager environment`, () => {
  const storePath: string = '/repo/common/temp/pnpm-store';
  const originalEnvironment: NodeJS.ProcessEnv = process.env;
  const originalExitCode: typeof process.exitCode = process.exitCode;

  beforeEach(() => {
    process.env = {};
  });

  afterEach(() => {
    process.env = originalEnvironment;
    process.exitCode = originalExitCode;
    jest.restoreAllMocks();
  });

  it.each(['9.15.9', '10.27.0', '11.29.0', '12.24.0'])(
    'strips nested pack metadata from the PNPM %s follow-up install',
    (version) => {
      const configuration = RushConfiguration.loadFromConfigurationFile(
        `${__dirname}/catalogSyncTestRepo/rush.json`
      );
      jest.replaceProperty(configuration, 'packageManagerToolVersion', version);
      process.env._RUSH_PHASED_COMMAND_LOCK_FOLDER = 'folder';
      process.env._RUSH_PHASED_COMMAND_LOCK_ID = 'id';
      process.env._RUSH_PHASED_COMMAND_TURN_ID = 'id';
      const environment = InstallHelpers.getPackageManagerEnvironment(configuration);
      expect(environment._RUSH_PHASED_COMMAND_LOCK_FOLDER).toBeUndefined();
      expect(environment._RUSH_PHASED_COMMAND_LOCK_ID).toBeUndefined();
      expect(environment._RUSH_PHASED_COMMAND_TURN_ID).toBeUndefined();
    }
  );

  async function executeAsync(
    pnpmVersion: string,
    environmentVariables?: Record<string, { value: string; override: boolean }>,
    commandName: string = 'store',
    autoInstallPeers?: boolean
  ): Promise<IExecuteCommandOptions> {
    const executeCommandAsync: jest.Mock = jest.fn().mockResolvedValue({ exitCode: 0, signal: null });
    jest.spyOn(Utilities, 'executeCommandAsync').mockImplementation(executeCommandAsync);
    jest.spyOn(InstallHelpers, 'shouldProvideNpmrcCredentialsViaEnvironment').mockReturnValue(false);
    const rushConfiguration: RushConfiguration = RushConfiguration.loadFromConfigurationFile(
      `${__dirname}/catalogSyncTestRepo/rush.json`
    );
    Object.defineProperties(rushConfiguration, {
      packageManagerToolFilename: {
        value: '/repo/common/temp/pnpm-local/node_modules/.bin/pnpm',
        configurable: true
      },
      packageManagerToolVersion: { value: pnpmVersion, configurable: true }
    });
    Object.defineProperties(rushConfiguration.pnpmOptions, {
      pnpmStorePath: { value: storePath, configurable: true },
      environmentVariables: { value: environmentVariables, configurable: true },
      autoInstallPeers: { value: autoInstallPeers, configurable: true }
    });
    const subspace: Subspace = rushConfiguration.defaultSubspace;
    jest.spyOn(subspace, 'getSubspaceTempFolderPath').mockReturnValue(SUBSPACE_TEMP_FOLDER);
    const terminal: Terminal = new Terminal(new StringBufferTerminalProvider());
    const writeDebugLine: jest.SpyInstance = jest.spyOn(terminal, 'writeDebugLine');
    jest.spyOn(process, 'cwd').mockReturnValue('/repo/packages/app');
    await RushPnpmCommandLineParser._executeForTestingAsync({
      commandName,
      doRushUpdateAsync: async () => {},
      rushConfiguration,
      subspace,
      terminal
    });

    expect(writeDebugLine).not.toHaveBeenCalled();
    expect(executeCommandAsync).toHaveBeenCalledTimes(1);
    return executeCommandAsync.mock.calls[0][0];
  }

  it.each([
    ['8.14.0', 'NPM_CONFIG_'],
    ['10.27.0', 'NPM_CONFIG_'],
    ['11.24.0', 'PNPM_CONFIG_'],
    ['12.11.2', 'PNPM_CONFIG_']
  ])('sets the store and workspace for PNPM %s', async (pnpmVersion: string, prefix: string) => {
    const { environment, workingDirectory } = await executeAsync(pnpmVersion);

    expect(environment?.[`${prefix}STORE_DIR`]).toBe(storePath);
    expect(environment?.[`${prefix}CACHE_DIR`]).toBe(storePath);
    expect(environment?.[`${prefix}STATE_DIR`]).toBe(storePath);
    expect(environment?.NPM_CONFIG_WORKSPACE_DIR).toBe(SUBSPACE_TEMP_FOLDER);
    expect(workingDirectory).toBe('/repo/packages/app');
  });

  it.each([
    ['8.14.0', 'NPM_CONFIG_'],
    ['12.11.2', 'PNPM_CONFIG_']
  ])(
    'preserves configured environment override precedence for PNPM %s',
    async (pnpmVersion: string, prefix: string) => {
      const { environment } = await executeAsync(pnpmVersion, {
        [`${prefix}STORE_DIR`]: { value: '/custom/store', override: true },
        [`${prefix}CACHE_DIR`]: { value: '/ignored/cache', override: false },
        [`${prefix}STATE_DIR`]: { value: '/custom/state', override: true }
      });

      expect(environment?.[`${prefix}STORE_DIR`]).toBe('/custom/store');
      expect(environment?.[`${prefix}CACHE_DIR`]).toBe(storePath);
      expect(environment?.[`${prefix}STATE_DIR`]).toBe('/custom/state');
    }
  );

  it.each([
    ['8.14.0', undefined],
    ['10.27.0', undefined],
    ['11.29.0', 'false'],
    ['12.24.0', 'false']
  ])(
    'matches the "rush install" auto-install-peers default for PNPM %s',
    async (pnpmVersion: string, expected: string | undefined) => {
      // "rush install" passes --config.auto-install-peers=false by default, and PNPM 11 and newer reject a lockfile
      // that was written with another value (ERR_PNPM_LOCKFILE_CONFIG_MISMATCH)
      const { environment } = await executeAsync(pnpmVersion);
      expect(environment?.PNPM_CONFIG_AUTO_INSTALL_PEERS).toBe(expected);
    }
  );

  it('passes the configured autoInstallPeers value to PNPM 12', async () => {
    const { environment } = await executeAsync('12.24.0', undefined, 'store', true);
    expect(environment?.PNPM_CONFIG_AUTO_INSTALL_PEERS).toBe('true');
  });

  it.each(['11.0.0', '11.0.5', '11.0.6'])(
    'uses the PNPM %s spelling for the frozen approval install without losing npm aliases',
    async (version) => {
      process.env.npm_config_auto_install_peers = 'true';
      process.env.npm_config_store_dir = '/ignored';
      process.env.npm_config_ignore_scripts = 'false';
      const { environment } = await executeAsync(version, {
        PNPM_CONFIG_AUTO_INSTALL_PEERS: { value: 'true', override: true },
        PNPM_CONFIG_IGNORE_SCRIPTS: { value: 'true', override: true }
      });
      const spelling = (key: string): string => (version === '11.0.6' ? key : key.toLowerCase());
      expect(environment?.[spelling('PNPM_CONFIG_AUTO_INSTALL_PEERS')]).toBe('false');
      expect(environment?.[spelling('PNPM_CONFIG_IGNORE_SCRIPTS')]).toBe('true');
      expect(environment?.npm_config_ignore_scripts).toBe('true');
      for (const setting of ['STORE_DIR', 'CACHE_DIR', 'STATE_DIR']) {
        expect(environment?.[spelling(`PNPM_CONFIG_${setting}`)]).toBe(storePath);
      }
      expect(environment?.npm_config_auto_install_peers).toBe('false');
      expect(environment?.npm_config_store_dir).toBe(storePath);
    }
  );

  it.each(['11.29.0', '12.24.0'])(
    'keeps the "rush install" auto-install-peers value over configured and inherited environment variables for PNPM %s',
    async (pnpmVersion: string) => {
      // "rush install" passes --config.auto-install-peers=false, which takes precedence over the environment
      process.env.PNPM_CONFIG_AUTO_INSTALL_PEERS = 'true';
      const { environment } = await executeAsync(pnpmVersion, {
        PNPM_CONFIG_AUTO_INSTALL_PEERS: { value: 'true', override: true },
        ['npm_config_auto_install_peers']: { value: 'true', override: true }
      });

      expect(environment?.PNPM_CONFIG_AUTO_INSTALL_PEERS).toBe('false');
      // Tools that PNPM launches read the npm name
      expect(environment?.npm_config_auto_install_peers).toBe('false');
    }
  );

  it('keeps the configured autoInstallPeers value over a configured environment variable', async () => {
    const { environment } = await executeAsync(
      '12.24.0',
      { PNPM_CONFIG_AUTO_INSTALL_PEERS: { value: 'false', override: true } },
      'store',
      true
    );
    expect(environment?.PNPM_CONFIG_AUTO_INSTALL_PEERS).toBe('true');
  });

  it.each(['11.24.0', '12.24.0'])('migrates configured legacy overrides for PNPM %s', async (version) => {
    const { environment, useShell } = await executeAsync(version, {
      NPM_CONFIG_STORE_DIR: { value: '/custom/store', override: true },
      ['npm_config_cache_dir']: { value: '/ignored/cache', override: false },
      NPM_CONFIG_STATE_DIR: { value: '/legacy/state', override: true },
      PNPM_CONFIG_STATE_DIR: { value: '/modern/state', override: true },
      ['pnpm_config_//registry.example/Team/:always-auth']: { value: 'true', override: true },
      NPM_CONFIG_USERCONFIG: { value: '/custom/npmrc', override: true }
    });
    expect(environment?.PNPM_CONFIG_STORE_DIR).toBe('/custom/store');
    expect(environment?.PNPM_CONFIG_CACHE_DIR).toBe(storePath);
    expect(environment?.PNPM_CONFIG_STATE_DIR).toBe('/modern/state');
    expect(environment?.['PNPM_CONFIG_//registry.example/Team/:always-auth']).toBe('true');
    expect(useShell).toBe(false);
    expect(environment?.NPM_CONFIG_USERCONFIG).toBe('/custom/npmrc');
    expect(environment?.NPM_CONFIG_WORKSPACE_DIR).toBe(SUBSPACE_TEMP_FOLDER);
  });

  it.each(['11.29.0', '12.24.0'])(
    'keeps the inherited registry for npm under PNPM %s exec',
    async (version) => {
      const registry: string = 'https://registry.example/';
      process.env.NPM_CONFIG_REGISTRY = registry;
      const { environment } = await executeAsync(version, undefined, 'exec');
      expect(environment?.PNPM_CONFIG_REGISTRY).toBe(registry);

      const selectedRegistry: string = await Utilities.executeCommandAndCaptureOutputAsync({
        command: 'npm',
        args: ['config', 'get', 'registry'],
        workingDirectory: __dirname,
        keepEnvironment: true,
        useShell: false,
        environment: {
          PATH: `${path.dirname(process.execPath)}${path.delimiter}${originalEnvironment.PATH}`,
          SYSTEMROOT: originalEnvironment.SYSTEMROOT,
          ...environment
        }
      });
      expect(selectedRegistry.trim()).toBe(registry);
    }
  );

  it.each([false, true])(
    'keeps npm aliases in sync with PNPM exec overrides when override is %s',
    async (override) => {
      process.env.npm_config_target = '22.0.0';
      process.env.NPM_CONFIG_REGISTRY = 'https://inherited.example/';
      const { environment } = await executeAsync(
        '12.24.0',
        {
          PNPM_CONFIG_REGISTRY: { value: 'https://configured.example/', override },
          ['npm_config_arch']: { value: 'arm64', override: false }
        },
        'exec'
      );
      const registry: string = override ? 'https://configured.example/' : 'https://inherited.example/';
      expect(environment?.NPM_CONFIG_REGISTRY).toBe(registry);
      expect(environment?.PNPM_CONFIG_REGISTRY).toBe(registry);
      expect(environment?.npm_config_target).toBe('22.0.0');
      expect(environment?.npm_config_arch).toBe('arm64');
    }
  );
});

describe(`${RushPnpmCommandLineParser.name} catalog sync`, () => {
  const PACKAGE_ROOT: string = path.resolve(__dirname, '../../..');
  const TEST_TEMP_FOLDER: string = `${PACKAGE_ROOT}/temp/rush-pnpm-catalog-sync-test`;
  const FIXTURE_FOLDER: string = `${__dirname}/catalogSyncTestRepo`;

  async function setPnpmVersionAsync(pnpmVersion: string): Promise<void> {
    const rushJson = `${TEST_TEMP_FOLDER}/rush.json`;
    await JsonFile.saveAsync({ ...(await JsonFile.loadAsync(rushJson)), pnpmVersion }, rushJson);
  }

  function createParserForCommand(
    repoFolder: string,
    commandName: string
  ): {
    parserOptions: Parameters<typeof RushPnpmCommandLineParser._postExecuteForTestingAsync>[0];
    pnpmConfigFilename: string;
  } {
    const rushConfiguration: RushConfiguration = RushConfiguration.loadFromConfigurationFile(
      `${repoFolder}/rush.json`
    );
    const subspace: Subspace = rushConfiguration.defaultSubspace;
    const terminal: Terminal = new Terminal(new StringBufferTerminalProvider());

    return {
      parserOptions: {
        commandName,
        doRushUpdateAsync: async () => {},
        rushConfiguration,
        subspace,
        terminal
      },
      pnpmConfigFilename: `${repoFolder}/common/config/rush/pnpm-config.json`
    };
  }

  beforeEach(async () => {
    await FileSystem.deleteFolderAsync(TEST_TEMP_FOLDER);
    await FileSystem.copyFilesAsync({
      sourcePath: FIXTURE_FOLDER,
      destinationPath: TEST_TEMP_FOLDER
    });
  });

  afterEach(async () => {
    await FileSystem.deleteFolderAsync(TEST_TEMP_FOLDER);
  });

  it.each([
    {
      kind: 'commands',
      commands: [
        'patch-remove',
        'remove',
        'rm',
        'link',
        'ln',
        'unlink',
        'prune',
        'dedupe',
        'dedupe --check --no-check',
        'store prune',
        'with current remove semver',
        'rt set node 22',
        'runtime set node 22',
        'config set --location=project lockfile false',
        'config set --location=project lockfile false -- --help',
        'config delete --location=project catalogs',
        'audit --config.fix=update',
        'audit -i',
        'audit --fix',
        'recursive --filter pkg remove semver',
        'm --unknown list',
        'unknown-command',
        'build --help',
        'pm list',
        'peers check',
        'info',
        'view',
        'pack',
        'remove --help'
      ],
      exitCode: 1
    },
    {
      kind: 'queries',
      commands: [
        'list',
        'why',
        'store path',
        'store status',
        'config get lockfile',
        'config list',
        'config --json get registry',
        'store --silent path',
        'audit',
        'audit --audit-level=high',
        'recursive --filter pkg list',
        'm --filter=pkg why semver',
        'multi -F pkg ls',
        'dedupe --check',
        'with current pm list'
      ],
      exitCode: 1
    },
    {
      kind: 'bare help and version requests',
      commands: ['--version', '-v', '--help'],
      exitCode: 0
    }
  ])('handles concurrent $kind under the repository lock', async ({ commands, exitCode }) => {
    const { parserOptions } = createParserForCommand(TEST_TEMP_FOLDER, 'patch-remove');
    const folder: string = parserOptions.rushConfiguration.commonTempFolder;
    const originalExitCode: typeof process.exitCode = process.exitCode;
    const error = jest.spyOn(parserOptions.terminal, 'writeErrorLine');
    const execute: jest.Mock = jest.fn().mockResolvedValue({ exitCode: 0, signal: null });
    jest.spyOn(Utilities, 'executeCommandAsync').mockImplementation(execute);
    const held: LockFile = LockFile.tryAcquire(folder, 'rush')!;
    try {
      for (const command of commands) {
        const [commandName, ...args] = command.split(' ');
        await RushPnpmCommandLineParser._runForTestingAsync({ ...parserOptions, commandName }, args);
        expect({ command, exitCode: process.exitCode }).toEqual({ command, exitCode });
        if (exitCode) {
          expect(error).toHaveBeenLastCalledWith(
            expect.stringContaining('Another Rush command is already running')
          );
        }
      }
      expect(execute).toHaveBeenCalledTimes(exitCode ? 0 : commands.length);
    } finally {
      held.release();
      jest.restoreAllMocks();
      process.exitCode = originalExitCode;
    }
  });

  it('lets only pack reuse the lock held by a phased command in the same repository', async () => {
    const { parserOptions } = createParserForCommand(TEST_TEMP_FOLDER, 'pack');
    const folder = parserOptions.rushConfiguration.commonTempFolder;
    const originalExitCode = process.exitCode;
    const execute = jest.fn().mockResolvedValue({ exitCode: 0, signal: null });
    jest.spyOn(Utilities, 'executeCommandAsync').mockImplementation(execute);
    const held = LockFile.tryAcquire(folder, 'rush')!;
    const graph: IOperationGraph = Object.create(null);
    try {
      const env: NodeJS.ProcessEnv = {
        ...process.env,
        // A nested "npm run" in the operation sets INIT_CWD to its own folder.
        INIT_CWD: TEST_TEMP_FOLDER,
        _RUSH_PHASED_COMMAND_LOCK_FOLDER: folder
      };
      jest.replaceProperty(process, 'env', env);
      await RushPnpmCommandLineParser._runForTestingAsync(parserOptions);
      expect(process.exitCode).toBe(1);
      const endExecution = await beginPhasedExecutionAsync(graph, folder);
      try {
        setPhasedCommandEnvironment(graph, folder, env);
        await RushPnpmCommandLineParser._runForTestingAsync(parserOptions, ['--pack-destination', 'dist']);
        expect(process.exitCode).toBe(0);
        expect(execute.mock.calls[0][0].environment._RUSH_PHASED_COMMAND_LOCK_FOLDER).toBeUndefined();
        expect(execute.mock.calls[0][0].environment._RUSH_PHASED_COMMAND_LOCK_ID).toBeUndefined();
        await RushPnpmCommandLineParser._runForTestingAsync({ ...parserOptions, commandName: 'remove' });
        expect(process.exitCode).toBe(1);
        env._RUSH_PHASED_COMMAND_LOCK_FOLDER = `${folder}-other`;
        await RushPnpmCommandLineParser._runForTestingAsync(parserOptions);
        expect(process.exitCode).toBe(1);
      } finally {
        endExecution();
      }
      env._RUSH_PHASED_COMMAND_LOCK_FOLDER = folder;
      await RushPnpmCommandLineParser._runForTestingAsync(parserOptions);
      expect(process.exitCode).toBe(1);
      expect(execute).toHaveBeenCalledTimes(1);
    } finally {
      held.release();
      jest.restoreAllMocks();
      process.exitCode = originalExitCode;
    }
  });

  it('allows sibling packs in parallel but excludes automatic installs through the last lifecycle script', async () => {
    await setPnpmVersionAsync('11.29.0');
    const { parserOptions } = createParserForCommand(TEST_TEMP_FOLDER, 'pack');
    const folder = parserOptions.rushConfiguration.commonTempFolder;
    const originalExitCode = process.exitCode;
    const env: NodeJS.ProcessEnv = { ...process.env };
    jest.replaceProperty(process, 'env', env);
    const graph: IOperationGraph = Object.create(null);
    const held = LockFile.tryAcquire(folder, 'rush')!;
    const end = await beginPhasedExecutionAsync(graph, folder);
    setPhasedCommandEnvironment(graph, folder, env);
    const [blocked, finish] = Async.getSignal();
    const [entered, enter] = Async.getSignal();
    const execute: jest.Mock = jest.fn().mockResolvedValue({ exitCode: 0, signal: null });
    jest.spyOn(Utilities, 'executeCommandAsync').mockImplementation(execute);
    const install = jest.fn(async () => {});
    const run = (commandName: string, ...args: string[]): Promise<void> =>
      RushPnpmCommandLineParser._runForTestingAsync({ ...parserOptions, commandName }, args);
    try {
      await withRushPnpmLockAsync(folder, async () => {
        await run('recursive', 'pack');
        expect(process.exitCode).toBe(1);
        expect(execute).not.toHaveBeenCalled();
      });
      execute.mockImplementationOnce(async () => {
        enter();
        await blocked;
        return { exitCode: 0, signal: null };
      });
      const first = run('pack');
      await Promise.race([entered, first]);
      expect(execute).toHaveBeenCalledTimes(1);
      const waiting = withRushPnpmLockAsync(folder, install, parserOptions.terminal);
      await run('pm', 'pack');
      await run('with', 'current', 'pack');
      await run('recursive', 'pack');
      expect(execute).toHaveBeenCalledTimes(4);
      expect(execute.mock.calls[0][0].environment?._RUSH_PNPM_LOCK_OWNER).toContain('rush-pnpm-pack-');
      expect(install).not.toHaveBeenCalled();
      finish();
      await Promise.all([first, waiting]);
      expect(install).toHaveBeenCalledTimes(1);
    } finally {
      finish();
      end();
      held.release();
      jest.restoreAllMocks();
      process.exitCode = originalExitCode;
    }
  });

  it('packs only real projects under a phased lock with native unfiltered recursive pack', async () => {
    const pnpmPath =
      process.env.PNPM_TEST_EXECUTABLE ??
      path.resolve(PACKAGE_ROOT, '../../common/temp/pnpm-local/node_modules/.bin/pnpm');
    const env: NodeJS.ProcessEnv = { HOME: TEST_TEMP_FOLDER, USERPROFILE: TEST_TEMP_FOLDER, CI: 'true' };
    for (const key of Object.keys(process.env)) {
      const name = key.toUpperCase();
      if (
        ['PATH', 'PATHEXT', 'SYSTEMROOT', 'SYSTEMDRIVE', 'WINDIR', 'COMSPEC', 'TEMP', 'TMP'].includes(name)
      ) {
        env[name] = process.env[key];
      }
    }
    const version = await Utilities.executeCommandAndCaptureOutputAsync({
      command: pnpmPath,
      args: ['--version'],
      workingDirectory: TEST_TEMP_FOLDER,
      environment: env,
      keepEnvironment: true
    });
    await setPnpmVersionAsync(version.trim());
    const { parserOptions } = createParserForCommand(TEST_TEMP_FOLDER, 'recursive');
    Object.defineProperty(parserOptions.rushConfiguration, 'packageManagerToolFilename', { value: pnpmPath });
    const folder = parserOptions.rushConfiguration.commonTempFolder;
    const graph: IOperationGraph = Object.create(null);
    const project = `${TEST_TEMP_FOLDER}/one`;
    for (const [name, directory] of [
      ['rush-common', folder],
      ['one', project],
      ['two', `${TEST_TEMP_FOLDER}/two`]
    ]) {
      await JsonFile.saveAsync({ name, version: '1.0.0' }, `${directory}/package.json`, {
        ensureFolderExists: true
      });
    }
    await FileSystem.writeFileAsync(`${folder}/pnpm-workspace.yaml`, 'packages: [../../one, ../../two]\n');
    const originalExitCode = process.exitCode;
    const held = LockFile.tryAcquire(folder, 'rush')!;
    const end = await beginPhasedExecutionAsync(graph, folder);
    try {
      setPhasedCommandEnvironment(graph, folder, env);
      jest.replaceProperty(process, 'env', env);
      jest.spyOn(process, 'cwd').mockReturnValue(project);
      await RushPnpmCommandLineParser._runForTestingAsync(parserOptions, ['pack']);
      expect(process.exitCode).toBe(0);
      expect(
        FileSystem.readFolderItemNames(project)
          .filter((name) => name.endsWith('.tgz'))
          .sort()
      ).toEqual(['one-1.0.0.tgz', 'two-1.0.0.tgz']);
    } finally {
      end();
      held.release();
      jest.restoreAllMocks();
      process.exitCode = originalExitCode;
    }
  }, 60000);

  it.each([
    ['pack', 'pack'],
    ['pack --pack-destination recursive', 'pack --pack-destination recursive'],
    ['pack --recursive=false', 'pack --recursive=false'],
    ['pack -r --no-recursive', 'pack -r --no-recursive'],
    ['pm -C recursive pack', 'pm -C recursive pack'],
    ['pm --prefix=recursive pack', 'pm --prefix=recursive pack'],
    ['recursive --prefix . pack', 'recursive --prefix . pack --filter=!generated'],
    ['recursive -C=. pack', 'recursive -C=. pack --filter=!generated'],
    ['pack -rC.', 'pack -rC. --filter=!generated'],
    ['pack -yr', 'pack -yr --filter=!generated'],
    ['pack -ry', 'pack -ry --filter=!generated'],
    ['pack -yF *', 'pack -yF * --filter=!generated'],
    ['pack -yrFone', 'pack -yrFone --filter=!generated'],
    ['pm -yF one pack', 'pm -yF one --filter=!generated pack'],
    ['pm -yr pack', 'pm -yr pack --filter=!generated'],
    ['pack -yFwow', 'pack -yFwow --filter=!generated'],
    ['pack -yhC .', 'pack -yhC .'],
    ['pack --dir -r', 'pack --dir -r'],
    ['pack --dir - -r', 'pack --dir - -r --filter=!generated'],
    ['pack -F -x', 'pack -F -x'],
    ['pack -C -x', 'pack -C -x'],
    ['pack -r', 'pack -r --filter=!generated'],
    ['recursive pack --recursive=false', 'recursive pack --recursive=false --filter=!generated'],
    ['recursive pack -- --arg', 'recursive pack --filter=!generated -- --arg'],
    ['recursive --filter one pack', 'recursive --filter one --filter=!generated pack'],
    ['with current pack -F one', 'with current pack -F one --filter=!generated'],
    ['pack --filter-prod=two', 'pack --filter-prod=two --filter-prod=!generated'],
    [
      'pack --filter=a --filter=b --filter-prod=c',
      'pack --filter=a --filter=b --filter=!generated --filter-prod=c --filter-prod=!generated'
    ]
  ])('preserves project selection when excluding the workspace from %s', async (command, expected) => {
    await setPnpmVersionAsync('12.30.1');
    const [name, ...args] = command.split(' ');
    const { parserOptions } = createParserForCommand(TEST_TEMP_FOLDER, name);
    const folder = parserOptions.rushConfiguration.commonTempFolder;
    await JsonFile.saveAsync({ name: 'generated' }, `${folder}/package.json`, { ensureFolderExists: true });
    const execute: jest.Mock = jest.fn().mockResolvedValue({ exitCode: 0, signal: null });
    jest.spyOn(Utilities, 'executeCommandAsync').mockImplementation(execute);
    const originalExitCode = process.exitCode;
    try {
      await RushPnpmCommandLineParser._runForTestingAsync(parserOptions, args);
      expect(process.exitCode).toBe(0);
      expect(execute.mock.calls[0][0].args).toEqual(expected.split(' '));
    } finally {
      jest.restoreAllMocks();
      process.exitCode = originalExitCode;
    }
  });

  it.each(['10.34.10', '11.29.1', '12.30.1'])(
    'does not run pack after an option that PNPM %s may read differently',
    async (version) => {
      await setPnpmVersionAsync(version);
      const commands = [
        'recursive --json pack',
        'm --dry-run pack -C ../../common/temp',
        'multi --workspace-concurrency=1 pack'
      ];
      if (!version.startsWith('10.')) commands.push('pm --json pack -r', 'with current --color pack -r');
      const execute: jest.Mock = jest.fn().mockResolvedValue({ exitCode: 0, signal: null });
      jest.spyOn(Utilities, 'executeCommandAsync').mockImplementation(execute);
      const originalExitCode = process.exitCode;
      try {
        for (const command of [...commands, '--json pack -r', '--dry-run pack -C ../../common/temp']) {
          const [name, ...args] = command.split(' ');
          const { parserOptions } = createParserForCommand(TEST_TEMP_FOLDER, name);
          const error = jest.spyOn(parserOptions.terminal, 'writeErrorLine');
          process.exitCode = 0;
          await RushPnpmCommandLineParser._runForTestingAsync(parserOptions, args);
          expect(process.exitCode).toBe(1);
          if (commands.includes(command)) {
            expect(error).toHaveBeenLastCalledWith(
              expect.stringContaining('Cannot determine how to check "pack"; put the command first')
            );
          }
        }
        expect(execute).not.toHaveBeenCalled();
      } finally {
        jest.restoreAllMocks();
        process.exitCode = originalExitCode;
      }
    }
  );

  it.each([10, 11])('distinguishes PNPM %i flags from option values that start with a dash', (major) => {
    const folder = path.join(TEST_TEMP_FOLDER, 'common/temp');
    JsonFile.save({ name: 'generated' }, `${folder}/package.json`, { ensureFolderExists: true });
    const recursive = ['--dir -r', '-C -r', '-C=-r', '-sC=-r', '--dir --filter one', '--reporter -r'];
    if (major === 11) recursive.push('-yF one', '--config.dir=-r');
    for (const command of recursive) {
      const args = ['pack', ...command.split(' ')];
      const expected = [...args, '--filter=!generated'];
      excludeRushWorkspaceFromPack(args, 0, folder, major);
      expect(args).toEqual(expected);
    }
    for (const command of ['--dir -- -r', '--loglevel=-r', '--loglevel -r', '--pack-gzip-level -r']) {
      const args = ['pack', ...command.split(' ')];
      const expected = [...args];
      excludeRushWorkspaceFromPack(args, 0, folder, major);
      expect(args).toEqual(expected);
    }
  });

  it.each(['EACCES', 'EPERM', 'UNKNOWN'])('explains why a pack directory cannot be checked on %s', (code) => {
    const target = path.resolve(TEST_TEMP_FOLDER, 'restricted');
    const native = realpathSync.native;
    const spy = jest.spyOn(realpathSync, 'native').mockImplementation((file) => {
      if (file === target) throw Object.assign(new Error(code), { code });
      return native(file);
    });
    try {
      expect(() => excludeRushWorkspaceFromPack(['pack', '-C', target], 0, TEST_TEMP_FOLDER, 12)).toThrow(
        `Cannot check the pack directory "${target}"${code === 'UNKNOWN' ? ': ' : '. Check its permissions'}`
      );
      // A recursive pack doesn't depend on that directory, so let PNPM report any problem with it.
      expect(() =>
        excludeRushWorkspaceFromPack(['pack', '-r', '-C', target], 0, TEST_TEMP_FOLDER, 12)
      ).not.toThrow();
    } finally {
      spy.mockRestore();
    }
  });

  // PNPM reads "/X:/rest" and "X:rest" as drive-relative paths. Windows resolves these from the process
  // cwd if it is on that drive, also with --dir. PNPM doesn't receive the current directories of other
  // drives, so it starts from their root.
  (process.platform === 'win32' ? it : it.skip)('resolves drive-relative pack paths like PNPM', () => {
    const folder = path.join(TEST_TEMP_FOLDER, 'common', 'temp');
    JsonFile.save({ name: 'generated' }, `${folder}/package.json`, { ensureFolderExists: true });
    const drive = folder.slice(0, 2);
    const other = drive.toUpperCase() === 'C:' ? 'D:' : 'C:';
    const fromRoot = folder.slice(3).replace(/\\/g, '/');
    const fromCwd = path.relative(process.cwd(), folder).replace(/\\/g, '/');
    const pack =
      (...args: string[]): (() => void) =>
      (): void =>
        excludeRushWorkspaceFromPack(['pack', ...args], 0, folder, 12);
    const elsewhere = path.join(TEST_TEMP_FOLDER, 'elsewhere');
    for (const spec of [`${drive}${fromCwd}`, `file:${drive}${fromCwd}`, `/${drive}/${fromCwd}`]) {
      expect(pack('--dir', elsewhere, spec)).toThrow('Cannot pack the generated Rush workspace');
    }
    expect(pack(`file:///${other}/${fromCwd}`)).not.toThrow();
    expect(pack('--dir', `${other}${fromCwd}`)).not.toThrow();
    // A UNC path with a drive for its server can't exist. Don't look it up.
    const realpath = jest.spyOn(realpathSync, 'native');
    expect(pack(`file://${drive}/${fromRoot}`)).not.toThrow();
    expect(realpath).not.toHaveBeenCalledWith(expect.stringMatching(/^\\\\[a-z]:/i));
    realpath.mockRestore();
    // For example, "subst R: <repo>" can alias the workspace from another drive.
    const cwd = jest.spyOn(process, 'cwd').mockReturnValue(`${other}\\`);
    try {
      for (const spec of [
        `file:///${drive}/${fromRoot}`,
        `${drive}${fromRoot}`,
        `link:/${drive}//${fromRoot}`
      ]) {
        expect(pack(spec)).toThrow('Cannot pack the generated Rush workspace');
      }
      for (const major of [10, 12]) {
        expect(() =>
          excludeRushWorkspaceFromPack(['pack', '-C', `${drive}${fromRoot}`], 0, folder, major)
        ).toThrow('Cannot pack the generated Rush workspace');
      }
    } finally {
      cwd.mockRestore();
    }
  });

  // Unlike Node, Windows drops a period that ends a folder name, and all periods and spaces that end the path.
  (process.platform === 'win32' ? it : it.skip)(
    'resolves trailing periods in pack paths like Windows',
    () => {
      const folder = path.join(TEST_TEMP_FOLDER, 'common', 'temp');
      JsonFile.save({ name: 'generated' }, `${folder}/package.json`, { ensureFolderExists: true });
      const common = path.dirname(folder);
      const cases: [number, string[]][] = [
        [10, ['--dir', `${folder}.`]],
        [10, ['--dir', `${common}\\temp. .`]],
        [12, ['--dir', `${folder}\\...`]],
        [12, ['--dir', `${common}\\temp.\\x\\..`]],
        [12, ['--dir', folder, '...']],
        [12, ['--dir', folder, '.. ']],
        [12, ['--dir', common, './temp./']],
        [12, ['--dir', `${folder}\\x`, '.../..']]
      ];
      for (const [major, args] of cases) {
        expect(() => excludeRushWorkspaceFromPack(['pack', ...args], 0, folder, major)).toThrow(
          'Cannot pack the generated Rush workspace'
        );
      }
    }
  );

  it.each([9, 10, 11, 12])(
    'follows a symlink before ".." in the pack directory like PNPM %i',
    async (major) => {
      const folder = path.join(TEST_TEMP_FOLDER, 'real', 'temp');
      JsonFile.save({ name: 'generated' }, `${folder}/package.json`, { ensureFolderExists: true });
      await FileSystem.ensureFolderAsync(`${TEST_TEMP_FOLDER}/real/target`);
      const alias = path.join(TEST_TEMP_FOLDER, 'alias');
      await symlink(
        `${TEST_TEMP_FOLDER}/real/target`,
        alias,
        process.platform === 'win32' ? 'junction' : 'dir'
      );
      const spec = `${alias}/../temp`;
      // Windows normalizes ".." in the directory first. On POSIX, PNPM follows the symlink, except in
      // JS PNPM's --prefix.
      const posix = process.platform !== 'win32';
      const cases: [string[], boolean][] = [
        [['--dir', spec], posix],
        [[`-C=${spec}`], posix],
        [['--prefix', spec], posix && major >= 12]
      ];
      if (major === 10) cases.push([[`--config.prefix=${spec}`], false]);
      for (const [args, physical] of cases) {
        const pack = (): void => excludeRushWorkspaceFromPack(['pack', ...args], 0, folder, major);
        if (physical) {
          expect(pack).toThrow('Cannot pack the generated Rush workspace');
        } else {
          expect(pack).not.toThrow();
        }
      }
    }
  );

  it.each([9, 10, 11, 12])('checks the directory that PNPM %i selects from --dir and --prefix', (major) => {
    const folder = path.join(TEST_TEMP_FOLDER, 'common', 'temp');
    JsonFile.save({ name: 'generated' }, `${folder}/package.json`, { ensureFolderExists: true });
    // PNPM 12 and recent JS versions prefer --dir, but older ones, e.g. PNPM 10.27, prefer --prefix.
    for (const args of [
      ['--dir', '.', '--prefix', folder],
      ['--prefix', folder, '--dir', '.']
    ]) {
      const pack = (): void => excludeRushWorkspaceFromPack(['pack', ...args], 0, folder, major);
      if (major >= 12) {
        expect(pack).not.toThrow();
      } else {
        expect(pack).toThrow('Cannot pack the generated Rush workspace');
      }
    }
    expect(() =>
      excludeRushWorkspaceFromPack(['pack', '--prefix', '.', '--dir', folder], 0, folder, major)
    ).toThrow('Cannot pack the generated Rush workspace');
  });

  it.each(['9.15.9', '10.34.10', '11.29.1', '12.24.0', '12.30.1'])(
    'does not pack the generated workspace through PNPM %s directory aliases',
    async (version) => {
      await setPnpmVersionAsync(version);
      const { parserOptions } = createParserForCommand(TEST_TEMP_FOLDER, 'pack');
      const root = parserOptions.rushConfiguration.commonTempFolder;
      const alias = `${TEST_TEMP_FOLDER}/alias`;
      const relative = path.relative(process.cwd(), alias);
      await FileSystem.ensureFolderAsync(root);
      await symlink(root, alias, process.platform === 'win32' ? 'junction' : 'dir');
      const error = jest.spyOn(parserOptions.terminal, 'writeErrorLine');
      const execute: jest.Mock = jest.fn().mockResolvedValue({ exitCode: 0, signal: null });
      jest.spyOn(Utilities, 'executeCommandAsync').mockImplementation(execute);
      const originalExitCode = process.exitCode;
      try {
        const argsList = [
          ['-r', '-w'],
          ['-rw'],
          ['-wC', '.'],
          ['--dir', root],
          ['--dir', alias],
          [`--dir=${alias}`],
          ['-C', alias],
          [`-C=${relative}`],
          ['--prefix', relative],
          [`--prefix=${alias}`],
          ['--dir', relative, '--prefix', '.']
        ];
        if (process.platform === 'win32') argsList.push(['--dir', root.toUpperCase()]);
        if (version.startsWith('12.')) {
          argsList.push([`-C${relative}`], ['-yC', relative], [`-yC${alias}`], [`-yC=${alias}`], ['-yw']);
        }
        if (version === '12.30.1') {
          if (process.platform === 'win32') {
            const drive = path.parse(alias).root.slice(0, 2);
            const operand = `${drive}/${relative.replace(/\\/g, '/')}`;
            argsList.push([`file:///${operand}`], [`link:/${operand}`], ['--dir', root, `///${operand}`]);
          }
          argsList.push(
            [alias],
            ['--', alias],
            [`file:${alias}`],
            ['.', `link:${relative}`],
            ['-yC', alias, `../${path.basename(root)}`],
            [`file:${alias}/../${path.basename(root)}`],
            ['--dir', TEST_TEMP_FOLDER, './alias']
          );
        } else if (!version.startsWith('12.')) {
          argsList.push(
            ['--dir', '-w'],
            ['-C', '--dir', relative],
            [`--dir=-C=${relative}`],
            [`-sC=--dir=${alias}`],
            ['-rC=-w'],
            [`--reporter=--dir=${alias}`],
            ['--pre', alias],
            ['-sC', alias],
            [`--sC=${relative}`],
            [`--config.dir=${alias}`],
            [version.startsWith('11.') ? `--config.di=${relative}` : `--config.prefix=${relative}`]
          );
          if (version.startsWith('10.')) argsList.push(['--prefix', alias, '--config.prefix=.']);
        }
        for (const args of argsList) {
          error.mockClear();
          await RushPnpmCommandLineParser._runForTestingAsync(parserOptions, args);
          expect(process.exitCode).toBe(1);
          expect(error).toHaveBeenLastCalledWith(
            expect.stringContaining('Cannot pack the generated Rush workspace')
          );
        }
        expect(execute).not.toHaveBeenCalled();
        await RushPnpmCommandLineParser._runForTestingAsync(parserOptions, [
          '--dir',
          '.',
          '--pack-destination',
          alias
        ]);
        expect(execute).toHaveBeenCalledTimes(1);
        expect(process.exitCode).toBe(0);
        // PNPM 12 prefers --dir, but older JS versions, e.g. PNPM 10.27, prefer --prefix.
        await RushPnpmCommandLineParser._runForTestingAsync(parserOptions, ['--dir', '.', '--prefix', alias]);
        expect(execute).toHaveBeenCalledTimes(version.startsWith('12.') ? 2 : 1);
        expect(process.exitCode).toBe(version.startsWith('12.') ? 0 : 1);
        if (version === '12.30.1') {
          await RushPnpmCommandLineParser._runForTestingAsync(parserOptions, ['--dir', root, '../..']);
          expect(execute).toHaveBeenCalledTimes(3);
          expect(process.exitCode).toBe(0);
        }
      } finally {
        jest.restoreAllMocks();
        process.exitCode = originalExitCode;
      }
    }
  );

  it.each(['pack', 'pm pack', 'with current pack', 'recursive pack'])(
    'makes %s wait for sibling packs in a command that runs alongside others',
    async (command) => {
      await setPnpmVersionAsync('11.29.0');
      const [name, ...args] = command.split(' ');
      const { parserOptions } = createParserForCommand(TEST_TEMP_FOLDER, name);
      const folder = parserOptions.rushConfiguration.commonTempFolder;
      const originalExitCode = process.exitCode;
      const execute = jest.fn().mockResolvedValue({ exitCode: 0, signal: null });
      jest.spyOn(Utilities, 'executeCommandAsync').mockImplementation(execute);
      const env: NodeJS.ProcessEnv = { ...process.env };
      setPhasedCommandTurnEnvironment(Object.create(null), env);
      jest.replaceProperty(process, 'env', env);
      const turnName: string = `rush-pack-turn-${env._RUSH_PHASED_COMMAND_TURN_ID}`;
      // Another operation of the same command is packing.
      const turn = LockFile.tryAcquire(folder, turnName)!;
      const sibling = LockFile.tryAcquire(folder, 'rush')!;
      try {
        const pack: Promise<void> = RushPnpmCommandLineParser._runForTestingAsync(parserOptions, [
          ...args,
          '--pack-destination',
          'dist'
        ]);
        await Async.sleepAsync(300);
        expect(execute).not.toHaveBeenCalled();
        sibling.release();
        turn.release();
        await pack;
        expect(process.exitCode).toBe(0);
        expect(execute).toHaveBeenCalledTimes(1);
        expect(execute.mock.calls[0][0].environment._RUSH_PHASED_COMMAND_TURN_ID).toBeUndefined();
        LockFile.tryAcquire(folder, turnName)!.release();

        // It doesn't wait for other Rush commands.
        const other = LockFile.tryAcquire(folder, 'rush')!;
        try {
          await RushPnpmCommandLineParser._runForTestingAsync(parserOptions);
          expect(process.exitCode).toBe(1);
        } finally {
          other.release();
        }
        expect(execute).toHaveBeenCalledTimes(1);
        LockFile.tryAcquire(folder, turnName)!.release();
      } finally {
        for (const lock of [sibling, turn]) {
          if (!lock.isReleased) lock.release();
        }
        jest.restoreAllMocks();
        process.exitCode = originalExitCode;
      }
    }
  );

  it('refuses while another Rush command is installing dependencies', async () => {
    const { parserOptions } = createParserForCommand(TEST_TEMP_FOLDER, 'approve-builds');
    const folder = parserOptions.rushConfiguration.commonTempFolder;
    const execute = jest.fn().mockResolvedValue({ exitCode: 0, signal: null });
    jest.spyOn(Utilities, 'executeCommandAsync').mockImplementation(execute);
    const error = jest.spyOn(parserOptions.terminal, 'writeErrorLine');
    const held = LockFile.tryAcquire(folder, 'rush-pnpm')!;
    const originalExitCode = process.exitCode;
    try {
      await RushPnpmCommandLineParser._runForTestingAsync(parserOptions, ['--all']);
      expect(process.exitCode).toBe(1);
      expect(execute).not.toHaveBeenCalled();
      expect(error).toHaveBeenCalledWith(expect.stringContaining('installing dependencies'));
      // The repository lock is released too.
      LockFile.tryAcquire(folder, 'rush')!.release();
    } finally {
      held.release();
      jest.restoreAllMocks();
      process.exitCode = originalExitCode;
    }
  });

  it('identifies the lock that it holds to Rush commands that PNPM starts', async () => {
    const { parserOptions } = createParserForCommand(TEST_TEMP_FOLDER, 'exec');
    const folder = parserOptions.rushConfiguration.commonTempFolder;
    let environment: NodeJS.ProcessEnv | undefined;
    const execute: jest.Mock = jest.fn(async (options: IExecuteCommandOptions) => {
      // A Rush command in another process that sees this marker refuses instead of waiting for the lock.
      environment = options.environment!;
      expect(isLockHeldForChild(environment, folder)).toBe(true);
      return { exitCode: 0, signal: null };
    });
    jest.spyOn(Utilities, 'executeCommandAsync').mockImplementation(execute);
    const originalExitCode = process.exitCode;
    try {
      await RushPnpmCommandLineParser._runForTestingAsync(parserOptions, ['rush', 'verify']);
      expect(process.exitCode).toBe(0);
      expect(execute).toHaveBeenCalledTimes(1);
      // A process that outlives the command may wait for the lock.
      expect(isLockHeldForChild(environment!, folder)).toBe(false);
    } finally {
      jest.restoreAllMocks();
      process.exitCode = originalExitCode;
    }
  });

  it.each(['native command', 'config save', 'follow-up install'])(
    'retries a catalog upgrade after a failed %s without overwriting unrelated edits',
    async (failure) => {
      const { parserOptions, pnpmConfigFilename } = createParserForCommand(TEST_TEMP_FOLDER, 'up');
      const workspace = `${parserOptions.rushConfiguration.commonTempFolder}/pnpm-workspace.yaml`;
      const before = 'catalog: { react: ^18.0.0, react-dom: ^17.0.0 }\n';
      await FileSystem.writeFileAsync(workspace, before);
      const originalExitCode = process.exitCode;
      const doRushUpdateAsync = jest.fn().mockResolvedValue(undefined);
      if (failure === 'follow-up install') {
        doRushUpdateAsync.mockRejectedValueOnce(new Error('install failed'));
      }
      if (failure === 'config save') {
        jest
          .spyOn(PnpmOptionsConfiguration.prototype, 'updateGlobalCatalogsAsync')
          .mockRejectedValueOnce(new Error('EBUSY'));
      }
      let attempts = 0;
      const execute: jest.Mock = jest.fn(async () => {
        await FileSystem.writeFileAsync(workspace, before.replace('^18.0.0', '^19.0.0'));
        return { exitCode: ++attempts === 1 && failure === 'native command' ? 1 : 0, signal: null };
      });
      jest.spyOn(Utilities, 'executeCommandAsync').mockImplementation(execute);
      try {
        await RushPnpmCommandLineParser._runForTestingAsync({ ...parserOptions, doRushUpdateAsync });
        expect(process.exitCode).toBe(1);
        expect(await FileSystem.readFileAsync(workspace)).toBe(before);
        const retry = createParserForCommand(TEST_TEMP_FOLDER, 'up');
        await RushPnpmCommandLineParser._runForTestingAsync({ ...retry.parserOptions, doRushUpdateAsync });
        expect(process.exitCode).toBe(0);
        expect(doRushUpdateAsync).toHaveBeenCalledTimes(failure === 'follow-up install' ? 2 : 1);
        expect((await JsonFile.loadAsync(pnpmConfigFilename)).globalCatalogs.default).toEqual({
          react: '^19.0.0',
          'react-dom': '^18.0.0'
        });
      } finally {
        jest.restoreAllMocks();
        process.exitCode = originalExitCode;
      }
    }
  );

  it('keeps settings that a failed catalog follow-up install regenerated, with the previous catalogs', async () => {
    const { parserOptions } = createParserForCommand(TEST_TEMP_FOLDER, 'up');
    const temp = parserOptions.rushConfiguration.commonTempFolder;
    const workspace = `${temp}/pnpm-workspace.yaml`;
    await FileSystem.writeFileAsync(workspace, 'catalog: { react: ^18.0.0 }\nallowBuilds: { a: true }\n');
    // A denial was saved while PNPM was running, which the follow-up install regenerates.
    const regenerated = 'catalog: { react: ^19.0.0 }\nallowBuilds: { a: false }\n';
    const doRushUpdateAsync = jest.fn(async (): Promise<void> => {
      await publishRegeneratedInputsAsync(
        temp,
        async (getFilePath) =>
          await FileSystem.writeFileAsync(getFilePath('pnpm-workspace.yaml'), regenerated)
      );
      throw new Error('install failed');
    });
    const execute: jest.Mock = jest.fn(async () => {
      await FileSystem.writeFileAsync(workspace, 'catalog: { react: ^19.0.0 }\nallowBuilds: { a: true }\n');
      return { exitCode: 0, signal: null };
    });
    jest.spyOn(Utilities, 'executeCommandAsync').mockImplementation(execute);
    const originalExitCode = process.exitCode;
    try {
      await RushPnpmCommandLineParser._runForTestingAsync({ ...parserOptions, doRushUpdateAsync });
      expect(process.exitCode).toBe(1);
      const yaml: typeof import('js-yaml') = await import('js-yaml');
      expect(yaml.load(await FileSystem.readFileAsync(workspace))).toEqual({
        catalog: { react: '^18.0.0' },
        allowBuilds: { a: false }
      });
      // The retry still refreshes the lockfile for the catalogs that the failed attempt saved.
      doRushUpdateAsync.mockResolvedValue(undefined);
      const retry = createParserForCommand(TEST_TEMP_FOLDER, 'up');
      await RushPnpmCommandLineParser._runForTestingAsync({ ...retry.parserOptions, doRushUpdateAsync });
      expect(process.exitCode).toBe(0);
      expect(doRushUpdateAsync).toHaveBeenCalledTimes(2);
    } finally {
      jest.restoreAllMocks();
      process.exitCode = originalExitCode;
    }
  });

  it.each(['approve-builds --all', 'patch-commit edit'])(
    'restores generated state after %s fails to sync so that a retry completes it',
    async (command) => {
      const [commandName, ...operands] = command.split(' ');
      await setPnpmVersionAsync('11.29.0');
      const rushJson = `${TEST_TEMP_FOLDER}/rush.json`;
      await JsonFile.saveAsync(
        { ...(await JsonFile.loadAsync(rushJson)), variants: [{ variantName: 'canary', description: 'c' }] },
        rushJson
      );
      const { parserOptions, pnpmConfigFilename } = createParserForCommand(TEST_TEMP_FOLDER, commandName);
      const temp = parserOptions.rushConfiguration.commonTempFolder;
      const edits = `${temp}/node_modules/.pnpm_patches`;
      const args = operands.map((arg) => (arg === 'edit' ? `${edits}/a` : arg));
      const [workspace, modules, patch] = [
        'pnpm-workspace.yaml',
        'node_modules/.modules.yaml',
        'patches/a.patch'
      ];
      const generated = {
        [workspace]: 'patchedDependencies: { a@1.0.0: patches/a.patch, b: ./patches/b.patch }\n',
        [patch]: 'old',
        'patches/b.patch': 'previous b'
      };
      for (const [file, contents] of Object.entries({
        ...generated,
        [modules]: 'ignoredBuilds: [a@1.0.0]'
      })) {
        await FileSystem.writeFileAsync(`${temp}/${file}`, contents, { ensureFolderExists: true });
      }
      const config = await JsonFile.loadAsync(pnpmConfigFilename);
      await JsonFile.saveAsync(
        { ...config, globalPatchedDependencies: { 'a@1.0.0': 'patches/a.patch', b: 'patches/manual.patch' } },
        pnpmConfigFilename
      );
      const committed = `${TEST_TEMP_FOLDER}/common/pnpm-patches`;
      await FileSystem.writeFileAsync(`${committed}/b.patch`, 'manual edit', { ensureFolderExists: true });
      await FileSystem.writeFileAsync(`${edits}/state.json`, '{}', { ensureFolderExists: true });
      await FileSystem.writeFileAsync(`${edits}/a/index.js`, 'edited', { ensureFolderExists: true });
      // Like PNPM, approve only what is pending, and edit an existing patch in place.
      const execute: jest.Mock = jest.fn(async () => {
        if (commandName === 'patch-commit') {
          await FileSystem.readFileAsync(`${edits}/state.json`);
          await FileSystem.readFileAsync(`${edits}/a/index.js`);
          await FileSystem.writeFileAsync(`${temp}/${patch}`, 'new');
          await FileSystem.writeFileAsync(
            `${temp}/${workspace}`,
            generated[workspace].replace('./patches/b.patch', `${temp.replace(/\\/g, '/')}/patches/b.patch`)
          );
        } else if ((await FileSystem.readFileAsync(`${temp}/${modules}`)).includes('a@1.0.0')) {
          await FileSystem.writeFileAsync(
            `${temp}/${workspace}`,
            `${generated[workspace]}allowBuilds: { a@1.0.0: true }\n`
          );
          await FileSystem.writeFileAsync(`${temp}/${modules}`, '{}');
        }
        return { exitCode: 0, signal: null };
      });
      jest.spyOn(Utilities, 'executeCommandAsync').mockImplementation(execute);
      const doRushUpdateAsync = jest.fn().mockResolvedValue(undefined);
      if (commandName === 'patch-commit') {
        doRushUpdateAsync.mockRejectedValueOnce(new Error('install failed'));
      } else {
        jest
          .spyOn(PnpmOptionsConfiguration.prototype, 'updateGlobalAllowBuildsAsync')
          .mockRejectedValueOnce(new Error('EBUSY'));
      }
      const originalExitCode = process.exitCode;
      try {
        await RushPnpmCommandLineParser._runForTestingAsync({ ...parserOptions, doRushUpdateAsync }, args);
        expect(process.exitCode).toBe(1);
        if (commandName === 'patch-commit') {
          // Both variants use the same patches.
          for (const marker of ['.pnpm-patch-refresh.flag', '.pnpm-patch-refresh-canary.flag']) {
            expect(await FileSystem.existsAsync(`${temp}/${marker}`)).toBe(true);
          }
        }
        if (commandName === 'patch-commit') {
          // Persistence succeeded. A retry must see the saved patch even if installation failed.
          expect(await FileSystem.readFileAsync(`${temp}/${patch}`)).toBe('new');
        } else {
          for (const [file, contents] of Object.entries(generated)) {
            expect(await FileSystem.readFileAsync(`${temp}/${file}`)).toBe(contents);
          }
        }
        expect(await FileSystem.existsAsync(`${temp}/rush-pnpm-rollback.json`)).toBe(false);
        const retry = createParserForCommand(TEST_TEMP_FOLDER, commandName);
        await RushPnpmCommandLineParser._runForTestingAsync(
          { ...retry.parserOptions, doRushUpdateAsync },
          args
        );
        expect(process.exitCode).toBe(0);
        const saved = await JsonFile.loadAsync(pnpmConfigFilename);
        if (commandName === 'patch-commit') {
          expect(doRushUpdateAsync).toHaveBeenCalledTimes(2);
          expect(await FileSystem.readFileAsync(`${committed}/a.patch`)).toBe('new');
          expect(await FileSystem.readFileAsync(`${committed}/b.patch`)).toBe('manual edit');
          expect(saved.globalPatchedDependencies.b).toBe('patches/manual.patch');
        } else {
          expect(doRushUpdateAsync).toHaveBeenCalledTimes(1);
          expect(saved.globalAllowBuilds).toEqual({ 'a@1.0.0': true });
        }
        expect(saved.globalCatalogs).toEqual(config.globalCatalogs);
      } finally {
        jest.restoreAllMocks();
        process.exitCode = originalExitCode;
      }
    }
  );

  it.each([
    { name: 'a', saved: true, retryApproval: true },
    { name: 'a', saved: false, retryApproval: true },
    { name: 'a', saved: false, retryApproval: false },
    { name: 'constructor', saved: false, retryApproval: true }
  ])(
    'only restores interrupted decisions for $name that were not persisted (saved: $saved, approve on retry: $retryApproval)',
    async ({ name, saved, retryApproval }) => {
      await setPnpmVersionAsync('11.29.0');
      const pnpmConfigFilename = `${TEST_TEMP_FOLDER}/common/config/rush/pnpm-config.json`;
      const config = { useWorkspaces: true };
      // A stale generated approval would stop the retry before PNPM starts, so the unrelated entry is a denial.
      await JsonFile.saveAsync({ ...config, globalAllowBuilds: { old: false } }, pnpmConfigFilename);
      const { parserOptions } = createParserForCommand(TEST_TEMP_FOLDER, 'approve-builds');
      const temp = parserOptions.rushConfiguration.commonTempFolder;
      const pending = `${temp}/node_modules/.modules.yaml`;
      const journal = `${temp}/rush-pnpm-rollback.json`;
      const workspace = `${temp}/pnpm-workspace.yaml`;
      await JsonFile.saveAsync({ allowBuilds: { old: false } }, workspace);
      await JsonFile.saveAsync({ ignoredBuilds: [name] }, pending, { ensureFolderExists: true });
      const originalExitCode = process.exitCode;
      const foundPending: boolean[] = [];
      const execute: jest.Mock = jest.fn(async () => {
        const hasPending = (await JsonFile.loadAsync(pending)).ignoredBuilds.length > 0;
        foundPending.push(hasPending);
        if (hasPending) {
          const approved = retryApproval && execute.mock.calls.length > 1;
          await JsonFile.saveAsync({ allowBuilds: { old: false, [name]: approved } }, workspace);
          await JsonFile.saveAsync({ ignoredBuilds: [] }, pending);
        }
        return { exitCode: 0, signal: null };
      });
      jest.spyOn(Utilities, 'executeCommandAsync').mockImplementation(execute);
      const save = PnpmOptionsConfiguration.prototype.updateGlobalAllowBuildsAsync;
      let atSave: string = '';
      jest
        .spyOn(PnpmOptionsConfiguration.prototype, 'updateGlobalAllowBuildsAsync')
        .mockImplementationOnce(async function (
          this: PnpmOptionsConfiguration,
          decisions: Record<string, boolean> | undefined
        ) {
          atSave = await FileSystem.readFileAsync(journal);
          if (saved) await save.call(this, decisions);
        });
      // The record outlives the follow-up, so that a stop during the follow-up is recovered.
      const doRushUpdateAsync = jest.fn(async () => {
        expect(await FileSystem.existsAsync(journal)).toBe(true);
      });
      try {
        await RushPnpmCommandLineParser._runForTestingAsync({ ...parserOptions, doRushUpdateAsync }, [
          `!${name}`
        ]);
        expect(process.exitCode).toBe(0);
        expect(doRushUpdateAsync).toHaveBeenCalledTimes(1);
        expect(await FileSystem.existsAsync(journal)).toBe(false);
        expect(JsonFile.parseString(atSave).allowBuilds).toEqual({ [name]: false });
        // Replay a process stop immediately before or after the pnpm-config.json write.
        await FileSystem.writeFileAsync(journal, atSave);
        // Removing an unrelated entry must not make a saved denial pending again.
        if (saved) {
          await JsonFile.saveAsync({ ...config, globalAllowBuilds: { [name]: false } }, pnpmConfigFilename);
        }
        const retry = createParserForCommand(TEST_TEMP_FOLDER, 'approve-builds');
        const retryOutput = new StringBufferTerminalProvider();
        await RushPnpmCommandLineParser._runForTestingAsync(
          { ...retry.parserOptions, terminal: new Terminal(retryOutput) },
          [retryApproval ? '--all' : `!${name}`]
        );
        if (saved) {
          // Recovery keeps the saved denial. The generated files still deny the removed entry until an update,
          // so PNPM must not start, and the denial must not become pending again.
          expect(process.exitCode).toBe(1);
          expect(retryOutput.getWarningOutput()).toContain('Build decisions were saved before interruption.');
          expect(retryOutput.getErrorOutput({ normalizeSpecialCharacters: false })).toContain(
            'The generated files still deny "old"'
          );
          expect((await JsonFile.loadAsync(pending)).ignoredBuilds).toEqual([]);
        } else {
          expect(process.exitCode).toBe(0);
        }
        expect(foundPending).toEqual(saved ? [true] : [true, true]);
        expect((await JsonFile.loadAsync(pnpmConfigFilename)).globalAllowBuilds).toEqual({
          ...(!saved && { old: false }),
          [name]: !saved && retryApproval
        });
        expect(await FileSystem.existsAsync(journal)).toBe(false);
      } finally {
        jest.restoreAllMocks();
        process.exitCode = originalExitCode;
      }
    }
  );

  it('retires saved decisions before "list" and discards the PNPM metadata that the stop left unreadable', async () => {
    await setPnpmVersionAsync('12.24.0');
    const pnpmConfigFilename = `${TEST_TEMP_FOLDER}/common/config/rush/pnpm-config.json`;
    await JsonFile.saveAsync(
      { useWorkspaces: true, globalAllowBuilds: { other: false } },
      pnpmConfigFilename
    );
    const { parserOptions } = createParserForCommand(TEST_TEMP_FOLDER, 'list');
    const temp = parserOptions.rushConfiguration.commonTempFolder;
    const [modules, journal, flag] = [
      'node_modules/.modules.yaml',
      'rush-pnpm-rollback.json',
      'last-install.flag'
    ];
    // The denial was saved, and PNPM was stopped while it rewrote its metadata.
    await JsonFile.saveAsync(
      {
        files: { 'pnpm-workspace.yaml': '{}', [modules]: 'ignoredBuilds: [other]\n' },
        allowBuilds: { other: false }
      },
      `${temp}/${journal}`
    );
    await FileSystem.writeFileAsync(`${temp}/${modules}`, 'broken: [', { ensureFolderExists: true });
    await FileSystem.writeFileAsync(`${temp}/${flag}`, '{}');
    const execute: jest.Mock = jest.fn().mockResolvedValue({ exitCode: 0, signal: null });
    jest.spyOn(Utilities, 'executeCommandAsync').mockImplementation(execute);
    const output = new StringBufferTerminalProvider();
    const originalExitCode = process.exitCode;
    try {
      await RushPnpmCommandLineParser._runForTestingAsync({
        ...parserOptions,
        terminal: new Terminal(output)
      });
      expect(process.exitCode).toBe(0);
      expect(execute).toHaveBeenCalledTimes(1);
      expect(output.getWarningOutput()).toContain('Build decisions were saved before interruption.');
      // The saved denial does not become pending again, and the next install replaces the installation.
      for (const file of [modules, journal, flag]) {
        expect(await FileSystem.existsAsync(`${temp}/${file}`)).toBe(false);
      }
    } finally {
      jest.restoreAllMocks();
      process.exitCode = originalExitCode;
    }
  });

  it.each([
    'approve-builds -sh',
    'approve-builds --help=1',
    'approve-builds -sv',
    'patch-remove --help=1',
    'approve-builds --all'
  ])('does not sync stale generated settings when %s leaves them unchanged', async (command) => {
    const [commandName, ...args] = command.split(' ');
    await setPnpmVersionAsync('11.29.0');
    if (commandName === 'approve-builds') {
      // A stale decision stops "approve-builds" before PNPM starts. Rush installs this legacy denial as the
      // allowBuilds entry below, and must not migrate it unless PNPM changed it.
      const filename: string = `${TEST_TEMP_FOLDER}/common/config/rush/pnpm-config.json`;
      await JsonFile.saveAsync(
        { ...(await JsonFile.loadAsync(filename)), globalNeverBuiltDependencies: ['old'] },
        filename
      );
    }
    const { parserOptions, pnpmConfigFilename } = createParserForCommand(TEST_TEMP_FOLDER, commandName);
    const original = await FileSystem.readFileAsync(pnpmConfigFilename);
    await FileSystem.writeFileAsync(
      `${TEST_TEMP_FOLDER}/common/temp/pnpm-workspace.yaml`,
      'allowBuilds: { old: false }\npatchedDependencies: { pkg: patches/old.patch }\n'
    );
    const doRushUpdateAsync = jest.fn();
    const originalExitCode = process.exitCode;
    const execute = jest.fn().mockResolvedValue({ exitCode: 0, signal: null });
    jest.spyOn(Utilities, 'executeCommandAsync').mockImplementation(execute);
    try {
      await RushPnpmCommandLineParser._runForTestingAsync({ ...parserOptions, doRushUpdateAsync }, args);
      expect(process.exitCode).toBe(0);
      expect(doRushUpdateAsync).not.toHaveBeenCalled();
      expect(await FileSystem.readFileAsync(pnpmConfigFilename)).toBe(original);
    } finally {
      jest.restoreAllMocks();
      process.exitCode = originalExitCode;
    }
  });

  it.each(['-H', '--usage', '--version', '-v', '-h', '--help', '-?', '--help=true', '-hv', '--latest'])(
    'preserves catalog edits when upgrade %s leaves the generated workspace unchanged',
    async (arg) => {
      const { parserOptions, pnpmConfigFilename } = createParserForCommand(TEST_TEMP_FOLDER, 'upgrade');
      const original = await FileSystem.readFileAsync(pnpmConfigFilename);
      const folder = parserOptions.rushConfiguration.commonTempFolder;
      await FileSystem.writeFileAsync(`${folder}/pnpm-workspace.yaml`, 'catalog: { react: ^17.0.0 }');
      const doRushUpdateAsync = jest.fn();
      const execute = jest.fn().mockResolvedValue({ exitCode: 0, signal: null });
      jest.spyOn(Utilities, 'executeCommandAsync').mockImplementation(execute);
      const originalExitCode = process.exitCode;
      try {
        await RushPnpmCommandLineParser._runForTestingAsync({ ...parserOptions, doRushUpdateAsync }, [arg]);
        expect(process.exitCode).toBe(0);
        expect(execute).toHaveBeenCalledWith(expect.objectContaining({ args: ['upgrade', arg] }));
        expect(doRushUpdateAsync).not.toHaveBeenCalled();
        expect(await FileSystem.readFileAsync(pnpmConfigFilename)).toBe(original);
      } finally {
        jest.restoreAllMocks();
        process.exitCode = originalExitCode;
      }
    }
  );

  it.each([
    ['up', 'succeeds'],
    ['upgrade', 'succeeds'],
    ['pm --no-color update --latest', 'succeeds'],
    ['recursive --stream up --latest', 'succeeds'],
    ['recursive -w true update', 'succeeds'],
    ['with -w true current update', 'succeeds'],
    ['update -- --help', 'succeeds'],
    ['with current update', 'succeeds'],
    ['recursive -F pkg up', 'fails with a missing lockfile']
  ])('holds the lock through catalog sync for %s when the Rush update %s', async (command, outcome) => {
    const [commandName, ...args] = command.split(' ');
    const { parserOptions } = createParserForCommand(TEST_TEMP_FOLDER, commandName);
    const folder: string = parserOptions.rushConfiguration.commonTempFolder;
    Object.defineProperty(parserOptions.rushConfiguration, 'packageManagerToolVersion', { value: '11.29.0' });
    const originalExitCode: typeof process.exitCode = process.exitCode;
    const release = jest.spyOn(LockFile.prototype, 'release');
    const error = jest.spyOn(parserOptions.terminal, 'writeErrorLine');
    const execute: jest.Mock = jest.fn(async () => {
      await FileSystem.writeFileAsync(`${folder}/pnpm-workspace.yaml`, 'catalog: { react: ^19.0.0 }');
      return { exitCode: 0, signal: null };
    });
    jest.spyOn(Utilities, 'executeCommandAsync').mockImplementation(execute);
    const missingLockfile: string = 'PNPM did not generate the shared workspace lockfile';
    const doRushUpdateAsync = jest.fn(async () => {
      expect(LockFile.tryAcquire(folder, 'rush')).toBeUndefined();
      if (outcome !== 'succeeds') {
        throw new Error(missingLockfile);
      }
    });
    try {
      await RushPnpmCommandLineParser._runForTestingAsync({ ...parserOptions, doRushUpdateAsync }, args);
      expect(execute).toHaveBeenCalledWith(expect.objectContaining({ args: command.split(' ') }));
      expect(doRushUpdateAsync).toHaveBeenCalledTimes(1);
      expect(process.exitCode).toBe(outcome === 'succeeds' ? 0 : 1);
      if (outcome !== 'succeeds') {
        expect(error).toHaveBeenCalledWith(expect.stringContaining(missingLockfile));
      }
      // A subsequent daemon lease must invalidate its previous build results in both cases.
      expect(release).toHaveBeenCalledWith(false);
    } finally {
      jest.restoreAllMocks();
      process.exitCode = originalExitCode;
    }
  });

  it('writes updated catalog versions from pnpm-workspace.yaml back to pnpm-config.json', async () => {
    // Simulate "pnpm up" having bumped a catalog entry in the generated workspace file
    const workspaceYamlFilename: string = `${TEST_TEMP_FOLDER}/common/temp/pnpm-workspace.yaml`;
    const bumpedWorkspaceYaml: string = [
      'packages:',
      "  - '../../apps/*'",
      'catalogs:',
      '  default:',
      '    react: ^18.2.0',
      '    react-dom: ^18.2.0',
      ''
    ].join('\n');
    await FileSystem.writeFileAsync(workspaceYamlFilename, bumpedWorkspaceYaml);

    const { parserOptions, pnpmConfigFilename } = createParserForCommand(TEST_TEMP_FOLDER, 'up');
    await RushPnpmCommandLineParser._postExecuteForTestingAsync(parserOptions);

    const updatedConfig: { globalCatalogs?: Record<string, Record<string, string>> } =
      await JsonFile.loadAsync(pnpmConfigFilename);
    expect(updatedConfig.globalCatalogs).toEqual({
      default: {
        react: '^18.2.0',
        'react-dom': '^18.2.0'
      }
    });
  });

  it('does not modify pnpm-config.json when the catalog is unchanged', async () => {
    const { parserOptions, pnpmConfigFilename } = createParserForCommand(TEST_TEMP_FOLDER, 'up');

    const originalContent: string = await FileSystem.readFileAsync(pnpmConfigFilename);
    const doRushUpdateSpy: jest.Mock = jest.fn();
    parserOptions.doRushUpdateAsync = doRushUpdateSpy;

    await RushPnpmCommandLineParser._postExecuteForTestingAsync(parserOptions);

    // The fixture's pnpm-workspace.yaml already matches pnpm-config.json, so nothing should change
    expect(await FileSystem.readFileAsync(pnpmConfigFilename)).toEqual(originalContent);
    expect(doRushUpdateSpy).not.toHaveBeenCalled();
  });
});

describe(`${RushPnpmCommandLineParser.name} catalog sync with subspaces`, () => {
  const PACKAGE_ROOT: string = path.resolve(__dirname, '../../..');
  const TEST_TEMP_FOLDER: string = `${PACKAGE_ROOT}/temp/rush-pnpm-catalog-sync-subspaces-test`;
  // Only "own-config-subspace" has its own pnpm-config.json
  const FIXTURE_FOLDER: string = path.resolve(__dirname, '../../logic/test/repoWithSubspacesCommonCatalogs');
  const COMMON_PNPM_CONFIG_FILENAME: string = `${TEST_TEMP_FOLDER}/common/config/rush/pnpm-config.json`;
  const OWN_PNPM_CONFIG_FILENAME: string = `${TEST_TEMP_FOLDER}/common/config/subspaces/own-config-subspace/pnpm-config.json`;

  async function runUpCatalogSyncAsync(
    subspaceName: string,
    workspaceYamlLines: string[]
  ): Promise<{ rushConfiguration: RushConfiguration; warningOutput: string }> {
    const rushConfiguration: RushConfiguration = RushConfiguration.loadFromConfigurationFile(
      `${TEST_TEMP_FOLDER}/rush.json`
    );
    const subspace: Subspace = rushConfiguration.getSubspace(subspaceName);
    await FileSystem.writeFileAsync(
      `${subspace.getSubspaceTempFolderPath()}/pnpm-workspace.yaml`,
      [...workspaceYamlLines, ''].join('\n'),
      { ensureFolderExists: true }
    );

    const terminalProvider: StringBufferTerminalProvider = new StringBufferTerminalProvider();
    await RushPnpmCommandLineParser._postExecuteForTestingAsync({
      commandName: 'up',
      doRushUpdateAsync: async () => {},
      rushConfiguration,
      subspace,
      terminal: new Terminal(terminalProvider)
    });

    return { rushConfiguration, warningOutput: terminalProvider.getWarningOutput() };
  }

  async function loadGlobalCatalogsAsync(
    pnpmConfigFilename: string
  ): Promise<Record<string, Record<string, string>> | undefined> {
    const pnpmConfig: { globalCatalogs?: Record<string, Record<string, string>> } =
      await JsonFile.loadAsync(pnpmConfigFilename);
    return pnpmConfig.globalCatalogs;
  }

  beforeEach(async () => {
    await FileSystem.deleteFolderAsync(TEST_TEMP_FOLDER);
    await FileSystem.copyFilesAsync({
      sourcePath: FIXTURE_FOLDER,
      destinationPath: TEST_TEMP_FOLDER
    });
  });

  afterEach(async () => {
    await FileSystem.deleteFolderAsync(TEST_TEMP_FOLDER);
  });

  it.each([
    'patch-commit',
    'patch-remove',
    'approve-builds',
    'pm patch-commit',
    'pm patch-remove',
    'pm approve-builds',
    'pm --silent approve-builds',
    'pm --no-color approve-builds',
    'pm --color=never -- approve-builds',
    'pm --config.color=false -- patch-remove',
    'approve-builds --loglevel -v',
    'approve-builds --loglevel=-- esbuild --help',
    'pm approve-builds --loglevel=--- esbuild --help',
    'approve-builds --reporter=---- esbuild --help',
    'pm approve-builds --loglevel --- esbuild --help',
    'approve-builds --reporter --loglevel=--- esbuild --help',
    'approve-builds esbuild --reporter=--loglevel --help',
    'pm --reporter append-only patch-remove',
    'with current pm approve-builds',
    'with --silent current approve-builds --all',
    'pm -w true approve-builds --all',
    'pm --workspace-root false patch-remove',
    'pm --loglevel -- approve-builds esbuild --help',
    'pm -- approve-builds esbuild --help'
  ])('rejects %s before invoking PNPM when the subspace only inherits its configuration', async (command) => {
    const [commandName, ...args] = command.split(' ');
    const rushConfiguration = RushConfiguration.loadFromConfigurationFile(`${TEST_TEMP_FOLDER}/rush.json`);
    Object.defineProperty(rushConfiguration, 'packageManagerToolVersion', { value: '11.29.0' });
    const subspace = rushConfiguration.getSubspace('other-subspace');
    const provider = new StringBufferTerminalProvider();
    const originalExitCode = process.exitCode;
    const execute: jest.Mock = jest.fn().mockResolvedValue({ exitCode: 0, signal: null });
    jest.spyOn(Utilities, 'executeCommandAsync').mockImplementation(execute);
    try {
      await RushPnpmCommandLineParser._runForTestingAsync(
        {
          commandName,
          rushConfiguration,
          subspace,
          terminal: new Terminal(provider),
          doRushUpdateAsync: jest.fn()
        },
        args
      );
      expect(process.exitCode).toBe(1);
      expect(provider.getErrorOutput()).toContain(
        `rush-pnpm ${command.match(/approve-builds|patch-(?:commit|remove)/)![0]}`
      );
      expect(provider.getErrorOutput()).toContain('pnpm-config.json');
      expect(execute).not.toHaveBeenCalled();
    } finally {
      jest.restoreAllMocks();
      process.exitCode = originalExitCode;
    }
  });

  it('writes to the common pnpm-config.json and warns about the other subspaces that use it', async () => {
    const ownPnpmConfigContent: string = await FileSystem.readFileAsync(OWN_PNPM_CONFIG_FILENAME);

    const { rushConfiguration, warningOutput } = await runUpCatalogSyncAsync('default', [
      'packages:',
      '  - ../../../a',
      '  - ../../../b',
      'catalogs:',
      '  default:',
      '    react: ^18.3.0',
      '    foo: ~2.0.0',
      '  tools:',
      '    typescript: ~5.3.0'
    ]);

    const expectedCatalogs: Record<string, Record<string, string>> = {
      default: { react: '^18.3.0', foo: '~2.0.0' },
      tools: { typescript: '~5.3.0' }
    };
    expect(await loadGlobalCatalogsAsync(COMMON_PNPM_CONFIG_FILENAME)).toEqual(expectedCatalogs);
    // The follow-up "rush update" reloads the saved configuration.
    expect(
      JSON.parse(
        JSON.stringify(
          RushConfiguration.loadFromConfigurationFile(rushConfiguration.rushJsonFile).pnpmOptions
            .globalCatalogs
        )
      )
    ).toEqual(expectedCatalogs);
    expect(await FileSystem.readFileAsync(OWN_PNPM_CONFIG_FILENAME)).toEqual(ownPnpmConfigContent);
    expect(warningOutput).toContain('rush update --subspace other-subspace');
    expect(warningOutput).not.toContain('own-config-subspace');
  });

  it('never removes catalog entries from a pnpm-config.json that is shared by several subspaces', async () => {
    await runUpCatalogSyncAsync('other-subspace', [
      'packages:',
      '  - ../../../c',
      'catalogs:',
      '  default:',
      '    foo: ~2.1.0'
    ]);

    expect(await loadGlobalCatalogsAsync(COMMON_PNPM_CONFIG_FILENAME)).toEqual({
      default: { react: '^18.0.0', foo: '~2.1.0' },
      tools: { typescript: '~5.3.0' }
    });
  });

  it('applies only native catalog edits on top of the current shared configuration', async () => {
    const rushConfiguration = RushConfiguration.loadFromConfigurationFile(`${TEST_TEMP_FOLDER}/rush.json`);
    const subspace = rushConfiguration.getSubspace('other-subspace');
    const filename = `${subspace.getSubspaceTempFolderPath()}/pnpm-workspace.yaml`;
    const original = 'catalogs: { default: { react: ^17.0.0, foo: ~2.0.0 }, tools: { typescript: ~5.2.0 } }';
    await FileSystem.writeFileAsync(filename, original, { ensureFolderExists: true });
    const originalExitCode = process.exitCode;
    const execute: jest.Mock = jest.fn(async () => {
      await FileSystem.writeFileAsync(filename, original.replace('~2.0.0', '~2.1.0'));
      // Someone else edits the configuration while PNPM is running.
      const config = await JsonFile.loadAsync(COMMON_PNPM_CONFIG_FILENAME);
      config.globalCatalogs.tools = { typescript: '~5.8.0', eslint: '^9.0.0' };
      await JsonFile.saveAsync(config, COMMON_PNPM_CONFIG_FILENAME);
      return { exitCode: 0, signal: null };
    });
    jest.spyOn(Utilities, 'executeCommandAsync').mockImplementation(execute);
    try {
      await RushPnpmCommandLineParser._runForTestingAsync(
        {
          commandName: 'up',
          doRushUpdateAsync: jest.fn(),
          rushConfiguration,
          subspace,
          terminal: new Terminal(new StringBufferTerminalProvider())
        },
        ['foo']
      );
      expect(process.exitCode).toBe(0);
      expect(await loadGlobalCatalogsAsync(COMMON_PNPM_CONFIG_FILENAME)).toEqual({
        default: { react: '^18.0.0', foo: '~2.1.0' },
        tools: { typescript: '~5.8.0', eslint: '^9.0.0' }
      });
    } finally {
      jest.restoreAllMocks();
      process.exitCode = originalExitCode;
    }
  });

  it('refuses to save a catalog edit of PNPM over a concurrent edit of the same entry', async () => {
    const rushConfiguration = RushConfiguration.loadFromConfigurationFile(`${TEST_TEMP_FOLDER}/rush.json`);
    const subspace = rushConfiguration.getSubspace('other-subspace');
    const filename = `${subspace.getSubspaceTempFolderPath()}/pnpm-workspace.yaml`;
    const original = 'catalogs: { default: { react: ^18.0.0, foo: ~2.0.0 }, tools: { typescript: ~5.3.0 } }';
    await FileSystem.writeFileAsync(filename, original, { ensureFolderExists: true });
    let edited: string | undefined;
    const execute: jest.Mock = jest.fn(async () => {
      await FileSystem.writeFileAsync(filename, original.replace('~2.0.0', '~2.1.0'));
      const config = await JsonFile.loadAsync(COMMON_PNPM_CONFIG_FILENAME);
      config.globalCatalogs.default.foo = '~2.0.5';
      await JsonFile.saveAsync(config, COMMON_PNPM_CONFIG_FILENAME);
      edited = await FileSystem.readFileAsync(COMMON_PNPM_CONFIG_FILENAME);
      return { exitCode: 0, signal: null };
    });
    jest.spyOn(Utilities, 'executeCommandAsync').mockImplementation(execute);
    const provider = new StringBufferTerminalProvider();
    const doRushUpdateAsync: jest.Mock = jest.fn();
    const originalExitCode = process.exitCode;
    try {
      await RushPnpmCommandLineParser._runForTestingAsync(
        {
          commandName: 'up',
          doRushUpdateAsync,
          rushConfiguration,
          subspace,
          terminal: new Terminal(provider)
        },
        ['foo']
      );
      expect(process.exitCode).toBe(1);
      expect(provider.getErrorOutput()).toContain('catalog: foo: ~2.0.0 -> ~2.1.0 (now ~2.0.5)');
      expect(await FileSystem.readFileAsync(COMMON_PNPM_CONFIG_FILENAME)).toBe(edited);
      expect(await FileSystem.readFileAsync(filename)).toBe(original);
      expect(doRushUpdateAsync).not.toHaveBeenCalled();
    } finally {
      jest.restoreAllMocks();
      process.exitCode = originalExitCode;
    }
  });

  it("writes to the subspace's own pnpm-config.json and reads PNPM's top-level default catalog", async () => {
    const commonPnpmConfigContent: string = await FileSystem.readFileAsync(COMMON_PNPM_CONFIG_FILENAME);

    const { warningOutput } = await runUpCatalogSyncAsync('own-config-subspace', [
      'packages:',
      '  - ../../../e',
      'catalog:',
      '  react: ^17.0.2'
    ]);

    expect(await loadGlobalCatalogsAsync(OWN_PNPM_CONFIG_FILENAME)).toEqual({
      default: { react: '^17.0.2' }
    });
    expect(await FileSystem.readFileAsync(COMMON_PNPM_CONFIG_FILENAME)).toEqual(commonPnpmConfigContent);
    expect(warningOutput).not.toContain('rush update --subspace');
  });
});

describe(`${RushPnpmCommandLineParser.name} patch-commit patchedDependencies sync`, () => {
  beforeEach(async () => {
    await FileSystem.ensureEmptyFolderAsync(POST_EXECUTE_TEST_FOLDER);
    // PNPM writes the patch file that the mapping refers to.
    await FileSystem.writeFileAsync(`${POST_EXECUTE_TEMP_FOLDER}/patches/lodash@4.17.21.patch`, 'patch\n', {
      ensureFolderExists: true
    });
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    await FileSystem.deleteFolderAsync(POST_EXECUTE_TEST_FOLDER);
  });

  it('reads patchedDependencies from pnpm-workspace.yaml for pnpm >= 11', async () => {
    const updateGlobalPatchedDependencies: jest.Mock = jest.fn();
    const doRushUpdateAsync: jest.Mock = jest.fn();
    const parserOptions = createPostExecuteOptions({
      commandName: 'patch-commit',
      pnpmVersion: '11.7.0',
      globalPatchedDependencies: { 'left-pad@1.0.0': 'patches/left-pad@1.0.0.patch' },
      updateGlobalPatchedDependencies,
      doRushUpdateAsync
    });

    await FileSystem.writeFileAsync(
      `${POST_EXECUTE_TEMP_FOLDER}/pnpm-workspace.yaml`,
      'packages:\n' +
        '  - ../../app\n' +
        'patchedDependencies:\n' +
        '  lodash@4.17.21: patches/lodash@4.17.21.patch\n'
    );
    // If the code incorrectly read package.json for pnpm 11, it would pick up this sentinel value.
    await JsonFile.saveAsync(
      { pnpm: { patchedDependencies: { 'should-not-be-used@1.0.0': 'x.patch' } } },
      `${POST_EXECUTE_TEMP_FOLDER}/package.json`
    );
    const readFileAsyncSpy: jest.SpyInstance = jest.spyOn(FileSystem, 'readFileAsync');
    const jsonLoadSpy: jest.SpyInstance = jest.spyOn(JsonFile, 'load');

    await RushPnpmCommandLineParser._postExecuteForTestingAsync(parserOptions);

    expect(readFileAsyncSpy).toHaveBeenCalledWith(`${POST_EXECUTE_TEMP_FOLDER}/pnpm-workspace.yaml`);
    expect(jsonLoadSpy).not.toHaveBeenCalled();
    expect(updateGlobalPatchedDependencies).toHaveBeenCalledWith({
      'lodash@4.17.21': 'patches/lodash@4.17.21.patch'
    });
    expect(await FileSystem.readFileAsync(`${POST_EXECUTE_PATCHES_FOLDER}/lodash@4.17.21.patch`)).toBe(
      'patch\n'
    );
    expect(doRushUpdateAsync).toHaveBeenCalledTimes(1);
  });

  it('reads patchedDependencies from package.json for pnpm < 11', async () => {
    const updateGlobalPatchedDependencies: jest.Mock = jest.fn();
    const doRushUpdateAsync: jest.Mock = jest.fn();
    const parserOptions = createPostExecuteOptions({
      commandName: 'patch-commit',
      pnpmVersion: '10.27.0',
      globalPatchedDependencies: { 'left-pad@1.0.0': 'patches/left-pad@1.0.0.patch' },
      updateGlobalPatchedDependencies,
      doRushUpdateAsync
    });

    await JsonFile.saveAsync(
      { pnpm: { patchedDependencies: { 'lodash@4.17.21': 'patches/lodash@4.17.21.patch' } } },
      `${POST_EXECUTE_TEMP_FOLDER}/package.json`
    );
    const readFileAsyncSpy: jest.SpyInstance = jest.spyOn(FileSystem, 'readFileAsync');
    const jsonLoadSpy: jest.SpyInstance = jest.spyOn(JsonFile, 'load');

    await RushPnpmCommandLineParser._postExecuteForTestingAsync(parserOptions);

    expect(jsonLoadSpy).toHaveBeenCalledWith(`${POST_EXECUTE_TEMP_FOLDER}/package.json`);
    expect(readFileAsyncSpy).not.toHaveBeenCalledWith(`${POST_EXECUTE_TEMP_FOLDER}/pnpm-workspace.yaml`);
    expect(updateGlobalPatchedDependencies).toHaveBeenCalledWith({
      'lodash@4.17.21': 'patches/lodash@4.17.21.patch'
    });
    expect(doRushUpdateAsync).toHaveBeenCalledTimes(1);
  });
});
