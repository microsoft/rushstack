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

describe('TypingsGenerator batch behavior', () => {
  beforeEach(async () => {
    await FileSystem.ensureEmptyFolderAsync(OUTPUT_FOLDER);
  });

  afterEach(() => {
    jest.restoreAllMocks();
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

  it('does nothing for an explicitly empty file batch while legacy empty batches still discover inputs', async () => {
    const parse: jest.Mock = jest.fn(() => 'export {};');
    const generator: TypingsGenerator = new TypingsGenerator({
      srcFolder: SOURCE_FOLDER,
      generatedTsFolder: OUTPUT_FOLDER,
      fileExtensions: ['.asset'],
      parseAndGenerateTypings: parse
    });
    const read: jest.SpyInstance = jest.spyOn(FileSystem, 'readFileAsync');
    const write: jest.SpyInstance = jest.spyOn(FileSystem, 'writeFileAsync');
    await generator.generateTypingsForFilesAsync([]);
    expect(parse).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
    await generator.generateTypingsAsync([]);
    expect(parse).toHaveBeenCalledTimes(1);
  });

  it('processes a readonly explicit batch without discovery or ignore-glob filtering', async () => {
    const calls: string[] = [];
    const generator: TypingsGenerator = new TypingsGenerator({
      srcFolder: SOURCE_FOLDER,
      generatedTsFolder: OUTPUT_FOLDER,
      fileExtensions: ['.asset'],
      globsToIgnore: ['**/*'],
      parseAndGenerateTypings: (contents, file, relativePath) => {
        calls.push(relativePath);
        return 'export {};';
      }
    });
    const files: readonly string[] = [INPUT];
    await generator.generateTypingsForFilesAsync(files);
    expect(calls).toEqual([INPUT]);
    await expect(FileSystem.existsAsync(`${OUTPUT_FOLDER}/${INPUT}.d.ts`)).resolves.toBe(true);
  });

  it('retains registered-consumer reprocessing for explicit file batches', async () => {
    const calls: string[] = [];
    const generator: TypingsGenerator<false> = new TypingsGenerator<false>({
      srcFolder: SOURCE_FOLDER,
      generatedTsFolder: OUTPUT_FOLDER,
      fileExtensions: ['.asset'],
      readFile: (): false => false,
      parseAndGenerateTypings: (contents: false, file: string, input: string) => {
        calls.push(input);
        if (input === INPUT) {
          generator.registerDependency(file, 'dependency.asset');
        }

        return 'export {};';
      }
    });
    await generator.generateTypingsForFilesAsync([INPUT]);
    calls.length = 0;
    await generator.generateTypingsForFilesAsync(['dependency.asset']);
    expect(calls.sort()).toEqual([INPUT, 'dependency.asset'].sort());
  });

  it('rejects absolute file paths before invoking any parser', async () => {
    const parse: jest.Mock = jest.fn(() => 'export {};');
    const generator: TypingsGenerator = new TypingsGenerator({
      srcFolder: SOURCE_FOLDER,
      generatedTsFolder: OUTPUT_FOLDER,
      fileExtensions: ['.asset'],
      parseAndGenerateTypings: parse
    });
    await expect(
      generator.generateTypingsForFilesAsync([INPUT, `${SOURCE_FOLDER}/${INPUT}`])
    ).rejects.toThrow('must be relative');
    expect(parse).not.toHaveBeenCalled();
  });
});
