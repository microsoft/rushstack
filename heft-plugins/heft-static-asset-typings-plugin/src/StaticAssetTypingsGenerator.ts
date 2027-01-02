// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import { createHash } from 'node:crypto';

import type {
  HeftConfiguration,
  IGlobOptions,
  IHeftTaskRunHookOptions,
  IHeftTaskRunIncrementalHookOptions,
  IHeftTaskSession,
  IWatchedFileState
} from '@rushstack/heft';
import { TypingsGenerator } from '@rushstack/typings-generator';
import { FileSystem, Sort } from '@rushstack/node-core-library';
import type { ITerminal } from '@rushstack/terminal';

import type {
  IAssetPluginOptions,
  IResourceStaticAssetTypingsConfigurationJson,
  ISourceStaticAssetTypingsConfigurationJson,
  StaticAssetConfigurationFileLoader
} from './types';

// Use explicit \n to avoid platform-dependent line endings in template literals.
const DECLARATION: string = [
  '/**',
  ' * @public',
  ' */',
  'declare const content: string;',
  'export default content;',
  ''
].join('\n');

// Include a hash of DECLARATION so the cache is invalidated if the declaration content changes.
const PLUGIN_VERSION: string = `1-${createHash('sha1').update(DECLARATION).digest('hex').slice(0, 8)}`;

/**
 * Options for constructing a static asset typings generator
 */
export interface IStaticAssetGeneratorOptions {
  /**
   * A getter for the loader for the riggable config file in the project.
   */
  tryGetConfigAsync: StaticAssetConfigurationFileLoader;

  /**
   * The path to the build folder, normalized to use forward slashes as the directory separator.
   */
  slashNormalizedBuildFolderPath: string;

  /**
   * @param relativePath - The relative path of the file to get additional output files for.
   * @returns An array of output file names.
   */
  getAdditionalOutputFiles?: (relativePath: string) => string[];

  /**
   * Identity of additional output settings, such as resolved JavaScript output folders.
   * Change this key when the configuration used by `getAdditionalOutputFiles` changes.
   */
  additionalOutputCacheKey?: string;

  /**
   * @param relativePath - The relative path of the file being processed.
   * @param filePath - The absolute path of the file being processed.
   * @param oldVersion - The old version of the file, if any.
   * @returns The new version of the file, if emit should occur.
   */
  getVersionAndEmitOutputFilesAsync: (
    relativePath: string,
    filePath: string,
    oldVersion: string | undefined
  ) => Promise<string | undefined>;
}

export type IRunGeneratorOptions = IHeftTaskRunHookOptions &
  Partial<Pick<IHeftTaskRunIncrementalHookOptions, 'watchGlobAsync'>>;

export interface IStaticAssetTypingsGenerator {
  /**
   * Runs this generator in incremental mode.
   *
   * @param runOptions - The task run hook options from Heft
   * @returns A promise that resolves when the generator has finished processing.
   */
  runIncrementalAsync: (runOptions: IRunGeneratorOptions) => Promise<void>;
}

interface IStaticAssetTypingsBuildInfoFile {
  fileVersions: [string, string][];
  pluginVersion: string;
}

export async function tryGetConfigFromPluginOptionsAsync(
  terminal: ITerminal,
  buildFolder: string,
  rigConfig: HeftConfiguration['rigConfig'],
  options: IAssetPluginOptions<IResourceStaticAssetTypingsConfigurationJson>,
  type: 'resource'
): Promise<IResourceStaticAssetTypingsConfigurationJson | undefined>;
export async function tryGetConfigFromPluginOptionsAsync(
  terminal: ITerminal,
  buildFolder: string,
  rigConfig: HeftConfiguration['rigConfig'],
  options: IAssetPluginOptions<ISourceStaticAssetTypingsConfigurationJson>,
  type: 'source'
): Promise<ISourceStaticAssetTypingsConfigurationJson | undefined>;
export async function tryGetConfigFromPluginOptionsAsync(
  terminal: ITerminal,
  buildFolder: string,
  rigConfig: HeftConfiguration['rigConfig'],
  options: IAssetPluginOptions<
    IResourceStaticAssetTypingsConfigurationJson | ISourceStaticAssetTypingsConfigurationJson
  >,
  type: import('./getConfigFromConfigFileAsync').FileLoaderType
): Promise<
  IResourceStaticAssetTypingsConfigurationJson | ISourceStaticAssetTypingsConfigurationJson | undefined
> {
  if (options?.configType === 'inline') {
    return options.config;
  } else {
    const { getConfigFromConfigFileAsync } = await import('./getConfigFromConfigFileAsync');
    const { configFileName } = options;
    return getConfigFromConfigFileAsync(configFileName, type, terminal, buildFolder, rigConfig);
  }
}

