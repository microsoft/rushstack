// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import * as path from 'node:path';
import { EOL } from 'node:os';

import glob from 'fast-glob';
import * as chokidar from 'chokidar';

import { type ITerminal, Terminal, ConsoleTerminalProvider } from '@rushstack/terminal';
import { FileSystem, Path, NewlineKind, Async } from '@rushstack/node-core-library';

import { type IDeclarationMapping, serializeDeclarationMap } from './DeclarationMap';
import {
  type ITypingsGeneratorInputState,
  getRelativeOutputPath,
  loadTypingsGeneratorStateAsync,
  normalizeInputFilePath,
  saveTypingsGeneratorStateAsync,
  validateOutputFileLocationsAsync
} from './TypingsGeneratorState';

interface IInputOutputPlan {
  typingsFilePaths: string[];
  outputFilePaths: string[];
  additionalOutputFilePaths: ReadonlySet<string>;
}

interface IOutputIndex {
  filePaths: ReadonlySet<string>;
  folderPaths: ReadonlySet<string>;
}

function indexOutputPaths(filePaths: Iterable<string>): IOutputIndex {
  const files: Set<string> = new Set();
  const folders: Set<string> = new Set();
  for (const file of filePaths) {
    const key: string = file.toLowerCase();
    files.add(key);
    let parent: string = path.posix.dirname(key);
    while (parent !== '.' && parent !== '/') {
      folders.add(parent);
      parent = path.posix.dirname(parent);
    }
  }

  return { filePaths: files, folderPaths: folders };
}

function overlapsOutputPath(file: string, index: IOutputIndex): boolean {
  const key: string = file.toLowerCase();
  if (index.filePaths.has(key) || index.folderPaths.has(key)) {
    return true;
  }

  let parent: string = path.posix.dirname(key);
  while (parent !== '.' && parent !== '/') {
    if (index.filePaths.has(parent)) {
      return true;
    }

    parent = path.posix.dirname(parent);
  }

  return false;
}

function validateOutputPlans(plans: ReadonlyMap<string, IInputOutputPlan>): void {
  const owners: Map<string, { input: string; output: string }> = new Map();
  for (const [input, { outputFilePaths }] of plans) {
    for (const output of outputFilePaths) {
      const key: string = output.toLowerCase();
      const previous: { input: string; output: string } | undefined = owners.get(key);
      if (previous && (previous.input !== input || previous.output !== output)) {
        throw new Error(`Inputs "${previous.input}" and "${input}" both claim output "${output}"`);
      }

      owners.set(key, { input, output });
    }
  }

  for (const [output, { input }] of owners) {
    let parent: string = path.posix.dirname(output);
    while (parent !== '.' && parent !== '/') {
      const parentOwner: { input: string; output: string } | undefined = owners.get(parent);
      if (parentOwner) {
        throw new Error(
          `Inputs "${parentOwner.input}" and "${input}" have a file/directory output conflict: "${parent}" and "${output}"`
        );
      }

      parent = path.posix.dirname(parent);
    }
  }
}

/**
 * Typings content produced by a parser, along with the information needed to emit a declaration
 * source map for it.
 *
 * @public
 */
export interface IGeneratedTypings {
  /**
   * The generated typings content, excluding the generated file header.
   */
  typingsData: string;

  /**
   * Positions associating declarations in {@link IGeneratedTypings.typingsData} with the source
   * file that produced them. When omitted or empty, no declaration map is emitted.
   */
  declarationMappings?: readonly IDeclarationMapping[];
}

/**
 * @public
 */
export interface ITypingsGeneratorBaseOptions {
  srcFolder: string;
  generatedTsFolder: string;
  secondaryGeneratedTsFolders?: string[];
  globsToIgnore?: string[];
  terminal?: ITerminal;

  /**
   * Maps a real input path, relative to `srcFolder`, to its declaration path relative to each
   * generated typings folder. Must return a downward-relative path ending in `.d.ts`.
   * This callback must be deterministic and must not read or modify files.
   *
   * @defaultValue The input path followed by `.d.ts`.
   */
  getTypingsRelativePath?: (relativePath: string) => string;

  /**
   * If true, a `.d.ts.map` file is emitted next to each generated `.d.ts` file whose parser
   * provided declaration positions. This allows editors to resolve "go to definition" to the
   * original source file instead of the generated typings.
   *
   * @defaultValue false
   */
  generateDeclarationMaps?: boolean;
}

/**
 * Options for reconciling a complete input snapshot supplied by an external watcher.
 *
 * @public
 */
export interface ITypingsGeneratorReconcileOptions {
  /**
   * The complete set of current inputs, relative to `srcFolder`. An empty snapshot removes
   * this generator's previously recorded outputs.
   */
  inputFilePaths: readonly string[];

