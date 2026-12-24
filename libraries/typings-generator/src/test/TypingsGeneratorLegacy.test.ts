// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import * as path from 'node:path';

import { FileSystem, Path } from '@rushstack/node-core-library';

import { TypingsGenerator } from '../TypingsGenerator';

const SOURCE_FOLDER: string = Path.convertToSlashes(
  path.resolve(__dirname, '../../src/test/fixtures/legacy')
);
const OUTPUT_FOLDER: string = Path.convertToSlashes(path.resolve(__dirname, '../../temp/legacy-batch-tests'));
const INPUT: string = 'nested/example.asset';

describe('TypingsGenerator existing batch behavior', () => {
  beforeEach(async () => {
    await FileSystem.ensureEmptyFolderAsync(OUTPUT_FOLDER);
  });

  afterAll(async () => {
    await FileSystem.deleteFolderAsync(OUTPUT_FOLDER);
  });

  it('performs discovery for both omitted and empty input batches', async () => {
    const calls: string[] = [];
    const generator: TypingsGenerator = new TypingsGenerator({
      srcFolder: SOURCE_FOLDER,
      generatedTsFolder: OUTPUT_FOLDER,
      fileExtensions: ['.asset'],
      parseAndGenerateTypings: (contents, file, relativePath) => {
        calls.push(relativePath);
        return 'export {};';
      }
    });
    await generator.generateTypingsAsync();
    await generator.generateTypingsAsync([]);
    expect(calls).toEqual([INPUT, INPUT]);
    await expect(FileSystem.existsAsync(`${OUTPUT_FOLDER}/${INPUT}.d.ts`)).resolves.toBe(true);
  });

  it('does not erase shared-folder files or existing declarations when the parser skips', async () => {
    const declaration: string = `${OUTPUT_FOLDER}/${INPUT}.d.ts`;
    const unrelated: string = `${OUTPUT_FOLDER}/another-generator.d.ts`;
    await FileSystem.writeFileAsync(declaration, 'existing declaration', { ensureFolderExists: true });
    await FileSystem.writeFileAsync(unrelated, 'another generator owns this file');
    const generator: TypingsGenerator = new TypingsGenerator({
      srcFolder: SOURCE_FOLDER,
      generatedTsFolder: OUTPUT_FOLDER,
      fileExtensions: ['.asset'],
      parseAndGenerateTypings: () => undefined
    });
    await generator.generateTypingsAsync([INPUT]);
    await expect(FileSystem.readFileAsync(declaration)).resolves.toBe('existing declaration');
    await expect(FileSystem.readFileAsync(unrelated)).resolves.toBe('another generator owns this file');
  });
});
