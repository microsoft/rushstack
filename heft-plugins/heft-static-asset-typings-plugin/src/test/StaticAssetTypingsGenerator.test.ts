// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import * as path from 'node:path';

import type {
  GlobFn,
  HeftConfiguration,
  IHeftTaskHooks,
  IHeftTaskSession,
  IWatchedFileState,
  WatchGlobFn
} from '@rushstack/heft';
import { MockScopedLogger } from '@rushstack/heft/lib/pluginFramework/logging/MockScopedLogger';
import { FileSystem, JsonFile, Path } from '@rushstack/node-core-library';
import { StringBufferTerminalProvider, Terminal } from '@rushstack/terminal';
import { TypingsGenerator } from '@rushstack/typings-generator';

import {
  createTypingsGeneratorAsync,
  hasChanges,
  type IRunGeneratorOptions,
  type IStaticAssetTypingsGenerator
} from '../StaticAssetTypingsGenerator';
import SourceAssetsPlugin from '../SourceAssetsPlugin';
import type { IResourceStaticAssetTypingsConfigurationJson } from '../types';

const PROJECT_FOLDER: string = Path.convertToSlashes(path.resolve(__dirname, '../..'));
const OUTPUT_RELATIVE_FOLDER: string = 'temp/static-asset-incremental-tests';
const OUTPUT_FOLDER: string = `${PROJECT_FOLDER}/${OUTPUT_RELATIVE_FOLDER}`;
const INPUT: string = 'nested/original.txt';
const RENAMED: string = 'nested/renamed.txt';