  /**
   * Paths changed since the preceding successful call, relative to `srcFolder` or absolute.
   * May include registered dependencies outside the input snapshot. Omit to process all inputs;
   * an empty array processes only new, incomplete, or pending inputs and removals.
   * Retain and replay changed paths after rejection, or omit this option on the next call.
   */
  changedFilePaths?: readonly string[];

  /**
   * Absolute path to a persistent ownership file unique to this generator. Preserve this file
   * alongside its outputs, with the same relative folder layout. Outputs must be on its volume.
   * Output paths must be exclusively owned by this generator; overlapping writers are unsupported.
   */
  stateFilePath: string;
}

/**
 * @public
 */
export interface ITypingsGeneratorOptionsWithoutReadFile<
  TTypingsResult = string | undefined,
  TFileContents = string
> extends ITypingsGeneratorBaseOptions {
  fileExtensions: string[];
  parseAndGenerateTypings: (
    fileContents: TFileContents,
    filePath: string,
    relativePath: string
  ) => TTypingsResult | Promise<TTypingsResult>;
  getAdditionalOutputFiles?: (relativePath: string) => string[];
}

/**
 * @public
 */
export type ReadFile<TFileContents = string> = (
  filePath: string,
  relativePath: string
) => Promise<TFileContents> | TFileContents;

/**
 * @public
 */
export interface ITypingsGeneratorOptions<
  TTypingsResult = string | undefined,
  TFileContents extends string = string
> extends ITypingsGeneratorOptionsWithoutReadFile<TTypingsResult, TFileContents> {
  readFile?: ReadFile<TFileContents>;
}

/**
 * Options for a TypingsGenerator that needs to customize how files are read.
 *
 * @public
 */
export interface ITypingsGeneratorOptionsWithCustomReadFile<
  TTypingsResult = string | undefined,
  TFileContents = string
> extends ITypingsGeneratorOptionsWithoutReadFile<TTypingsResult, TFileContents> {
  readFile: ReadFile<TFileContents>;
}

/**
 * This is a simple tool that generates .d.ts files for non-TS files.
 *
 * @public
 */
export class TypingsGenerator<TFileContents = string> {
  #reconciling: boolean = false;
  #legacyOutputPlans: Map<string, IInputOutputPlan> = new Map();
  #legacySourcesSeen: Set<string> = new Set();

  // Map of resolved consumer file path -> Set<resolved dependency file path>
  readonly #dependenciesOfFile: Map<string, Set<string>>;

  // Map of resolved dependency file path -> Set<resolved consumer file path>
  readonly #consumersOfFile: Map<string, Set<string>>;

  // Map of resolved file path -> relative file path
  readonly #relativePaths: Map<string, string>;

  protected readonly _options: ITypingsGeneratorOptionsWithCustomReadFile<
    string | IGeneratedTypings | undefined,
    TFileContents
  >;

  protected readonly terminal: ITerminal;

  /**
   * The folder path that contains all input source files.
   */
  public readonly sourceFolderPath: string;

  /**
   * The glob pattern used to find input files to process.
   */
  public readonly inputFileGlob: string;

  /**
   * The glob patterns that should be ignored when finding input files to process.
   */
  public readonly ignoredFileGlobs: readonly string[];

  public constructor(
    options: TFileContents extends string
      ? ITypingsGeneratorOptions<string | IGeneratedTypings | undefined, TFileContents>
      : never
  );
  public constructor(
    options: ITypingsGeneratorOptionsWithCustomReadFile<string | IGeneratedTypings | undefined, TFileContents>
  );
  public constructor(
    options: ITypingsGeneratorOptionsWithCustomReadFile<string | IGeneratedTypings | undefined, TFileContents>
  ) {
    const {
      readFile = (filePath: string, relativePath: string): Promise<TFileContents> =>
        FileSystem.readFileAsync(filePath) as Promise<TFileContents>,
      generatedTsFolder,
      srcFolder,
      fileExtensions,
      globsToIgnore = [],
      terminal = new Terminal(new ConsoleTerminalProvider({ verboseEnabled: true }))
    } = options;
    this._options = {
      ...options,
      readFile
    };

    if (!generatedTsFolder) {
      throw new Error('generatedTsFolder must be provided');
    }

    if (!srcFolder) {
      throw new Error('srcFolder must be provided');
    }
    this.sourceFolderPath = srcFolder;

    if (Path.isUnder(srcFolder, generatedTsFolder)) {
      throw new Error('srcFolder must not be under generatedTsFolder');
    }

    if (Path.isUnder(generatedTsFolder, srcFolder)) {
      throw new Error('generatedTsFolder must not be under srcFolder');
    }

    if (!fileExtensions || fileExtensions.length === 0) {
      throw new Error('At least one file extension must be provided.');
    }

    this.ignoredFileGlobs = globsToIgnore;

    this.terminal = terminal;

    this._options.fileExtensions = this.#normalizeFileExtensions(fileExtensions);

    this.#dependenciesOfFile = new Map();
    this.#consumersOfFile = new Map();
    this.#relativePaths = new Map();

    this.inputFileGlob = `**/*+(${this._options.fileExtensions.join('|')})`;
  }

