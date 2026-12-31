// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

jest.mock('chokidar', () => ({
  ...jest.requireActual<typeof import('chokidar')>('chokidar'),
  watch: jest.fn()
}));

import * as path from 'node:path';

import * as chokidar from 'chokidar';
import { FileSystem, Path } from '@rushstack/node-core-library';
import { StringBufferTerminalProvider, Terminal } from '@rushstack/terminal';

import { TypingsGenerator } from '../TypingsGenerator';

const SOURCE_FOLDER: string = Path.convertToSlashes(path.resolve(__dirname, '../../src/test/fixtures'));
const OUTPUT_FOLDER: string = Path.convertToSlashes(path.resolve(__dirname, '../../temp/watcher-tests'));
const FIRST: string = 'legacy/nested/example.asset';
const SECOND: string = 'maps/nested/example.asset';

describe('TypingsGenerator standalone watcher', () => {
  beforeEach(async () => {
    await FileSystem.ensureEmptyFolderAsync(OUTPUT_FOLDER);
    jest.spyOn(FileSystem, 'writeFileAsync').mockResolvedValue(undefined);
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  afterAll(async () => {
    await FileSystem.deleteFolderAsync(OUTPUT_FOLDER);
  });

  async function startAsync(generator: TypingsGenerator<false>): Promise<{
    watcher: chokidar.FSWatcher;
    operation: Promise<void>;
  }> {
    const watcher: chokidar.FSWatcher = new chokidar.FSWatcher();
    const ready: Promise<void> = new Promise((resolve) => {
      jest.mocked(chokidar.watch).mockImplementationOnce(() => {
        resolve();
        return watcher;
      });
    });
    const operation: Promise<void> = generator.runWatcherAsync();
    await ready;
    return { watcher, operation };
  }

  async function stopAsync(watcher: chokidar.FSWatcher, operation: Promise<void>): Promise<void> {
    const stopped: Promise<void> = expect(operation).rejects.toThrow('Test watcher stop');
    watcher.emit('error', new Error('Test watcher stop'));
    await stopped;
    await watcher.close();
  }

  it('waits 100 ms after the latest event and processes a change burst only once', async () => {
    jest.useFakeTimers();
    const calls: string[] = [];
    const generator: TypingsGenerator<false> = new TypingsGenerator<false>({
      srcFolder: SOURCE_FOLDER,
      generatedTsFolder: OUTPUT_FOLDER,
      fileExtensions: ['.asset'],
      readFile: (): false => false,
      parseAndGenerateTypings: (contents: false, file: string, input: string) => {
        calls.push(input);
        return 'export {};';
      }
    });
    const { watcher, operation } = await startAsync(generator);
    try {
      watcher.emit('change', FIRST);
      await jest.advanceTimersByTimeAsync(50);
      watcher.emit('change', SECOND);
      await jest.advanceTimersByTimeAsync(99);
      expect(calls).toEqual([]);
      await jest.advanceTimersByTimeAsync(1);
      expect(calls.sort()).toEqual([FIRST, SECOND].sort());
      await jest.advanceTimersByTimeAsync(100);
      expect(calls).toHaveLength(2);
    } finally {
      await stopAsync(watcher, operation);
    }
  });

  it.each(['enumeration', 'deletion'])('contains and logs unlink %s failures', async (failure) => {
    const error: Error = new Error(`${failure} failed`);
    const terminal: Terminal = new Terminal(new StringBufferTerminalProvider());
    const logs: jest.SpyInstance = jest.spyOn(terminal, 'writeError');
    const generator: TypingsGenerator<false> = new TypingsGenerator<false>({
      srcFolder: SOURCE_FOLDER,
      generatedTsFolder: OUTPUT_FOLDER,
      fileExtensions: ['.asset'],
      readFile: (): false => false,
      parseAndGenerateTypings: () => 'export {};',
      getAdditionalOutputFiles:
        failure === 'enumeration'
          ? () => {
              throw error;
            }
          : undefined,
      terminal
    });
    if (failure === 'deletion') {
      jest.spyOn(FileSystem, 'deleteFileAsync').mockRejectedValueOnce(error);
    }

    const { watcher, operation } = await startAsync(generator);
    try {
      const unlink = watcher.listeners('unlink')[0] as (input: string) => Promise<void>;
      await expect(unlink(FIRST)).resolves.toBeUndefined();
      expect(logs).toHaveBeenCalledWith(expect.stringContaining(FIRST));
      expect(logs).toHaveBeenCalledWith(expect.stringContaining(error.message));
    } finally {
      await stopAsync(watcher, operation);
    }
  });
});
