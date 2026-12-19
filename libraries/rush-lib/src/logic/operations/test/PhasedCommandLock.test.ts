// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import * as path from 'node:path';

import { Async, FileSystem, LockFile } from '@rushstack/node-core-library';

import type { IOperationGraph } from '../IOperationGraph';
import {
  beginPhasedExecutionAsync,
  hasActivePhasedCommandAsync,
  setPhasedCommandEnvironment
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
    jest.replaceProperty(process, 'env', { ...environment, INIT_CWD: folder });
  }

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
