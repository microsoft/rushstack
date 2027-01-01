// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import * as path from 'node:path';
import { EOL } from 'node:os';

import glob from 'fast-glob';
import * as chokidar from 'chokidar';

import { type ITerminal, Terminal, ConsoleTerminalProvider } from '@rushstack/terminal';
import { FileSystem, Path, NewlineKind, Async } from '@rushstack/node-core-library';

import { type IDeclarationMapping, serializeDeclarationMap } from './DeclarationMap';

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
   * Optional suffix appended to the source-relative input filename before `.d.ts`.
   * For example, `.sized` emits `nested/image.svg.sized.d.ts` for `nested/image.svg`.
   * The source-relative folder layout is unchanged. Path separators and characters that
   * are invalid in Windows filenames are not allowed, nor are Unicode line separators.
   *
   * @defaultValue An empty string.
   */
  typingsFileSuffix?: string;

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
      typingsFileSuffix = '',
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

    if (
      /[<>:"/\\|?*\u2028\u2029]/.test(typingsFileSuffix) ||
      [...typingsFileSuffix].some((char) => char.charCodeAt(0) < 32)
    ) {
      throw new Error(
        'typingsFileSuffix must not contain path separators, invalid filename characters, or line separators'
      );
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

    await this.#reprocessFilesAsync(relativeFilePaths!, checkFilePaths);
  }

  /**
   * Delete generated files for explicitly supplied inputs, relative to `srcFolder`.
   * Includes declarations, enabled declaration maps, secondary copies and additional outputs.
   * Missing outputs are ignored, and an empty array is a no-op.
   * All output deletions finish before the promise rejects with the first deletion error.
   *
   * @remarks
   * The caller determines which inputs were removed. No files are discovered, no folders are
   * emptied, and dependent inputs are not regenerated. Additional outputs must belong to this
   * generator. Input paths must be downward-relative file paths.
   */
  public async deleteTypingsAsync(relativeFilePaths: readonly string[]): Promise<void> {
    const outputFilePaths: Set<string> = new Set();
    for (const rawPath of relativeFilePaths) {
      const relativePath: string = Path.convertToSlashes(rawPath);
      if (
        !relativePath ||
        !Path.isDownwardRelative(relativePath) ||
        path.win32.parse(relativePath).root ||
        path.posix.normalize(relativePath) === '.' ||
        relativePath.endsWith('/')
      ) {
        throw new Error(`"${rawPath}" must be a downward-relative input file path`);
      }

      for (const output of this.getOutputFilePaths(relativePath)) {
        outputFilePaths.add(output);
      }
    }

    const errors: unknown[] = [];
    await Async.forEachAsync(
      outputFilePaths,
      async (output) => {
        try {
          await FileSystem.deleteFileAsync(output);
        } catch (error) {
          errors.push(error);
        }
      },
      { concurrency: 20 }
    );
    if (errors.length > 0) {
      throw errors[0];
    }
  }

  /**
   * Generate typings only for the explicitly supplied source-relative input paths and their
   * registered consumers, without discovering inputs. An empty array is a no-op.
   *
   * @remarks
   * Uses the same reading, parsing, dependency reprocessing and error logging as
   * {@link TypingsGenerator.generateTypingsAsync}. It does not infer or handle removed inputs.
   */
  public async generateTypingsForFilesAsync(relativeFilePaths: readonly string[]): Promise<void> {
    await this.#reprocessFilesAsync(relativeFilePaths, true);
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

      const flushInternal: () => void = () => {
        processing = true;

        const toProcess: string[] = Array.from(queue);
        queue.clear();
        this.#reprocessFilesAsync(toProcess, false)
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
        queue.add(relativePath);
        if (timeout) {
          clearTimeout(timeout);
        }

        timeout = setTimeout(debouncedFlush, 100);
      };

      watcher.on('add', onChange);
      watcher.on('change', onChange);
      watcher.on('unlink', async (relativePath) => {
        try {
          await Promise.all(
            this.#getOutputFilePathsWithoutCheck(relativePath).map(async (outputFile: string) => {
              await FileSystem.deleteFileAsync(outputFile);
            })
          );
        } catch (error) {
          this.terminal.writeError(`Error removing generated typings for file "${relativePath}": ${error}`);
        }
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

  async #reprocessFilesAsync(relativePaths: Iterable<string>, checkFilePaths: boolean): Promise<void> {
    // Build a queue of resolved paths
    const toProcess: Set<string> = new Set();
    for (const rawPath of relativePaths) {
      if (checkFilePaths && path.isAbsolute(rawPath)) {
        throw new Error(`"${rawPath}" must be relative`);
      }

      const relativePath: string = Path.convertToSlashes(rawPath);
      const resolvedPath: string = path.resolve(this._options.srcFolder, rawPath);
      this.#relativePaths.set(resolvedPath, relativePath);
      toProcess.add(resolvedPath);
    }

    // Expand out all registered consumers, according to the current dependency graph
    for (const file of toProcess) {
      const consumers: Set<string> | undefined = this.#consumersOfFile.get(file);
      if (consumers) {
        for (const consumer of consumers) {
          toProcess.add(consumer);
        }
      }
    }

    // Map back to the relative paths so that the information is available
    await Async.forEachAsync(
      toProcess,
      async (resolvedPath: string) => {
        const relativePath: string | undefined = this.#relativePaths.get(resolvedPath);
        if (!relativePath) {
          throw new Error(`Missing relative path for file ${resolvedPath}`);
        }
        await this.#parseFileAndGenerateTypingsAsync(relativePath, resolvedPath);
      },
      { concurrency: 20 }
    );
  }

  async #parseFileAndGenerateTypingsAsync(relativePath: string, resolvedPath: string): Promise<void> {
    // Clear registered dependencies prior to reprocessing.
    this.#clearDependencies(resolvedPath);

    try {
      const fileContents: TFileContents = await this._options.readFile(resolvedPath, relativePath);
      const result: string | IGeneratedTypings | undefined = await this._options.parseAndGenerateTypings(
        fileContents,
        resolvedPath,
        relativePath
      );

      // Typings data will be undefined when no types should be generated for the parsed file.
      if (result === undefined) {
        return;
      }

      const typingsData: string = typeof result === 'string' ? result : result.typingsData;
      const declarationMappings: readonly IDeclarationMapping[] | undefined =
        typeof result === 'string' ? undefined : result.declarationMappings;

      const headerLines: string[] = [
        '// This file was generated by a tool. Modifying it will produce unexpected behavior',
        ''
      ];
      const emitDeclarationMap: boolean = !!(
        this._options.generateDeclarationMaps &&
        declarationMappings &&
        declarationMappings.length > 0
      );

      const generatedTsFilePaths: Iterable<string> = this.#getTypingsFilePaths(relativePath);
      for (const generatedTsFilePath of generatedTsFilePaths) {
        const outputLines: string[] = [...headerLines, typingsData];
        if (emitDeclarationMap) {
          const mapFileName: string = `${path.basename(generatedTsFilePath)}.map`;
          outputLines.push(`//# sourceMappingURL=${mapFileName}`);

          // The relative path differs per output folder, so the map is serialized for each one.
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

        await FileSystem.writeFileAsync(generatedTsFilePath, outputLines.join(EOL), {
          ensureFolderExists: true,
          convertLineEndings: NewlineKind.OsDefault
        });
      }
    } catch (e) {
      this.terminal.writeError(
        `Error occurred parsing and generating typings for file "${resolvedPath}": ${e}`
      );
    }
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
    const { generatedTsFolder, secondaryGeneratedTsFolders, typingsFileSuffix = '' } = this._options;
    const dtsFilename: string = `${relativePath}${typingsFileSuffix}.d.ts`;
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
