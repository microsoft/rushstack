// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import type { Worker } from 'node:worker_threads';

import { WorkerPool } from '../WorkerPool';

describe(WorkerPool.name, () => {
  it('Shuts down the idle workers and reports the first error after a worker crashes', async () => {
    let destroyedCount: number = 0;
    const pool: WorkerPool = new WorkerPool({
      id: 'test',
      maxWorkers: 2,
      onWorkerDestroyed: () => {
        destroyedCount++;
      },
      workerScriptPath: require.resolve('./testWorker')
    });

    const crashingWorker: Worker = await pool.checkoutWorkerAsync(true);
    const idleWorker: Worker = await pool.checkoutWorkerAsync(true);
    pool.checkinWorker(idleWorker);

    const crashPromise: Promise<void> = new Promise((resolve) => {
      crashingWorker.once('exit', () => resolve());
    });
    crashingWorker.postMessage('The worker crashed');
    await crashPromise;

    const finishPromise: Promise<void> = pool.finishAsync();
    // Resetting the pool while it shuts down must not hide the error
    pool.reset();
    await expect(finishPromise).rejects.toThrow('The worker crashed');
    expect(pool.getLiveCount()).toBe(0);
    expect(destroyedCount).toBe(2);
  });
});
