// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import type { ChildProcess, spawn } from 'node:child_process';
import { once } from 'node:events';
import * as fs from 'node:fs';
import * as net from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';

import {
  DAEMON_PROTOCOL_VERSION,
  DaemonFrameType,
  decodeDaemonControlMessage,
  encodeDaemonControlMessage,
  type DaemonControlMessage
} from '@rushstack/rush-daemon-protocol';
import { DaemonFrameConnection, type IDaemonPaths } from '@rushstack/rush-daemon-transport';

import { DaemonClient } from '../DaemonClient';
import { DaemonClientError } from '../DaemonClientError';
import { getDaemonStartupFilePath, reserveDaemonStartup, runDaemonStartupAsync } from '../DaemonStartup';
import { removeTestFolderAsync } from './TestProcessExit';

interface ILauncherFixture {
  readonly child: ChildProcess;
  readonly closed: Promise<void>;
}

async function waitForLauncherCloseAsync(
  { child, closed }: ILauncherFixture,
  timeoutMs: number
): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      closed,
      new Promise<never>((resolve, reject) => {
        timer = setTimeout(
          () => reject(new Error(`Fixture launcher ${child.pid} did not close within ${timeoutMs}ms.`)),
          timeoutMs
        );
      })
    ]);
  } finally {
    clearTimeout(timer);
  }
}

describe(runDaemonStartupAsync.name, () => {
  let folder: string;
  let paths: IDaemonPaths;

  beforeEach(() => {
    folder = fs.mkdtempSync(path.join(os.tmpdir(), 'rush-client-startup-'));
    paths = {
      runtimeDir: folder,
      socketPath:
        process.platform === 'win32'
          ? `\\\\.\\pipe\\rush-client-${path.basename(folder)}`
          : path.join(folder, 'd.sock'),
      lockfilePath: path.join(folder, 'daemon.pid.json')
    };
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    await removeTestFolderAsync(folder);
  });

  it('releases its reservation for a ready daemon although its own launcher exited during the last attempt', async () => {
    const sockets: Set<net.Socket> = new Set();
    const server: net.Server = net.createServer((socket) => {
      sockets.add(socket);
      socket.on('close', () => sockets.delete(socket));
      const connection: DaemonFrameConnection = new DaemonFrameConnection(socket);
      connection.onFrame(async (frame) => {
        if (frame.kind !== DaemonFrameType.controlJson) {
          return;
        }

        const message: DaemonControlMessage = decodeDaemonControlMessage(frame.payload);
        let reply: DaemonControlMessage | undefined;
        if (message.kind === 'hello') {
          reply = {
            kind: 'helloAck',
            payload: { protocolVersion: DAEMON_PROTOCOL_VERSION, sessionId: 'test' }
          };
        } else if (message.kind === 'ping') {
          reply = { kind: 'pong', payload: { uptimeMs: 1, daemonVersion: 'test' } };
        }

        if (reply) {
          await connection.sendFrameAsync({
            kind: DaemonFrameType.controlJson,
            payload: encodeDaemonControlMessage(reply)
          });
        }
      });
    });
    await once(server.listen(paths.socketPath), 'listening');

    const childProcess = jest.requireActual<typeof import('node:child_process')>('node:child_process');
    const originalSpawn: typeof spawn = childProcess.spawn;
    const originalConnectAsync: typeof DaemonClient.connectAsync = DaemonClient.connectAsync;
    const launcherScript: string = 'setTimeout(() => {}, 30000);';
    let launcher: ILauncherFixture | undefined;
    let launcherCount: number = 0;
    let launcherClosed: boolean = false;
    let launcherWasRunning: boolean = false;
    let firstFailureObservedClose: boolean = false;
    let reservationBeforeReadiness: boolean = false;
    let attempts: number = 0;
    jest.spyOn(childProcess, 'spawn').mockImplementation((command, args, spawnOptions) => {
      const isLauncher: boolean =
        command === process.execPath && args?.length === 2 && args[0] === '-e' && args[1] === launcherScript;
      if (isLauncher && launcher) {
        throw new Error('The fixture launcher was started more than once.');
      }

      const child: ChildProcess = originalSpawn(command, args, spawnOptions);
      if (isLauncher) {
        launcherCount++;
        const closed: Promise<void> = new Promise((resolve) => {
          child.once('close', () => {
            launcherClosed = true;
            resolve();
          });
        });
        launcher = { child, closed };
      }

      return child;
    });
    const connect = jest.spyOn(DaemonClient, 'connectAsync').mockImplementation(async (connectOptions) => {
      attempts++;
      if (attempts === 1) {
        if (!launcher) {
          throw new Error('The readiness attempt did not capture its fixture launcher.');
        }

        const { child } = launcher;
        const { exitCode, signalCode } = child;
        launcherWasRunning = exitCode === null && signalCode === null;
        if (!launcherWasRunning || !child.kill('SIGKILL')) {
          throw new Error(`Fixture launcher ${child.pid} was not running during the first attempt.`);
        }

        // Hold the failed attempt across the launcher's exit, without racing a real handshake deadline.
        await waitForLauncherCloseAsync(launcher, 10000);
        firstFailureObservedClose = launcherClosed;
        throw new DaemonClientError(
          'disconnected',
          'The fixture disconnected during its first readiness attempt.'
        );
      }

      if (attempts === 2) {
        reservationBeforeReadiness = fs.existsSync(getDaemonStartupFilePath(paths));
      }

      return await originalConnectAsync.call(DaemonClient, connectOptions);
    });
    const errors: unknown[] = [];
    try {
      const token: string = reserveDaemonStartup(paths, {
        pid: process.pid,
        startedAt: new Date().toISOString()
      });
      await runDaemonStartupAsync({
        paths,
        token,
        timeoutMs: 10000,
        startCommand: {
          command: process.execPath,
          args: ['-e', launcherScript],
          cwd: folder,
          environment: { PATH: process.env.PATH ?? '', SystemRoot: process.env.SystemRoot ?? '' }
        }
      });

      expect(launcherCount).toBe(1);
      expect(launcherWasRunning).toBe(true);
      expect(firstFailureObservedClose).toBe(true);
      expect(connect).toHaveBeenCalledTimes(2);
      expect(reservationBeforeReadiness).toBe(true);
      expect(fs.existsSync(getDaemonStartupFilePath(paths))).toBe(false);
    } catch (error) {
      errors.push(error);
    } finally {
      jest.restoreAllMocks();
      if (launcher) {
        const { child } = launcher;
        try {
          const { exitCode, signalCode } = child;
          if (exitCode === null && signalCode === null && !child.kill('SIGKILL')) {
            errors.push(new Error(`Unable to stop fixture launcher ${child.pid} during cleanup.`));
          }
        } catch (error) {
          errors.push(error);
        }

        try {
          await waitForLauncherCloseAsync(launcher, 3000);
        } catch (error) {
          errors.push(error);
        }
      }

      for (const socket of sockets) {
        try {
          socket.destroy();
        } catch (error) {
          errors.push(error);
        }
      }

      try {
        await new Promise<void>((resolve, reject) => {
          server.close((error?: Error) => {
            if (error) {
              reject(error);
              return;
            }

            resolve();
          });
        });
      } catch (error) {
        errors.push(error);
      }
    }

    if (errors.length === 1) {
      throw errors[0];
    }

    if (errors.length > 1) {
      const details: string = errors
        .map((error) => (error instanceof Error ? error.message : String(error)))
        .join('\n');
      throw new AggregateError(errors, `The launcher-exit regression and its cleanup failed:\n${details}`, {
        cause: errors[0]
      });
    }
  }, 15000);
});
