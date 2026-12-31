// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import type { IMinifierConnection, IModuleMinificationRequest, IModuleMinificationResult } from '../types';

let terserVersion: string = '1.0.0';
jest.mock('terser/package.json', () => {
  return {
    get version(): string {
      return terserVersion;
    }
  };
});

describe('WorkerPoolMinifier', () => {
  it('Includes terserOptions in config hash', async () => {
    const { WorkerPoolMinifier } = await import('../WorkerPoolMinifier');
    // eslint-disable-next-line @typescript-eslint/no-redeclare
    type WorkerPoolMinifier = typeof WorkerPoolMinifier.prototype;

    const minifier1: WorkerPoolMinifier = new WorkerPoolMinifier({
      terserOptions: {
        ecma: 5
      }
    });
    const minifier2: WorkerPoolMinifier = new WorkerPoolMinifier({
      terserOptions: {
        ecma: 2015
      }
    });

    const connection1: IMinifierConnection = await minifier1.connectAsync();
    await connection1.disconnectAsync();
    const connection2: IMinifierConnection = await minifier2.connectAsync();
    await connection2.disconnectAsync();

    expect(connection1.configHash).toMatchSnapshot('ecma5');
    expect(connection2.configHash).toMatchSnapshot('ecma2015');
    expect(connection1.configHash !== connection2.configHash);
  });

  it('Includes terser package version in config hash', async () => {
    const { WorkerPoolMinifier } = await import('../WorkerPoolMinifier');
    // eslint-disable-next-line @typescript-eslint/no-redeclare
    type WorkerPoolMinifier = typeof WorkerPoolMinifier.prototype;

    terserVersion = '5.9.1';
    const minifier1: WorkerPoolMinifier = new WorkerPoolMinifier({});
    terserVersion = '5.16.2';
    const minifier2: WorkerPoolMinifier = new WorkerPoolMinifier({});

    const connection1: IMinifierConnection = await minifier1.connectAsync();
    await connection1.disconnectAsync();
    const connection2: IMinifierConnection = await minifier2.connectAsync();
    await connection2.disconnectAsync();

    expect(connection1.configHash).toMatchSnapshot('terser-5.9.1');
    expect(connection2.configHash).toMatchSnapshot('terser-5.16.1');
    expect(connection1.configHash !== connection2.configHash);
  });

  it('Reports an error if a worker crashes while processing a request', async () => {
    const { WorkerPoolMinifier } = await import('../WorkerPoolMinifier');
    // eslint-disable-next-line @typescript-eslint/no-redeclare
    type WorkerPoolMinifier = typeof WorkerPoolMinifier.prototype;

    const minifier: WorkerPoolMinifier = new WorkerPoolMinifier({
      maxThreads: 1,
      workerResourceLimits: { maxOldGenerationSizeMb: 40 }
    });
    const request: IModuleMinificationRequest = {
      hash: 'large',
      // Needs far more memory than the limit
      code: 'exports.f = function (a, b) { return a + b; };\n'.repeat(50000),
      nameForMap: undefined,
      externals: undefined
    };

    // The second round checks that the same code can be submitted again, as in watch mode
    for (let round: number = 0; round < 2; round++) {
      const connection: IMinifierConnection = await minifier.connectAsync();
      const result: IModuleMinificationResult = await new Promise((resolve) => {
        minifier.minify(request, resolve);
      });
      expect(result.error).toMatchObject({ code: 'ERR_WORKER_OUT_OF_MEMORY' });
      await expect(connection.disconnectAsync()).rejects.toBe(result.error);
    }
  }, 30000);
});