/**
 * Constructs a typings generator for processing static assets
 *
 * @param taskSession - The Heft task session
 * @param rigConfig - The Heft configuration
 * @param options - Options for the generator
 * @returns
 */
export async function createTypingsGeneratorAsync(
  taskSession: IHeftTaskSession,
  options: IStaticAssetGeneratorOptions
): Promise<IStaticAssetTypingsGenerator | false> {
  const { tryGetConfigAsync, slashNormalizedBuildFolderPath } = options;

  const { terminal } = taskSession.logger;

  const configuration: IResourceStaticAssetTypingsConfigurationJson | undefined =
    await tryGetConfigAsync(terminal);

  if (!configuration) {
    return false;
  }

  const {
    generatedTsFolders = ['temp/static-asset-ts'],
    sourceFolderPath = 'src',
    fileExtensions
  } = configuration;
  const resolvedGeneratedTsFolders: string[] | undefined = generatedTsFolders.map(
    (folder) => `${slashNormalizedBuildFolderPath}/${folder}`
  );
  const [generatedTsFolder, ...secondaryGeneratedTsFolders] = resolvedGeneratedTsFolders;

  const {
    getAdditionalOutputFiles,
    getVersionAndEmitOutputFilesAsync,
    additionalOutputCacheKey = ''
  } = options;

  const fileVersions: Map<string, string> = new Map();

  const typingsGenerator: TypingsGenerator<boolean> = new TypingsGenerator<boolean>({
    srcFolder: `${slashNormalizedBuildFolderPath}/${sourceFolderPath}`,
    generatedTsFolder,
    secondaryGeneratedTsFolders,
    fileExtensions,
    terminal,
    // eslint-disable-next-line @typescript-eslint/naming-convention
    parseAndGenerateTypings: async (
      fileContents: boolean,
      filePath: string,
      relativePath: string
    ): Promise<string | undefined> => {
      const oldFileVersion: string | undefined = fileVersions.get(relativePath);
      const fileVersion: string | undefined = await getVersionAndEmitOutputFilesAsync(
        filePath,
        relativePath,
        oldFileVersion
      );
      if (fileVersion === undefined) {
        return;
      }

      fileVersions.set(relativePath, fileVersion);
      if (oldFileVersion) {
        // Since DECLARATION is constant, no point re-emitting the declarations just because the input content changed.
        return;
      }

      return DECLARATION;
    },
    readFile: (filePath: string, relativePath: string): boolean => {
      return false;
    },
    getAdditionalOutputFiles
  });

  const pluginVersion: string = `${PLUGIN_VERSION}-${createHash('sha1')
    .update(
      JSON.stringify({
        sourceFolder: typingsGenerator.sourceFolderPath,
        generatedTsFolders: resolvedGeneratedTsFolders,
        fileExtensions,
        additionalOutputCacheKey
      })
    )
    .digest('hex')}`;

  // TODO: Heft has an internal incremental cache layer (IncrementalBuildInfo) used by built-in
  // plugins like CopyFilesPlugin. It is not currently part of Heft's public API surface. If it
  // becomes public, we should migrate to it instead of managing our own cache file.
  const cacheFilePath: string = `${taskSession.tempFolderPath}/static-assets.json`;
  let cacheNeedsReset: boolean = false;
  let cacheResetPromise: Promise<void> | undefined;
  try {
    const cacheFileContent: string = await FileSystem.readFileAsync(cacheFilePath);
    const oldCacheFile: IStaticAssetTypingsBuildInfoFile = JSON.parse(cacheFileContent);
    if (oldCacheFile.pluginVersion === pluginVersion) {
      for (const [relativePath, version] of oldCacheFile.fileVersions) {
        fileVersions.set(relativePath, version);
      }
    } else {
      cacheNeedsReset = true;
      terminal.writeVerboseLine(
        'Ignoring static asset cache history for a changed configuration or plugin version.'
      );
    }
  } catch (e) {
    terminal.writeVerboseLine(`Failed to read cache file: ${e}`);
  }

  return {
    async runIncrementalAsync(runOptions: IRunGeneratorOptions): Promise<void> {
      if (cacheNeedsReset) {
        if (!cacheResetPromise) {
          cacheResetPromise = saveFileVersionsAsync(cacheFilePath, fileVersions, pluginVersion).catch(
            (error: unknown) => {
              cacheResetPromise = undefined;
              throw error;
            }
          );
        }

        await cacheResetPromise;
      }

      await runTypingsGeneratorIncrementalAsync(
        taskSession,
        typingsGenerator,
        cacheFilePath,
        fileVersions,
        runOptions,
        pluginVersion
      );
    }
  };
}

