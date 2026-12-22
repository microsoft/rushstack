// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import * as path from 'node:path';
import { promises as fs } from 'node:fs';

import { FileSystem, JsonFile, Path } from '@rushstack/node-core-library';
import { StringBufferTerminalProvider, Terminal } from '@rushstack/terminal';

import {
  type IGeneratedTypings,
  type ITypingsGeneratorOptionsWithCustomReadFile,
  TypingsGenerator
} from '../TypingsGenerator';

const SOURCE_FOLDER: string = Path.convertToSlashes(
  path.resolve(__dirname, '../../src/test/fixtures/typings')
);
const TEST_FOLDER: string = Path.convertToSlashes(
  path.resolve(__dirname, '../../temp/typings-generator-tests')
);
const BUILD_FOLDER: string = `${TEST_FOLDER}/build`;
const INPUT: string = 'nested/diagram.svg';
const RENAMED: string = 'nested/renamed.svg';
const OTHER: string = 'nested/other.svg';

type IOptions = ITypingsGeneratorOptionsWithCustomReadFile<string | IGeneratedTypings | undefined, false>;

describe(TypingsGenerator.name, () => {
  let terminal: Terminal;
  let calls: string[];

  beforeEach(async () => {
    await FileSystem.ensureEmptyFolderAsync(TEST_FOLDER);
    terminal = new Terminal(new StringBufferTerminalProvider());
    calls = [];
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  afterAll(async () => {
    await FileSystem.deleteFolderAsync(TEST_FOLDER);
  });

  function statePath(suffix: string = '', root: string = BUILD_FOLDER): string {
    return `${root}/state/${suffix || 'url'}.json`;
  }

  function companionPath(relativePath: string, suffix: string, root: string = BUILD_FOLDER): string {
    return `${root}/companions/${relativePath}${suffix}.js`;
  }

  function createGenerator(
    suffix: string = '',
    overrides: Partial<IOptions> = {},
    root: string = BUILD_FOLDER
  ): TypingsGenerator<false> {
    return new TypingsGenerator<false>({
      srcFolder: SOURCE_FOLDER,
      generatedTsFolder: `${root}/out`,
      secondaryGeneratedTsFolders: [`${root}/deep/secondary`],
      fileExtensions: ['.svg'],
      readFile: (): false => false,
      generateDeclarationMaps: true,
      getTypingsRelativePath: suffix ? (input: string) => `${input}${suffix}.d.ts` : undefined,
      getAdditionalOutputFiles: (input: string) => [companionPath(input, suffix, root)],
      // eslint-disable-next-line @typescript-eslint/naming-convention
      parseAndGenerateTypings: async (contents: false, filePath: string, relativePath: string) => {
        expect(Path.convertToSlashes(filePath)).toBe(
          `${Path.convertToSlashes(SOURCE_FOLDER)}/${relativePath}`
        );
        calls.push(`${relativePath}${suffix}`);
        await FileSystem.writeFileAsync(companionPath(relativePath, suffix, root), 'export {};', {
          ensureFolderExists: true
        });
        return {
          typingsData: suffix
            ? 'declare const image: { readonly src: string; readonly width: number; readonly height: number; };\nexport default image;'
            : 'declare const image: string;\nexport default image;',
          declarationMappings: [
            { generatedLine: 0, generatedColumn: 14, sourcePosition: { line: 0, column: 0 } }
          ]
        };
      },
      terminal,
      ...overrides
    });
  }

  async function snapshotAsync(files: readonly string[]): Promise<unknown[]> {
    return await Promise.all(
      files.map(async (file) => [
        file,
        await FileSystem.readFileAsync(file),
        (await FileSystem.getStatisticsAsync(file)).mtimeMs
      ])
    );
  }

  it('reconciles independent declarations, maps and companions without changing another owner', async () => {
    const url: TypingsGenerator<false> = createGenerator();
    const sized: TypingsGenerator<false> = createGenerator('.sized');
    await url.reconcileTypingsAsync({ inputFilePaths: [INPUT], stateFilePath: statePath() });
    await sized.reconcileTypingsAsync({ inputFilePaths: [INPUT], stateFilePath: statePath('.sized') });
    const urlFiles: string[] = url.getOutputFilePaths(INPUT);
    const urlSnapshot: unknown[] = await snapshotAsync(urlFiles);
    for (const file of sized.getOutputFilePaths(INPUT).filter((output) => output.endsWith('.d.ts.map'))) {
      const map: { file: string; sources: string[] } = await JsonFile.loadAsync(file);
      expect(map.file).toBe('diagram.svg.sized.d.ts');
      expect(Path.convertToSlashes(path.resolve(path.dirname(file), map.sources[0]))).toBe(
        `${SOURCE_FOLDER}/${INPUT}`
      );
    }

    calls = [];
    const writes: jest.SpyInstance = jest.spyOn(FileSystem, 'writeFileAsync');
    const deletes: jest.SpyInstance = jest.spyOn(FileSystem, 'deleteFileAsync');
    await sized.reconcileTypingsAsync({
      inputFilePaths: [INPUT],
      changedFilePaths: [],
      stateFilePath: statePath('.sized')
    });
    await createGenerator('.sized').reconcileTypingsAsync({
      inputFilePaths: [INPUT],
      changedFilePaths: [],
      stateFilePath: statePath('.sized')
    });
    expect(calls).toEqual([]);
    expect(writes).not.toHaveBeenCalled();
    expect(deletes).not.toHaveBeenCalled();
    writes.mockRestore();
    deletes.mockRestore();

    await sized.reconcileTypingsAsync({
      inputFilePaths: [RENAMED],
      changedFilePaths: [RENAMED],
      stateFilePath: statePath('.sized')
    });
    for (const file of sized.getOutputFilePaths(INPUT)) {
      await expect(FileSystem.existsAsync(file)).resolves.toBe(false);
    }

    for (const file of sized.getOutputFilePaths(RENAMED)) {
      await expect(FileSystem.existsAsync(file)).resolves.toBe(true);
    }

    await createGenerator('.sized').reconcileTypingsAsync({
      inputFilePaths: [],
      changedFilePaths: [],
      stateFilePath: statePath('.sized')
    });
    for (const file of sized.getOutputFilePaths(RENAMED)) {
      await expect(FileSystem.existsAsync(file)).resolves.toBe(false);
    }

    await expect(snapshotAsync(urlFiles)).resolves.toEqual(urlSnapshot);
  });

  it('retains the legacy empty-array full scan and maps real inputs with a custom reader', async () => {
    const generator: TypingsGenerator<false> = createGenerator('.sized');
    await generator.generateTypingsAsync([]);
    expect(calls.sort()).toEqual([INPUT, OTHER, RENAMED].map((input) => `${input}.sized`).sort());
    await expect(FileSystem.existsAsync(`${BUILD_FOLDER}/out/${INPUT}.d.ts`)).resolves.toBe(false);
    await expect(FileSystem.existsAsync(`${BUILD_FOLDER}/out/${INPUT}.sized.d.ts`)).resolves.toBe(true);
  });

  it('passes slash-normalized inputs to mapping callbacks during enumeration and emission', async () => {
    const generator: TypingsGenerator<false> = createGenerator('', {
      getTypingsRelativePath: (input) => `flat/${input.split('/').pop()}.d.ts`,
      getAdditionalOutputFiles: () => []
    });
    const expected: string[] = generator.getOutputFilePaths(INPUT);
    expect(generator.getOutputFilePaths(INPUT.replace(/\//g, '\\'))).toEqual(expected);
    await generator.generateTypingsAsync([INPUT]);
    for (const file of expected) {
      await expect(FileSystem.existsAsync(file)).resolves.toBe(true);
    }
  });

  it('preserves the previous ownership file when atomic replacement fails', async () => {
    const generator: TypingsGenerator<false> = createGenerator();
    await generator.reconcileTypingsAsync({ inputFilePaths: [INPUT], stateFilePath: statePath() });
    const files: string[] = [statePath(), ...generator.getOutputFilePaths(INPUT)];
    const before: unknown[] = await snapshotAsync(files);
    calls = [];
    jest.spyOn(fs, 'rename').mockRejectedValueOnce(new Error('Atomic replacement failed'));
    await expect(
      generator.reconcileTypingsAsync({ inputFilePaths: [INPUT], stateFilePath: statePath() })
    ).rejects.toThrow('Atomic replacement failed');
    await expect(snapshotAsync(files)).resolves.toEqual(before);
    expect(calls).toEqual([]);
  });

  it('removes previously emitted maps when the parser stops providing mappings', async () => {
    await createGenerator('.sized').reconcileTypingsAsync({
      inputFilePaths: [INPUT],
      stateFilePath: statePath('.sized')
    });
    const generator: TypingsGenerator<false> = createGenerator('.sized', {
      generateDeclarationMaps: false,
      parseAndGenerateTypings: () => 'export {};'
    });
    await generator.reconcileTypingsAsync({ inputFilePaths: [INPUT], stateFilePath: statePath('.sized') });
    expect(generator.getOutputFilePaths(INPUT).some((file) => file.endsWith('.map'))).toBe(false);
    await expect(FileSystem.existsAsync(`${BUILD_FOLDER}/out/${INPUT}.sized.d.ts.map`)).resolves.toBe(false);
    await expect(
      FileSystem.existsAsync(`${BUILD_FOLDER}/deep/secondary/${INPUT}.sized.d.ts.map`)
    ).resolves.toBe(false);
  });

  it('cleans pending outputs after an interrupted first emission and a rename on restart', async () => {
    const generator: TypingsGenerator<false> = createGenerator('.sized', {
      // eslint-disable-next-line @typescript-eslint/naming-convention
      parseAndGenerateTypings: async () => {
        await FileSystem.writeFileAsync(`${BUILD_FOLDER}/out/${INPUT}.sized.d.ts`, 'partial', {
          ensureFolderExists: true
        });
        await FileSystem.writeFileAsync(companionPath(INPUT, '.sized'), 'partial', {
          ensureFolderExists: true
        });
        throw new Error('Interrupted first emission');
      }
    });
    await expect(
      generator.reconcileTypingsAsync({ inputFilePaths: [INPUT], stateFilePath: statePath('.sized') })
    ).rejects.toThrow(AggregateError);
    const restarted: TypingsGenerator<false> = createGenerator('.sized');
    await restarted.reconcileTypingsAsync({
      inputFilePaths: [RENAMED],
      changedFilePaths: [],
      stateFilePath: statePath('.sized')
    });
    for (const file of generator.getOutputFilePaths(INPUT)) {
      await expect(FileSystem.existsAsync(file)).resolves.toBe(false);
    }

    for (const file of restarted.getOutputFilePaths(RENAMED)) {
      await expect(FileSystem.existsAsync(file)).resolves.toBe(true);
    }
  });

  it('drains concurrent work, commits successes and removals, and retries failures with no changes', async () => {
    const generator: TypingsGenerator<false> = createGenerator();
    await generator.reconcileTypingsAsync({ inputFilePaths: [RENAMED], stateFilePath: statePath() });
    let releaseSlow!: () => void;
    let notifyStarted!: () => void;
    const slowGate: Promise<void> = new Promise((resolve) => {
      releaseSlow = resolve;
    });
    const started: Promise<void> = new Promise((resolve) => {
      notifyStarted = resolve;
    });
    let fail: boolean = true;
    const parser: jest.Mock = jest.fn(async (contents: false, file: string, relativePath: string) => {
      if (relativePath === INPUT && fail) {
        throw new Error('Input failed');
      }

      if (relativePath === OTHER) {
        notifyStarted();
        await slowGate;
      }

      return 'export {};';
    });
    const failing: TypingsGenerator<false> = createGenerator('', { parseAndGenerateTypings: parser });
    const operation: Promise<void> = failing.reconcileTypingsAsync({
      inputFilePaths: [INPUT, OTHER],
      changedFilePaths: [],
      stateFilePath: statePath()
    });
    let settled: boolean = false;
    const observed: Promise<void> = operation.then(
      () => {
        settled = true;
      },
      () => {
        settled = true;
      }
    );
    await started;
    expect(settled).toBe(false);
    await expect(
      failing.reconcileTypingsAsync({ inputFilePaths: [], stateFilePath: statePath() })
    ).rejects.toThrow('already running');
    releaseSlow();
    await expect(operation).rejects.toThrow(AggregateError);
    await observed;
    const state: { inputs: Record<string, { pending?: string[] }> } = await JsonFile.loadAsync(statePath());
    expect(Object.keys(state.inputs).sort()).toEqual([INPUT, OTHER].sort());
    expect(state.inputs[INPUT].pending).toBeDefined();
    expect(state.inputs[OTHER].pending).toBeUndefined();
    for (const file of generator.getOutputFilePaths(RENAMED)) {
      await expect(FileSystem.existsAsync(file)).resolves.toBe(false);
    }

    parser.mockClear();
    fail = false;
    await failing.reconcileTypingsAsync({
      inputFilePaths: [INPUT, OTHER],
      changedFilePaths: [],
      stateFilePath: statePath()
    });
    expect(parser.mock.calls.map(([, , input]) => input)).toEqual([INPUT]);
  });

  it('preserves a successful swapped output while retrying the other input', async () => {
    let swapped: boolean = false;
    let fail: boolean = false;
    const generator: TypingsGenerator<false> = createGenerator('', {
      getTypingsRelativePath: (input) => ((input === INPUT) !== swapped ? 'x.d.ts' : 'y.d.ts'),
      parseAndGenerateTypings: (contents, file, relativePath) => {
        if (fail && relativePath === INPUT) {
          throw new Error('Swap failed');
        }

        calls.push(relativePath);
        return `export default ${JSON.stringify(relativePath)};`;
      }
    });
    await generator.reconcileTypingsAsync({ inputFilePaths: [INPUT, OTHER], stateFilePath: statePath() });
    swapped = true;
    fail = true;
    await expect(
      generator.reconcileTypingsAsync({
        inputFilePaths: [INPUT, OTHER],
        changedFilePaths: [],
        stateFilePath: statePath()
      })
    ).rejects.toThrow(AggregateError);
    const otherOutput: string = `${BUILD_FOLDER}/out/x.d.ts`;
    const before: unknown[] = await snapshotAsync([otherOutput]);
    calls = [];
    fail = false;
    const writes: jest.SpyInstance = jest.spyOn(FileSystem, 'writeFileAsync');
    await generator.reconcileTypingsAsync({
      inputFilePaths: [INPUT, OTHER],
      changedFilePaths: [],
      stateFilePath: statePath()
    });
    expect(calls).toEqual([INPUT]);
    await expect(snapshotAsync([otherOutput])).resolves.toEqual(before);
    expect(writes.mock.calls.some(([file]) => file === otherOutput)).toBe(false);
  });

  it('persists external and transitive dependencies and invalidates live consumers of removed inputs', async () => {
    const dependency: string = path.resolve(SOURCE_FOLDER, '../shared.txt');
    function createDependentGenerator(): TypingsGenerator<false> {
      const generator: TypingsGenerator<false> = createGenerator('', {
        parseAndGenerateTypings: (contents, file, input) => {
          calls.push(input);
          generator.registerDependency(file, input === INPUT ? dependency : INPUT);
          return 'export {};';
        }
      });
      return generator;
    }

    const generator: TypingsGenerator<false> = createDependentGenerator();
    await generator.reconcileTypingsAsync({ inputFilePaths: [INPUT, OTHER], stateFilePath: statePath() });
    const restarted: TypingsGenerator<false> = createDependentGenerator();
    calls = [];
    await restarted.reconcileTypingsAsync({
      inputFilePaths: [INPUT, OTHER],
      changedFilePaths: [dependency],
      stateFilePath: statePath()
    });
    expect(calls.sort()).toEqual([INPUT, OTHER].sort());
    calls = [];
    await restarted.reconcileTypingsAsync({
      inputFilePaths: [OTHER],
      changedFilePaths: [],
      stateFilePath: statePath()
    });
    expect(calls).toEqual([OTHER]);
    await expect(FileSystem.existsAsync(`${BUILD_FOLDER}/out/${INPUT}.d.ts`)).resolves.toBe(false);
  });

  it('preserves skipped outputs but rejects a skip that leaves a declaration missing', async () => {
    await createGenerator().reconcileTypingsAsync({ inputFilePaths: [INPUT], stateFilePath: statePath() });
    const generator: TypingsGenerator<false> = createGenerator('', {
      parseAndGenerateTypings: () => undefined
    });
    const files: string[] = generator.getOutputFilePaths(INPUT);
    const before: unknown[] = await snapshotAsync(files);
    await generator.reconcileTypingsAsync({ inputFilePaths: [INPUT], stateFilePath: statePath() });
    await expect(snapshotAsync(files)).resolves.toEqual(before);
    await FileSystem.deleteFileAsync(`${BUILD_FOLDER}/out/${INPUT}.d.ts`);
    await expect(
      generator.reconcileTypingsAsync({
        inputFilePaths: [INPUT],
        changedFilePaths: [],
        stateFilePath: statePath()
      })
    ).rejects.toMatchObject({
      errors: [expect.objectContaining({ message: expect.stringContaining('invalidate the parser cache') })]
    });
    await createGenerator().reconcileTypingsAsync({
      inputFilePaths: [INPUT],
      changedFilePaths: [],
      stateFilePath: statePath()
    });
    await expect(FileSystem.existsAsync(`${BUILD_FOLDER}/out/${INPUT}.d.ts`)).resolves.toBe(true);
  });

  it('accepts a skipped parser that recreates a missing companion', async () => {
    await createGenerator().reconcileTypingsAsync({ inputFilePaths: [INPUT], stateFilePath: statePath() });
    await FileSystem.deleteFileAsync(companionPath(INPUT, ''));
    const generator: TypingsGenerator<false> = createGenerator('', {
      // eslint-disable-next-line @typescript-eslint/naming-convention
      parseAndGenerateTypings: async () => {
        await FileSystem.writeFileAsync(companionPath(INPUT, ''), 'recreated');
        return undefined;
      }
    });
    await generator.reconcileTypingsAsync({
      inputFilePaths: [INPUT],
      changedFilePaths: [],
      stateFilePath: statePath()
    });
    await expect(FileSystem.readFileAsync(companionPath(INPUT, ''))).resolves.toBe('recreated');
  });

  it('resolves ownership relative to a relocated state and output tree', async () => {
    const generator: TypingsGenerator<false> = createGenerator();
    await generator.reconcileTypingsAsync({ inputFilePaths: [INPUT], stateFilePath: statePath() });
    const original: unknown[] = await snapshotAsync(generator.getOutputFilePaths(INPUT));
    const relocatedRoot: string = `${TEST_FOLDER}/relocated`;
    await FileSystem.copyFilesAsync({ sourcePath: BUILD_FOLDER, destinationPath: relocatedRoot });
    const relocated: TypingsGenerator<false> = createGenerator('', {}, relocatedRoot);
    await relocated.reconcileTypingsAsync({
      inputFilePaths: [],
      changedFilePaths: [],
      stateFilePath: statePath('', relocatedRoot)
    });
    for (const file of relocated.getOutputFilePaths(INPUT)) {
      await expect(FileSystem.existsAsync(file)).resolves.toBe(false);
    }

    await expect(snapshotAsync(generator.getOutputFilePaths(INPUT))).resolves.toEqual(original);
  });

  it.each(['../escape.d.ts', '/absolute.d.ts', 'C:\\absolute.d.ts', '', 'not-a-declaration.ts'])(
    'rejects invalid mapped path %j before writing',
    async (mappedPath) => {
      const generator: TypingsGenerator<false> = createGenerator('', {
        getTypingsRelativePath: () => mappedPath
      });
      await expect(
        generator.reconcileTypingsAsync({ inputFilePaths: [INPUT], stateFilePath: statePath() })
      ).rejects.toThrow();
      await expect(FileSystem.existsAsync(BUILD_FOLDER)).resolves.toBe(false);
    }
  );

  it('rejects case-insensitive collisions and source/state outputs before writing', async () => {
    const collision: TypingsGenerator<false> = createGenerator('', {
      getTypingsRelativePath: (input) => (input === INPUT ? 'Same.d.ts' : 'same.d.ts')
    });
    await expect(
      collision.reconcileTypingsAsync({ inputFilePaths: [INPUT, OTHER], stateFilePath: statePath() })
    ).rejects.toThrow('both claim output');
    for (const output of [`${SOURCE_FOLDER}/must-not-write.txt`, statePath(), `${statePath()}.tmp`]) {
      const generator: TypingsGenerator<false> = createGenerator('', {
        getAdditionalOutputFiles: () => [output]
      });
      await expect(
        generator.reconcileTypingsAsync({ inputFilePaths: [INPUT], stateFilePath: statePath() })
      ).rejects.toThrow('overlaps');
    }

    await expect(FileSystem.existsAsync(BUILD_FOLDER)).resolves.toBe(false);
  });

  it('rejects corrupt state instead of abandoning its ownership records', async () => {
    await FileSystem.writeFileAsync(statePath(), '{"version": 999, "inputs": {}}', {
      ensureFolderExists: true
    });
    await expect(
      createGenerator().reconcileTypingsAsync({ inputFilePaths: [INPUT], stateFilePath: statePath() })
    ).rejects.toThrow('url.json');
    expect(calls).toEqual([]);
  });
});
