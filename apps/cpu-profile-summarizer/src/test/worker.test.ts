// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Worker } from 'node:worker_threads';

import type { IMessageFromWorker } from '../protocol';
import type { ICpuProfile } from '../types';

const PROFILE: ICpuProfile = {
  nodes: [
    {
      id: 1,
      callFrame: {
        functionName: 'main',
        scriptId: '1',
        url: 'file:///main.js',
        lineNumber: 1,
        columnNumber: 2
      },
      hitCount: 1
    }
  ],
  startTime: 0,
  endTime: 100,
  samples: [1],
  timeDeltas: [100]
};

describe('worker', () => {
  let tempFolder: string;
  let worker: Worker;

  beforeEach(() => {
    tempFolder = fs.mkdtempSync(path.join(os.tmpdir(), 'cpu-profile-summarizer-'));
    worker = new Worker(path.resolve(__dirname, '../worker.js'));
  });

  afterEach(async () => {
    await worker.terminate();
    fs.rmSync(tempFolder, { recursive: true });
  });

  async function processAsync(contents: string): Promise<IMessageFromWorker> {
    const file: string = path.join(tempFolder, 'test.cpuprofile');
    fs.writeFileSync(file, contents);
    const response: Promise<IMessageFromWorker[]> = once(worker, 'message');
    worker.postMessage(file);
    const [message] = await response;
    expect(message.file).toBe(file);
    return message;
  }

  it('reports a truncated profile as an error and keeps processing', async () => {
    const contents: string = JSON.stringify(PROFILE);

    const failure: IMessageFromWorker = await processAsync(contents.slice(0, -10));
    expect(failure.type).toBe('error');
    expect(failure.data).toContain('SyntaxError');

    const success: IMessageFromWorker = await processAsync(contents);
    expect(success.type).toBe('success');
    expect(Array.from((success.data as Map<string, unknown>).values())).toMatchObject([
      { functionName: 'main', url: 'file:///main.js', lineNumber: 1, columnNumber: 2 }
    ]);
  });
});
