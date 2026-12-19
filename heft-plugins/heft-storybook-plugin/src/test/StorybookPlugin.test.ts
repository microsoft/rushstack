// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

jest.mock('node:child_process', () => ({
  ...jest.requireActual<typeof import('node:child_process')>('node:child_process'),
  fork: jest.fn()
}));

jest.mock('storybook-legacy-cli', () => ({ argv: [...process.argv] }), { virtual: true });

import * as child_process from 'node:child_process';
import { lstat, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { createConnection, createServer } from 'node:net';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { PassThrough } from 'node:stream';

import type {
  HeftConfiguration,
  IHeftTaskHooks,
  IHeftTaskRunHookOptions,
  IHeftTaskSession
} from '@rushstack/heft';
import { MockScopedLogger } from '@rushstack/heft/lib/pluginFramework/logging/MockScopedLogger';
import { FileSystem, Import, JsonFile, SubprocessTerminator } from '@rushstack/node-core-library';
import { StringBufferTerminalProvider, Terminal } from '@rushstack/terminal';

import StorybookPlugin, { type IStorybookPluginOptions } from '../StorybookPlugin';

type StorybookVersion = NonNullable<IStorybookPluginOptions['cliCallingConvention']>;

const PROJECT_FOLDER: string = path.resolve(__dirname, '../..');
const APP_FOLDER: string = `${PROJECT_FOLDER}/src`;
const CLI_PATH: string = `${PROJECT_FOLDER}/lib-commonjs/test/fixtures/storybookCli.js`;
const forkMock: jest.MockedFunction<typeof child_process.fork> = jest.mocked(child_process.fork);
const { fork: realFork } = jest.requireActual<typeof import('node:child_process')>('node:child_process');
const realKill: typeof process.kill = process.kill.bind(process);

class MockChildProcess extends child_process.ChildProcess {
  public override pid: number | undefined = 12345;
  public override exitCode: child_process.ChildProcess['exitCode'] = null;
  public override signalCode: child_process.ChildProcess['signalCode'] = null;
  public override stdout: PassThrough = new PassThrough();
  public override stderr: PassThrough = new PassThrough();

  public exit(
    code: child_process.ChildProcess['exitCode'],
    signal: child_process.ChildProcess['signalCode'] = null,
    close: boolean = true
  ): void {
    this.exitCode = code;
    this.signalCode = signal;
    this.emit('exit', code, signal);
    if (close) {
      this.emit('close', code, signal);
    }
  }
}

interface ITestSession {
  logger: MockScopedLogger;
  terminalProvider: StringBufferTerminalProvider;
  runAsync(): Promise<void>;
}

function createSession(
  version: StorybookVersion,
  serve: boolean = false,
  options: Partial<IStorybookPluginOptions> = {},
  buildFolderPath: string = PROJECT_FOLDER
): ITestSession {
  const terminalProvider: StringBufferTerminalProvider = new StringBufferTerminalProvider();
  const logger: MockScopedLogger = new MockScopedLogger(new Terminal(terminalProvider));
  let runHook: (options: IHeftTaskRunHookOptions) => Promise<void>;
  const parameters: Partial<IHeftTaskSession['parameters']> = {
    watch: serve,
    verbose: false,
    getFlagParameter: jest.fn().mockImplementation((name: string) => ({
      value: name === '--storybook' || (serve && name === '--no-open')
    })),
    getStringParameter: jest.fn().mockReturnValue({ value: serve ? '7123' : undefined })
  };
  const session: Partial<IHeftTaskSession> = {
    taskName: 'storybook',
    logger,
    parameters: parameters as IHeftTaskSession['parameters'],
    hooks: {
      run: {
        tapPromise: (name: string, callback: typeof runHook) => {
          runHook = callback;
        }
      } as IHeftTaskHooks['run']
    } as IHeftTaskHooks,
    requestAccessToPluginByName: jest.fn(
      (packageName: string, name: string, callback: (accessor: object) => void) => {
        if (packageName === '@rushstack/heft-webpack5-plugin') {
          callback({
            parameters: { isServeMode: serve },
            hooks: { onLoadConfiguration: { tapPromise: jest.fn() } }
          });
        }
      }
    )
  };
  new StorybookPlugin().apply(
    session as IHeftTaskSession,
    {
      buildFolderPath,
      projectPackageJson: { name: 'test-project' }
    } as HeftConfiguration,
    {
      storykitPackageName: 'test-storykit',
      cliCallingConvention: version,
      disableTelemetry: true,
      ...options
    }
  );
  return {
    logger,
    terminalProvider,
    runAsync: async () => {
      logger.resetErrorsAndWarnings();
      await runHook({
        abortSignal: new AbortController().signal,
        globAsync: jest.fn()
      });
    }
  };
}

function useMockChild(child: MockChildProcess, buildExitCode?: number): void {
  forkMock.mockImplementation(() => {
    queueMicrotask(() => {
      child.emit('spawn');
      if (buildExitCode !== undefined) {
        child.exit(buildExitCode);
      }
    });
    return child;
  });
}

describe(StorybookPlugin.name, () => {
  const realChildren: { child: child_process.ChildProcess; closed: Promise<void> }[] = [];

  beforeEach(() => {
    jest.replaceProperty(process, 'env', { ...process.env });
    jest.spyOn(process, 'kill').mockReturnValue(true);
    forkMock.mockReset();
    jest.spyOn(SubprocessTerminator, 'killProcessTreeOnExit').mockImplementation(() => {});
    jest
      .spyOn(Import, 'resolvePackage')
      .mockImplementation(({ packageName }) =>
        packageName === 'test-storykit' || packageName === 'test-project' ? PROJECT_FOLDER : '/storybook'
      );
    jest.spyOn(Import, 'resolvePackageAsync').mockResolvedValue(APP_FOLDER);
    jest.spyOn(Import, 'resolveModule').mockReturnValue(CLI_PATH);
    jest.spyOn(JsonFile, 'loadAsync').mockResolvedValue({ bin: './dist/bin/dispatcher.js' });
    jest.spyOn(FileSystem, 'existsAsync').mockResolvedValue(true);
    jest.spyOn(FileSystem, 'ensureFolderAsync').mockResolvedValue(undefined);
    jest.spyOn(FileSystem, 'createSymbolicLinkJunctionAsync').mockResolvedValue(undefined);
    jest
      .spyOn(FileSystem, 'getLinkStatisticsAsync')
      .mockRejectedValue(
        Object.assign(new Error('No dependency link'), { code: 'ENOENT', errno: -2, syscall: 'lstat' })
      );
    jest.spyOn(FileSystem, 'deleteFileAsync').mockResolvedValue(undefined);
  });

  afterEach(async () => {
    await Promise.all(
      realChildren.splice(0).map(async ({ child, closed }) => {
        if (child.pid !== undefined) {
          if (process.platform !== 'win32') {
            try {
              realKill(-child.pid, 'SIGKILL');
            } catch (error) {
              if ((error as NodeJS.ErrnoException).code !== 'ESRCH') {
                throw error;
              }
            }
          } else if (child.exitCode === null && child.signalCode === null) {
            child.kill('SIGTERM');
          }
        }

        await closed;
      })
    );
    jest.restoreAllMocks();
  });

  it.each([
    ['storybook6', { 'build-storybook': './dist/bin/dispatcher.js' }, '@storybook/react', []],
    ['storybook7', { sb: './dist/bin/dispatcher.js' }, '@storybook/cli', ['build']],
    ['storybook8', { sb: './dist/bin/dispatcher.js' }, 'storybook', ['build']],
    ['storybook9', './dist/bin/dispatcher.js', 'storybook', ['build']],
    ['storybook9', { sb: './dist/bin/dispatcher.js' }, 'storybook', ['build']],
    ['storybook10', './dist/bin/dispatcher.js', 'storybook', ['build']],
    ['storybook10', { sb: './dist/bin/dispatcher.js' }, 'storybook', ['build']],
    ['storybook11', './dist/bin/dispatcher.js', 'storybook', ['build']],
    ['storybook11', { sb: './dist/bin/dispatcher.js' }, 'storybook', ['build']]
  ] as const)('builds with %s and bin %j', async (version, bin, cliPackageName, command) => {
    jest.mocked(JsonFile.loadAsync).mockResolvedValue({ bin });
    const child: MockChildProcess = new MockChildProcess();
    useMockChild(child, 0);
    const session: ITestSession = createSession(version, false, {
      staticBuildOutputFolder: 'dist-storybook',
      captureWebpackStats: true
    });

    await session.runAsync();

    expect(Import.resolvePackage).toHaveBeenCalledWith(
      expect.objectContaining({ packageName: 'test-storykit', allowSelfReference: true })
    );
    expect(Import.resolvePackage).toHaveBeenCalledWith({
      packageName: cliPackageName,
      baseFolderPath: PROJECT_FOLDER,
      useNodeJSResolver: true
    });
    expect(Import.resolveModule).toHaveBeenCalledWith({
      modulePath: './dist/bin/dispatcher.js',
      baseFolderPath: '/storybook'
    });
    expect(forkMock).toHaveBeenCalledWith(
      CLI_PATH,
      [...command, '--output-dir', 'dist-storybook', '--webpack-stats-json', '--quiet'],
      expect.objectContaining({ cwd: PROJECT_FOLDER })
    );
    expect(SubprocessTerminator.killProcessTreeOnExit).toHaveBeenCalledWith(
      child,
      SubprocessTerminator.RECOMMENDED_OPTIONS
    );
  });

  it('rejects unsuccessful static builds', async () => {
    useMockChild(new MockChildProcess(), 2);

    await expect(createSession('storybook11').runAsync()).rejects.toThrow('Storybook exited with code 2');
  });

  it('resolves a self-storykit without requiring project-local node_modules', async () => {
    jest.mocked(FileSystem.existsAsync).mockResolvedValue(false);
    useMockChild(new MockChildProcess(), 0);

    await expect(
      createSession('storybook11', false, { storykitPackageName: 'test-project' }).runAsync()
    ).resolves.toBeUndefined();

    expect(Import.resolvePackage).toHaveBeenCalledWith({
      packageName: 'storybook',
      baseFolderPath: PROJECT_FOLDER,
      useNodeJSResolver: true
    });
    expect(FileSystem.existsAsync).not.toHaveBeenCalled();
    expect(FileSystem.createSymbolicLinkJunctionAsync).not.toHaveBeenCalled();
  });

  it.each(['junction', 'directory'] as const)(
    'switches to a self-storykit with an existing dependency %s',
    async (entryType) => {
      jest.mocked(FileSystem.ensureFolderAsync).mockRestore();
      jest.mocked(FileSystem.createSymbolicLinkJunctionAsync).mockRestore();
      jest.mocked(FileSystem.getLinkStatisticsAsync).mockRestore();
      jest.mocked(FileSystem.deleteFileAsync).mockRestore();
      const folder: string = await mkdtemp(`${tmpdir()}/heft-storybook-transition-`);
      const storykitFolder: string = `${folder}/storykit`;
      const projectFolder: string = `${folder}/project`;
      const dependencyPath: string = `${projectFolder}/.storybook/node_modules`;
      jest
        .mocked(Import.resolvePackage)
        .mockImplementation(({ packageName }) =>
          packageName === 'test-storykit' ? storykitFolder : projectFolder
        );
      try {
        await mkdir(`${storykitFolder}/node_modules`, { recursive: true });
        if (entryType === 'junction') {
          useMockChild(new MockChildProcess(), 0);
          await createSession('storybook9', false, {}, projectFolder).runAsync();
          await expect(lstat(dependencyPath).then((stats) => stats.isSymbolicLink())).resolves.toBe(true);
        } else {
          await mkdir(dependencyPath, { recursive: true });
        }

        useMockChild(new MockChildProcess(), 0);
        await createSession(
          'storybook11',
          false,
          { storykitPackageName: 'test-project' },
          projectFolder
        ).runAsync();

        if (entryType === 'junction') {
          await expect(lstat(dependencyPath)).rejects.toMatchObject({ code: 'ENOENT' });
        } else {
          await expect(lstat(dependencyPath).then((stats) => stats.isDirectory())).resolves.toBe(true);
        }

        await expect(
          lstat(`${storykitFolder}/node_modules`).then((stats) => stats.isDirectory())
        ).resolves.toBe(true);
      } finally {
        await rm(folder, { recursive: true, force: true });
      }
    }
  );

  it('surfaces errors inspecting a self-storykit dependency link', async () => {
    const error: Error = Object.assign(new Error('Permission denied'), {
      code: 'EACCES',
      errno: -13,
      syscall: 'lstat'
    });
    jest.mocked(FileSystem.getLinkStatisticsAsync).mockRejectedValue(error);

    await expect(
      createSession('storybook11', false, { storykitPackageName: 'test-project' }).runAsync()
    ).rejects.toBe(error);
    expect(FileSystem.deleteFileAsync).not.toHaveBeenCalled();
  });

  it.each(['storybook10', 'storybook11'] as const)(
    'keeps one %s server alive without changing parent arguments or environment',
    async (version) => {
      const child: MockChildProcess = new MockChildProcess();
      useMockChild(child);
      const originalArgv: string[] = process.argv;
      const originalEnvironment: NodeJS.ProcessEnv = { ...process.env };
      const session: ITestSession = createSession(version, true, { cwdPackageName: 'storybook-app' });

      await session.runAsync();
      await session.runAsync();

      const expectedArgs: string[] = ['dev', '--quiet'];
      if (version === 'storybook10') {
        expectedArgs.push('--no-open');
      }

      expectedArgs.push('--port', '7123');
      expect(forkMock).toHaveBeenCalledTimes(1);
      expect(forkMock).toHaveBeenCalledWith(
        CLI_PATH,
        expectedArgs,
        expect.objectContaining({
          cwd: APP_FOLDER,
          env: expect.objectContaining({ STORYBOOK_DISABLE_TELEMETRY: '1', COREPACK_ENABLE_AUTO_PIN: '0' })
        })
      );
      expect(process.argv).toBe(originalArgv);
      expect(process.env).toEqual(originalEnvironment);
      expect(FileSystem.createSymbolicLinkJunctionAsync).toHaveBeenCalledTimes(1);
      expect(JsonFile.loadAsync).toHaveBeenCalledTimes(1);

      child.stdout.write('output after startup\n');
      child.stderr.write('stderr after startup\n');
      expect(session.terminalProvider.getOutput()).toContain('output after startup');
      expect(session.terminalProvider.getOutput()).toContain('stderr after startup');
    }
  );

  it.each([0, 2])(
    'restarts after a dev server exits with code %i, before its streams close',
    async (code) => {
      const first: MockChildProcess = new MockChildProcess();
      useMockChild(first);
      const session: ITestSession = createSession('storybook11', true);
      await session.runAsync();

      first.exit(code, null, false);
      expect(session.logger.errors).toHaveLength(1);
      expect(session.logger.errors[0].message).toContain(`exited with code ${code}`);
      expect(session.logger.errors[0].message).toContain('next Heft rebuild');

      const second: MockChildProcess = new MockChildProcess();
      useMockChild(second);
      await session.runAsync();
      first.emit('close', code, null);
      await session.runAsync();

      expect(forkMock).toHaveBeenCalledTimes(2);
      expect(FileSystem.createSymbolicLinkJunctionAsync).toHaveBeenCalledTimes(2);
      expect(session.logger.errors).toHaveLength(0);
      if (process.platform !== 'win32') {
        expect(process.kill).toHaveBeenCalledTimes(1);
        expect(process.kill).toHaveBeenCalledWith(-first.pid!, 'SIGKILL');
      }
    }
  );

  (process.platform === 'win32' ? it.skip : it)(
    'blocks restart if the previous dev server process group cannot be terminated',
    async () => {
      const child: MockChildProcess = new MockChildProcess();
      useMockChild(child);
      const session: ITestSession = createSession('storybook11', true);
      await session.runAsync();
      jest.mocked(process.kill).mockImplementation(() => {
        throw Object.assign(new Error('Permission denied'), { code: 'EPERM' });
      });

      child.exit(0);

      expect(session.logger.errors).toHaveLength(1);
      await expect(session.runAsync()).rejects.toThrow('Unable to terminate the Storybook dev server');
      expect(forkMock).toHaveBeenCalledTimes(1);
    }
  );

  it('reports a late error once and does not replace a still-running server', async () => {
    const child: MockChildProcess = new MockChildProcess();
    useMockChild(child);
    const session: ITestSession = createSession('storybook10', true);
    await session.runAsync();

    child.emit('error', new Error('send failed'));
    expect(session.logger.errors).toHaveLength(1);
    await session.runAsync();
    expect(forkMock).toHaveBeenCalledTimes(1);

    child.emit('error', new Error('send failed again'));
    child.exit(null, 'SIGTERM');
    expect(session.logger.errors).toHaveLength(0);
  });

  it.each([false, true])('rejects spawn errors when streams are missing: %s', async (missingStreams) => {
    const child: MockChildProcess = new MockChildProcess();
    child.pid = undefined;
    if (missingStreams) {
      Object.assign(child, { stdout: undefined, stderr: undefined });
    }

    forkMock.mockImplementation(() => {
      queueMicrotask(() => {
        child.emit('error', new Error(missingStreams ? 'EMFILE' : 'ENOENT'));
        child.emit('close', -2, null);
      });
      return child;
    });
    const session: ITestSession = createSession('storybook11', true);

    await expect(session.runAsync()).rejects.toThrow(missingStreams ? 'EMFILE' : 'ENOENT');
    expect(session.logger.errors).toHaveLength(0);

    useMockChild(new MockChildProcess());
    await session.runAsync();
    expect(forkMock).toHaveBeenCalledTimes(2);
  });

  it('retains the Storybook 9 in-process dev launch and restores argv', async () => {
    jest.mocked(Import.resolveModule).mockReturnValue('storybook-legacy-cli');
    const originalArgv: string[] = process.argv;
    await createSession('storybook9', true).runAsync();

    expect(forkMock).not.toHaveBeenCalled();
    const { argv: storybookArgv } = jest.requireMock<{ argv: string[] }>('storybook-legacy-cli');
    expect(storybookArgv.slice(2)).toEqual(['dev', '--quiet', '--no-open', '--port', '7123']);
    expect(process.argv).toBe(originalArgv);
  });

  function useRealChild(): { ready: Promise<unknown>; getChild(): child_process.ChildProcess } {
    jest.mocked(process.kill).mockImplementation(realKill);
    let child: child_process.ChildProcess;
    let resolveReady: (message: unknown) => void;
    const ready: Promise<unknown> = new Promise((resolve) => {
      resolveReady = resolve;
    });
    forkMock.mockImplementation((...args: Parameters<typeof realFork>) => {
      child = realFork(...args);
      realChildren.push({
        child,
        closed: new Promise((resolve) => child.once('close', () => resolve()))
      });
      child.once('message', (message) => resolveReady(message));
      return child;
    });
    return { ready, getChild: () => child };
  }

  (process.platform === 'win32' ? it.skip : it)(
    'terminates descendant workers before restarting an exited dev server',
    async () => {
      const first = useRealChild();
      const session: ITestSession = createSession('storybook11', true);
      await session.runAsync();
      await first.ready;
      const child: child_process.ChildProcess = first.getChild();
      const workerInfo: Promise<number> = new Promise((resolve, reject) => {
        child.once('message', (message) => {
          if (typeof message === 'object' && message !== null && 'port' in message) {
            const { port } = message;
            if (typeof port === 'number') {
              resolve(port);
              return;
            }
          }

          reject(new Error('Expected the descendant worker to report its listening port'));
        });
      });
      child.send('spawn-worker');
      const port: number = await workerInfo;
      const socket = createConnection(port, '127.0.0.1');
      try {
        await new Promise<void>((resolve, reject) => {
          socket.once('connect', resolve);
          socket.once('error', reject);
        });
        const workerClosed: Promise<void> = new Promise((resolve, reject) => {
          socket.once('close', () => resolve());
          socket.once('error', reject);
          socket.setTimeout(5000, () => {
            socket.destroy(new Error('The descendant worker outlived its Storybook CLI'));
          });
        });
        child.send('exit');
        await workerClosed;
        const server = createServer();
        await new Promise<void>((resolve, reject) => {
          server.once('error', reject);
          server.listen(port, '127.0.0.1', resolve);
        });
        await new Promise<void>((resolve) => server.close(() => resolve()));

        const second = useRealChild();
        await session.runAsync();
        await expect(second.ready).resolves.toEqual(expect.objectContaining({ command: 'dev' }));
        expect(second.getChild().pid).not.toBe(child.pid);
        expect(session.logger.errors).toHaveLength(0);
      } finally {
        socket.destroy();
      }
    },
    15000
  );

  it.each(['storybook10', 'storybook11'] as const)(
    'launches and restarts a real %s dev subprocess with ignored stdin',
    async (version) => {
      const first = useRealChild();
      const session: ITestSession = createSession(version, true);
      await session.runAsync();
      await expect(first.ready).resolves.toEqual(
        expect.objectContaining({ command: 'dev', cwd: PROJECT_FOLDER })
      );
      await session.runAsync();
      expect(forkMock).toHaveBeenCalledTimes(1);

      const child: child_process.ChildProcess = first.getChild();
      const exited: Promise<void> = new Promise((resolve) => child.once('exit', () => resolve()));
      child.send('exit');
      await exited;
      expect(session.logger.errors).toHaveLength(1);

      const second = useRealChild();
      await session.runAsync();
      await expect(second.ready).resolves.toEqual(expect.objectContaining({ command: 'dev' }));
      expect(second.getChild().pid).not.toBe(child.pid);
    }
  );

  it('rejects an actual fork failure without an unhandled error', async () => {
    useRealChild();
    jest.mocked(Import.resolvePackageAsync).mockResolvedValue(`${PROJECT_FOLDER}/nonexistent-test-cwd`);

    await expect(
      createSession('storybook10', true, { cwdPackageName: 'missing-cwd' }).runAsync()
    ).rejects.toThrow('ENOENT');
  });
});
