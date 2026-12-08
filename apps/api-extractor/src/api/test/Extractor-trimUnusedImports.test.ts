// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import * as path from 'node:path';
import * as ts from 'typescript';
import { FileSystem, JsonFile } from '@rushstack/node-core-library';

import { Extractor } from '../Extractor';
import { ExtractorConfig } from '../ExtractorConfig';

describe('trimming unused imports', () => {
  const projectFolder: string = path.resolve(__dirname, '../../../temp/test/trim-unused-imports');
  const publicRollup: string = path.join(projectFolder, 'public.d.ts');
  const publicReport: string = path.join(projectFolder, 'example.public.api.md');

  function write(relativePath: string, contents: string): void {
    FileSystem.writeFile(path.join(projectFolder, relativePath), contents, { ensureFolderExists: true });
  }

  beforeAll(() => {
    FileSystem.ensureEmptyFolder(projectFolder);
    for (const [folder, name] of [
      ['.', 'example'],
      ['node_modules/example-types', 'example-types'],
      ['node_modules/example-plugin', 'example-plugin'],
      ['producer/node_modules/example-peer', 'example-peer']
    ]) {
      JsonFile.save(
        { name, version: '1.0.0', types: 'index.d.ts' },
        path.join(projectFolder, folder, 'package.json'),
        {
          ensureFolderExists: true
        }
      );
    }

    write(
      'node_modules/example-types/index.d.ts',
      `
      export interface Id { value: string; }
      export declare enum Mode { A }
      export declare enum OtherMode { B }
    `
    );
    write(
      'node_modules/example-plugin/index.d.ts',
      `
      export interface Codec { encode(input: string): string; }
      declare module 'example-types' { interface Id { codecVersion: number; } }
    `
    );
    write(
      'index.d.ts',
      `
      import type { Id } from 'example-types';
      import type { Codec } from 'example-plugin';
      /** @internal */
      export type _InternalCodec = Codec;
      /** @public */
      export type CodecVersion = Id['codecVersion'];
    `
    );
    write(
      'explicit.d.ts',
      `/// <reference types="example-plugin" preserve="true" />\nexport * from './index';`
    );
    write('producer/node_modules/example-peer/index.d.ts', 'export interface Codec { name: string; }');
    write(
      'producer/index.d.ts',
      `
      import type { Codec } from 'example-peer';
      /** @internal */
      export type _PrivateCodec = Codec;
      /** @public */
      export type Format = 'Codec';
    `
    );
    write(
      'enums.d.ts',
      `
      import { Mode, OtherMode as Alias } from 'example-types';
      /** @internal */
      export type _InternalMode = Mode;
      /** @public */
      export declare const defaultMode = Mode.A;
      /** @public */
      export declare const otherMode = Alias.B;
    `
    );
  });

  afterAll(() => FileSystem.deleteFolder(projectFolder));

  function extract(entryPoint: string, trimUnusedImports?: boolean): void {
    const config: ExtractorConfig = ExtractorConfig.prepare({
      configObject: {
        ...(trimUnusedImports === undefined ? {} : { trimUnusedImports }),
        projectFolder,
        mainEntryPointFilePath: path.join(projectFolder, entryPoint),
        compiler: {
          overrideTsconfig: {
            files: [entryPoint],
            compilerOptions: { module: 'node16', target: 'es2022', types: [] }
          }
        },
        apiReport: {
          enabled: true,
          reportVariants: ['public'],
          reportFolder: projectFolder,
          reportTempFolder: projectFolder
        },
        dtsRollup: { enabled: true, publicTrimmedFilePath: publicRollup }
      },
      configObjectFullPath: undefined,
      packageJsonFullPath: path.join(projectFolder, 'package.json')
    });
    expect(Extractor.invoke(config, { localBuild: true }).succeeded).toBe(true);
  }

  function checkConsumer(source: string): void {
    write('consumer.ts', source);
    // Only the consumer is a root. Producer inputs would bring the augmentation into scope independently.
    const program: ts.Program = ts.createProgram([path.join(projectFolder, 'consumer.ts')], {
      strict: true,
      skipLibCheck: false,
      noEmit: true,
      types: [],
      lib: ['lib.es2022.d.ts'],
      module: ts.ModuleKind.Node16,
      target: ts.ScriptTarget.ES2022
    });
    expect(
      ts
        .getPreEmitDiagnostics(program)
        .map(({ messageText }) => ts.flattenDiagnosticMessageText(messageText, '\n'))
    ).toEqual([]);
  }

  const consumeVersion: string = `import type { CodecVersion } from './public'; export const version: CodecVersion = 1;`;

  it('keeps an implicit augmentation dependency when the option is omitted', () => {
    extract('index.d.ts');
    checkConsumer(consumeVersion);
    expect(FileSystem.readFile(publicReport)).toContain("from 'example-plugin'");
  });

  it('keeps an explicit augmentation dependency without the unused binding when pruning', () => {
    extract('explicit.d.ts', true);
    checkConsumer(consumeVersion);
    for (const output of [publicRollup, publicReport]) {
      expect(FileSystem.readFile(output)).not.toContain("from 'example-plugin'");
    }
  });

  it('retains and renames imports used in enum initializers when pruning', () => {
    extract('enums.d.ts', true);
    checkConsumer(`
      import { defaultMode, otherMode } from './public';
      import { Mode, OtherMode } from 'example-types';
      const modes: [Mode.A, OtherMode.B] = [defaultMode, otherMode];
    `);
  });

  it('does not require a producer-only peer merely named in a public string literal', () => {
    extract('producer/index.d.ts', true);
    checkConsumer(`import type { Format } from './public'; export const format: Format = 'Codec';`);
  });
});