/**
 * Invokes the specified typings generator on any files changed since the last invocation.
 * If the cache file has been deleted (e.g. via a `--clean` run), will process all files.
 *
 * @param taskSession - The Heft task session.
 * @param typingsGenerator - The typings generator to invoke.
 * @param cacheFilePath - The path to the file that will contain the last build file version metadata.
 * @param fileVersions - The map of current file versions.
 * @param heftRunOptions - The task options from Heft.
 * @param pluginVersion - The plugin and resolved input/output configuration identity.
 * @returns A promise that resolves when the typings generator has finished processing.
 */
async function runTypingsGeneratorIncrementalAsync(
  taskSession: IHeftTaskSession,
  typingsGenerator: TypingsGenerator<boolean>,
  cacheFilePath: string,
  fileVersions: Map<string, string>,
  heftRunOptions: IRunGeneratorOptions,
  pluginVersion: string
): Promise<void> {
  const { terminal } = taskSession.logger;

  const originalFileVersions: ReadonlyMap<string, string> = new Map(fileVersions);

  const globOptions: IGlobOptions = {
    cwd: typingsGenerator.sourceFolderPath,
    ignore: Array.from(typingsGenerator.ignoredFileGlobs),
    absolute: false
  };
  let changedRelativeFilePaths: string[];
  let currentRelativeFilePaths: ReadonlySet<string>;
  const { globAsync, watchGlobAsync } = heftRunOptions;
  if (watchGlobAsync) {
    changedRelativeFilePaths = [];
    const relativeFilePaths: Map<string, IWatchedFileState> = await watchGlobAsync(
      typingsGenerator.inputFileGlob,
      globOptions
    );
    currentRelativeFilePaths = new Set(relativeFilePaths.keys());
    for (const [relativeFilePath, { changed }] of relativeFilePaths) {
      if (changed || !fileVersions.get(relativeFilePath)) {
        changedRelativeFilePaths.push(relativeFilePath);
      }
    }
  } else {
    changedRelativeFilePaths = await globAsync(typingsGenerator.inputFileGlob, globOptions);
    currentRelativeFilePaths = new Set(changedRelativeFilePaths);
  }

  const deletedRelativeFilePaths: string[] = [];
  for (const relativeFilePath of fileVersions.keys()) {
    if (!currentRelativeFilePaths.has(relativeFilePath)) {
      deletedRelativeFilePaths.push(relativeFilePath);
    }
  }

  if (changedRelativeFilePaths.length === 0 && deletedRelativeFilePaths.length === 0) {
    return;
  }

  terminal.writeLine('Processing static assets...');
  if (deletedRelativeFilePaths.length > 0) {
    // Keep removals and unprocessed edits retryable if cache persistence or deletion fails.
    for (const relativeFilePath of [...deletedRelativeFilePaths, ...changedRelativeFilePaths]) {
      fileVersions.set(relativeFilePath, '');
    }

    await saveFileVersionsAsync(cacheFilePath, fileVersions, pluginVersion);
  }

  await typingsGenerator.deleteTypingsAsync(deletedRelativeFilePaths);
  for (const relativeFilePath of deletedRelativeFilePaths) {
    fileVersions.delete(relativeFilePath);
  }

  if (deletedRelativeFilePaths.length > 0) {
    for (const relativeFilePath of changedRelativeFilePaths) {
      const oldVersion: string | undefined = originalFileVersions.get(relativeFilePath);
      if (oldVersion === undefined) {
        fileVersions.delete(relativeFilePath);
      } else {
        fileVersions.set(relativeFilePath, oldVersion);
      }
    }
  }

  await typingsGenerator.generateTypingsForFilesAsync(changedRelativeFilePaths);

  if (hasChanges(fileVersions, originalFileVersions)) {
    await saveFileVersionsAsync(cacheFilePath, fileVersions, pluginVersion);
  }
  terminal.writeLine('Finished processing static assets.');
}

async function saveFileVersionsAsync(
  cacheFilePath: string,
  fileVersions: ReadonlyMap<string, string>,
  pluginVersion: string
): Promise<void> {
  const fileVersionsArray: [string, string][] = Array.from(fileVersions);
  Sort.sortBy(fileVersionsArray, ([relativePath]) => relativePath);
  const buildFile: IStaticAssetTypingsBuildInfoFile = {
    fileVersions: fileVersionsArray,
    pluginVersion
  };
  await FileSystem.writeFileAsync(cacheFilePath, JSON.stringify(buildFile), { ensureFolderExists: true });
}

/**
 * @internal
 * Returns true if the current map has different entries than the old map.
 */
export function hasChanges(current: ReadonlyMap<string, string>, old: ReadonlyMap<string, string>): boolean {
  if (current.size !== old.size) {
    return true;
  }

  for (const [key, value] of current) {
    if (old.get(key) !== value) {
      return true;
    }
  }

  return false;
}
