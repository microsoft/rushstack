// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import * as path from 'node:path';

import { Async, FileSystem, LockFile } from '@rushstack/node-core-library';

import type { IPhasedCommandEngine } from '../../../api/PhasedCommandEngine';
import type { IOperationGraph } from '../IOperationGraph';
import { PhasedCommandEngineExecution } from '../PhasedCommandEngineExecution';
import {
  beginPhasedExecutionAsync,
  clearPhasedCommandEnvironment,
  hasActivePhasedCommandAsync,
  setPhasedCommandEnvironment,
  setPhasedCommandTurnEnvironment,
  takePhasedCommandTurnAsync
} from '../PhasedCommandLock';

describe('PhasedCommandLock', () => {
  const folder: string = path.resolve(__dirname, '../../../../temp/test/phased-command-lock');

  beforeEach(async () => {
    await FileSystem.ensureEmptyFolderAsync(folder);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  function useEnvironment(environment: NodeJS.ProcessEnv): void {
    // A nested "npm run" in an operation sets INIT_CWD to its own folder.
    jest.replaceProperty(process, 'env', { ...environment, INIT_CWD: `${folder}/project` });
  }

  it.each(['succeeds', 'fails'])(
    'waits for a pending lease before disposing the engine when proof acquisition %s',
    async (outcome) => {
      const events: string[] = [];
      const engine = {
        operationGraph: Object.create(null),
        async [Symbol.asyncDispose]() {
          events.push('engine disposed');
        }
      } as IPhasedCommandEngine;
      const execution = new PhasedCommandEngineExecution(engine, folder);
      const [blocked, proceed] = Async.getSignal();
      const acquire = LockFile.acquireAsync.bind(LockFile);
      jest.spyOn(LockFile, 'acquireAsync').mockImplementationOnce(async (...args) => {
        await blocked;
        events.push('proof attempted');
        if (outcome === 'fails') throw new Error('proof unavailable');
        return await acquire(...args);
      });

      const pendingLease = execution.acquireExecutionLeaseAsync();
      const disposal = execution[Symbol.asyncDispose]();
      await expect(execution.acquireExecutionLeaseAsync()).rejects.toThrow('being disposed');
      proceed();
      if (outcome === 'fails') {
        await expect(pendingLease).rejects.toThrow('proof unavailable');
      } else {
        const lease = await pendingLease;
        events.push('releasing lease');
        await lease[Symbol.asyncDispose]();
      }
      await disposal;
      expect(events).toEqual(
        outcome === 'fails'
          ? ['proof attempted', 'engine disposed']
          : ['proof attempted', 'releasing lease', 'engine disposed']
      );
      const nextOwner = LockFile.tryAcquire(folder, 'rush');
      expect(nextOwner).toBeDefined();
      nextOwner?.release();
    }
  );

  it('reports a failure to release the process lock together with the failure to start the lease', async () => {
    const engine = {
      operationGraph: Object.create(null),
      async [Symbol.asyncDispose]() {}
    } as IPhasedCommandEngine;
    const execution = new PhasedCommandEngineExecution(engine, folder);
    jest.spyOn(LockFile, 'tryAcquire').mockReturnValueOnce({
      dirtyWhenAcquired: false,
      release: () => {
        throw new Error('release failed');
      }
    } as unknown as LockFile);
    jest.spyOn(LockFile, 'acquireAsync').mockRejectedValueOnce(new Error('proof unavailable'));

    const error: unknown = await execution.acquireExecutionLeaseAsync().catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(AggregateError);
    expect((error as AggregateError).errors.map((cause: Error) => cause.message)).toEqual([
      expect.stringContaining('proof unavailable'),
      'release failed'
    ]);
  });

  it('lets persistent workers from an earlier lease of the same graph pack only during a lease', async () => {
    const graph: IOperationGraph = Object.create(null);
    const endFirstLease: () => void = await beginPhasedExecutionAsync(graph, folder);
    const worker: NodeJS.ProcessEnv = {};
    setPhasedCommandEnvironment(graph, folder, worker);
    useEnvironment(worker);
    expect(await hasActivePhasedCommandAsync(folder)).toBe(true);
    endFirstLease();
    expect(await hasActivePhasedCommandAsync(folder)).toBe(false);

    const endSecondLease: () => void = await beginPhasedExecutionAsync(graph, folder);
    try {
      expect(await hasActivePhasedCommandAsync(folder)).toBe(true);
      const otherGraph: NodeJS.ProcessEnv = {};
      setPhasedCommandEnvironment(Object.create(null), folder, otherGraph);
      expect(otherGraph).toEqual({});
    } finally {
      endSecondLease();
    }
    expect(await hasActivePhasedCommandAsync(folder)).toBe(false);
  });

  it('makes the packs of a command that runs alongside other Rush commands take turns', async () => {
    const graph: IOperationGraph = Object.create(null);
    const operation: NodeJS.ProcessEnv = {};
    setPhasedCommandTurnEnvironment(graph, operation);
    expect(operation).toEqual({
      _RUSH_PHASED_COMMAND_TURN_ID: expect.stringMatching(new RegExp(`^${process.pid}-[a-f0-9-]{36}$`))
    });
    useEnvironment({ ...operation, _RUSH_PHASED_COMMAND_LOCK_FOLDER: folder });
    // Without the repository lock, the command has no proof that would let its packs share it.
    expect(await hasActivePhasedCommandAsync(folder)).toBe(false);

    const endTurn: (() => void) | undefined = await takePhasedCommandTurnAsync(folder);
    expect(endTurn).toBeDefined();
    let endNextTurn: (() => void) | undefined;
    const nextTurn: Promise<void> = takePhasedCommandTurnAsync(folder).then((end) => {
      endNextTurn = end;
    });
    await Async.sleepAsync(300);
    expect(endNextTurn).toBeUndefined();
    endTurn!();
    await nextTurn;
    expect(endNextTurn).toBeDefined();

    // Each command has its own turns.
    const otherOperation: NodeJS.ProcessEnv = {};
    setPhasedCommandTurnEnvironment(Object.create(null), otherOperation);
    process.env._RUSH_PHASED_COMMAND_TURN_ID = otherOperation._RUSH_PHASED_COMMAND_TURN_ID;
    (await takePhasedCommandTurnAsync(folder))!();
    process.env._RUSH_PHASED_COMMAND_TURN_ID = 'id';
    expect(await takePhasedCommandTurnAsync(folder)).toBeUndefined();
    endNextTurn!();

    // A command that holds the lock and runs in such an operation gives its own operations its proof instead.
    const nestedGraph: IOperationGraph = Object.create(null);
    const endExecution: () => void = await beginPhasedExecutionAsync(nestedGraph, folder);
    try {
      const nested: NodeJS.ProcessEnv = { ...operation };
      setPhasedCommandEnvironment(nestedGraph, folder, nested);
      expect(nested).toEqual({
        _RUSH_PHASED_COMMAND_LOCK_FOLDER: folder,
        _RUSH_PHASED_COMMAND_LOCK_ID: expect.stringMatching(new RegExp(`^${process.pid}-[a-f0-9-]{36}$`))
      });
    } finally {
      endExecution();
    }

    // For example, PNPM's lifecycle scripts must not wait for the turn of the pack that runs them.
    const child: NodeJS.ProcessEnv = { ...operation, PATH: 'bin' };
    clearPhasedCommandEnvironment(child);
    expect(child).toEqual({ PATH: 'bin' });
  });

  it('does not accept a proof that another check briefly holds after its owner abandoned it', async () => {
    const id: string = `${process.pid}-867d3311-0602-46df-8acc-bc2a53dc00a9`;
    await FileSystem.writeFileAsync(LockFile.getLockFilePath(folder, `rush-pack-${id}`, process.pid), '');
    const otherCheck: LockFile = LockFile.tryAcquire(folder, `rush-pack-probe-${id}`)!;
    const abandoned: LockFile = LockFile.tryAcquire(folder, `rush-pack-${id}`)!;
    useEnvironment({ _RUSH_PHASED_COMMAND_LOCK_FOLDER: folder, _RUSH_PHASED_COMMAND_LOCK_ID: id });
    const result: Promise<boolean> = hasActivePhasedCommandAsync(folder);
    await Async.sleepAsync(300);
    abandoned.release();
    otherCheck.release();
    expect(await result).toBe(false);
  });
});
