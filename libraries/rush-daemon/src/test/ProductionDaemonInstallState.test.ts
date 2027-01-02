// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import * as fs from 'node:fs';
import * as path from 'node:path';

import { DaemonFrameType, decodeDaemonEventFrame } from '@rushstack/rush-daemon-protocol';

import type { ITerminalExchange } from './DaemonRequestWireTestUtilities';
import { runNativeCommandAsync } from './NativeEngineTestCommands';
import { createFixtureAsync, runAsync, runs, type IFixture } from './NativeEngineTestFixture';

jest.setTimeout(30_000);

describe('native production daemon engine', () => {
  it('checks operations enabled by configureIteration before dispatching a rebuild', async () => {
    const fixture = await createFixtureAsync(false, 'direct', { subspaces: true });
    try {
      await runAsync(fixture, 'warm', ['build', '--only', 'c']);
      await fixture.session.quiesceWarmSetAsync();
      const flag = path.join(fixture.repoRoot, 'common/temp/default/last-link.flag');
      fs.rmSync(flag);
      fixture.session.operationGraph!.hooks.configureIteration.tap(
        { name: 'enableExtraProject', stage: Infinity },
        (records) => {
          for (const [operation, record] of records) {
            if (operation.associatedProject.packageName === 'a') record.enabled = true;
          }
        }
      );
      const args = ['rebuild', '--only', 'c'];
      const { terminal, frames } = await runAsync(fixture, 'uninstalled', args);
      expect(terminal).toMatchObject({ kind: 'requestResult', payload: { exitCode: 1 } });
      expect(
        frames
          .filter((frame) => frame.kind === DaemonFrameType.event)
          .map((frame) => decodeDaemonEventFrame(frame.payload))
      ).toContainEqual(
        expect.objectContaining({
          type: 'activityChanged',
          payload: expect.objectContaining({
            text: expect.stringContaining('rush install --subspace default')
          })
        })
      );
      expect(runs(fixture)).toEqual(['c:one:']);

      fs.writeFileSync(flag, '{}');
      expect((await runAsync(fixture, 'repaired', args)).terminal).toMatchObject({
        kind: 'requestResult',
        payload: { exitCode: 0 }
      });
      expect(runs(fixture).sort()).toEqual(['a:one:', 'c:one:', 'c:one:']);
    } finally {
      await fixture[Symbol.asyncDispose]();
    }
  });

  it('rechecks the selected subspace under the execution lease before scheduling a queued build', async () => {
    const fixture = await createFixtureAsync(false, 'direct', { subspaces: true });
    try {
      expect((await runAsync(fixture, 'warm', ['build', '--only', 'a'])).terminal).toMatchObject({
        kind: 'requestResult',
        payload: { exitCode: 0 }
      });
      await fixture.session.quiesceWarmSetAsync();
      const schedule = jest.spyOn(fixture.session.operationGraph!, 'scheduleIterationAsync');
      const acquireAsync = fixture.session.acquireExecutionLeaseAsync.bind(fixture.session);
      const flag = path.join(fixture.repoRoot, 'common/temp/tools/last-link.flag');
      jest.spyOn(fixture.session, 'acquireExecutionLeaseAsync').mockImplementationOnce(async () => {
        // The request has selected c, but another process invalidates its links before releasing the lock.
        fs.rmSync(flag);
        return await acquireAsync();
      });
      expect((await runAsync(fixture, 'queued', ['build', '--only', 'c'])).terminal).toMatchObject({
        kind: 'requestRejected',
        payload: { message: expect.stringContaining('rush install --subspace tools') }
      });
      expect(schedule).not.toHaveBeenCalled();
      expect(runs(fixture)).toEqual(['a:one:']);
      expect((await runAsync(fixture, 'other', ['build', '--only', 'b'])).terminal).toMatchObject({
        kind: 'requestResult',
        payload: { exitCode: 0 }
      });
    } finally {
      jest.restoreAllMocks();
      await fixture[Symbol.asyncDispose]();
    }
  });

  it('waits for the execution lease when an install temporarily removes a selected subspace flag', async () => {
    const fixture = await createFixtureAsync(false, 'direct', { subspaces: true });
    try {
      await runAsync(fixture, 'warm', ['build', '--only', 'a']);
      await fixture.session.quiesceWarmSetAsync();
      const acquireAsync = fixture.session.acquireExecutionLeaseAsync.bind(fixture.session);
      const flag = path.join(fixture.repoRoot, 'common/temp/tools/last-link.flag');
      const original = fs.readFileSync(flag);
      fs.rmSync(flag);
      jest.spyOn(fixture.session, 'acquireExecutionLeaseAsync').mockImplementationOnce(async () => {
        // The installation publishes its flag before it gives up the repository lock.
        fs.writeFileSync(flag, original);
        return await acquireAsync();
      });
      expect((await runAsync(fixture, 'queued', ['build', '--only', 'c'])).terminal).toMatchObject({
        kind: 'requestResult',
        payload: { exitCode: 0 }
      });
      expect(runs(fixture)).toEqual(['a:one:', 'c:one:']);
    } finally {
      jest.restoreAllMocks();
      await fixture[Symbol.asyncDispose]();
    }
  });

  it('rechecks installation state under the execution lease and releases the lock when reconciliation fails', async () => {
    const fixture: IFixture = await createFixtureAsync();
    try {
      await runAsync(fixture, 'initialize', ['build', '--only', 'a']);
      const flagPath: string = path.join(fixture.repoRoot, 'common/temp/last-link.flag');
      fs.rmSync(flagPath);
      expect((await runAsync(fixture, 'unlinked', ['build', '--only', 'a'])).terminal).toMatchObject({
        kind: 'requestRejected',
        payload: { message: expect.stringContaining('Link flag invalid') }
      });
      expect(runs(fixture)).toEqual(['a:one:']);
      fs.writeFileSync(flagPath, '{}');
      expect(await runNativeCommandAsync(fixture.repoRoot, ['rebuild', '--only', 'c'])).toMatchObject({
        exitCode: 0
      });
    } finally {
      await fixture[Symbol.asyncDispose]();
    }
  });

  it('hands requests to in-process Rush while a project that a filtered install skipped has no rig package', async () => {
    const fixture: IFixture = await createFixtureAsync(false, 'rig');
    const rigFolder: string = path.join(fixture.repoRoot, 'projects/a/node_modules/fixture-rig');
    const installedRigFolder: string = `${rigFolder}-installed`;
    const stderr: string[] = [];
    const stderrWrite: jest.SpyInstance = jest
      .spyOn(process.stderr, 'write')
      .mockImplementation((chunk: string | Uint8Array) => stderr.push(chunk.toString()) > 0);
    const expectFallbackAsync = async (requestId: string): Promise<void> => {
      stderr.length = 0;
      const rejected: ITerminalExchange = await runAsync(fixture, requestId, ['build', '--only', 'c']);
      expect(rejected.terminal).toMatchObject({
        kind: 'requestRejected',
        payload: {
          code: 'unsupported',
          message:
            `The daemon could not load the configuration of project "a": Cannot find module ` +
            `'fixture-rig/package.json' from '${path.join(fixture.repoRoot, 'projects/a')}' ` +
            '(the daemon loads every project, so it needs a full "rush install")'
        }
      });
      expect(stderr.join('')).toContain(
        `Warning: Rush could not load the configuration of project "a": Cannot find module 'fixture-rig/package.json'`
      );
    };
    try {
      fs.renameSync(rigFolder, installedRigFolder);
      await expectFallbackAsync('unbound');
      expect(fixture.session.operationGraph).toBeUndefined();

      fs.renameSync(installedRigFolder, rigFolder);
      const installed: ITerminalExchange = await runAsync(fixture, 'installed', ['build', '--only', 'c']);
      expect(installed.terminal).toMatchObject({ kind: 'requestResult', payload: { exitCode: 0 } });

      // Removing an installed package changes no watched file, but the next request must not reuse the graph.
      fs.renameSync(rigFolder, installedRigFolder);
      await expectFallbackAsync('uninstalled');
      fs.renameSync(installedRigFolder, rigFolder);
      const reinstalled: ITerminalExchange = await runAsync(fixture, 'reinstalled', ['build', '--only', 'c']);
      expect(reinstalled.terminal).toMatchObject({ kind: 'requestResult', payload: { exitCode: 0 } });
      expect(runs(fixture)).toEqual(['c:one:']);
    } finally {
      stderrWrite.mockRestore();
      await fixture[Symbol.asyncDispose]();
    }
  });

  it('rejects a missing project dependency file with the native instruction as the last line', async () => {
    const fixture: IFixture = await createFixtureAsync(false, 'direct', { pnpm: true });
    // As Rush builds the path: the project's temp folder, then a slash and the file name
    const dependencyFile: string = `${path.join(fixture.repoRoot, 'projects/c/.rush/temp')}/shrinkwrap-deps.json`;
    const instruction: string =
      `A project dependency file (${dependencyFile}) is missing. ` +
      'You may need to run "rush install" or "rush update".';
    const expectRejectedAsync = async (requestId: string): Promise<void> => {
      const { terminal } = await runAsync(fixture, requestId, ['build', '--only', 'a']);
      expect(terminal).toMatchObject({ kind: 'requestRejected', payload: { code: 'routingFailed' } });
      const { message } = (terminal as { payload: { message: string } }).payload;
      expect(message.split('\n').pop()).toBe(instruction);
    };
    try {
      fs.rmSync(dependencyFile);
      await expectRejectedAsync('cold');
      expect(fixture.session.operationGraph).toBeUndefined();

      fs.writeFileSync(dependencyFile, '{}');
      const initial: ITerminalExchange = await runAsync(fixture, 'initial', ['build', '--only', 'a']);
      expect(initial.terminal).toMatchObject({ kind: 'requestResult', payload: { exitCode: 0 } });
      fs.rmSync(dependencyFile);
      await expectRejectedAsync('warm');

      fs.writeFileSync(dependencyFile, '{}');
      const restored: ITerminalExchange = await runAsync(fixture, 'restored', ['build', '--only', 'a']);
      expect(restored.terminal).toMatchObject({ kind: 'requestResult', payload: { exitCode: 0 } });

      // A project added before "rush install" has no dependency file, so in-process Rush cannot hash the repo
      // state either. Its missing rig package must not hide that instruction.
      fs.rmSync(dependencyFile);
      fs.rmSync(path.join(fixture.repoRoot, 'projects/c/config/rush-project.json'));
      fs.writeFileSync(
        path.join(fixture.repoRoot, 'projects/c/config/rig.json'),
        '{"rigPackageName":"uninstalled-rig"}'
      );
      await expectRejectedAsync('added');
      expect(runs(fixture)).toEqual(['a:one:']);
    } finally {
      await fixture[Symbol.asyncDispose]();
    }
  });
});
