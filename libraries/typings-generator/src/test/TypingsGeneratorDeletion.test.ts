// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import * as path from 'node:path';

import { FileSystem, Path } from '@rushstack/node-core-library';

import { TypingsGenerator } from '../TypingsGenerator';

const SOURCE_FOLDER: string = Path.convertToSlashes(path.resolve(__dirname, '../../src/test/fixtures/maps'));
const OUTPUT_FOLDER: string = Path.convertToSlashes(path.resolve(__dirname, '../../temp/deletion-tests'));
const INPUT: string = 'nested/example.asset';

describe('TypingsGenerator explicit deletion', () => {
  beforeEach(async () => {
    await FileSystem.ensureEmptyFolderAsync(OUTPUT_FOLDER);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  afterAll(async () => {
    await FileSystem.deleteFolderAsync(OUTPUT_FOLDER);
  });

  function createGenerator(
    typingsFileSuffix: string = '',
    generateDeclarationMaps: boolean = true
  ): TypingsGenerator {
    return new TypingsGenerator({
      srcFolder: SOURCE_FOLDER,
      generatedTsFolder: `${OUTPUT_FOLDER}/primary`,
      secondaryGeneratedTsFolders: [`${OUTPUT_FOLDER}/secondary`],
      fileExtensions: ['.asset'],
      typingsFileSuffix,
      generateDeclarationMaps,
      getAdditionalOutputFiles: (input) => [`${OUTPUT_FOLDER}/companions/${input}${typingsFileSuffix}.js`],
      // eslint-disable-next-line @typescript-eslint/naming-convention
      parseAndGenerateTypings: async (contents, file, input) => {
        await FileSystem.writeFileAsync(
          `${OUTPUT_FOLDER}/companions/${input}${typingsFileSuffix}.js`,
          'companion',
          {
            ensureFolderExists: true
          }
        );
        return {
          typingsData: 'export {};',
          declarationMappings: [
            { generatedLine: 0, generatedColumn: 0, sourcePosition: { line: 0, column: 0 } }
          ]
        };
      }
    });
  }

  it('deletes suffixed outputs in every folder without touching the other generator or source', async () => {
    const plain: TypingsGenerator = createGenerator();
    const sized: TypingsGenerator = createGenerator('.sized');
    await plain.generateTypingsAsync([INPUT]);
    await sized.generateTypingsAsync([INPUT]);
    const preservedFiles: string[] = [...plain.getOutputFilePaths(INPUT), `${SOURCE_FOLDER}/${INPUT}`];
    const before: string[] = await Promise.all(preservedFiles.map((file) => FileSystem.readFileAsync(file)));
    const removed: readonly string[] = [INPUT.replace(/\//g, '\\')];
    await sized.deleteTypingsAsync(removed);
    await sized.deleteTypingsAsync(removed);
    for (const output of sized.getOutputFilePaths(INPUT)) {
      await expect(FileSystem.existsAsync(output)).resolves.toBe(false);
    }

    await expect(Promise.all(preservedFiles.map((file) => FileSystem.readFileAsync(file)))).resolves.toEqual(
      before
    );
  });

  it('does not enumerate outputs or delete anything for an empty batch', async () => {
    const generator: TypingsGenerator = createGenerator();
    const enumerate: jest.SpyInstance = jest.spyOn(generator, 'getOutputFilePaths');
    const remove: jest.SpyInstance = jest.spyOn(FileSystem, 'deleteFileAsync');
    await generator.deleteTypingsAsync([]);
    expect(enumerate).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();
  });

  it('leaves unenumerated maps alone when declaration maps are disabled', async () => {
    const generator: TypingsGenerator = createGenerator('', false);
    await generator.generateTypingsAsync([INPUT]);
    const map: string = `${OUTPUT_FOLDER}/primary/${INPUT}.d.ts.map`;
    await FileSystem.writeFileAsync(map, 'another generator owns this map');
    await generator.deleteTypingsAsync([INPUT]);
    await expect(FileSystem.readFileAsync(map)).resolves.toBe('another generator owns this map');
  });

  it.each(['../escape.asset', '/absolute.asset', 'C:\\absolute.asset', 'C:relative.asset', '', '.'])(
    'rejects invalid input %j before deleting any supplied output',
    async (invalid) => {
      const remove: jest.SpyInstance = jest.spyOn(FileSystem, 'deleteFileAsync');
      await expect(createGenerator().deleteTypingsAsync([INPUT, invalid])).rejects.toThrow(
        'downward-relative'
      );
      expect(remove).not.toHaveBeenCalled();
    }
  );

  it('rejects with the deletion error instead of reporting success', async () => {
    const error: Error = new Error('Deletion denied');
    jest.spyOn(FileSystem, 'deleteFileAsync').mockRejectedValue(error);
    await expect(createGenerator().deleteTypingsAsync([INPUT])).rejects.toBe(error);
  });
});
