// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

jest.mock('chokidar', () => ({
  ...jest.requireActual<typeof import('chokidar')>('chokidar'),
  watch: jest.fn()
}));

import * as path from 'node:path';

import * as chokidar from 'chokidar';
import { FileSystem, Path } from '@rushstack/node-core-library';

import { TypingsGenerator } from '../TypingsGenerator';

const SOURCE_FOLDER: string = Path.convertToSlashes(path.resolve(__dirname, '../../src/test/fixtures/maps'));
const OUTPUT_FOLDER: string = Path.convertToSlashes(path.resolve(__dirname, '../../temp/map-cleanup-tests'));
const INPUT: string = 'nested/example.asset';

describe('TypingsGenerator declaration-map cleanup', () => {
  beforeEach(async () => {
    await FileSystem.ensureEmptyFolderAsync(OUTPUT_FOLDER);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  afterAll(async () => {
    await FileSystem.deleteFolderAsync(OUTPUT_FOLDER);
  });

  it.each([
    { withMappings: true, typingsFileSuffix: '' },
    { withMappings: false, typingsFileSuffix: '' },
    { withMappings: true, typingsFileSuffix: '.sized' }
  ])(
    'removes maps with declarations on unlink (parser mappings=$withMappings, suffix="$typingsFileSuffix")',
    async ({ withMappings, typingsFileSuffix }) => {
      const folders: string[] = [`${OUTPUT_FOLDER}/primary`, `${OUTPUT_FOLDER}/secondary`];
      const generator: TypingsGenerator = new TypingsGenerator({
        srcFolder: SOURCE_FOLDER,
        generatedTsFolder: folders[0],
        secondaryGeneratedTsFolders: [folders[1]],
        fileExtensions: ['.asset'],
        typingsFileSuffix,
        generateDeclarationMaps: true,
        parseAndGenerateTypings: () => ({
          typingsData: 'export {};',
          declarationMappings: withMappings
            ? [{ generatedLine: 0, generatedColumn: 0, sourcePosition: { line: 0, column: 0 } }]
            : undefined
        })
      });
      await generator.generateTypingsAsync([INPUT]);
      for (const folder of folders) {
        await expect(FileSystem.existsAsync(`${folder}/${INPUT}${typingsFileSuffix}.d.ts.map`)).resolves.toBe(
          withMappings
        );
      }

      const watcher: chokidar.FSWatcher = new chokidar.FSWatcher();
      let started!: () => void;
      const ready: Promise<void> = new Promise((resolve) => {
        started = resolve;
      });
      jest.mocked(chokidar.watch).mockImplementationOnce(() => {
        started();
        return watcher;
      });
      const operation: Promise<void> = generator.runWatcherAsync();
      await ready;
      try {
        const unlink = watcher.listeners('unlink')[0] as (input: string) => Promise<void>;
        await unlink(INPUT);
        for (const folder of folders) {
          await expect(FileSystem.existsAsync(`${folder}/${INPUT}${typingsFileSuffix}.d.ts`)).resolves.toBe(
            false
          );
          await expect(
            FileSystem.existsAsync(`${folder}/${INPUT}${typingsFileSuffix}.d.ts.map`)
          ).resolves.toBe(false);
        }
      } finally {
        const stopped: Promise<void> = expect(operation).rejects.toThrow('Test watcher stop');
        watcher.emit('error', new Error('Test watcher stop'));
        await stopped;
        await watcher.close();
      }
    }
  );
});