describe('Static asset incremental generation', () => {
  let globAsync: jest.MockedFunction<GlobFn>;
  let watchGlobAsync: jest.MockedFunction<WatchGlobFn>;
  let emit: jest.Mock;
  let version: string;

  beforeEach(async () => {
    await FileSystem.ensureEmptyFolderAsync(OUTPUT_FOLDER);
    globAsync = jest.fn<ReturnType<GlobFn>, Parameters<GlobFn>>(async () => [INPUT]);
    watchGlobAsync = jest.fn<ReturnType<WatchGlobFn>, Parameters<WatchGlobFn>>(
      async () => new Map([[INPUT, { changed: true }]])
    );
    version = 'v1';
    emit = jest.fn(async (filePath: string, relativePath: string, oldVersion: string | undefined) => {
      if (oldVersion === version) {
        return undefined;
      }

      for (const folder of ['cjs', 'esm']) {
        await FileSystem.writeFileAsync(`${OUTPUT_FOLDER}/${folder}/${relativePath}.js`, version, {
          ensureFolderExists: true
        });
      }

      return version;
    });
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  afterAll(async () => {
    await FileSystem.deleteFolderAsync(OUTPUT_FOLDER);
  });

  function runOptions(watch: boolean = true): IRunGeneratorOptions {
    return {
      abortSignal: new AbortController().signal,
      globAsync,
      watchGlobAsync: watch ? watchGlobAsync : undefined
    };
  }

  async function createGeneratorAsync(
    configuration: Partial<IResourceStaticAssetTypingsConfigurationJson> = {},
    companionFolders: readonly string[] = ['cjs', 'esm']
  ): Promise<IStaticAssetTypingsGenerator> {
    const terminal: Terminal = new Terminal(new StringBufferTerminalProvider());
    const taskSession: Pick<IHeftTaskSession, 'logger' | 'tempFolderPath'> = {
      logger: new MockScopedLogger(terminal),
      tempFolderPath: `${OUTPUT_FOLDER}/task`
    };
    const generator: IStaticAssetTypingsGenerator | false = await createTypingsGeneratorAsync(
      taskSession as IHeftTaskSession,
      {
        slashNormalizedBuildFolderPath: PROJECT_FOLDER,
        tryGetConfigAsync: async () => ({
          fileExtensions: ['.txt'],
          sourceFolderPath: 'src/test/fixtures/static-assets',
          generatedTsFolders: [`${OUTPUT_RELATIVE_FOLDER}/primary`, `${OUTPUT_RELATIVE_FOLDER}/secondary`],
          ...configuration
        }),
        getAdditionalOutputFiles: (input) =>
          companionFolders.map((folder) => `${OUTPUT_FOLDER}/${folder}/${input}.js`),
        additionalOutputCacheKey: JSON.stringify(
          companionFolders.map((folder) => `${OUTPUT_FOLDER}/${folder}`)
        ),
        getVersionAndEmitOutputFilesAsync: emit
      }
    );
    if (generator === false) {
      throw new Error('Expected the configured static asset generator');
    }

    return generator;
  }

  function outputFiles(input: string): string[] {
    return [
      ...['primary', 'secondary'].map((folder) => `${OUTPUT_FOLDER}/${folder}/${input}.d.ts`),
      ...['cjs', 'esm'].map((folder) => `${OUTPUT_FOLDER}/${folder}/${input}.js`)
    ];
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

  function setSnapshot(inputs: readonly string[], changed: boolean = false): void {
    const snapshot: Map<string, IWatchedFileState> = new Map(inputs.map((input) => [input, { changed }]));
    watchGlobAsync.mockResolvedValue(snapshot);
  }

  it('preserves unchanged outputs and content-version caching', async () => {
    const generator: IStaticAssetTypingsGenerator = await createGeneratorAsync();
    await generator.runIncrementalAsync(runOptions());
    const files: string[] = outputFiles(INPUT);
    const before: unknown[] = await snapshotAsync(files);
    const write: jest.SpyInstance = jest.spyOn(FileSystem, 'writeFileAsync');
    emit.mockClear();
    setSnapshot([INPUT]);
    await generator.runIncrementalAsync(runOptions());
    expect(emit).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
    await expect(snapshotAsync(files)).resolves.toEqual(before);

    version = 'v2';
    setSnapshot([INPUT], true);
    await generator.runIncrementalAsync(runOptions());
    expect(emit).toHaveBeenCalledTimes(1);
    await expect(snapshotAsync(files.slice(0, 2))).resolves.toEqual(before.slice(0, 2));
    await expect(FileSystem.readFileAsync(files[2])).resolves.toBe('v2');
  });

  it('preserves declaration caching when a removal and a successful edit share a batch', async () => {
    const generator: IStaticAssetTypingsGenerator = await createGeneratorAsync();
    setSnapshot([INPUT, RENAMED], true);
    await generator.runIncrementalAsync(runOptions());
    const declarations: string[] = outputFiles(RENAMED).slice(0, 2);
    const before: unknown[] = await snapshotAsync(declarations);
    version = 'v2';
    setSnapshot([RENAMED], true);
    await generator.runIncrementalAsync(runOptions());
    await expect(snapshotAsync(declarations)).resolves.toEqual(before);
    await expect(FileSystem.readFileAsync(outputFiles(RENAMED)[2])).resolves.toBe('v2');
    for (const file of outputFiles(INPUT)) {
      await expect(FileSystem.existsAsync(file)).resolves.toBe(false);
    }
  });

  it.each([
    { failure: 'deletion', restart: false },
    { failure: 'deletion', restart: true },
    { failure: 'cache-write', restart: false }
  ])(
    'retries a surviving edit after mixed-batch $failure failure (restart=$restart)',
    async ({ failure, restart }) => {
      const generator: IStaticAssetTypingsGenerator = await createGeneratorAsync();
      setSnapshot([INPUT, RENAMED], true);
      await generator.runIncrementalAsync(runOptions());
      version = 'v2';
      setSnapshot([RENAMED], true);
      emit.mockClear();
      const error: Error = new Error(`${failure} failed`);
      const fault: jest.SpyInstance =
        failure === 'deletion'
          ? jest.spyOn(FileSystem, 'deleteFileAsync').mockRejectedValue(error)
          : jest.spyOn(FileSystem, 'writeFileAsync').mockRejectedValueOnce(error);
      await expect(generator.runIncrementalAsync(runOptions())).rejects.toBe(error);
      expect(emit).not.toHaveBeenCalled();
      fault.mockRestore();

      const nextGenerator: IStaticAssetTypingsGenerator = restart ? await createGeneratorAsync() : generator;
      setSnapshot([RENAMED]);
      await nextGenerator.runIncrementalAsync(runOptions());
      await expect(FileSystem.readFileAsync(outputFiles(RENAMED)[2])).resolves.toBe('v2');
      await expect(FileSystem.readFileAsync(outputFiles(RENAMED)[3])).resolves.toBe('v2');
      for (const file of outputFiles(INPUT)) {
        await expect(FileSystem.existsAsync(file)).resolves.toBe(false);
      }
    }
  );

  it('cleans a rename and tracks a new input even without a changed flag', async () => {
    const generator: IStaticAssetTypingsGenerator = await createGeneratorAsync();
    await generator.runIncrementalAsync(runOptions());
    setSnapshot([RENAMED]);
    await generator.runIncrementalAsync(runOptions());
    for (const file of outputFiles(INPUT)) {
      await expect(FileSystem.existsAsync(file)).resolves.toBe(false);
    }

    for (const file of outputFiles(RENAMED)) {
      await expect(FileSystem.existsAsync(file)).resolves.toBe(true);
    }
  });

  it('removes the last tracked input without touching another generator or rescanning', async () => {
    const generator: IStaticAssetTypingsGenerator = await createGeneratorAsync();
    await generator.runIncrementalAsync(runOptions());
    const unrelated: string = `${OUTPUT_FOLDER}/primary/another-generator.d.ts`;
    await FileSystem.writeFileAsync(unrelated, 'preserved');
    emit.mockClear();
    setSnapshot([]);
    await generator.runIncrementalAsync(runOptions());
    for (const file of outputFiles(INPUT)) {
      await expect(FileSystem.existsAsync(file)).resolves.toBe(false);
    }

    expect(emit).not.toHaveBeenCalled();
    expect(globAsync).not.toHaveBeenCalled();
    await expect(FileSystem.readFileAsync(unrelated)).resolves.toBe('preserved');
    await expect(FileSystem.readFileAsync(`${OUTPUT_FOLDER}/task/static-assets.json`)).resolves.not.toContain(
      INPUT
    );
  });

  it('cleans cached removed inputs after restarting and regenerates them if re-added', async () => {
    await (await createGeneratorAsync()).runIncrementalAsync(runOptions());
    setSnapshot([]);
    const restarted: IStaticAssetTypingsGenerator = await createGeneratorAsync();
    await restarted.runIncrementalAsync(runOptions());
    for (const file of outputFiles(INPUT)) {
      await expect(FileSystem.existsAsync(file)).resolves.toBe(false);
    }

    setSnapshot([INPUT]);
    await restarted.runIncrementalAsync(runOptions());
    for (const file of outputFiles(INPUT)) {
      await expect(FileSystem.existsAsync(file)).resolves.toBe(true);
    }
  });

  it('uses the regular-build snapshot to clean removed inputs without a fallback full scan', async () => {
    const generator: IStaticAssetTypingsGenerator = await createGeneratorAsync();
    await generator.runIncrementalAsync(runOptions(false));
    globAsync.mockResolvedValue([]);
    emit.mockClear();
    await generator.runIncrementalAsync(runOptions(false));
    for (const file of outputFiles(INPUT)) {
      await expect(FileSystem.existsAsync(file)).resolves.toBe(false);
    }

    expect(emit).not.toHaveBeenCalled();
    expect(watchGlobAsync).not.toHaveBeenCalled();
  });

  it('retains removal history after a deletion failure so the next run retries it', async () => {
    const generator: IStaticAssetTypingsGenerator = await createGeneratorAsync();
    await generator.runIncrementalAsync(runOptions());
    setSnapshot([]);
    const failure: Error = new Error('Deletion denied');
    const remove: jest.SpyInstance = jest.spyOn(FileSystem, 'deleteFileAsync').mockRejectedValue(failure);
    await expect(generator.runIncrementalAsync(runOptions())).rejects.toBe(failure);
    const cached: { fileVersions: [string, string][] } = await JsonFile.loadAsync(
      `${OUTPUT_FOLDER}/task/static-assets.json`
    );
    const versions: Map<string, string> = new Map(cached.fileVersions);
    expect(versions.has(INPUT)).toBe(true);
    expect(versions.get(INPUT)).toBeFalsy();
    remove.mockRestore();
    await generator.runIncrementalAsync(runOptions());
    for (const file of outputFiles(INPUT)) {
      await expect(FileSystem.existsAsync(file)).resolves.toBe(false);
    }
  });

  it.each([
    { restart: false, changed: true },
    { restart: true, changed: false }
  ])(
    'regenerates all outputs after partial deletion and a same-content re-add (restart=$restart)',
    async ({ restart, changed }) => {
      const generator: IStaticAssetTypingsGenerator = await createGeneratorAsync();
      await generator.runIncrementalAsync(runOptions());
      const files: string[] = outputFiles(INPUT);
      const failure: Error = new Error('Partial deletion failed');
      const remove: jest.SpyInstance = jest
        .spyOn(TypingsGenerator.prototype, 'deleteTypingsAsync')
        .mockImplementationOnce(async () => {
          await FileSystem.deleteFileAsync(files[0]);
          await FileSystem.deleteFileAsync(files[2]);
          throw failure;
        });
      setSnapshot([]);
      await expect(generator.runIncrementalAsync(runOptions())).rejects.toBe(failure);
      remove.mockRestore();

      const nextGenerator: IStaticAssetTypingsGenerator = restart ? await createGeneratorAsync() : generator;
      emit.mockClear();
      setSnapshot([INPUT], changed);
      await nextGenerator.runIncrementalAsync(runOptions());
      for (const file of files) {
        await expect(FileSystem.existsAsync(file)).resolves.toBe(true);
      }

      expect(emit).toHaveBeenCalledTimes(1);
      await expect(FileSystem.readFileAsync(files[2])).resolves.toBe('v1');
      await expect(FileSystem.readFileAsync(files[3])).resolves.toBe('v1');
    }
  );

  it('waits for a delayed sibling deletion before rejecting and accepting a re-add', async () => {
    const generator: IStaticAssetTypingsGenerator = await createGeneratorAsync();
    await generator.runIncrementalAsync(runOptions());
    const files: string[] = outputFiles(INPUT);
    const failure: Error = new Error('Sibling deletion failed');
    let release!: () => void;
    let notifyStarted!: () => void;
    let notifyCompleted!: () => void;
    const gate: Promise<void> = new Promise((resolve) => {
      release = resolve;
    });
    const started: Promise<void> = new Promise((resolve) => {
      notifyStarted = resolve;
    });
    const completed: Promise<void> = new Promise((resolve) => {
      notifyCompleted = resolve;
    });
    const deleteFileAsync: typeof FileSystem.deleteFileAsync = FileSystem.deleteFileAsync;
    const remove: jest.SpyInstance = jest
      .spyOn(FileSystem, 'deleteFileAsync')
      .mockImplementation(async (file) => {
        if (file === files[0]) {
          await started;
          throw failure;
        }

        if (file === files[2]) {
          notifyStarted();
          await gate;
          try {
            await deleteFileAsync(file);
          } finally {
            notifyCompleted();
          }
        } else {
          await deleteFileAsync(file);
        }
      });
    setSnapshot([]);
    const operation: Promise<void> = generator.runIncrementalAsync(runOptions());
    let finished: boolean = false;
    const observed: Promise<void> = operation.then(
      () => {
        finished = true;
      },
      () => {
        finished = true;
      }
    );
    try {
      await started;
      await new Promise<void>((resolve) => {
        setImmediate(resolve);
      });
      expect(finished).toBe(false);
      release();
      await completed;
      await expect(operation).rejects.toBe(failure);
      remove.mockRestore();

      setSnapshot([INPUT]);
      await generator.runIncrementalAsync(runOptions());
      for (const file of files) {
        await expect(FileSystem.existsAsync(file)).resolves.toBe(true);
      }
    } finally {
      release();
      await completed;
      await observed;
      remove.mockRestore();
    }
  });

  it.each(['source', 'declarations', 'companions'])(
    'discards stale deletion history when the %s configuration changes',
    async (change) => {
      await (await createGeneratorAsync()).runIncrementalAsync(runOptions());
      const cachePath: string = `${OUTPUT_FOLDER}/task/static-assets.json`;
      const oldCache: { pluginVersion: string } = await JsonFile.loadAsync(cachePath);
      const configuration: Partial<IResourceStaticAssetTypingsConfigurationJson> = {};
      if (change === 'source') {
        configuration.sourceFolderPath = `${OUTPUT_RELATIVE_FOLDER}/empty-source`;
        await FileSystem.ensureFolderAsync(`${OUTPUT_FOLDER}/empty-source`);
      } else if (change === 'declarations') {
        configuration.generatedTsFolders = [`${OUTPUT_RELATIVE_FOLDER}/new-declarations`];
      }

      const companions: string[] = change === 'companions' ? ['new-cjs', 'new-esm'] : ['cjs', 'esm'];
      const declarations: string[] = configuration.generatedTsFolders ?? [
        `${OUTPUT_RELATIVE_FOLDER}/primary`,
        `${OUTPUT_RELATIVE_FOLDER}/secondary`
      ];
      const preserved: string[] = [
        ...declarations.map((folder) => `${PROJECT_FOLDER}/${folder}/${INPUT}.d.ts`),
        ...companions.map((folder) => `${OUTPUT_FOLDER}/${folder}/${INPUT}.js`)
      ];
      for (const file of preserved) {
        await FileSystem.writeFileAsync(file, 'another generator owns this output', {
          ensureFolderExists: true
        });
      }

      const before: unknown[] = await snapshotAsync(preserved);
      setSnapshot([]);
      const generator: IStaticAssetTypingsGenerator = await createGeneratorAsync(configuration, companions);
      await generator.runIncrementalAsync(runOptions());
      await expect(snapshotAsync(preserved)).resolves.toEqual(before);
      const newCache: { pluginVersion: string; fileVersions: [string, string][] } =
        await JsonFile.loadAsync(cachePath);
      expect(newCache.pluginVersion).not.toBe(oldCache.pluginVersion);
      expect(newCache.fileVersions).toEqual([]);
    }
  );

  it('retries a failed configuration-cache reset without deleting shared outputs', async () => {
    await (await createGeneratorAsync()).runIncrementalAsync(runOptions());
    const files: string[] = outputFiles(INPUT);
    const before: unknown[] = await snapshotAsync(files);
    const generator: IStaticAssetTypingsGenerator = await createGeneratorAsync({
      generatedTsFolders: [`${OUTPUT_RELATIVE_FOLDER}/new-declarations`]
    });
    setSnapshot([]);
    const failure: Error = new Error('Cache reset failed');
    jest.spyOn(FileSystem, 'writeFileAsync').mockRejectedValueOnce(failure);
    await expect(generator.runIncrementalAsync(runOptions())).rejects.toBe(failure);
    await generator.runIncrementalAsync(runOptions());
    await expect(snapshotAsync(files)).resolves.toEqual(before);
    const cache: { fileVersions: [string, string][] } = await JsonFile.loadAsync(
      `${OUTPUT_FOLDER}/task/static-assets.json`
    );
    expect(cache.fileVersions).toEqual([]);
  });

  it('drains source JavaScript writes before reporting failure and deleting the input', async () => {
    const sourceProject: string = `${OUTPUT_FOLDER}/source-project`;
    await FileSystem.copyFilesAsync({
      sourcePath: `${PROJECT_FOLDER}/src/test/fixtures/static-assets`,
      destinationPath: `${sourceProject}/src`
    });
    const terminal: Terminal = new Terminal(new StringBufferTerminalProvider());
    const tapPromise: jest.Mock = jest.fn();
    const runHook: Pick<IHeftTaskHooks['run'], 'tapPromise'> = { tapPromise };
    const incrementalHook: Pick<IHeftTaskHooks['runIncremental'], 'tapPromise'> = { tapPromise };
    const hooks: Pick<IHeftTaskHooks, 'run' | 'runIncremental'> = {
      run: runHook as IHeftTaskHooks['run'],
      runIncremental: incrementalHook as IHeftTaskHooks['runIncremental']
    };
    const session: Pick<IHeftTaskSession, 'logger' | 'tempFolderPath' | 'hooks'> = {
      logger: new MockScopedLogger(terminal),
      tempFolderPath: `${OUTPUT_FOLDER}/source-task`,
      hooks: hooks as IHeftTaskHooks
    };
    const configuration: Pick<HeftConfiguration, 'slashNormalizedBuildFolderPath'> = {
      slashNormalizedBuildFolderPath: sourceProject
    };
    new SourceAssetsPlugin().apply(session as IHeftTaskSession, configuration as HeftConfiguration, {
      configType: 'inline',
      config: {
        fileExtensions: ['.txt'],
        generatedTsFolders: ['typings'],
        cjsOutputFolders: ['cjs'],
        esmOutputFolders: ['esm']
      }
    });
    const runAsync = tapPromise.mock.calls[1][1] as (options: IRunGeneratorOptions) => Promise<void>;
    await runAsync(runOptions());
    await FileSystem.copyFilesAsync({
      sourcePath: `${PROJECT_FOLDER}/src/test/fixtures/static-assets/${RENAMED}`,
      destinationPath: `${sourceProject}/src/${INPUT}`
    });
    const cjs: string = `${sourceProject}/cjs/${INPUT}.js`;
    const esm: string = `${sourceProject}/esm/${INPUT}.js`;
    const failure: Error = new Error('Source emission failed');
    let release!: () => void;
    let notifyStarted!: () => void;
    let notifyCompleted!: () => void;
    const gate: Promise<void> = new Promise((resolve) => {
      release = resolve;
    });
    const started: Promise<void> = new Promise((resolve) => {
      notifyStarted = resolve;
    });
    const completed: Promise<void> = new Promise((resolve) => {
      notifyCompleted = resolve;
    });
    const writeBuffersAsync: typeof FileSystem.writeBuffersToFileAsync = FileSystem.writeBuffersToFileAsync;
    const write: jest.SpyInstance = jest
      .spyOn(FileSystem, 'writeBuffersToFileAsync')
      .mockImplementation(async (file, buffers, options) => {
        if (file === cjs) {
          await started;
          throw failure;
        }

        notifyStarted();
        await gate;
        try {
          await writeBuffersAsync(file, buffers, options);
        } finally {
          notifyCompleted();
        }
      });
    const errors: jest.SpyInstance = jest.spyOn(terminal, 'writeError');
    setSnapshot([INPUT], true);
    const operation: Promise<void> = runAsync(runOptions());
    let finished: boolean = false;
    const observed: Promise<void> = operation.then(
      () => {
        finished = true;
      },
      () => {
        finished = true;
      }
    );
    try {
      await started;
      await new Promise<void>((resolve) => {
        setImmediate(resolve);
      });
      expect(finished).toBe(false);
      expect(errors).not.toHaveBeenCalled();
      release();
      await completed;
      await operation;
      expect(errors).toHaveBeenCalledWith(expect.stringContaining(failure.message));
      write.mockRestore();

      setSnapshot([]);
      await runAsync(runOptions());
      for (const file of [cjs, esm, `${sourceProject}/typings/${INPUT}.d.ts`]) {
        await expect(FileSystem.existsAsync(file)).resolves.toBe(false);
      }
    } finally {
      release();
      await completed;
      await observed;
      write.mockRestore();
    }
  });
});

describe('hasChanges', () => {
  it('returns false for two empty maps', () => {
    const current: Map<string, string> = new Map();
    const old: Map<string, string> = new Map();
    expect(hasChanges(current, old)).toBe(false);
  });

  it('returns false for identical maps', () => {
    const current: Map<string, string> = new Map([
      ['a.png', 'v1'],
      ['b.png', 'v2']
    ]);
    const old: Map<string, string> = new Map([
      ['a.png', 'v1'],
      ['b.png', 'v2']
    ]);
    expect(hasChanges(current, old)).toBe(false);
  });

  it('returns true when current has more entries', () => {
    const current: Map<string, string> = new Map([
      ['a.png', 'v1'],
      ['b.png', 'v2']
    ]);
    const old: Map<string, string> = new Map([['a.png', 'v1']]);
    expect(hasChanges(current, old)).toBe(true);
  });

  it('returns true when old has more entries', () => {
    const current: Map<string, string> = new Map([['a.png', 'v1']]);
    const old: Map<string, string> = new Map([
      ['a.png', 'v1'],
      ['b.png', 'v2']
    ]);
    expect(hasChanges(current, old)).toBe(true);
  });

  it('returns true when a value differs', () => {
    const current: Map<string, string> = new Map([
      ['a.png', 'v1'],
      ['b.png', 'v3']
    ]);
    const old: Map<string, string> = new Map([
      ['a.png', 'v1'],
      ['b.png', 'v2']
    ]);
    expect(hasChanges(current, old)).toBe(true);
  });

  it('returns true when a key differs', () => {
    const current: Map<string, string> = new Map([['a.png', 'v1']]);
    const old: Map<string, string> = new Map([['b.png', 'v1']]);
    expect(hasChanges(current, old)).toBe(true);
  });

  it('returns true when current is empty and old has entries', () => {
    const current: Map<string, string> = new Map();
    const old: Map<string, string> = new Map([['a.png', 'v1']]);
    expect(hasChanges(current, old)).toBe(true);
  });

  it('returns true when current has entries and old is empty', () => {
    const current: Map<string, string> = new Map([['a.png', 'v1']]);
    const old: Map<string, string> = new Map();
    expect(hasChanges(current, old)).toBe(true);
  });
});
