// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import * as path from 'node:path';

import { FileSystem } from '@rushstack/node-core-library';

import { Extractor, type ExtractorResult } from '../Extractor';
import { ExtractorConfig } from '../ExtractorConfig';

// The bundled package must be a real folder under "node_modules", so the test makes its own project
const PROJECT_FOLDER: string = path.resolve(__dirname, '../../../temp/test/Extractor-bundledPackages');

function writeFile(relativePath: string, content: string): void {
  FileSystem.writeFile(`${PROJECT_FOLDER}/${relativePath}`, content, { ensureFolderExists: true });
}

describe('Extractor with "bundledPackages"', () => {
  beforeAll(() => {
    FileSystem.ensureEmptyFolder(PROJECT_FOLDER);
    writeFile(
      'package.json',
      '{ "name": "project", "version": "1.0.0", "dependencies": { "foo": "1.0.0" } }'
    );
    writeFile('tsconfig.json', '{ "compilerOptions": { "types": [] }, "files": ["index.d.ts"] }');
    writeFile('index.d.ts', 'export * from "foo";\n');
    writeFile(
      'node_modules/foo/package.json',
      '{ "name": "foo", "version": "1.0.0", "types": "index.d.ts" }'
    );
    writeFile('node_modules/foo/index.d.ts', "export { IBar } from './bar';\n");
    writeFile('node_modules/foo/bar/index.d.ts', '/** @public */\nexport interface IBar {}\n');
  });

  it('bundles a declaration that the package imports from a folder', () => {
    const extractorConfig: ExtractorConfig = ExtractorConfig.prepare({
      configObject: {
        projectFolder: PROJECT_FOLDER,
        mainEntryPointFilePath: '<projectFolder>/index.d.ts',
        bundledPackages: ['foo'],
        compiler: { tsconfigFilePath: '<projectFolder>/tsconfig.json' },
        dtsRollup: { enabled: true, untrimmedFilePath: '<projectFolder>/dist/rollup.d.ts' }
      },
      configObjectFullPath: `${PROJECT_FOLDER}/api-extractor.json`,
      packageJsonFullPath: `${PROJECT_FOLDER}/package.json`
    });

    const result: ExtractorResult = Extractor.invoke(extractorConfig, { messageCallback: () => {} });

    expect(result.succeeded).toBe(true);
    const rollup: string = FileSystem.readFile(`${PROJECT_FOLDER}/dist/rollup.d.ts`);
    expect(rollup).toContain('interface IBar {');
    expect(rollup).not.toContain("from './bar'");
  });
});