  /**
   * Generate typings for the provided input files.
   *
   * @param relativeFilePaths - The input files to process, relative to the source folder. If not provided,
   * all input files will be processed.
   */
  public async generateTypingsAsync(relativeFilePaths?: string[]): Promise<void> {
    let checkFilePaths: boolean = true;
    if (!relativeFilePaths?.length) {
      checkFilePaths = false; // Don't check file paths if we generate them
      relativeFilePaths = await glob(this.inputFileGlob, {
        cwd: this.sourceFolderPath,
        ignore: this.ignoredFileGlobs as string[],
        onlyFiles: true
      });
    }

    await this.#reprocessFilesAsync(relativeFilePaths!, checkFilePaths, !checkFilePaths);
  }

  /**
   * Reconcile a complete input snapshot without starting a watcher or scanning output folders.
   * Only recorded or explicitly planned files are modified. Failed inputs are retried even when
   * the next changed-file list is empty. File changes are not transactional.
   *
   * @remarks
   * Do not overlap calls or mix this API with another writer to the same output paths.
   * A parser returning `undefined` retains existing declarations, so callers must invalidate
   * their parser caches if an output needs to be recreated. Commit caller caches only after
   * this method resolves, and roll them back if it rejects.
   */
  public async reconcileTypingsAsync(options: ITypingsGeneratorReconcileOptions): Promise<void> {
    if (this.#reconciling) {
      throw new Error('Typings reconciliation is already running');
    }

    this.#reconciling = true;
    try {
      await this.#reconcileTypingsAsync(options);
    } finally {
      this.#reconciling = false;
    }
  }

