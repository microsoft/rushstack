// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

jest.mock('chokidar', () => ({
  ...jest.requireActual<typeof import('chokidar')>('chokidar'),
  watch: jest.fn()
}));

import * as path from 'node:path';
import { promises as fs } from 'node:fs';
import { EOL } from 'node:os';

import * as chokidar from 'chokidar';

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
const PLATFORM_DESCRIPTOR: PropertyDescriptor = Object.getOwnPropertyDescriptor(process, 'platform')!;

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
    Object.defineProperty(process, 'platform', PLATFORM_DESCRIPTOR);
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

  async function startWatcherAsync(
    generator: TypingsGenerator<false>
  ): Promise<{ watcher: chokidar.FSWatcher; operation: Promise<void> }> {
    const watcher: chokidar.FSWatcher = new chokidar.FSWatcher();
    const started: Promise<void> = new Promise((resolve) => {
      jest.mocked(chokidar.watch).mockImplementationOnce(() => {
        resolve();
        return watcher;
      });
    });
    const operation: Promise<void> = generator.runWatcherAsync();
    await started;
    return { watcher, operation };
  }

  async function stopWatcherAsync(watcher: chokidar.FSWatcher, operation: Promise<void>): Promise<void> {
    const stopped: Promise<void> = expect(operation).rejects.toThrow('Test watcher stop');
    watcher.emit('error', new Error('Test watcher stop'));
    await stopped;
    await watcher.close();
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

  it('leaves unowned declaration maps untouched when built-in maps are disabled', async () => {
    const generator: TypingsGenerator<false> = createGenerator('', {
      generateDeclarationMaps: false,
      parseAndGenerateTypings: () => 'export {};'
    });
    const maps: string[] = [
      `${BUILD_FOLDER}/out/${INPUT}.d.ts.map`,
      `${BUILD_FOLDER}/deep/secondary/${INPUT}.d.ts.map`
    ];
    for (const map of maps) {
      await FileSystem.writeFileAsync(map, 'another generator owns this map', {
        ensureFolderExists: true
      });
    }

    const before: unknown[] = await snapshotAsync(maps);
    await generator.reconcileTypingsAsync({ inputFilePaths: [INPUT], stateFilePath: statePath() });
    await expect(snapshotAsync(maps)).resolves.toEqual(before);
    await generator.reconcileTypingsAsync({
      inputFilePaths: [],
      changedFilePaths: [],
      stateFilePath: statePath()
    });
    await expect(snapshotAsync(maps)).resolves.toEqual(before);
  });

  it.each([false, true])(
    'preserves explicit map companions with generateDeclarationMaps=%s',
    async (generateDeclarationMaps) => {
      const map: string = `${BUILD_FOLDER}/out/${INPUT}.d.ts.map`;
      const generator: TypingsGenerator<false> = createGenerator('', {
        generateDeclarationMaps,
        getAdditionalOutputFiles: () => [map],
        // eslint-disable-next-line @typescript-eslint/naming-convention
        parseAndGenerateTypings: async () => {
          await FileSystem.writeFileAsync(map, 'parser-generated companion map', {
            ensureFolderExists: true
          });
          return 'export {};';
        }
      });
      await generator.reconcileTypingsAsync({ inputFilePaths: [INPUT], stateFilePath: statePath() });
      await expect(FileSystem.readFileAsync(map)).resolves.toBe('parser-generated companion map');
      await generator.reconcileTypingsAsync({
        inputFilePaths: [],
        changedFilePaths: [],
        stateFilePath: statePath()
      });
      await expect(FileSystem.existsAsync(map)).resolves.toBe(false);
    }
  );

  it('refreshes and records a newly added pre-populated output folder without repeated optional-map emission', async () => {
    const parser: jest.Mock = jest.fn(() => 'export {};');
    await createGenerator('', {
      secondaryGeneratedTsFolders: [],
      parseAndGenerateTypings: parser
    }).reconcileTypingsAsync({ inputFilePaths: [INPUT], stateFilePath: statePath() });
    const addedFolder: string = `${BUILD_FOLDER}/added`;
    const addedDeclaration: string = `${addedFolder}/${INPUT}.d.ts`;
    await FileSystem.writeFileAsync(addedDeclaration, 'stale pre-populated declaration', {
      ensureFolderExists: true
    });
    parser.mockClear();
    const generator: TypingsGenerator<false> = createGenerator('', {
      secondaryGeneratedTsFolders: [addedFolder],
      parseAndGenerateTypings: parser
    });
    const options = { inputFilePaths: [INPUT], changedFilePaths: [], stateFilePath: statePath() };
    await generator.reconcileTypingsAsync(options);
    expect(parser).toHaveBeenCalledTimes(1);
    await expect(FileSystem.readFileAsync(addedDeclaration)).resolves.toContain('export {};');
    await generator.reconcileTypingsAsync(options);
    expect(parser).toHaveBeenCalledTimes(1);
    await generator.reconcileTypingsAsync({ ...options, inputFilePaths: [] });
    await expect(FileSystem.existsAsync(addedDeclaration)).resolves.toBe(false);
  });

  it.each(['folder', 'maps'])(
    'rejects a cached skip after extending the declaration layout with %s and recovers after emission',
    async (extension) => {
      await createGenerator('', {
        secondaryGeneratedTsFolders: [],
        generateDeclarationMaps: false,
        parseAndGenerateTypings: () => 'export {};'
      }).reconcileTypingsAsync({ inputFilePaths: [INPUT], stateFilePath: statePath() });
      const addedFolder: string = `${BUILD_FOLDER}/added`;
      if (extension === 'folder') {
        await FileSystem.writeFileAsync(`${addedFolder}/${INPUT}.d.ts`, 'stale declaration', {
          ensureFolderExists: true
        });
      }

      const overrides: Partial<IOptions> = {
        secondaryGeneratedTsFolders: extension === 'folder' ? [addedFolder] : [],
        generateDeclarationMaps: extension === 'maps'
      };
      const generator: TypingsGenerator<false> = createGenerator('', {
        ...overrides,
        parseAndGenerateTypings: () => undefined
      });
      const options = { inputFilePaths: [INPUT], changedFilePaths: [], stateFilePath: statePath() };
      await expect(generator.reconcileTypingsAsync(options)).rejects.toMatchObject({
        errors: [expect.objectContaining({ message: expect.stringContaining('invalidate the parser cache') })]
      });
      await createGenerator('', overrides).reconcileTypingsAsync(options);
      if (extension === 'folder') {
        await expect(FileSystem.readFileAsync(`${addedFolder}/${INPUT}.d.ts`)).resolves.toContain(
          'declare const image: string'
        );
      } else {
        await expect(FileSystem.existsAsync(`${BUILD_FOLDER}/out/${INPUT}.d.ts.map`)).resolves.toBe(true);
      }
    }
  );

  it('allows a declaration-free input to keep skipping after its output layout grows', async () => {
    const parser: jest.Mock = jest.fn(() => undefined);
    await createGenerator('', {
      secondaryGeneratedTsFolders: [],
      generateDeclarationMaps: false,
      getAdditionalOutputFiles: () => [],
      parseAndGenerateTypings: parser
    }).reconcileTypingsAsync({ inputFilePaths: [INPUT], stateFilePath: statePath() });
    parser.mockClear();
    const generator: TypingsGenerator<false> = createGenerator('', {
      getAdditionalOutputFiles: () => [],
      parseAndGenerateTypings: parser
    });
    const options = { inputFilePaths: [INPUT], changedFilePaths: [], stateFilePath: statePath() };
    await generator.reconcileTypingsAsync(options);
    await generator.reconcileTypingsAsync(options);
    expect(parser).toHaveBeenCalledTimes(1);
    await expect(FileSystem.existsAsync(`${BUILD_FOLDER}/out/${INPUT}.d.ts`)).resolves.toBe(false);
  });

  it('short-circuits filesystem preflight checks when all inputs are explicitly selected', async () => {
    const exists: jest.SpyInstance = jest.spyOn(FileSystem, 'existsAsync');
    const generator: TypingsGenerator<false> = createGenerator('', {
      parseAndGenerateTypings: () => {
        expect(exists).not.toHaveBeenCalled();
        return 'export {};';
      }
    });
    await generator.reconcileTypingsAsync({ inputFilePaths: [INPUT], stateFilePath: statePath() });
  });

  it('checks unchanged inputs concurrently with bounded preflight work', async () => {
    const generator: TypingsGenerator<false> = createGenerator('', {
      secondaryGeneratedTsFolders: [],
      generateDeclarationMaps: false,
      getAdditionalOutputFiles: () => [],
      parseAndGenerateTypings: () => 'export {};'
    });
    const options = {
      inputFilePaths: [INPUT, OTHER, RENAMED],
      changedFilePaths: [],
      stateFilePath: statePath()
    };
    await generator.reconcileTypingsAsync(options);
    let active: number = 0;
    let maximum: number = 0;
    const getStatisticsAsync: typeof FileSystem.getLinkStatisticsAsync = FileSystem.getLinkStatisticsAsync;
    jest.spyOn(FileSystem, 'getLinkStatisticsAsync').mockImplementation(async (file) => {
      active++;
      maximum = Math.max(maximum, active);
      try {
        return await getStatisticsAsync(file);
      } finally {
        active--;
      }
    });
    await generator.reconcileTypingsAsync(options);
    expect(maximum).toBeGreaterThan(1);
    expect(maximum).toBeLessThanOrEqual(20);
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

  it('matches differently cased Windows input and dependency changes after restarting', async () => {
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

    await createDependentGenerator().reconcileTypingsAsync({
      inputFilePaths: [INPUT, OTHER],
      stateFilePath: statePath()
    });
    Object.defineProperty(process, 'platform', { ...PLATFORM_DESCRIPTOR, value: 'win32' });
    const restarted: TypingsGenerator<false> = createDependentGenerator();
    for (const changed of [`${SOURCE_FOLDER}/${INPUT}`, dependency]) {
      calls = [];
      await restarted.reconcileTypingsAsync({
        inputFilePaths: [INPUT, OTHER],
        changedFilePaths: [changed.toUpperCase()],
        stateFilePath: statePath()
      });
      expect(calls.sort()).toEqual([INPUT, OTHER].sort());
    }
  });

  it('keeps POSIX input change lookup case-sensitive', async () => {
    const generator: TypingsGenerator<false> = createGenerator();
    await generator.reconcileTypingsAsync({ inputFilePaths: [INPUT], stateFilePath: statePath() });
    Object.defineProperty(process, 'platform', { ...PLATFORM_DESCRIPTOR, value: 'linux' });
    calls = [];
    await generator.reconcileTypingsAsync({
      inputFilePaths: [INPUT],
      changedFilePaths: [`${SOURCE_FOLDER}/${INPUT}`.toUpperCase()],
      stateFilePath: statePath()
    });
    expect(calls).toEqual([]);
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

  it.each([false, true])(
    'rejects ancestor/descendant output conflicts before saving ownership (companion=%s)',
    async (companion) => {
      const generator: TypingsGenerator<false> = createGenerator('', {
        getTypingsRelativePath: (input) => (input === INPUT ? 'a.d.ts' : 'a.d.ts/b.d.ts'),
        getAdditionalOutputFiles: companion ? () => [`${BUILD_FOLDER}/out/a.d.ts/companion.js`] : () => []
      });
      await expect(
        generator.reconcileTypingsAsync({
          inputFilePaths: companion ? [INPUT] : [INPUT, OTHER],
          stateFilePath: statePath()
        })
      ).rejects.toThrow('file/directory');
      await expect(FileSystem.existsAsync(BUILD_FOLDER)).resolves.toBe(false);
      expect(calls).toEqual([]);
    }
  );

  it('rejects corrupt state instead of abandoning its ownership records', async () => {
    await FileSystem.writeFileAsync(statePath(), '{"version": 999, "inputs": {}}', {
      ensureFolderExists: true
    });
    await expect(
      createGenerator().reconcileTypingsAsync({ inputFilePaths: [INPUT], stateFilePath: statePath() })
    ).rejects.toThrow('url.json');
    expect(calls).toEqual([]);
  });

  it.each([false, true])(
    'rejects symbolic output ancestors before emission or cleanup (cleanup=%s)',
    async (cleanup) => {
      const sourceCopy: string = `${TEST_FOLDER}/source`;
      await FileSystem.copyFilesAsync({ sourcePath: SOURCE_FOLDER, destinationPath: sourceCopy });
      const generator: TypingsGenerator<false> = createGenerator('', {
        srcFolder: sourceCopy,
        secondaryGeneratedTsFolders: [],
        generateDeclarationMaps: false,
        getTypingsRelativePath: () => 'linked/protected.d.ts',
        getAdditionalOutputFiles: () => [],
        parseAndGenerateTypings: () => 'export {};'
      });
      if (cleanup) {
        await generator.reconcileTypingsAsync({ inputFilePaths: [INPUT], stateFilePath: statePath() });
        await FileSystem.deleteFolderAsync(`${BUILD_FOLDER}/out/linked`);
      }

      await FileSystem.ensureFolderAsync(`${BUILD_FOLDER}/out`);
      await fs.symlink(
        sourceCopy,
        `${BUILD_FOLDER}/out/linked`,
        process.platform === 'win32' ? 'junction' : 'dir'
      );
      const protectedFiles: string[] = [`${sourceCopy}/protected.d.ts`, ...(cleanup ? [statePath()] : [])];
      const before: unknown[] = await snapshotAsync(protectedFiles);
      await expect(
        generator.reconcileTypingsAsync({
          inputFilePaths: cleanup ? [] : [INPUT],
          stateFilePath: statePath()
        })
      ).rejects.toThrow(/symbolic link/i);
      await expect(snapshotAsync(protectedFiles)).resolves.toEqual(before);
      if (!cleanup) {
        await expect(FileSystem.existsAsync(statePath())).resolves.toBe(false);
      }
    }
  );

  it('protects the real source root when the configured source path is a symbolic alias', async () => {
    const sourceCopy: string = `${TEST_FOLDER}/source`;
    const sourceAlias: string = `${TEST_FOLDER}/source-alias`;
    await FileSystem.copyFilesAsync({ sourcePath: SOURCE_FOLDER, destinationPath: sourceCopy });
    await fs.symlink(sourceCopy, sourceAlias, process.platform === 'win32' ? 'junction' : 'dir');
    const generator: TypingsGenerator<false> = createGenerator('', {
      srcFolder: sourceAlias,
      generatedTsFolder: `${sourceCopy}/generated`,
      secondaryGeneratedTsFolders: [],
      getAdditionalOutputFiles: () => [],
      parseAndGenerateTypings: () => 'export {};'
    });
    await expect(
      generator.reconcileTypingsAsync({ inputFilePaths: [INPUT], stateFilePath: statePath() })
    ).rejects.toThrow('source');
    await expect(FileSystem.existsAsync(`${sourceCopy}/generated`)).resolves.toBe(false);
    await expect(FileSystem.existsAsync(statePath())).resolves.toBe(false);
  });

  it('rejects a historical directory-to-file mapping change before replacing ownership', async () => {
    const original: TypingsGenerator<false> = createGenerator('', {
      secondaryGeneratedTsFolders: [],
      generateDeclarationMaps: false,
      getAdditionalOutputFiles: () => [],
      getTypingsRelativePath: () => 'a.d.ts/b.d.ts'
    });
    await original.reconcileTypingsAsync({ inputFilePaths: [INPUT], stateFilePath: statePath() });
    const before: unknown[] = await snapshotAsync([statePath(), ...original.getOutputFilePaths(INPUT)]);
    const changed: TypingsGenerator<false> = createGenerator('', {
      secondaryGeneratedTsFolders: [],
      generateDeclarationMaps: false,
      getAdditionalOutputFiles: () => [],
      getTypingsRelativePath: () => 'a.d.ts'
    });
    await expect(
      changed.reconcileTypingsAsync({
        inputFilePaths: [INPUT],
        changedFilePaths: [],
        stateFilePath: statePath()
      })
    ).rejects.toThrow('directory');
    await expect(snapshotAsync([statePath(), ...original.getOutputFilePaths(INPUT)])).resolves.toEqual(
      before
    );
    await changed.reconcileTypingsAsync({ inputFilePaths: [], stateFilePath: statePath() });
    await expect(FileSystem.existsAsync(`${BUILD_FOLDER}/out/a.d.ts/b.d.ts`)).resolves.toBe(false);
  });

  it('rejects differently cased declaration and companion paths owned by the same input', async () => {
    const generator: TypingsGenerator<false> = createGenerator('', {
      getTypingsRelativePath: () => 'foo.d.ts',
      getAdditionalOutputFiles: () => [`${BUILD_FOLDER}/out/FOO.d.ts`]
    });
    await expect(
      generator.reconcileTypingsAsync({ inputFilePaths: [INPUT], stateFilePath: statePath() })
    ).rejects.toThrow('both claim output');
    await expect(FileSystem.existsAsync(statePath())).resolves.toBe(false);
    expect(calls).toEqual([]);
  });

  it.each([false, true])(
    'rejects a case-aliased Windows companion map before generation (mappings=%s)',
    async (mappings) => {
      Object.defineProperty(process, 'platform', { ...PLATFORM_DESCRIPTOR, value: 'win32' });
      const map: string = `${BUILD_FOLDER}/out/nested/DIAGRAM.SVG.D.TS.MAP`;
      const generator: TypingsGenerator<false> = createGenerator('', {
        secondaryGeneratedTsFolders: [],
        getAdditionalOutputFiles: () => [map],
        // eslint-disable-next-line @typescript-eslint/naming-convention
        parseAndGenerateTypings: async () => {
          await FileSystem.writeFileAsync(map, 'parser-owned map', { ensureFolderExists: true });
          return mappings
            ? {
                typingsData: 'export {};',
                declarationMappings: [
                  { generatedLine: 0, generatedColumn: 0, sourcePosition: { line: 0, column: 0 } }
                ]
              }
            : 'export {};';
        }
      });
      const deletes: jest.SpyInstance = jest.spyOn(FileSystem, 'deleteFileAsync');
      await expect(
        generator.reconcileTypingsAsync({ inputFilePaths: [INPUT], stateFilePath: statePath() })
      ).rejects.toThrow('both claim output');
      await expect(FileSystem.existsAsync(map)).resolves.toBe(false);
      expect(deletes).not.toHaveBeenCalled();
    }
  );

  it.each(['legacy', 'reconcile'])(
    'preserves an explicit companion map when emitting mappings (%s)',
    async (method) => {
      const map: string = `${BUILD_FOLDER}/out/${INPUT}.sized.d.ts.map`;
      const generator: TypingsGenerator<false> = createGenerator('.sized', {
        secondaryGeneratedTsFolders: [],
        getAdditionalOutputFiles: () => [map],
        // eslint-disable-next-line @typescript-eslint/naming-convention
        parseAndGenerateTypings: async () => {
          await FileSystem.writeFileAsync(map, 'parser-owned map', { ensureFolderExists: true });
          return {
            typingsData: 'export {};',
            declarationMappings: [
              { generatedLine: 0, generatedColumn: 0, sourcePosition: { line: 0, column: 0 } }
            ]
          };
        }
      });
      if (method === 'legacy') {
        await generator.generateTypingsAsync([INPUT]);
      } else {
        await generator.reconcileTypingsAsync({ inputFilePaths: [INPUT], stateFilePath: statePath() });
      }

      await expect(FileSystem.readFileAsync(map)).resolves.toBe('parser-owned map');
      await expect(FileSystem.readFileAsync(`${BUILD_FOLDER}/out/${INPUT}.sized.d.ts`)).resolves.toContain(
        '//# sourceMappingURL=diagram.svg.sized.d.ts.map'
      );
    }
  );

  it('leaves string parser content unchanged when a companion map is present', async () => {
    const map: string = `${BUILD_FOLDER}/out/${INPUT}.d.ts.map`;
    const content: string = 'export {}; //# sourceMappingURL=manual.map';
    const generator: TypingsGenerator<false> = createGenerator('', {
      secondaryGeneratedTsFolders: [],
      getAdditionalOutputFiles: () => [map],
      // eslint-disable-next-line @typescript-eslint/naming-convention
      parseAndGenerateTypings: async () => {
        await FileSystem.writeFileAsync(map, 'parser-owned map', { ensureFolderExists: true });
        return content;
      }
    });
    await generator.generateTypingsAsync([INPUT]);
    await expect(FileSystem.readFileAsync(`${BUILD_FOLDER}/out/${INPUT}.d.ts`)).resolves.toBe(
      `// This file was generated by a tool. Modifying it will produce unexpected behavior${EOL}${EOL}${content}`
    );
  });

  it('checks all registered maps before emitting any declaration', async () => {
    const primaryMap: string = `${BUILD_FOLDER}/out/${INPUT}.d.ts.map`;
    const generator: TypingsGenerator<false> = createGenerator('', {
      getAdditionalOutputFiles: () => [primaryMap, `${BUILD_FOLDER}/deep/secondary/${INPUT}.d.ts.map`],
      // eslint-disable-next-line @typescript-eslint/naming-convention
      parseAndGenerateTypings: async () => {
        await FileSystem.writeFileAsync(primaryMap, 'parser-owned map', { ensureFolderExists: true });
        return {
          typingsData: 'export {};',
          declarationMappings: [
            { generatedLine: 0, generatedColumn: 0, sourcePosition: { line: 0, column: 0 } }
          ]
        };
      }
    });
    await expect(
      generator.reconcileTypingsAsync({ inputFilePaths: [INPUT], stateFilePath: statePath() })
    ).rejects.toThrow('registered declaration map');
    await expect(FileSystem.existsAsync(`${BUILD_FOLDER}/out/${INPUT}.d.ts`)).resolves.toBe(false);
    await expect(FileSystem.existsAsync(`${BUILD_FOLDER}/deep/secondary/${INPUT}.d.ts`)).resolves.toBe(false);
  });

  it.each([false, true])(
    'reprocesses a map-setting change with unchanged companion paths (cached=%s)',
    async (cached) => {
      const map: string = `${BUILD_FOLDER}/out/${INPUT}.d.ts.map`;
      const parseAsync: IOptions['parseAndGenerateTypings'] = async () => {
        calls.push(INPUT);
        await FileSystem.writeFileAsync(map, 'parser-owned map', { ensureFolderExists: true });
        return {
          typingsData: 'export {};',
          declarationMappings: [
            { generatedLine: 0, generatedColumn: 0, sourcePosition: { line: 0, column: 0 } }
          ]
        };
      };
      const overrides: Partial<IOptions> = {
        secondaryGeneratedTsFolders: [],
        generateDeclarationMaps: false,
        getAdditionalOutputFiles: () => [map],
        parseAndGenerateTypings: parseAsync
      };
      await createGenerator('', overrides).reconcileTypingsAsync({
        inputFilePaths: [INPUT],
        stateFilePath: statePath()
      });
      calls = [];
      const options = { inputFilePaths: [INPUT], changedFilePaths: [], stateFilePath: statePath() };
      if (cached) {
        await expect(
          createGenerator('', {
            ...overrides,
            generateDeclarationMaps: true,
            parseAndGenerateTypings: () => undefined
          }).reconcileTypingsAsync(options)
        ).rejects.toMatchObject({
          errors: [
            expect.objectContaining({ message: expect.stringContaining('invalidate the parser cache') })
          ]
        });
      }

      await createGenerator('', { ...overrides, generateDeclarationMaps: true }).reconcileTypingsAsync(
        options
      );
      expect(calls).toEqual([INPUT]);
      await expect(FileSystem.readFileAsync(map)).resolves.toBe('parser-owned map');
      await expect(FileSystem.readFileAsync(`${BUILD_FOLDER}/out/${INPUT}.d.ts`)).resolves.toContain(
        '//# sourceMappingURL=diagram.svg.d.ts.map'
      );
      await createGenerator('', overrides).reconcileTypingsAsync(options);
      await expect(FileSystem.readFileAsync(`${BUILD_FOLDER}/out/${INPUT}.d.ts`)).resolves.not.toContain(
        'sourceMappingURL'
      );
      await expect(FileSystem.readFileAsync(map)).resolves.toBe('parser-owned map');
    }
  );

  it('includes failing input paths and causes in the aggregate message', async () => {
    const cause: Error = new Error('Parser cannot decode this input');
    const generator: TypingsGenerator<false> = createGenerator('', {
      parseAndGenerateTypings: () => {
        throw cause;
      }
    });
    const operation: Promise<void> = generator.reconcileTypingsAsync({
      inputFilePaths: [INPUT, OTHER],
      stateFilePath: statePath()
    });
    await expect(operation).rejects.toMatchObject({
      message: expect.stringContaining(INPUT),
      errors: expect.arrayContaining([
        expect.objectContaining({ cause, message: expect.stringContaining(INPUT) }),
        expect.objectContaining({ cause, message: expect.stringContaining(OTHER) })
      ])
    });
    await expect(operation).rejects.toThrow(cause.message);
  });

  it.each([false, true])(
    'validates mapped ownership in legacy batches (sequential=%s)',
    async (sequential) => {
      const generator: TypingsGenerator<false> = createGenerator('', {
        getTypingsRelativePath: () => 'flat.d.ts',
        getAdditionalOutputFiles: () => [],
        secondaryGeneratedTsFolders: [],
        generateDeclarationMaps: false
      });
      const output: string = `${BUILD_FOLDER}/out/flat.d.ts`;
      if (sequential) {
        await generator.generateTypingsAsync([INPUT]);
        const before: unknown[] = await snapshotAsync([output]);
        await expect(generator.generateTypingsAsync([OTHER])).rejects.toThrow('both claim output');
        await expect(snapshotAsync([output])).resolves.toEqual(before);
        expect(calls).toEqual([INPUT]);
      } else {
        await expect(generator.generateTypingsAsync([INPUT, OTHER])).rejects.toThrow('both claim output');
        await expect(FileSystem.existsAsync(output)).resolves.toBe(false);
        expect(calls).toEqual([]);
      }
    }
  );

  it.each(['throw', 'invalid', 'delete'])(
    'logs and handles standalone unlink errors (%s)',
    async (failure) => {
      const generator: TypingsGenerator<false> = createGenerator('', {
        getTypingsRelativePath: () => {
          if (failure === 'throw') {
            throw new Error('Mapping failed');
          }

          return failure === 'invalid' ? '../invalid.d.ts' : 'flat.d.ts';
        },
        getAdditionalOutputFiles: () => []
      });
      if (failure === 'delete') {
        jest.spyOn(FileSystem, 'deleteFileAsync').mockRejectedValueOnce(new Error('Deletion failed'));
      }

      const errors: jest.SpyInstance = jest.spyOn(terminal, 'writeError');
      const { watcher, operation } = await startWatcherAsync(generator);
      try {
        const unlink = watcher.listeners('unlink')[0] as (input: string) => Promise<void>;
        await expect(unlink(INPUT)).resolves.toBeUndefined();
        expect(errors).toHaveBeenCalledWith(expect.stringContaining(INPUT));
      } finally {
        await stopWatcherAsync(watcher, operation);
      }
    }
  );

  it('does not let an unprocessed mapped input unlink another legacy owner', async () => {
    const generator: TypingsGenerator<false> = createGenerator('', {
      getTypingsRelativePath: () => 'flat.d.ts',
      getAdditionalOutputFiles: () => [],
      secondaryGeneratedTsFolders: [],
      generateDeclarationMaps: false
    });
    await generator.generateTypingsAsync([INPUT]);
    const output: string = `${BUILD_FOLDER}/out/flat.d.ts`;
    const before: unknown[] = await snapshotAsync([output]);
    const errors: jest.SpyInstance = jest.spyOn(terminal, 'writeError');
    const { watcher, operation } = await startWatcherAsync(generator);
    try {
      const unlink = watcher.listeners('unlink')[0] as (input: string) => Promise<void>;
      await expect(unlink(OTHER)).resolves.toBeUndefined();
      await expect(snapshotAsync([output])).resolves.toEqual(before);
      expect(errors).not.toHaveBeenCalled();
    } finally {
      await stopWatcherAsync(watcher, operation);
    }
  });

  it('does not expire a virtual legacy owner that was never present on disk', async () => {
    const generator: TypingsGenerator<false> = createGenerator('', {
      getTypingsRelativePath: () => 'flat.d.ts',
      getAdditionalOutputFiles: () => [],
      secondaryGeneratedTsFolders: [],
      generateDeclarationMaps: false,
      parseAndGenerateTypings: () => 'export {};'
    });
    await generator.generateTypingsAsync(['virtual/one.svg']);
    const output: string = `${BUILD_FOLDER}/out/flat.d.ts`;
    const before: unknown[] = await snapshotAsync([output]);
    await expect(generator.generateTypingsAsync(['virtual/two.svg'])).rejects.toThrow('both claim output');
    await expect(snapshotAsync([output])).resolves.toEqual(before);
  });

  it('allows a shared symlinked build root outside the source tree', async () => {
    const physicalRoot: string = `${TEST_FOLDER}/physical`;
    const aliasRoot: string = `${TEST_FOLDER}/alias`;
    await FileSystem.ensureFolderAsync(physicalRoot);
    await fs.symlink(physicalRoot, aliasRoot, process.platform === 'win32' ? 'junction' : 'dir');
    await createGenerator('.sized', {}, aliasRoot).reconcileTypingsAsync({
      inputFilePaths: [INPUT],
      stateFilePath: statePath('.sized', aliasRoot)
    });
    await expect(FileSystem.existsAsync(`${physicalRoot}/out/${INPUT}.sized.d.ts`)).resolves.toBe(true);
  });

  it('rejects an allowed namespace link that directs state and outputs into the source tree', async () => {
    const sourceCopy: string = `${TEST_FOLDER}/source`;
    const aliasRoot: string = `${TEST_FOLDER}/alias`;
    await FileSystem.copyFilesAsync({ sourcePath: SOURCE_FOLDER, destinationPath: sourceCopy });
    await fs.symlink(sourceCopy, aliasRoot, process.platform === 'win32' ? 'junction' : 'dir');
    const generator: TypingsGenerator<false> = createGenerator('', { srcFolder: sourceCopy }, aliasRoot);
    await expect(
      generator.reconcileTypingsAsync({ inputFilePaths: [INPUT], stateFilePath: statePath('', aliasRoot) })
    ).rejects.toThrow('source');
    await expect(FileSystem.existsAsync(`${sourceCopy}/state`)).resolves.toBe(false);
  });

  it('allows a recorded file to become a directory and recovers if the final state save fails', async () => {
    const options = { inputFilePaths: [INPUT], changedFilePaths: [], stateFilePath: statePath() };
    const overrides: Partial<IOptions> = {
      secondaryGeneratedTsFolders: [],
      generateDeclarationMaps: false,
      getAdditionalOutputFiles: () => [],
      parseAndGenerateTypings: () => 'export {};'
    };
    await createGenerator('', { ...overrides, getTypingsRelativePath: () => 'a.d.ts' }).reconcileTypingsAsync(
      options
    );
    const generator: TypingsGenerator<false> = createGenerator('', {
      ...overrides,
      getTypingsRelativePath: () => 'a.d.ts/b.d.ts'
    });
    const renameAsync: typeof fs.rename = fs.rename;
    const rename: jest.SpyInstance = jest
      .spyOn(fs, 'rename')
      .mockImplementationOnce(renameAsync)
      .mockImplementationOnce(renameAsync)
      .mockRejectedValueOnce(new Error('Final state save failed'));
    await expect(generator.reconcileTypingsAsync(options)).rejects.toThrow('Final state save failed');
    rename.mockRestore();
    await expect(FileSystem.existsAsync(`${BUILD_FOLDER}/out/a.d.ts/b.d.ts`)).resolves.toBe(true);
    await generator.reconcileTypingsAsync({ ...options, inputFilePaths: [] });
    await expect(FileSystem.existsAsync(`${BUILD_FOLDER}/out/a.d.ts/b.d.ts`)).resolves.toBe(false);
  });

  it('expires a missing legacy owner on rename and protects the replacement from a late unlink', async () => {
    const sourceCopy: string = `${TEST_FOLDER}/source`;
    await FileSystem.copyFilesAsync({ sourcePath: SOURCE_FOLDER, destinationPath: sourceCopy });
    const generator: TypingsGenerator<false> = createGenerator('', {
      srcFolder: sourceCopy,
      getTypingsRelativePath: () => 'flat.d.ts',
      getAdditionalOutputFiles: () => [],
      secondaryGeneratedTsFolders: [],
      generateDeclarationMaps: false,
      parseAndGenerateTypings: () => 'export {};'
    });
    await generator.generateTypingsAsync([INPUT]);
    await FileSystem.deleteFileAsync(`${sourceCopy}/${INPUT}`);
    await generator.generateTypingsAsync([RENAMED]);
    const output: string = `${BUILD_FOLDER}/out/flat.d.ts`;
    const before: unknown[] = await snapshotAsync([output]);
    const { watcher, operation } = await startWatcherAsync(generator);
    try {
      const unlink = watcher.listeners('unlink')[0] as (input: string) => Promise<void>;
      await expect(unlink(INPUT)).resolves.toBeUndefined();
      await expect(snapshotAsync([output])).resolves.toEqual(before);
    } finally {
      await stopWatcherAsync(watcher, operation);
    }
  });

  it('does not emit before the cleanup state commit succeeds and recovers on retry', async () => {
    const parser: jest.Mock = jest.fn(() => 'export {};');
    const overrides: Partial<IOptions> = {
      secondaryGeneratedTsFolders: [],
      generateDeclarationMaps: false,
      getAdditionalOutputFiles: () => [],
      parseAndGenerateTypings: parser
    };
    const options = { inputFilePaths: [INPUT], changedFilePaths: [], stateFilePath: statePath() };
    await createGenerator('', { ...overrides, getTypingsRelativePath: () => 'a.d.ts' }).reconcileTypingsAsync(
      options
    );
    parser.mockClear();
    const generator: TypingsGenerator<false> = createGenerator('', {
      ...overrides,
      getTypingsRelativePath: () => 'a.d.ts/b.d.ts'
    });
    const renameAsync: typeof fs.rename = fs.rename;
    const rename: jest.SpyInstance = jest
      .spyOn(fs, 'rename')
      .mockImplementationOnce(renameAsync)
      .mockRejectedValueOnce(new Error('Cleanup state save failed'));
    await expect(generator.reconcileTypingsAsync(options)).rejects.toThrow('Cleanup state save failed');
    expect(parser).not.toHaveBeenCalled();
    rename.mockRestore();
    await generator.reconcileTypingsAsync(options);
    await expect(FileSystem.existsAsync(`${BUILD_FOLDER}/out/a.d.ts/b.d.ts`)).resolves.toBe(true);
  });

  it('serializes a held unlink before the replacement watcher batch', async () => {
    const sourceCopy: string = `${TEST_FOLDER}/source`;
    await FileSystem.copyFilesAsync({ sourcePath: SOURCE_FOLDER, destinationPath: sourceCopy });
    const parser: jest.Mock = jest.fn(() => 'export {};');
    const generator: TypingsGenerator<false> = createGenerator('', {
      srcFolder: sourceCopy,
      getTypingsRelativePath: () => 'flat.d.ts',
      getAdditionalOutputFiles: () => [],
      secondaryGeneratedTsFolders: [],
      generateDeclarationMaps: false,
      parseAndGenerateTypings: parser
    });
    await generator.generateTypingsAsync([INPUT]);
    await FileSystem.deleteFileAsync(`${sourceCopy}/${INPUT}`);
    parser.mockClear();
    jest.useFakeTimers({ doNotFake: ['nextTick', 'queueMicrotask'] });
    let release!: () => void;
    let notifyDeletion!: () => void;
    let notifyEmission!: () => void;
    const gate: Promise<void> = new Promise((resolve) => {
      release = resolve;
    });
    const deleting: Promise<void> = new Promise((resolve) => {
      notifyDeletion = resolve;
    });
    const emitted: Promise<void> = new Promise((resolve) => {
      notifyEmission = resolve;
    });
    const output: string = `${BUILD_FOLDER}/out/flat.d.ts`;
    const deleteAsync: typeof FileSystem.deleteFileAsync = FileSystem.deleteFileAsync;
    jest.spyOn(FileSystem, 'deleteFileAsync').mockImplementation(async (file, options) => {
      notifyDeletion();
      await gate;
      await deleteAsync(file, options);
    });
    const writeAsync: typeof FileSystem.writeFileAsync = FileSystem.writeFileAsync;
    jest.spyOn(FileSystem, 'writeFileAsync').mockImplementation(async (file, contents, options) => {
      await writeAsync(file, contents, options);
      if (file === output) {
        notifyEmission();
      }
    });
    const { watcher, operation } = await startWatcherAsync(generator);
    const unlink = watcher.listeners('unlink')[0] as (input: string) => Promise<void>;
    const removal: Promise<void> = unlink(INPUT);
    try {
      await deleting;
      watcher.emit('add', RENAMED);
      await jest.advanceTimersByTimeAsync(100);
      expect(parser).not.toHaveBeenCalled();
      release();
      await removal;
      await emitted;
      await expect(FileSystem.existsAsync(output)).resolves.toBe(true);
      await expect(generator.generateTypingsAsync([OTHER])).rejects.toThrow('both claim output');
    } finally {
      release();
      await removal;
      await stopWatcherAsync(watcher, operation);
      jest.useRealTimers();
    }
  });

  it('unlinks exclusive companions without touching a shared replacement declaration', async () => {
    const sourceCopy: string = `${TEST_FOLDER}/source`;
    await FileSystem.copyFilesAsync({ sourcePath: SOURCE_FOLDER, destinationPath: sourceCopy });
    const generator: TypingsGenerator<false> = createGenerator('', {
      srcFolder: sourceCopy,
      getTypingsRelativePath: () => 'flat.d.ts',
      getAdditionalOutputFiles: (input) => [companionPath(input, '')],
      secondaryGeneratedTsFolders: [],
      generateDeclarationMaps: false,
      // eslint-disable-next-line @typescript-eslint/naming-convention
      parseAndGenerateTypings: async (contents, file, input) => {
        await FileSystem.writeFileAsync(companionPath(input, ''), 'companion', { ensureFolderExists: true });
        return 'export {};';
      }
    });
    await generator.generateTypingsAsync([INPUT]);
    await FileSystem.deleteFileAsync(`${sourceCopy}/${INPUT}`);
    await generator.generateTypingsAsync([RENAMED]);
    const output: string = `${BUILD_FOLDER}/out/flat.d.ts`;
    const before: unknown[] = await snapshotAsync([output, companionPath(RENAMED, '')]);
    const errors: jest.SpyInstance = jest.spyOn(terminal, 'writeError');
    const { watcher, operation } = await startWatcherAsync(generator);
    try {
      const unlink = watcher.listeners('unlink')[0] as (input: string) => Promise<void>;
      await expect(unlink(INPUT)).resolves.toBeUndefined();
      await expect(FileSystem.existsAsync(companionPath(INPUT, ''))).resolves.toBe(false);
      await expect(snapshotAsync([output, companionPath(RENAMED, '')])).resolves.toEqual(before);
      expect(errors).not.toHaveBeenCalled();
    } finally {
      await stopWatcherAsync(watcher, operation);
    }
  });

  it.each([false, true])(
    'does not resurrect a removed mapped dependency consumer (full scan=%s)',
    async (fullScan) => {
      const sourceCopy: string = `${TEST_FOLDER}/source`;
      await FileSystem.copyFilesAsync({ sourcePath: SOURCE_FOLDER, destinationPath: sourceCopy });
      const generator: TypingsGenerator<false> = createGenerator('', {
        srcFolder: sourceCopy,
        getTypingsRelativePath: (input) => (input === OTHER ? 'dependency.d.ts' : 'flat.d.ts'),
        getAdditionalOutputFiles: () => [],
        secondaryGeneratedTsFolders: [],
        generateDeclarationMaps: false,
        parseAndGenerateTypings: (contents, file, input) => {
          calls.push(input);
          if (input === INPUT) {
            generator.registerDependency(file, OTHER);
          }

          return 'export {};';
        }
      });
      await generator.generateTypingsAsync([INPUT, OTHER]);
      await FileSystem.deleteFileAsync(`${sourceCopy}/${INPUT}`);
      calls = [];
      await generator.generateTypingsAsync(fullScan ? undefined : [OTHER, RENAMED]);
      expect(calls.sort()).toEqual([OTHER, RENAMED].sort());
      await expect(FileSystem.existsAsync(`${BUILD_FOLDER}/out/flat.d.ts`)).resolves.toBe(true);
    }
  );
});
