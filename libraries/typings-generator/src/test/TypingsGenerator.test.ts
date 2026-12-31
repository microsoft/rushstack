// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import * as path from 'node:path';

import { FileSystem, JsonFile, Path } from '@rushstack/node-core-library';
import { StringBufferTerminalProvider, Terminal } from '@rushstack/terminal';

import { TypingsGenerator } from '../TypingsGenerator';
import { StringValuesTypingsGenerator } from '../StringValuesTypingsGenerator';

const SOURCE_FOLDER: string = Path.convertToSlashes(
  path.resolve(__dirname, '../../src/test/fixtures/typings')
);
const OUTPUT_FOLDER: string = Path.convertToSlashes(path.resolve(__dirname, '../../temp/suffix-tests'));
const INPUT: string = 'nested/diagram.svg';

describe('TypingsGenerator filename suffix', () => {
  beforeEach(async () => {
    await FileSystem.ensureEmptyFolderAsync(OUTPUT_FOLDER);
  });

  afterAll(async () => {
    await FileSystem.deleteFolderAsync(OUTPUT_FOLDER);
  });

  it('emits independent declarations in mirrored primary and secondary folders from the real input', async () => {
    const provider: StringBufferTerminalProvider = new StringBufferTerminalProvider();
    const terminal: Terminal = new Terminal(provider);
    const generatedTsFolder: string = `${OUTPUT_FOLDER}/primary`;
    const secondaryGeneratedTsFolders: string[] = [`${OUTPUT_FOLDER}/secondary`];
    const options = {
      srcFolder: SOURCE_FOLDER,
      generatedTsFolder,
      secondaryGeneratedTsFolders,
      fileExtensions: ['.svg'],
      terminal
    };
    const url: TypingsGenerator = new TypingsGenerator({
      ...options,
      parseAndGenerateTypings: () => 'declare const image: string;\nexport default image;'
    });
    const sized: TypingsGenerator = new TypingsGenerator({
      ...options,
      typingsFileSuffix: '.sized',
      generateDeclarationMaps: true,
      parseAndGenerateTypings: (contents, absolutePath, relativePath) => {
        expect(contents).toContain('<svg');
        expect(Path.convertToSlashes(absolutePath)).toBe(`${SOURCE_FOLDER}/${INPUT}`);
        expect(relativePath).toBe(INPUT);
        return {
          typingsData:
            'declare const image: { src: string; width: number; height: number; };\nexport default image;',
          declarationMappings: [
            { generatedLine: 0, generatedColumn: 14, sourcePosition: { line: 0, column: 0 } }
          ]
        };
      }
    });
    await url.generateTypingsAsync();
    await sized.generateTypingsAsync();
    expect(sized.getOutputFilePaths(INPUT)).toEqual([
      `${generatedTsFolder}/${INPUT}.sized.d.ts`,
      `${secondaryGeneratedTsFolders[0]}/${INPUT}.sized.d.ts`,
      `${generatedTsFolder}/${INPUT}.sized.d.ts.map`,
      `${secondaryGeneratedTsFolders[0]}/${INPUT}.sized.d.ts.map`
    ]);
    for (const folder of [generatedTsFolder, ...secondaryGeneratedTsFolders]) {
      await expect(FileSystem.readFileAsync(`${folder}/${INPUT}.d.ts`)).resolves.toContain('image: string');
      await expect(FileSystem.readFileAsync(`${folder}/${INPUT}.sized.d.ts`)).resolves.toContain(
        'width: number'
      );
      const map: { file: string; sources: string[] } = await JsonFile.loadAsync(
        `${folder}/${INPUT}.sized.d.ts.map`
      );
      expect(map.file).toBe('diagram.svg.sized.d.ts');
      expect(Path.convertToSlashes(path.resolve(`${folder}/nested`, map.sources[0]))).toBe(
        `${SOURCE_FOLDER}/${INPUT}`
      );
    }

    expect(provider.getAllOutput(true)).toEqual({});
  });

  it('supports suffixed declarations through StringValuesTypingsGenerator', async () => {
    const generator: StringValuesTypingsGenerator = new StringValuesTypingsGenerator({
      srcFolder: SOURCE_FOLDER,
      generatedTsFolder: `${OUTPUT_FOLDER}/strings`,
      fileExtensions: ['.svg'],
      typingsFileSuffix: '.names',
      parseAndGenerateTypings: () => ({ typings: [{ exportName: 'image' }] })
    });
    await generator.generateTypingsAsync([INPUT]);
    await expect(FileSystem.readFileAsync(`${OUTPUT_FOLDER}/strings/${INPUT}.names.d.ts`)).resolves.toContain(
      'export declare const image: string'
    );
  });

  it.each(['../escape', '\\other', '?sized', ':sized', '\n', '\u2028.sized', '\u2029.sized'])(
    'rejects nonportable filename suffix %j before emission',
    (typingsFileSuffix) => {
      expect(
        () =>
          new TypingsGenerator({
            srcFolder: SOURCE_FOLDER,
            generatedTsFolder: OUTPUT_FOLDER,
            fileExtensions: ['.svg'],
            typingsFileSuffix,
            parseAndGenerateTypings: () => 'export {};'
          })
      ).toThrow('typingsFileSuffix');
    }
  );
});