  async #reconcileTypingsAsync({
    inputFilePaths,
    changedFilePaths,
    stateFilePath
  }: ITypingsGeneratorReconcileOptions): Promise<void> {
    if (!path.isAbsolute(stateFilePath)) {
      throw new Error('stateFilePath must be absolute');
    }

    const sourceFolder: string = Path.convertToSlashes(path.resolve(this.sourceFolderPath));
    const statePath: string = Path.convertToSlashes(path.resolve(stateFilePath));
    const stateFolder: string = path.dirname(statePath);
    const stateFiles: string[] = [statePath, `${statePath}.tmp`];
    await validateOutputFileLocationsAsync(sourceFolder, stateFolder, [], new Set(), stateFiles);
    const inputs: Set<string> = new Set(inputFilePaths.map(normalizeInputFilePath));
    const loadedState: Map<string, ITypingsGeneratorInputState> | undefined =
      await loadTypingsGeneratorStateAsync(statePath, sourceFolder);
    const state: Map<string, ITypingsGeneratorInputState> = loadedState ?? new Map();
    const plans: Map<string, IInputOutputPlan> = new Map();
    const caseInsensitivePaths: boolean = process.platform === 'win32';

    function getPathKey(file: string): string {
      return caseInsensitivePaths ? file.toLowerCase() : file;
    }

    function validateOutput(output: string): void {
      const key: string = output.toLowerCase();
      if (
        [statePath, `${statePath}.tmp`, sourceFolder].some(
          (reserved) =>
            Path.isUnderOrEqual(key, reserved.toLowerCase()) ||
            Path.isUnderOrEqual(reserved.toLowerCase(), key)
        )
      ) {
        throw new Error(`Output "${output}" overlaps a source or typings state file`);
      }

      getRelativeOutputPath(output, stateFolder);
    }

    for (const relativePath of inputs) {
      const plan: IInputOutputPlan = this.#createOutputPlan(relativePath, true);
      for (const output of plan.outputFilePaths) {
        validateOutput(output);
      }

      plans.set(relativePath, plan);
    }

    validateOutputPlans(plans);

    const selected: Set<string> = new Set();
    const removed: string[] = [...state.keys()].filter((input) => !inputs.has(input));
    const removedPaths: Set<string> = new Set(removed.map((input) => getPathKey(`${sourceFolder}/${input}`)));
    const consumers: Map<string, Set<string>> = new Map();
    for (const [relativePath, { outputs, dependencies, pending, plannedOutputs }] of state) {
      for (const output of [...outputs, ...(pending ?? []), ...(plannedOutputs ?? [])]) {
        validateOutput(output);
      }

      for (const dependency of dependencies) {
        const key: string = getPathKey(dependency);
        let dependencyConsumers: Set<string> | undefined = consumers.get(key);
        if (!dependencyConsumers) {
          dependencyConsumers = new Set();
          consumers.set(key, dependencyConsumers);
        }

        dependencyConsumers.add(relativePath);
      }
    }

    for (const [relativePath, plan] of plans) {
      const previous: ITypingsGeneratorInputState | undefined = state.get(relativePath);
      if (
        !previous ||
        previous.pending ||
        changedFilePaths === undefined ||
        (previous.generateDeclarationMaps ?? false) !== !!this._options.generateDeclarationMaps ||
        !previous.plannedOutputs ||
        previous.plannedOutputs.length !== plan.outputFilePaths.length ||
        previous.plannedOutputs.some((output) => !plan.outputFilePaths.includes(output)) ||
        previous.outputs.some((output) => !plan.outputFilePaths.includes(output))
      ) {
        selected.add(relativePath);
      }
    }

    const toDelete: Set<string> = new Set();
    for (const [relativePath, entry] of state) {
      const current: string[] | undefined = plans.get(relativePath)?.outputFilePaths;
      for (const output of entry.pending ?? entry.outputs) {
        if (!current?.includes(output)) {
          toDelete.add(output);
        }
      }
    }

    const existingFiles: ReadonlyMap<string, boolean> = await validateOutputFileLocationsAsync(
      sourceFolder,
      stateFolder,
      [
        ...[...plans.values()].flatMap((plan) => plan.outputFilePaths),
        ...[...state.values()].flatMap((entry) => entry.pending ?? entry.outputs)
      ],
      toDelete,
      stateFiles
    );

    const inputByAbsolutePath: Map<string, string> = new Map(
      [...inputs].map((input) => [getPathKey(`${sourceFolder}/${input}`), input])
    );
    const terminal: ITerminal = this.terminal;
    function expandChanges(changes: Iterable<string>): void {
      const changed: Set<string> = new Set(
        [...changes].map((file) =>
          getPathKey(Path.convertToSlashes(path.resolve(sourceFolder, Path.convertToSlashes(file))))
        )
      );
      for (const file of changed) {
        const input: string | undefined = inputByAbsolutePath.get(file);
        if (input !== undefined) {
          selected.add(input);
        }

        const dependentInputs: Set<string> | undefined = consumers.get(file);
        if (dependentInputs) {
          for (const consumer of dependentInputs) {
            changed.add(getPathKey(`${sourceFolder}/${consumer}`));
          }
        } else if (input === undefined && !removedPaths.has(file)) {
          terminal.writeVerboseLine(`Ignoring unregistered typings dependency change "${file}"`);
        }
      }
    }

    expandChanges([...(changedFilePaths ?? []), ...removed, ...selected]);
    for (const [relativePath, { typingsFilePaths }] of plans) {
      if (selected.has(relativePath)) {
        continue;
      }

      const { outputs }: ITypingsGeneratorInputState = state.get(relativePath)!;
      if (
        outputs.some((file) => !existingFiles.get(file)) ||
        (typingsFilePaths.some((file) => existingFiles.get(file)) &&
          !typingsFilePaths.every((file) => existingFiles.get(file)))
      ) {
        selected.add(relativePath);
      }
    }
    expandChanges(selected);

    if (selected.size === 0 && removed.length === 0) {
      return;
    }

    for (const relativePath of selected) {
      const previous: ITypingsGeneratorInputState = state.get(relativePath) ?? {
        outputs: [],
        dependencies: []
      };
      state.set(relativePath, {
        ...previous,
        pending: [
          ...new Set([...(previous.pending ?? previous.outputs), ...plans.get(relativePath)!.outputFilePaths])
        ]
      });
    }

    // Record ownership before callbacks can emit anything, including companion files.
    await saveTypingsGeneratorStateAsync(statePath, sourceFolder, state);
    for (const output of toDelete) {
      await FileSystem.deleteFileAsync(output);
    }

    for (const relativePath of removed) {
      state.delete(relativePath);
      const resolvedPath: string = path.resolve(sourceFolder, relativePath);
      this.#clearDependencies(resolvedPath);
      this.#dependenciesOfFile.delete(resolvedPath);
      this.#relativePaths.delete(resolvedPath);
    }

    for (const relativePath of selected) {
      state.get(relativePath)!.pending = plans.get(relativePath)!.outputFilePaths;
    }

    if (toDelete.size > 0 && selected.size > 0) {
      await saveTypingsGeneratorStateAsync(statePath, sourceFolder, state);
    }

    const errors: Error[] = [];
    await Async.forEachAsync(
      selected,
      async (relativePath) => {
        const entry: ITypingsGeneratorInputState = state.get(relativePath)!;
        const plan: IInputOutputPlan = plans.get(relativePath)!;
        const { typingsFilePaths, outputFilePaths, additionalOutputFilePaths } = plan;
        const resolvedPath: string = path.resolve(sourceFolder, relativePath);
        // Old paths have been removed. Retaining them here could delete another input's swapped output on retry.
        entry.pending = outputFilePaths;
        try {
          const emitted: string[] | undefined = await this.#parseFileAndGenerateTypingsAsync(
            relativePath,
            resolvedPath,
            plan
          );
          if (emitted && this._options.generateDeclarationMaps) {
            for (const typingsPath of typingsFilePaths) {
              const mapPath: string = `${typingsPath}.map`;
              if (!emitted.includes(mapPath) && !additionalOutputFilePaths.has(mapPath)) {
                await FileSystem.deleteFileAsync(mapPath);
              }
            }
          }

          const existing: Set<string> = new Set();
          for (const output of outputFilePaths) {
            if (await FileSystem.existsAsync(output)) {
              existing.add(output);
            }
          }

          const previousLayout: readonly string[] = entry.plannedOutputs ?? entry.outputs;
          const layoutRequiresEmission: boolean =
            typingsFilePaths.some((file) => entry.outputs.includes(file)) &&
            ((entry.generateDeclarationMaps ?? false) !== !!this._options.generateDeclarationMaps ||
              [
                ...typingsFilePaths,
                ...(this._options.generateDeclarationMaps
                  ? typingsFilePaths.map((file) => `${file}.map`)
                  : [])
              ].some((file) => !previousLayout.includes(file)));
          if (
            !emitted &&
            (layoutRequiresEmission ||
              entry.outputs.some((output) => !outputFilePaths.includes(output) || !existing.has(output)) ||
              (typingsFilePaths.some((file) => existing.has(file)) &&
                !typingsFilePaths.every((file) => existing.has(file))))
          ) {
            throw new Error(
              `Parser skipped incomplete or superseded outputs for "${relativePath}"; invalidate the parser cache`
            );
          }

          const dependencies: string[] = [...(this.#dependenciesOfFile.get(resolvedPath) ?? [])];
          state.set(relativePath, {
            outputs: [...existing],
            plannedOutputs: outputFilePaths,
            generateDeclarationMaps: !!this._options.generateDeclarationMaps,
            dependencies: emitted ? dependencies : [...new Set([...entry.dependencies, ...dependencies])]
          });
        } catch (error) {
          entry.dependencies = [
            ...new Set([...entry.dependencies, ...(this.#dependenciesOfFile.get(resolvedPath) ?? [])])
          ];
          errors.push(
            new Error(
              `Failed to generate typings for "${relativePath}": ${error instanceof Error ? error.message : String(error)}`,
              { cause: error }
            )
          );
        }
      },
      { concurrency: 20 }
    );

    await saveTypingsGeneratorStateAsync(statePath, sourceFolder, state);
    if (errors.length > 0) {
      throw new AggregateError(
        errors,
        `Failed to reconcile typings for ${errors.length} input(s):\n${errors.map((error) => error.message).join('\n')}`
      );
    }
  }

  public async runWatcherAsync(): Promise<void> {
    await FileSystem.ensureFolderAsync(this._options.generatedTsFolder);

    await new Promise((resolve, reject): void => {
      const watcher: chokidar.FSWatcher = chokidar.watch(this.inputFileGlob, {
        cwd: this.sourceFolderPath,
        ignored: this.ignoredFileGlobs as string[] // `ignored` doesn't like the readonly array
      });

      const queue: Set<string> = new Set();
      let timeout: NodeJS.Timeout | undefined;
      let processing: boolean = false;
      let flushAfterCompletion: boolean = false;
      let operationQueue: Promise<void> = Promise.resolve();
      const enqueueAsync = (operation: () => Promise<void>): Promise<void> => {
        // Each operation reports its own failures; a failure must not stall later cleanup.
        const result: Promise<void> = operationQueue.then(operation, operation);
        operationQueue = result;
        return result;
      };

      const flushInternal: () => void = () => {
        processing = true;

        const toProcess: string[] = Array.from(queue);
        queue.clear();
        enqueueAsync(() => this.#reprocessFilesAsync(toProcess, false))
          .then(() => {
            processing = false;
            // If the timeout was invoked again, immediately re-execute with the changed files.
            if (flushAfterCompletion) {
              flushAfterCompletion = false;
              flushInternal();
            }
          })
          .catch(reject);
      };

      const debouncedFlush: () => void = () => {
        timeout = undefined;
        if (processing) {
          // If the callback was invoked while processing is ongoing, indicate that we should flush immediately
          // upon completion of the current change batch.
          flushAfterCompletion = true;
          return;
        }

        flushInternal();
      };

      const onChange: (relativePath: string) => void = (relativePath: string) => {
        queue.add(Path.convertToSlashes(relativePath));
        if (timeout) {
          clearTimeout(timeout);
        }

        setTimeout(debouncedFlush, 100);
      };

      watcher.on('add', onChange);
      watcher.on('change', onChange);
      watcher.on('unlink', async (relativePath) => {
        let input: string = Path.convertToSlashes(relativePath);
        queue.delete(input);
        await enqueueAsync(async () => {
          try {
            if (this._options.getTypingsRelativePath) {
              input = normalizeInputFilePath(input);
            }

            await this.#removeLegacyOutputsAsync(input);
          } catch (error) {
            this.terminal.writeError(`Error removing typings for "${input}": ${error}`);
          } finally {
            this.#legacyOutputPlans.delete(input);
            this.#legacySourcesSeen.delete(input);
            const resolvedPath: string = path.resolve(this.sourceFolderPath, input);
            this.#clearDependencies(resolvedPath);
            this.#dependenciesOfFile.delete(resolvedPath);
            this.#relativePaths.delete(resolvedPath);
          }
        });
      });
      watcher.on('error', reject);
    });
  }

  /**
   * Register file dependencies that may effect the typings of a consumer file.
   * Note: This feature is only useful in watch mode.
   * The registerDependency method must be called in the body of parseAndGenerateTypings every
   * time because the registry for a file is cleared at the beginning of processing.
   */
  public registerDependency(consumer: string, rawDependency: string): void {
    // Need to normalize slashes in the dependency path
    const dependency: string = path.resolve(this._options.srcFolder, rawDependency);

    let dependencies: Set<string> | undefined = this.#dependenciesOfFile.get(consumer);
    if (!dependencies) {
      dependencies = new Set();
      this.#dependenciesOfFile.set(consumer, dependencies);
    }
    dependencies.add(dependency);

    let consumers: Set<string> | undefined = this.#consumersOfFile.get(dependency);
    if (!consumers) {
      consumers = new Set();
      this.#consumersOfFile.set(dependency, consumers);
    }
    consumers.add(consumer);
  }

  /**
   * Enumerates possible declaration and companion outputs, including declaration maps when enabled.
   */
  public getOutputFilePaths(relativePath: string): string[] {
    if (path.isAbsolute(relativePath)) {
      throw new Error(`"${relativePath}" must be relative`);
    }

    return this.#getOutputFilePathsWithoutCheck(relativePath);
  }

  #getOutputFilePathsWithoutCheck(relativePath: string): string[] {
    const typingsFilePaths: string[] = [...this.#getTypingsFilePaths(relativePath)];
    const mapFilePaths: string[] = this._options.generateDeclarationMaps
      ? typingsFilePaths.map((file) => `${file}.map`)
      : [];
    const additionalPaths: string[] | undefined = this._options.getAdditionalOutputFiles?.(relativePath);
    return [...typingsFilePaths, ...mapFilePaths, ...(additionalPaths ?? [])];
  }

  #createOutputPlan(relativePath: string, requireAbsoluteAdditional: boolean = false): IInputOutputPlan {
    const typingsFilePaths: string[] = [
      ...new Set(
        [...this.#getTypingsFilePaths(relativePath)].map((file) => Path.convertToSlashes(path.resolve(file)))
      )
    ];
    const additional: string[] = this._options.getAdditionalOutputFiles?.(relativePath) ?? [];
    if (requireAbsoluteAdditional && additional.some((file) => !path.isAbsolute(file))) {
      throw new Error('Reconciliation requires absolute additional output paths');
    }

    const additionalOutputFilePaths: Set<string> = new Set(
      additional.map((file) => Path.convertToSlashes(path.resolve(file)))
    );
    return {
      typingsFilePaths,
      additionalOutputFilePaths,
      outputFilePaths: [
        ...new Set([
          ...typingsFilePaths,
          ...(this._options.generateDeclarationMaps ? typingsFilePaths.map((file) => `${file}.map`) : []),
          ...additionalOutputFilePaths
        ])
      ]
    };
  }

  async #prepareLegacyOutputPlansAsync(
    relativePaths: Iterable<string>,
    fullScan: boolean
  ): Promise<ReadonlyMap<string, IInputOutputPlan> | undefined> {
    if (!this._options.getTypingsRelativePath) {
      return undefined;
    }

    const batch: Map<string, IInputOutputPlan> = new Map(
      [...relativePaths].map((input) => [input, this.#createOutputPlan(input)])
    );
    const plans: Map<string, IInputOutputPlan> = fullScan ? new Map() : new Map(this.#legacyOutputPlans);
    const sourcesSeen: Set<string> = fullScan ? new Set() : new Set(this.#legacySourcesSeen);
    const newOutputs: IOutputIndex = indexOutputPaths(
      [...batch.values()].flatMap((plan) => plan.outputFilePaths)
    );
    for (const [input, plan] of plans) {
      if (
        !batch.has(input) &&
        sourcesSeen.has(input) &&
        plan.outputFilePaths.some((file) => overlapsOutputPath(file, newOutputs)) &&
        !(await FileSystem.existsAsync(`${this.sourceFolderPath}/${input}`))
      ) {
        plans.delete(input);
        sourcesSeen.delete(input);
      }
    }

    for (const [input, plan] of batch) {
      plans.set(input, plan);
    }

    validateOutputPlans(plans);
    await validateOutputFileLocationsAsync(
      path.resolve(this.sourceFolderPath),
      path.resolve(this._options.generatedTsFolder),
      [...batch.values()].flatMap((plan) => plan.outputFilePaths)
    );
    await Async.forEachAsync(
      batch.keys(),
      async (input) => {
        if (await FileSystem.existsAsync(`${this.sourceFolderPath}/${input}`)) {
          sourcesSeen.add(input);
        }
      },
      { concurrency: 20 }
    );
    this.#legacyOutputPlans = plans;
    this.#legacySourcesSeen = sourcesSeen;
    return batch;
  }

  async #removeLegacyOutputsAsync(input: string): Promise<void> {
    let outputs: string[];
    if (this._options.getTypingsRelativePath) {
      const plan: IInputOutputPlan = this.#legacyOutputPlans.get(input) ?? this.#createOutputPlan(input);
      validateOutputPlans(new Map([[input, plan]]));
      const protectedOutputs: IOutputIndex = indexOutputPaths(
        [...this.#legacyOutputPlans]
          .filter(([owner]) => owner !== input)
          .flatMap(([, other]) => other.outputFilePaths)
      );
      outputs = plan.outputFilePaths.filter((output) => !overlapsOutputPath(output, protectedOutputs));
      await validateOutputFileLocationsAsync(
        path.resolve(this.sourceFolderPath),
        path.resolve(this._options.generatedTsFolder),
        outputs
      );
    } else {
      outputs = this.#getOutputFilePathsWithoutCheck(input);
    }

    for (const output of outputs) {
      await FileSystem.deleteFileAsync(output);
    }
  }

  async #reprocessFilesAsync(
    relativePaths: Iterable<string>,
    checkFilePaths: boolean,
    fullScan: boolean = false
  ): Promise<void> {
    // Build a queue of resolved paths
    const toProcess: Set<string> = new Set();
    for (const rawPath of relativePaths) {
      if (checkFilePaths && path.isAbsolute(rawPath)) {
        throw new Error(`"${rawPath}" must be relative`);
      }

      const relativePath: string = this._options.getTypingsRelativePath
        ? normalizeInputFilePath(rawPath)
        : Path.convertToSlashes(rawPath);
      const resolvedPath: string = path.resolve(this._options.srcFolder, rawPath);
      this.#relativePaths.set(resolvedPath, relativePath);
      toProcess.add(resolvedPath);
    }

    const explicitFiles: Set<string> = new Set(toProcess);
    // Expand out all registered consumers, according to the current dependency graph
    for (const file of toProcess) {
      const consumers: Set<string> | undefined = this.#consumersOfFile.get(file);
      if (consumers) {
        for (const consumer of consumers) {
          toProcess.add(consumer);
        }
      }
    }

    if (this._options.getTypingsRelativePath) {
      for (const file of toProcess) {
        const input: string | undefined = this.#relativePaths.get(file);
        if (
          input !== undefined &&
          !explicitFiles.has(file) &&
          this.#legacySourcesSeen.has(input) &&
          !(await FileSystem.existsAsync(file))
        ) {
          toProcess.delete(file);
          this.#clearDependencies(file);
          this.#dependenciesOfFile.delete(file);
          this.#relativePaths.delete(file);
          this.#legacyOutputPlans.delete(input);
          this.#legacySourcesSeen.delete(input);
        }
      }
    }

    const plans: ReadonlyMap<string, IInputOutputPlan> | undefined =
      await this.#prepareLegacyOutputPlansAsync(
        [...toProcess].map((file) => this.#relativePaths.get(file)!),
        fullScan
      );

    // Map back to the relative paths so that the information is available
    await Async.forEachAsync(
      toProcess,
      async (resolvedPath: string) => {
        const relativePath: string | undefined = this.#relativePaths.get(resolvedPath);
        if (!relativePath) {
          throw new Error(`Missing relative path for file ${resolvedPath}`);
        }
        try {
          await this.#parseFileAndGenerateTypingsAsync(relativePath, resolvedPath, plans?.get(relativePath));
        } catch (error) {
          this.terminal.writeError(
            `Error occurred parsing and generating typings for file "${resolvedPath}": ${error}`
          );
        }
      },
      { concurrency: 20 }
    );
  }

  async #parseFileAndGenerateTypingsAsync(
    relativePath: string,
    resolvedPath: string,
    plannedOutputs?: IInputOutputPlan
  ): Promise<string[] | undefined> {
    // Clear registered dependencies prior to reprocessing.
    this.#clearDependencies(resolvedPath);

    const fileContents: TFileContents = await this._options.readFile(resolvedPath, relativePath);
    const result: string | IGeneratedTypings | undefined = await this._options.parseAndGenerateTypings(
      fileContents,
      resolvedPath,
      relativePath
    );

    // An undefined result skips emission; it does not request deletion of existing typings.
    if (result === undefined) {
      return;
    }

    const typingsData: string = typeof result === 'string' ? result : result.typingsData;
    const declarationMappings: readonly IDeclarationMapping[] | undefined =
      typeof result === 'string' ? undefined : result.declarationMappings;
    const outputFilePaths: string[] = [];
    const headerLines: string[] = [
      '// This file was generated by a tool. Modifying it will produce unexpected behavior',
      ''
    ];
    const emitDeclarationMap: boolean = !!(
      this._options.generateDeclarationMaps &&
      declarationMappings &&
      declarationMappings.length > 0
    );
    const plan: IInputOutputPlan = plannedOutputs ?? this.#createOutputPlan(relativePath);
    if (!plannedOutputs && emitDeclarationMap) {
      validateOutputPlans(new Map([[relativePath, plan]]));
    }

    if (emitDeclarationMap) {
      for (const generatedTsFilePath of plan.typingsFilePaths) {
        const mapFilePath: string = `${generatedTsFilePath}.map`;
        if (plan.additionalOutputFilePaths.has(mapFilePath) && !(await FileSystem.existsAsync(mapFilePath))) {
          throw new Error(`Missing registered declaration map "${mapFilePath}"`);
        }
      }
    }

    const generatedTsFilePaths: Iterable<string> = plan.typingsFilePaths;
    for (const generatedTsFilePath of generatedTsFilePaths) {
      const outputLines: string[] = [...headerLines, typingsData];
      if (emitDeclarationMap) {
        const mapFileName: string = `${path.basename(generatedTsFilePath)}.map`;
        outputLines.push(`//# sourceMappingURL=${mapFileName}`);

        if (!plan.additionalOutputFilePaths.has(`${generatedTsFilePath}.map`)) {
          const sourcePath: string = Path.convertToSlashes(
            path.relative(path.dirname(generatedTsFilePath), resolvedPath)
          );
          const serializedMap: string = serializeDeclarationMap(
            declarationMappings!,
            path.basename(generatedTsFilePath),
            sourcePath,
            headerLines.length
          );
          await FileSystem.writeFileAsync(`${generatedTsFilePath}.map`, serializedMap, {
            ensureFolderExists: true
          });
        }
        outputFilePaths.push(`${generatedTsFilePath}.map`);
      }

      await FileSystem.writeFileAsync(generatedTsFilePath, outputLines.join(EOL), {
        ensureFolderExists: true,
        convertLineEndings: NewlineKind.OsDefault
      });
      outputFilePaths.push(generatedTsFilePath);
    }

    return outputFilePaths;
  }

  /**
   * Removes the consumer from all extant dependencies
   */
  #clearDependencies(consumer: string): void {
    const dependencies: Set<string> | undefined = this.#dependenciesOfFile.get(consumer);
    if (dependencies) {
      for (const dependency of dependencies) {
        this.#consumersOfFile.get(dependency)!.delete(consumer);
      }
      dependencies.clear();
    }
  }

  *#getTypingsFilePaths(relativePath: string): Iterable<string> {
    const { generatedTsFolder, secondaryGeneratedTsFolders, getTypingsRelativePath } = this._options;
    const dtsFilename: string = getTypingsRelativePath
      ? normalizeInputFilePath(getTypingsRelativePath(Path.convertToSlashes(relativePath)))
      : `${relativePath}.d.ts`;
    if (getTypingsRelativePath && !dtsFilename.endsWith('.d.ts')) {
      throw new Error(`Mapped typings path "${dtsFilename}" must end in ".d.ts"`);
    }

    yield `${generatedTsFolder}/${dtsFilename}`;
    if (secondaryGeneratedTsFolders) {
      for (const secondaryGeneratedTsFolder of secondaryGeneratedTsFolders) {
        yield `${secondaryGeneratedTsFolder}/${dtsFilename}`;
      }
    }
  }

  #normalizeFileExtensions(fileExtensions: string[]): string[] {
    const result: Set<string> = new Set();
    for (const fileExtension of fileExtensions) {
      if (!fileExtension.startsWith('.')) {
        result.add(`.${fileExtension}`);
      } else {
        result.add(fileExtension);
      }
    }

    return Array.from(result);
  }
}
