// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import * as path from 'node:path';

import { FileSystem, JsonFile, LockFile } from '@rushstack/node-core-library';
import { StringBufferTerminalProvider, Terminal } from '@rushstack/terminal';

import { RushConfiguration } from '../../api/RushConfiguration';
import type { Subspace } from '../../api/Subspace';
import { RushPnpmCommandLineParser } from '../RushPnpmCommandLineParser';
import { InstallHelpers } from '../../logic/installManager/InstallHelpers';
import { PnpmOptionsConfiguration } from '../../logic/pnpm/PnpmOptionsConfiguration';
import {
  beginPhasedExecutionAsync,
  setPhasedCommandEnvironment
} from '../../logic/operations/PhasedCommandLock';
import type { IOperationGraph } from '../../logic/operations/IOperationGraph';
import { isRushPnpmLockHeldByParent } from '../../logic/pnpm/RushPnpmSyncState';
import { Utilities, type IExecuteCommandOptions } from '../../utilities/Utilities';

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
      getSubspaceTempFolderPath: () => SUBSPACE_TEMP_FOLDER,
      getSubspaceConfigFolderPath: () => '/repo/common/config/rush',
      getSubspacePnpmPatchesFolderPath: () => '/repo/common/config/rush/pnpm-patches',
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
      const environment = InstallHelpers.getPackageManagerEnvironment(configuration);
      expect(environment._RUSH_PHASED_COMMAND_LOCK_FOLDER).toBeUndefined();
      expect(environment._RUSH_PHASED_COMMAND_LOCK_ID).toBeUndefined();
    }
  );

  async function executeAsync(
    pnpmVersion: string,
    environmentVariables?: Record<string, { value: string; override: boolean }>,
    commandName: string = 'store'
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
      environmentVariables: { value: environmentVariables, configurable: true }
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
        INIT_CWD: folder,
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
    const execute: jest.Mock = jest.fn(async (options: IExecuteCommandOptions) => {
      expect(isRushPnpmLockHeldByParent(folder, options.environment!)).toBe(true);
      return { exitCode: 0, signal: null };
    });
    jest.spyOn(Utilities, 'executeCommandAsync').mockImplementation(execute);
    const originalExitCode = process.exitCode;
    try {
      await RushPnpmCommandLineParser._runForTestingAsync(parserOptions, ['rush', 'verify']);
      expect(process.exitCode).toBe(0);
      expect(execute).toHaveBeenCalledTimes(1);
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
          .spyOn(PnpmOptionsConfiguration.prototype, 'updateGlobalAllowBuilds')
          .mockImplementationOnce(() => {
            throw new Error('EBUSY');
          });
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
    { key: 'a@1.0.0', edit: 'a@1.0.0', otherEdit: 'a@3.0.0' },
    { key: 'a@^1', edit: 'a@1.0.0', otherEdit: 'a@2.0.0' },
    { key: 'a@*', edit: 'a@1.0.0-beta.1', otherEdit: 'a@1.0.0.bak' },
    { key: 'a', edit: 'a@1.0.0', otherEdit: 'a@1.0.0.bak' },
    { key: '@scope/a', edit: '@scope/a@1.0.0', otherEdit: '@scope/another@1.0.0' },
    { key: '@scope/a@~1.2', edit: '@scope/a@1.2.1', otherEdit: '@scope/a@1.3.0', interactive: true },
    { key: '@scope/a@1.0.0', edit: '@scope/a@1.0.0', otherEdit: '@scope/a@2.0.0', interactive: true }
  ])(
    'refuses PNPM 10 patch-remove for an occupied $key edit until it is moved aside',
    async ({ key, edit, otherEdit, interactive }) => {
      await setPnpmVersionAsync('10.27.0');
      const { parserOptions, pnpmConfigFilename } = createParserForCommand(TEST_TEMP_FOLDER, 'patch-remove');
      const temp = parserOptions.subspace.getSubspaceTempFolderPath();
      const generated = `${temp}/package.json`;
      const committed = `${TEST_TEMP_FOLDER}/common/pnpm-patches/a.patch`;
      const edits = `${temp}/node_modules/.pnpm_patches`;
      const folder = path.join(edits, edit);
      const other = path.join(edits, otherEdit);
      const args = interactive ? [] : ['b@2.0.0', key];
      const mappings = { [key]: 'patches/a.patch', 'b@2.0.0': 'patches/b.patch' };
      await JsonFile.saveAsync(
        { ...(await JsonFile.loadAsync(pnpmConfigFilename)), globalPatchedDependencies: mappings },
        pnpmConfigFilename
      );
      await JsonFile.saveAsync({ pnpm: { patchedDependencies: mappings } }, generated);
      await FileSystem.writeFileAsync(committed, 'original', { ensureFolderExists: true });
      await FileSystem.writeFileAsync(`${temp}/patches/a.patch`, 'original', { ensureFolderExists: true });
      await FileSystem.writeFileAsync(`${folder}/index.js`, 'unsaved', { ensureFolderExists: true });
      await FileSystem.writeFileAsync(`${other}/index.js`, 'other edit', { ensureFolderExists: true });
      const state = { [folder]: { patchedPkg: key, applyToAll: key === '@scope/a' } };
      await JsonFile.saveAsync(state, `${edits}/state.json`);
      const execute: jest.Mock = jest.fn(async () => {
        await JsonFile.saveAsync({ pnpm: {} }, generated);
        await FileSystem.deleteFileAsync(`${temp}/patches/a.patch`);
        return { exitCode: 0, signal: null };
      });
      jest.spyOn(Utilities, 'executeCommandAsync').mockImplementation(execute);
      const error = jest.spyOn(parserOptions.terminal, 'writeErrorLine');
      const doRushUpdateAsync = jest.fn();
      const originalExitCode = process.exitCode;
      try {
        execute.mockResolvedValueOnce({ exitCode: 0, signal: null });
        await RushPnpmCommandLineParser._runForTestingAsync({ ...parserOptions, doRushUpdateAsync }, [
          key,
          '--help',
          '--color=always'
        ]);
        expect(process.exitCode).toBe(0);
        expect(execute).toHaveBeenCalledTimes(1);
        execute.mockClear();
        await RushPnpmCommandLineParser._runForTestingAsync({ ...parserOptions, doRushUpdateAsync }, args);
        expect(process.exitCode).toBe(1);
        expect(error).toHaveBeenCalledWith(expect.stringContaining(folder));
        // Only the interactive target is unknown until PNPM returns. Undo its generated changes.
        expect(execute).toHaveBeenCalledTimes(interactive ? 1 : 0);
        expect((await JsonFile.loadAsync(generated)).pnpm.patchedDependencies).toEqual(mappings);
        expect(await FileSystem.readFileAsync(`${temp}/patches/a.patch`)).toBe('original');
        expect(doRushUpdateAsync).not.toHaveBeenCalled();
        expect((await JsonFile.loadAsync(pnpmConfigFilename)).globalPatchedDependencies).toEqual(mappings);
        expect(await FileSystem.readFileAsync(committed)).toBe('original');
        expect(await FileSystem.readFileAsync(`${folder}/index.js`)).toBe('unsaved');
        expect(await FileSystem.existsAsync(`${temp}/.pnpm-patch-refresh.flag`)).toBe(false);
        expect(await FileSystem.existsAsync(`${temp}/rush-pnpm-rollback.json`)).toBe(false);

        // Moving the edit aside leaves a stale state entry, but frees the default folder for reuse.
        await FileSystem.moveAsync({ sourcePath: folder, destinationPath: `${temp}/saved-edit` });
        execute.mockClear();
        await RushPnpmCommandLineParser._runForTestingAsync({ ...parserOptions, doRushUpdateAsync }, args);
        expect(process.exitCode).toBe(0);
        expect(execute).toHaveBeenCalledTimes(1);
        expect(doRushUpdateAsync).toHaveBeenCalledTimes(1);
        expect((await JsonFile.loadAsync(pnpmConfigFilename)).globalPatchedDependencies).toBeUndefined();
        expect(await FileSystem.existsAsync(committed)).toBe(false);
        expect(await FileSystem.readFileAsync(`${temp}/saved-edit/index.js`)).toBe('unsaved');
        expect(await FileSystem.readFileAsync(`${other}/index.js`)).toBe('other edit');
        expect(await JsonFile.loadAsync(`${edits}/state.json`)).toEqual(state);
      } finally {
        jest.restoreAllMocks();
        process.exitCode = originalExitCode;
      }
    }
  );

  it.each(['a@1.0.0', 'a@^1'])(
    'keeps the more specific PNPM 10 edit for %s when removing fallback keys',
    async (key) => {
      await setPnpmVersionAsync('10.27.0');
      const { parserOptions, pnpmConfigFilename } = createParserForCommand(TEST_TEMP_FOLDER, 'patch-remove');
      const temp = parserOptions.subspace.getSubspaceTempFolderPath();
      const retained = { [key]: 'patches/one.patch' };
      const removed = key === 'a@1.0.0' ? ['a', 'a@^1'] : ['a'];
      const mappings = { a: 'patches/all.patch', 'a@^1': 'patches/range.patch', ...retained };
      await JsonFile.saveAsync({ globalPatchedDependencies: mappings }, pnpmConfigFilename);
      const manifest = `${temp}/package.json`;
      await JsonFile.saveAsync({ pnpm: { patchedDependencies: mappings } }, manifest);
      await FileSystem.writeFileAsync(`${temp}/node_modules/.pnpm_patches/a@1.0.0/index.js`, 'edit', {
        ensureFolderExists: true
      });
      const execute: jest.Mock = jest.fn(async () => {
        await JsonFile.saveAsync({ pnpm: { patchedDependencies: retained } }, manifest);
        return { exitCode: 0, signal: null };
      });
      jest.spyOn(Utilities, 'executeCommandAsync').mockImplementation(execute);
      const originalExitCode = process.exitCode;
      try {
        await RushPnpmCommandLineParser._runForTestingAsync(parserOptions, removed);
        expect(process.exitCode).toBe(0);
        expect((await JsonFile.loadAsync(pnpmConfigFilename)).globalPatchedDependencies).toEqual(retained);
      } finally {
        jest.restoreAllMocks();
        process.exitCode = originalExitCode;
      }
    }
  );

  it.each([[['a@1.0.0']], [[]]])(
    'refuses a PNPM 10 patch-remove of a patch set by unsupportedPackageJsonSettings (targets: %j)',
    async (targets) => {
      await setPnpmVersionAsync('10.27.0');
      const { parserOptions, pnpmConfigFilename } = createParserForCommand(TEST_TEMP_FOLDER, 'patch-remove');
      const temp = parserOptions.subspace.getSubspaceTempFolderPath();
      const generated = `${temp}/package.json`;
      const committed = `${TEST_TEMP_FOLDER}/common/pnpm-patches/a.patch`;
      const mappings = { 'a@1.0.0': 'patches/a.patch' };
      const config = {
        ...(await JsonFile.loadAsync(pnpmConfigFilename)),
        unsupportedPackageJsonSettings: { pnpm: { patchedDependencies: mappings } }
      };
      await JsonFile.saveAsync(config, pnpmConfigFilename);
      await JsonFile.saveAsync({ pnpm: { patchedDependencies: mappings } }, generated);
      await FileSystem.writeFileAsync(committed, 'original', { ensureFolderExists: true });
      await FileSystem.writeFileAsync(`${temp}/patches/a.patch`, 'original', { ensureFolderExists: true });
      const execute: jest.Mock = jest.fn(async () => {
        await JsonFile.saveAsync({ pnpm: {} }, generated);
        await FileSystem.deleteFileAsync(`${temp}/patches/a.patch`);
        return { exitCode: 0, signal: null };
      });
      jest.spyOn(Utilities, 'executeCommandAsync').mockImplementation(execute);
      const error = jest.spyOn(parserOptions.terminal, 'writeErrorLine');
      const doRushUpdateAsync = jest.fn();
      const originalExitCode = process.exitCode;
      try {
        await RushPnpmCommandLineParser._runForTestingAsync({ ...parserOptions, doRushUpdateAsync }, targets);
        expect(process.exitCode).toBe(1);
        expect(error).toHaveBeenCalledWith(expect.stringContaining('"unsupportedPackageJsonSettings"'));
        // Without targets, the removal is known only after PNPM runs. Undo its generated changes.
        expect(execute).toHaveBeenCalledTimes(targets.length ? 0 : 1);
        expect(await JsonFile.loadAsync(generated)).toEqual({ pnpm: { patchedDependencies: mappings } });
        expect(await FileSystem.readFileAsync(`${temp}/patches/a.patch`)).toBe('original');
        expect(await JsonFile.loadAsync(pnpmConfigFilename)).toEqual(config);
        expect(await FileSystem.readFileAsync(committed)).toBe('original');
        expect(doRushUpdateAsync).not.toHaveBeenCalled();
        expect(await FileSystem.existsAsync(`${temp}/.pnpm-patch-refresh.flag`)).toBe(false);
        expect(await FileSystem.existsAsync(`${temp}/rush-pnpm-rollback.json`)).toBe(false);
      } finally {
        jest.restoreAllMocks();
        process.exitCode = originalExitCode;
      }
    }
  );

  it.each([undefined, 'old'])(
    'publishes a patch file atomically before the mapping that refers to it (committed: %s)',
    async (old) => {
      await setPnpmVersionAsync('11.29.0');
      const { parserOptions, pnpmConfigFilename } = createParserForCommand(TEST_TEMP_FOLDER, 'patch-commit');
      const temp = parserOptions.subspace.getSubspaceTempFolderPath();
      const committed = `${TEST_TEMP_FOLDER}/common/pnpm-patches/a.patch`;
      const workspace = `${temp}/pnpm-workspace.yaml`;
      const mapping = '\npatchedDependencies: { a@1.0.0: patches/a.patch }\n';
      if (old) {
        await JsonFile.saveAsync(
          {
            ...(await JsonFile.loadAsync(pnpmConfigFilename)),
            globalPatchedDependencies: { 'a@1.0.0': 'patches/a.patch' }
          },
          pnpmConfigFilename
        );
        await FileSystem.appendToFileAsync(workspace, mapping);
        await FileSystem.writeFileAsync(committed, old, { ensureFolderExists: true });
        await FileSystem.writeFileAsync(`${temp}/patches/a.patch`, old, { ensureFolderExists: true });
      }
      const original = await FileSystem.readFileAsync(workspace);
      const config = await JsonFile.loadAsync(pnpmConfigFilename);
      const execute: jest.Mock = jest.fn(async () => {
        await FileSystem.writeFileAsync(`${temp}/patches/a.patch`, 'new', { ensureFolderExists: true });
        if (!old) await FileSystem.writeFileAsync(workspace, `${original}${mapping}`);
        return { exitCode: 0, signal: null };
      });
      jest.spyOn(Utilities, 'executeCommandAsync').mockImplementation(execute);
      const writeFileAsync = FileSystem.writeFileAsync.bind(FileSystem);
      const write = jest.spyOn(FileSystem, 'writeFileAsync').mockImplementation(async (file, ...rest) => {
        if (path.resolve(file) === path.resolve(`${committed}.tmp`)) {
          expect(await JsonFile.loadAsync(pnpmConfigFilename)).toEqual(config);
          // Fail after a partial write.
          await writeFileAsync(file, 'ne');
          throw new Error('ENOSPC');
        }
        return writeFileAsync(file, ...rest);
      });
      const doRushUpdateAsync = jest.fn();
      const originalExitCode = process.exitCode;
      try {
        await RushPnpmCommandLineParser._runForTestingAsync({ ...parserOptions, doRushUpdateAsync }, [
          'edit'
        ]);
        expect(process.exitCode).toBe(1);
        expect(await JsonFile.loadAsync(pnpmConfigFilename)).toEqual(config);
        expect(await FileSystem.existsAsync(committed)).toBe(!!old);
        if (old) expect(await FileSystem.readFileAsync(committed)).toBe(old);
        expect(await FileSystem.existsAsync(`${committed}.tmp`)).toBe(false);
        expect(await FileSystem.readFileAsync(workspace)).toBe(original);
        expect(await FileSystem.existsAsync(`${temp}/rush-pnpm-rollback.json`)).toBe(false);
        expect(doRushUpdateAsync).not.toHaveBeenCalled();

        write.mockRestore();
        await RushPnpmCommandLineParser._runForTestingAsync({ ...parserOptions, doRushUpdateAsync }, [
          'edit'
        ]);
        expect(process.exitCode).toBe(0);
        expect(doRushUpdateAsync).toHaveBeenCalledTimes(1);
        expect(await FileSystem.readFileAsync(committed)).toBe('new');
        expect((await JsonFile.loadAsync(pnpmConfigFilename)).globalPatchedDependencies).toEqual({
          'a@1.0.0': 'patches/a.patch'
        });
      } finally {
        jest.restoreAllMocks();
        process.exitCode = originalExitCode;
      }
    }
  );

  it.each([false, true])(
    'saves a patch mapping on top of configuration edits made while publishing its file (conflict: %s)',
    async (conflict) => {
      await setPnpmVersionAsync('11.29.0');
      const { parserOptions, pnpmConfigFilename } = createParserForCommand(TEST_TEMP_FOLDER, 'patch-commit');
      const temp = parserOptions.subspace.getSubspaceTempFolderPath();
      const committed = `${TEST_TEMP_FOLDER}/common/pnpm-patches/a.patch`;
      const workspace = `${temp}/pnpm-workspace.yaml`;
      const original = await FileSystem.readFileAsync(workspace);
      const execute: jest.Mock = jest.fn(async () => {
        await FileSystem.writeFileAsync(`${temp}/patches/a.patch`, 'new', { ensureFolderExists: true });
        await FileSystem.writeFileAsync(
          workspace,
          `${original}\npatchedDependencies: { a@1.0.0: patches/a.patch }\n`
        );
        return { exitCode: 0, signal: null };
      });
      jest.spyOn(Utilities, 'executeCommandAsync').mockImplementation(execute);
      const edited = {
        ...(await JsonFile.loadAsync(pnpmConfigFilename)),
        ...(conflict
          ? { globalPatchedDependencies: { 'a@1.0.0': 'patches/other.patch' } }
          : { globalCatalogs: { concurrent: { demo: '2.0.0' } } })
      };
      const writeFileAsync = FileSystem.writeFileAsync.bind(FileSystem);
      jest.spyOn(FileSystem, 'writeFileAsync').mockImplementation(async (file, ...rest) => {
        if (path.resolve(file) === path.resolve(`${committed}.tmp`)) {
          JsonFile.save(edited, pnpmConfigFilename);
        }
        return writeFileAsync(file, ...rest);
      });
      const error = jest.spyOn(parserOptions.terminal, 'writeErrorLine');
      const doRushUpdateAsync = jest.fn();
      const originalExitCode = process.exitCode;
      try {
        await RushPnpmCommandLineParser._runForTestingAsync({ ...parserOptions, doRushUpdateAsync }, [
          'edit'
        ]);
        const saved = await JsonFile.loadAsync(pnpmConfigFilename);
        if (conflict) {
          expect(process.exitCode).toBe(1);
          expect(error).toHaveBeenCalledWith(expect.stringContaining('while "rush-pnpm" was running'));
          expect(saved).toEqual(edited);
          // No saved mapping refers to the new file.
          expect(await FileSystem.existsAsync(committed)).toBe(false);
          expect(doRushUpdateAsync).not.toHaveBeenCalled();
        } else {
          expect(process.exitCode).toBe(0);
          expect(saved).toEqual({ ...edited, globalPatchedDependencies: { 'a@1.0.0': 'patches/a.patch' } });
          expect(await FileSystem.readFileAsync(committed)).toBe('new');
          expect(doRushUpdateAsync).toHaveBeenCalledTimes(1);
        }
      } finally {
        jest.restoreAllMocks();
        process.exitCode = originalExitCode;
      }
    }
  );

  it.each(['patches/x.patch', '../pnpm-patches/x.patch'])(
    'keeps a removed patch file that another mapping shares (%s)',
    async (file) => {
      await setPnpmVersionAsync('11.29.0');
      const { parserOptions, pnpmConfigFilename } = createParserForCommand(TEST_TEMP_FOLDER, 'patch-remove');
      const temp = parserOptions.subspace.getSubspaceTempFolderPath();
      const committed = `${TEST_TEMP_FOLDER}/common/pnpm-patches/x.patch`;
      const generated = `${temp}/patches/x.patch`;
      const workspace = `${temp}/pnpm-workspace.yaml`;
      const original = await FileSystem.readFileAsync(workspace);
      await JsonFile.saveAsync(
        {
          ...(await JsonFile.loadAsync(pnpmConfigFilename)),
          globalPatchedDependencies: { a: file, b: file }
        },
        pnpmConfigFilename
      );
      await FileSystem.writeFileAsync(
        workspace,
        `${original}\npatchedDependencies: { a: ${file}, b: ${file} }\n`
      );
      await FileSystem.writeFileAsync(committed, 'shared', { ensureFolderExists: true });
      if (file.startsWith('patches/')) {
        await FileSystem.writeFileAsync(generated, 'shared', { ensureFolderExists: true });
      }
      // Like PNPM, delete the file of the removed patch.
      const execute: jest.Mock = jest.fn(async () => {
        await FileSystem.writeFileAsync(workspace, `${original}\npatchedDependencies: { b: ${file} }\n`);
        await FileSystem.deleteFileAsync(path.resolve(temp, file));
        return { exitCode: 0, signal: null };
      });
      jest.spyOn(Utilities, 'executeCommandAsync').mockImplementation(execute);
      const doRushUpdateAsync = jest.fn();
      const originalExitCode = process.exitCode;
      try {
        await RushPnpmCommandLineParser._runForTestingAsync({ ...parserOptions, doRushUpdateAsync }, ['a']);
        expect(process.exitCode).toBe(0);
        expect((await JsonFile.loadAsync(pnpmConfigFilename)).globalPatchedDependencies).toEqual({ b: file });
        expect(await FileSystem.readFileAsync(committed)).toBe('shared');
        expect(doRushUpdateAsync).toHaveBeenCalledTimes(1);
      } finally {
        jest.restoreAllMocks();
        process.exitCode = originalExitCode;
      }
    }
  );

  it.each([
    ['9.15.9', ['a@1.0.0']],
    ['10.27.0', ['a@1.0.0', '--loglevel=warn']]
  ])(
    'restores a patch file of unsupportedPackageJsonSettings that PNPM %s removed before Rush refused',
    async (version, args) => {
      await setPnpmVersionAsync(version);
      const { parserOptions, pnpmConfigFilename } = createParserForCommand(TEST_TEMP_FOLDER, 'patch-remove');
      const temp = parserOptions.subspace.getSubspaceTempFolderPath();
      const generated = `${temp}/package.json`;
      const committed = `${TEST_TEMP_FOLDER}/common/pnpm-patches/a.patch`;
      const mappings = { 'a@1.0.0': '../pnpm-patches/a.patch' };
      const config = {
        ...(await JsonFile.loadAsync(pnpmConfigFilename)),
        unsupportedPackageJsonSettings: { pnpm: { patchedDependencies: mappings } }
      };
      await JsonFile.saveAsync(config, pnpmConfigFilename);
      await JsonFile.saveAsync({ pnpm: { patchedDependencies: mappings } }, generated);
      await FileSystem.writeFileAsync(committed, 'original', { ensureFolderExists: true });
      const execute: jest.Mock = jest.fn(async () => {
        await JsonFile.saveAsync({ pnpm: {} }, generated);
        await FileSystem.deleteFileAsync(committed);
        return { exitCode: 0, signal: null };
      });
      jest.spyOn(Utilities, 'executeCommandAsync').mockImplementation(execute);
      const error = jest.spyOn(parserOptions.terminal, 'writeErrorLine');
      const originalExitCode = process.exitCode;
      try {
        await RushPnpmCommandLineParser._runForTestingAsync(parserOptions, args);
        expect(process.exitCode).toBe(1);
        expect(execute).toHaveBeenCalledTimes(1);
        expect(error).toHaveBeenCalledWith(expect.stringContaining('"unsupportedPackageJsonSettings"'));
        expect(await FileSystem.readFileAsync(committed)).toBe('original');
        expect(await JsonFile.loadAsync(generated)).toEqual({ pnpm: { patchedDependencies: mappings } });
        expect(await JsonFile.loadAsync(pnpmConfigFilename)).toEqual(config);
        expect(await FileSystem.existsAsync(`${temp}/rush-pnpm-rollback.json`)).toBe(false);
      } finally {
        jest.restoreAllMocks();
        process.exitCode = originalExitCode;
      }
    }
  );

  it.each([
    { stage: 'new file before its mapping', before: undefined, mapped: false, kept: false },
    { stage: 'new file after its mapping', before: undefined, mapped: true, kept: true },
    { stage: 'new file after its direct mapping', before: undefined, mapped: true, kept: true, direct: true },
    { stage: 'removal after its mapping', before: 'old', mapped: false, kept: false },
    { stage: 'removal before its mapping', before: 'old', mapped: true, kept: true }
  ])(
    'recovers a patch commit interrupted while publishing a $stage',
    async ({ before, mapped, kept, direct }) => {
      await setPnpmVersionAsync('11.29.0');
      const { parserOptions, pnpmConfigFilename } = createParserForCommand(TEST_TEMP_FOLDER, 'list');
      const temp = parserOptions.subspace.getSubspaceTempFolderPath();
      const committed = `${TEST_TEMP_FOLDER}/common/pnpm-patches/a.patch`;
      // A mapping can also refer to the committed file itself.
      const mappings = { 'a@1.0.0': direct ? '../pnpm-patches/a.patch' : 'patches/a.patch' };
      await JsonFile.saveAsync(
        {
          files: { 'pnpm-workspace.yaml': 'packages: [demo]\n' },
          patchFiles: before ? { 'a.patch': before } : {},
          publishingPatchFiles: ['a.patch']
        },
        `${temp}/rush-pnpm-rollback.json`
      );
      await FileSystem.writeFileAsync(committed, before ?? 'new', { ensureFolderExists: true });
      // An interrupted atomic write leaves its temporary file.
      await FileSystem.writeFileAsync(`${committed}.tmp`, 'ne');
      if (mapped) {
        await JsonFile.saveAsync(
          { ...(await JsonFile.loadAsync(pnpmConfigFilename)), globalPatchedDependencies: mappings },
          pnpmConfigFilename
        );
      }
      const execute: jest.Mock = jest.fn().mockResolvedValue({ exitCode: 0, signal: null });
      jest.spyOn(Utilities, 'executeCommandAsync').mockImplementation(execute);
      const originalExitCode = process.exitCode;
      try {
        await RushPnpmCommandLineParser._runForTestingAsync(parserOptions);
        expect(process.exitCode).toBe(0);
        // A saved mapping never refers to a missing file, and no file is left without its mapping.
        expect(await FileSystem.existsAsync(committed)).toBe(kept);
        const yaml = await import('js-yaml');
        const workspace = yaml.load(await FileSystem.readFileAsync(`${temp}/pnpm-workspace.yaml`)) as {
          patchedDependencies?: unknown;
        };
        expect(workspace.patchedDependencies).toEqual(mapped ? mappings : undefined);
        expect(await FileSystem.existsAsync(`${temp}/patches/a.patch`)).toBe(kept);
        expect(await FileSystem.existsAsync(`${committed}.tmp`)).toBe(false);
      } finally {
        jest.restoreAllMocks();
        process.exitCode = originalExitCode;
      }
    }
  );

  it.each([
    ['10.27.0', 'add'],
    ['11.29.0', 'add'],
    ['11.29.0', 'remove']
  ])(
    'recovers the saved PNPM %s patch mapping and files after an interrupted %s',
    async (version, change) => {
      await setPnpmVersionAsync(version);
      const { parserOptions, pnpmConfigFilename } = createParserForCommand(TEST_TEMP_FOLDER, 'list');
      const temp = parserOptions.subspace.getSubspaceTempFolderPath();
      const added = change === 'add';
      const mappings = { 'a@1.0.0': 'patches/a.patch' };
      const patch = `${temp}/patches/a.patch`;
      const files = (present: boolean): Record<string, string> => {
        const settings = present ? { patchedDependencies: mappings } : {};
        return {
          'pnpm-workspace.yaml': JSON.stringify({
            packages: ['demo'],
            ...(version.startsWith('11') && settings)
          }),
          'package.json': JSON.stringify({
            name: 'rush-common',
            pnpm: version.startsWith('10') ? settings : {}
          })
        };
      };
      await JsonFile.saveAsync(
        { files: files(!added), patchFiles: added ? {} : { 'a.patch': 'old' } },
        `${temp}/rush-pnpm-rollback.json`
      );
      for (const [name, contents] of Object.entries(files(added))) {
        await FileSystem.writeFileAsync(`${temp}/${name}`, contents);
      }
      if (added) {
        await JsonFile.saveAsync({ globalPatchedDependencies: mappings }, pnpmConfigFilename);
        await FileSystem.writeFileAsync(patch, 'new', { ensureFolderExists: true });
        await FileSystem.writeFileAsync(`${TEST_TEMP_FOLDER}/common/pnpm-patches/a.patch`, 'new', {
          ensureFolderExists: true
        });
      }
      const execute: jest.Mock = jest.fn().mockResolvedValue({ exitCode: 0, signal: null });
      jest.spyOn(Utilities, 'executeCommandAsync').mockImplementation(execute);
      const originalExitCode = process.exitCode;
      try {
        await RushPnpmCommandLineParser._runForTestingAsync(parserOptions);
        expect(process.exitCode).toBe(0);
        const yaml = await import('js-yaml');
        expect(yaml.load(await FileSystem.readFileAsync(`${temp}/pnpm-workspace.yaml`))).toEqual(
          JSON.parse(files(added)['pnpm-workspace.yaml'])
        );
        expect(await JsonFile.loadAsync(`${temp}/package.json`)).toEqual(
          JSON.parse(files(added)['package.json'])
        );
        expect(await FileSystem.existsAsync(patch)).toBe(added);
        if (added) expect(await FileSystem.readFileAsync(patch)).toBe('new');
      } finally {
        jest.restoreAllMocks();
        process.exitCode = originalExitCode;
      }
    }
  );

  it.each(['before save', 'after save', 'corrupt journal', 'unpublished journal'])(
    'retries an interrupted patch commit against the persisted patch (%s)',
    async (stage) => {
      await setPnpmVersionAsync('11.29.0');
      const { parserOptions, pnpmConfigFilename } = createParserForCommand(TEST_TEMP_FOLDER, 'patch-commit');
      const temp = parserOptions.rushConfiguration.commonTempFolder;
      const rollback = `${temp}/rush-pnpm-rollback.json`;
      const patch = `${temp}/patches/a.patch`;
      const committed = `${TEST_TEMP_FOLDER}/common/pnpm-patches/a.patch`;
      const workspace = `${temp}/pnpm-workspace.yaml`;
      const mapping = 'patchedDependencies: { a@1.0.0: patches/a.patch }\n';
      await JsonFile.saveAsync(
        {
          ...(await JsonFile.loadAsync(pnpmConfigFilename)),
          globalPatchedDependencies: { 'a@1.0.0': 'patches/a.patch' }
        },
        pnpmConfigFilename
      );
      const saved = stage === 'after save' ? 'V2' : 'V1';
      const requested = stage === 'after save' ? 'V1' : 'V2';
      await FileSystem.writeFileAsync(committed, saved, { ensureFolderExists: true });
      await FileSystem.writeFileAsync(workspace, mapping);
      await FileSystem.writeFileAsync(`${temp}/.pnpm-patch-refresh.flag`, '');
      await FileSystem.writeFileAsync(patch, stage === 'unpublished journal' ? 'V1' : 'V2', {
        ensureFolderExists: true
      });
      if (stage === 'unpublished journal') {
        await FileSystem.writeFileAsync(`${rollback}.tmp`, '{"files":');
      } else if (stage === 'corrupt journal') {
        await FileSystem.writeFileAsync(rollback, '{"files":');
      } else {
        await JsonFile.saveAsync(
          { files: { 'pnpm-workspace.yaml': mapping }, patchFiles: { 'a.patch': 'V1' } },
          rollback
        );
      }
      const execute: jest.Mock = jest.fn(async () => {
        expect(await FileSystem.existsAsync(`${rollback}.tmp`)).toBe(false);
        expect((await JsonFile.loadAsync(rollback)).patchFiles).toEqual({ 'a.patch': saved });
        expect(await FileSystem.readFileAsync(patch)).toBe(saved);
        await FileSystem.writeFileAsync(patch, requested);
        return { exitCode: 0, signal: null };
      });
      jest.spyOn(Utilities, 'executeCommandAsync').mockImplementation(execute);
      const doRushUpdateAsync = jest.fn();
      const originalExitCode = process.exitCode;
      try {
        await RushPnpmCommandLineParser._runForTestingAsync({ ...parserOptions, doRushUpdateAsync }, [
          'edit'
        ]);
        if (stage === 'corrupt journal') {
          expect(process.exitCode).toBe(1);
          expect(execute).not.toHaveBeenCalled();
          expect(doRushUpdateAsync).not.toHaveBeenCalled();
          expect(await FileSystem.readFileAsync(rollback)).toBe('{"files":');
          expect(await FileSystem.readFileAsync(committed)).toBe('V1');
          return;
        }
        expect(process.exitCode).toBe(0);
        expect(execute).toHaveBeenCalledTimes(1);
        expect(doRushUpdateAsync).toHaveBeenCalledTimes(1);
        expect(await FileSystem.readFileAsync(committed)).toBe(requested);
        expect(await FileSystem.existsAsync(rollback)).toBe(false);
      } finally {
        jest.restoreAllMocks();
        process.exitCode = originalExitCode;
      }
    }
  );
  it.each([
    'list',
    'patch-commit edit',
    'patch-commit -rh',
    'patch-commit --h',
    'patch-commit --hel',
    'patch-commit -h=true',
    'patch-commit --v',
    'patch-commit edit ---version',
    'patch-commit edit ---help',
    'patch-commit edit --no-help=false',
    'patch-commit edit --?',
    'patch-commit edit --H',
    'patch-commit edit --rh',
    'patch-commit --silent --help',
    'patch-commit edit --help --color=always'
  ])(
    'retains a pending patch refresh across %s and a failed update without installing on a read',
    async (command) => {
      await setPnpmVersionAsync('11.29.0');
      const [commandName, ...operands] = command.split(' ');
      const { parserOptions } = createParserForCommand(TEST_TEMP_FOLDER, commandName);
      const temp = parserOptions.rushConfiguration.commonTempFolder;
      const patch = `${temp}/patches/a.patch`;
      const marker = `${temp}/.pnpm-patch-refresh.flag`;
      // Naming an existing folder is no evidence of a commit unless PNPM writes the patch.
      const edit = `${temp}/edit`;
      const args = operands.map((arg) => (arg === 'edit' ? edit : arg));
      await FileSystem.ensureFolderAsync(edit);
      await FileSystem.writeFileAsync(patch, 'unchanged', { ensureFolderExists: true });
      await FileSystem.updateTimesAsync(patch, {
        accessedTime: new Date(1e12),
        modifiedTime: new Date(1e12)
      });
      await FileSystem.writeFileAsync(marker, '');
      const execute: jest.Mock = jest.fn().mockResolvedValue({ exitCode: 0, signal: null });
      jest.spyOn(Utilities, 'executeCommandAsync').mockImplementation(execute);
      const doRushUpdateAsync = jest.fn().mockRejectedValueOnce(new Error('install failed'));
      const originalExitCode = process.exitCode;
      try {
        await RushPnpmCommandLineParser._runForTestingAsync({ ...parserOptions, doRushUpdateAsync }, args);
        expect(process.exitCode).toBe(0);
        expect(doRushUpdateAsync).not.toHaveBeenCalled();
        // Rush restores the time that it replaced to detect a write.
        expect((await FileSystem.getStatisticsAsync(patch)).mtimeMs).toBe(1e12);
        // An identical retry need not change the patch's timestamp, as on a coarse filesystem.
        execute.mockImplementation(async () => {
          await FileSystem.writeFileAsync(patch, 'unchanged');
          await FileSystem.updateTimesAsync(patch, { accessedTime: new Date(0), modifiedTime: new Date(0) });
          return { exitCode: 0, signal: null };
        });
        for (const exitCode of [1, 0]) {
          expect(await FileSystem.existsAsync(marker)).toBe(true);
          await FileSystem.updateTimesAsync(patch, { accessedTime: new Date(0), modifiedTime: new Date(0) });
          await RushPnpmCommandLineParser._runForTestingAsync(
            { ...parserOptions, commandName: 'patch-commit', doRushUpdateAsync },
            [edit]
          );
          expect(process.exitCode).toBe(exitCode);
        }
        expect(doRushUpdateAsync).toHaveBeenCalledTimes(2);
      } finally {
        jest.restoreAllMocks();
        process.exitCode = originalExitCode;
      }
    }
  );

  it.each([true, false])(
    'refreshes an identical patch-commit retry only if PNPM rewrote the patch (rewritten: %s)',
    async (rewritten) => {
      await setPnpmVersionAsync('11.29.0');
      const { parserOptions } = createParserForCommand(TEST_TEMP_FOLDER, 'patch-commit');
      const temp = parserOptions.rushConfiguration.commonTempFolder;
      const patch = `${temp}/patches/a.patch`;
      const edits = `${temp}/node_modules/.pnpm_patches`;
      await FileSystem.writeFileAsync(patch, 'unchanged', { ensureFolderExists: true });
      await FileSystem.writeFileAsync(`${temp}/.pnpm-patch-refresh.flag`, '');
      // A recorded edit session is no evidence either: PNPM rejects some operands without writing.
      await JsonFile.saveAsync(
        { [`${edits}/a@1.0.0`]: { patchedPkg: 'a@1.0.0', applyToAll: false } },
        `${edits}/state.json`,
        { ensureFolderExists: true }
      );
      await FileSystem.ensureFolderAsync(`${edits}/a@1.0.0`);
      const execute: jest.Mock = jest.fn(async () => {
        if (rewritten) await FileSystem.writeFileAsync(patch, 'unchanged');
        return { exitCode: 0, signal: null };
      });
      jest.spyOn(Utilities, 'executeCommandAsync').mockImplementation(execute);
      const doRushUpdateAsync = jest.fn().mockResolvedValue(undefined);
      const originalExitCode = process.exitCode;
      try {
        await RushPnpmCommandLineParser._runForTestingAsync({ ...parserOptions, doRushUpdateAsync }, [
          'a@1.0.0'
        ]);
        expect(process.exitCode).toBe(0);
        expect(doRushUpdateAsync).toHaveBeenCalledTimes(rewritten ? 1 : 0);
      } finally {
        jest.restoreAllMocks();
        process.exitCode = originalExitCode;
      }
    }
  );

  it.each([true, false])(
    'only restores interrupted approvals that were not persisted (saved: %s)',
    async (saved) => {
      await setPnpmVersionAsync('11.29.0');
      const { parserOptions, pnpmConfigFilename } = createParserForCommand(
        TEST_TEMP_FOLDER,
        'approve-builds'
      );
      const temp = parserOptions.rushConfiguration.commonTempFolder;
      const pending = `${temp}/node_modules/.modules.yaml`;
      const journal = `${temp}/rush-pnpm-rollback.json`;
      const workspace = `${temp}/pnpm-workspace.yaml`;
      await JsonFile.saveAsync({ ignoredBuilds: ['a'] }, pending, { ensureFolderExists: true });
      const originalExitCode = process.exitCode;
      const foundPending: boolean[] = [];
      const execute: jest.Mock = jest.fn(async () => {
        const hasPending = (await JsonFile.loadAsync(pending)).ignoredBuilds.length > 0;
        foundPending.push(hasPending);
        if (hasPending) {
          await JsonFile.saveAsync({ allowBuilds: { a: execute.mock.calls.length > 1 } }, workspace);
          await JsonFile.saveAsync({ ignoredBuilds: [] }, pending);
        }
        return { exitCode: 0, signal: null };
      });
      jest.spyOn(Utilities, 'executeCommandAsync').mockImplementation(execute);
      const save = PnpmOptionsConfiguration.prototype.updateGlobalAllowBuilds;
      let atSave: string = '';
      jest
        .spyOn(PnpmOptionsConfiguration.prototype, 'updateGlobalAllowBuilds')
        .mockImplementationOnce(function (
          this: PnpmOptionsConfiguration,
          decisions: Record<string, boolean> | undefined
        ) {
          atSave = FileSystem.readFile(journal);
          if (saved) save.call(this, decisions);
        });
      const doRushUpdateAsync = jest.fn(async () => {
        expect(await FileSystem.existsAsync(journal)).toBe(false);
      });
      try {
        await RushPnpmCommandLineParser._runForTestingAsync({ ...parserOptions, doRushUpdateAsync }, ['!a']);
        expect(process.exitCode).toBe(0);
        // Replay a process stop immediately before or after the pnpm-config.json write.
        await FileSystem.writeFileAsync(journal, atSave);
        const retry = createParserForCommand(TEST_TEMP_FOLDER, 'approve-builds');
        await RushPnpmCommandLineParser._runForTestingAsync(retry.parserOptions, ['--all']);
        expect(process.exitCode).toBe(0);
        expect(foundPending).toEqual([true, !saved]);
        expect((await JsonFile.loadAsync(pnpmConfigFilename)).globalAllowBuilds).toEqual({ a: !saved });
        expect(await FileSystem.existsAsync(journal)).toBe(false);
      } finally {
        jest.restoreAllMocks();
        process.exitCode = originalExitCode;
      }
    }
  );

  it('keeps PNPM 10 approvals pending when a concurrent edit switches to a denylist', async () => {
    await setPnpmVersionAsync('10.27.0');
    const { parserOptions, pnpmConfigFilename } = createParserForCommand(TEST_TEMP_FOLDER, 'approve-builds');
    const temp = parserOptions.rushConfiguration.commonTempFolder;
    const pending = `${temp}/node_modules/.modules.yaml`;
    const generated = `${temp}/package.json`;
    const policy = { ...(await JsonFile.loadAsync(pnpmConfigFilename)), globalNeverBuiltDependencies: ['b'] };
    await JsonFile.saveAsync({ ignoredBuilds: ['a'] }, pending, { ensureFolderExists: true });
    await JsonFile.saveAsync({ pnpm: { onlyBuiltDependencies: [] } }, generated);
    const execute: jest.Mock = jest.fn(async () => {
      await JsonFile.saveAsync(policy, pnpmConfigFilename);
      await JsonFile.saveAsync({ ignoredBuilds: [] }, pending);
      await JsonFile.saveAsync({ pnpm: { onlyBuiltDependencies: ['a'] } }, generated);
      return { exitCode: 0, signal: null };
    });
    jest.spyOn(Utilities, 'executeCommandAsync').mockImplementation(execute);
    const doRushUpdateAsync = jest.fn();
    const originalExitCode = process.exitCode;
    try {
      await RushPnpmCommandLineParser._runForTestingAsync({ ...parserOptions, doRushUpdateAsync });
      expect(process.exitCode).toBe(1);
      expect(execute).toHaveBeenCalledTimes(1);
      expect(doRushUpdateAsync).not.toHaveBeenCalled();
      expect(await JsonFile.loadAsync(pnpmConfigFilename)).toEqual(policy);
      expect(await JsonFile.loadAsync(pending)).toEqual({ ignoredBuilds: ['a'] });
      expect(await JsonFile.loadAsync(generated)).toEqual({ pnpm: { onlyBuiltDependencies: [] } });
    } finally {
      jest.restoreAllMocks();
      process.exitCode = originalExitCode;
    }
  });

  it.each(['10.27.0', '11.29.0'])(
    'merges only new approval decisions into the current PNPM %s configuration',
    async (pnpmVersion) => {
      await setPnpmVersionAsync(pnpmVersion);
      const { parserOptions, pnpmConfigFilename } = createParserForCommand(
        TEST_TEMP_FOLDER,
        'approve-builds'
      );
      const temp = parserOptions.rushConfiguration.commonTempFolder;
      const config = await JsonFile.loadAsync(pnpmConfigFilename);
      const legacy = pnpmVersion.startsWith('10.');
      const generated = legacy ? `${temp}/package.json` : `${temp}/pnpm-workspace.yaml`;
      const pending = `${temp}/node_modules/.modules.yaml`;
      const updated = legacy
        ? { pnpm: { onlyBuiltDependencies: ['a', 'old'] } }
        : { allowBuilds: { a: true, old: true, pending: 'set this to true or false' } };
      await JsonFile.saveAsync(
        legacy ? { pnpm: { onlyBuiltDependencies: ['old'] } } : { allowBuilds: { old: true } },
        generated
      );
      await JsonFile.saveAsync({ ignoredBuilds: ['a'] }, pending, { ensureFolderExists: true });
      const execute: jest.Mock = jest.fn(async () => {
        await JsonFile.saveAsync(updated, generated);
        await JsonFile.saveAsync(
          {
            ...config,
            ...(legacy
              ? { globalOnlyBuiltDependencies: ['other'] }
              : { globalAllowBuilds: { old: false }, globalNeverBuiltDependencies: ['denied'] })
          },
          pnpmConfigFilename
        );
        return { exitCode: 0, signal: null };
      });
      jest.spyOn(Utilities, 'executeCommandAsync').mockImplementation(execute);
      // Another edit is saved while Rush records the decisions that it is about to save.
      const concurrent = { concurrent: { demo: '2.0.0' } };
      const saveAsync = JsonFile.saveAsync.bind(JsonFile);
      jest.spyOn(JsonFile, 'saveAsync').mockImplementation(async (object, file, ...rest) => {
        if (
          file.endsWith('rush-pnpm-rollback.json.tmp') &&
          (object.allowBuilds || object.onlyBuiltDependencies)
        ) {
          JsonFile.save(
            { ...JsonFile.load(pnpmConfigFilename), globalCatalogs: concurrent },
            pnpmConfigFilename
          );
        }
        return saveAsync(object, file, ...rest);
      });
      const doRushUpdateAsync = jest.fn(async () => {
        await JsonFile.saveAsync({ ignoredBuilds: ['pending'] }, pending);
        throw new Error('new pending builds');
      });
      const originalExitCode = process.exitCode;
      try {
        await RushPnpmCommandLineParser._runForTestingAsync({ ...parserOptions, doRushUpdateAsync });
        expect(process.exitCode).toBe(1);
        expect(doRushUpdateAsync).toHaveBeenCalledTimes(1);
        const saved = await JsonFile.loadAsync(pnpmConfigFilename);
        expect(saved.globalCatalogs).toEqual(concurrent);
        if (legacy) {
          expect(saved.globalOnlyBuiltDependencies.sort()).toEqual(['a', 'other']);
        } else {
          expect(saved.globalAllowBuilds).toEqual({ old: false, denied: false, a: true });
          expect(saved.globalNeverBuiltDependencies).toBeUndefined();
        }
        expect(await JsonFile.loadAsync(pending)).toEqual({ ignoredBuilds: ['pending'] });
        expect(await JsonFile.loadAsync(generated)).toEqual(updated);
      } finally {
        jest.restoreAllMocks();
        process.exitCode = originalExitCode;
      }
    }
  );

  it('migrates both legacy build lists when approving a package on PNPM 11', async () => {
    await setPnpmVersionAsync('11.29.0');
    const { parserOptions, pnpmConfigFilename } = createParserForCommand(TEST_TEMP_FOLDER, 'approve-builds');
    await JsonFile.saveAsync(
      {
        ...(await JsonFile.loadAsync(pnpmConfigFilename)),
        globalOnlyBuiltDependencies: ['kept'],
        globalNeverBuiltDependencies: ['denied']
      },
      pnpmConfigFilename
    );
    const workspace = `${parserOptions.rushConfiguration.commonTempFolder}/pnpm-workspace.yaml`;
    await JsonFile.saveAsync({ allowBuilds: { kept: true, denied: false } }, workspace);
    const execute: jest.Mock = jest.fn(async () => {
      await JsonFile.saveAsync({ allowBuilds: { kept: true, denied: false, added: true } }, workspace);
      return { exitCode: 0, signal: null };
    });
    jest.spyOn(Utilities, 'executeCommandAsync').mockImplementation(execute);
    const originalExitCode = process.exitCode;
    try {
      await RushPnpmCommandLineParser._runForTestingAsync(parserOptions);
      expect(process.exitCode).toBe(0);
      const saved = await JsonFile.loadAsync(pnpmConfigFilename);
      expect(saved.globalAllowBuilds).toEqual({ kept: true, denied: false, added: true });
      expect(saved.globalOnlyBuiltDependencies).toBeUndefined();
      expect(saved.globalNeverBuiltDependencies).toBeUndefined();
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
    const { parserOptions, pnpmConfigFilename } = createParserForCommand(TEST_TEMP_FOLDER, commandName);
    const original = await FileSystem.readFileAsync(pnpmConfigFilename);
    await FileSystem.writeFileAsync(
      `${TEST_TEMP_FOLDER}/common/temp/pnpm-workspace.yaml`,
      'allowBuilds: { old: true }\npatchedDependencies: { pkg: patches/old.patch }\n'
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

    const workspaceYaml: string =
      'packages:\n' +
      '  - ../../app\n' +
      'patchedDependencies:\n' +
      '  lodash@4.17.21: patches/lodash@4.17.21.patch\n';
    const readFileAsyncSpy: jest.SpyInstance = jest
      .spyOn(FileSystem, 'readFileAsync')
      .mockResolvedValue(workspaceYaml);
    // If the code incorrectly read package.json for pnpm 11, it would pick up this sentinel value.
    const jsonLoadSpy: jest.SpyInstance = jest
      .spyOn(JsonFile, 'load')
      .mockReturnValue({ pnpm: { patchedDependencies: { 'should-not-be-used@1.0.0': 'x.patch' } } });

    await RushPnpmCommandLineParser._postExecuteForTestingAsync(parserOptions);

    expect(readFileAsyncSpy).toHaveBeenCalledWith(`${SUBSPACE_TEMP_FOLDER}/pnpm-workspace.yaml`);
    expect(jsonLoadSpy).not.toHaveBeenCalled();
    expect(updateGlobalPatchedDependencies).toHaveBeenCalledWith({
      'lodash@4.17.21': 'patches/lodash@4.17.21.patch'
    });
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

    const readFileAsyncSpy: jest.SpyInstance = jest.spyOn(FileSystem, 'readFileAsync').mockResolvedValue('');
    const jsonLoadSpy: jest.SpyInstance = jest.spyOn(JsonFile, 'load').mockReturnValue({
      pnpm: { patchedDependencies: { 'lodash@4.17.21': 'patches/lodash@4.17.21.patch' } }
    });

    await RushPnpmCommandLineParser._postExecuteForTestingAsync(parserOptions);

    expect(jsonLoadSpy).toHaveBeenCalledWith(`${SUBSPACE_TEMP_FOLDER}/package.json`);
    expect(readFileAsyncSpy).not.toHaveBeenCalled();
    expect(updateGlobalPatchedDependencies).toHaveBeenCalledWith({
      'lodash@4.17.21': 'patches/lodash@4.17.21.patch'
    });
    expect(doRushUpdateAsync).toHaveBeenCalledTimes(1);
  });
});
