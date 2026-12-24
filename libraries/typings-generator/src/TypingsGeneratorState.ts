// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import * as path from 'node:path';
import { rename } from 'node:fs/promises';

import {
  Async,
  FileSystem,
  type FileSystemStats,
  JsonFile,
  JsonSchema,
  Path
} from '@rushstack/node-core-library';

export interface ITypingsGeneratorInputState {
  outputs: string[];
  dependencies: string[];
  pending?: string[];
  plannedOutputs?: string[];
  generateDeclarationMaps?: boolean;
}

interface ISerializedState {
  version: 1;
  inputs: Record<string, ITypingsGeneratorInputState>;
}

const STATE_SCHEMA: JsonSchema = JsonSchema.fromLoadedObject({
  type: 'object',
  additionalProperties: false,
  required: ['version', 'inputs'],
  properties: {
    version: { enum: [1] },
    inputs: {
      type: 'object',
      additionalProperties: {
        type: 'object',
        additionalProperties: false,
        required: ['outputs', 'dependencies'],
        properties: {
          outputs: { type: 'array', items: { type: 'string', minLength: 1 } },
          dependencies: { type: 'array', items: { type: 'string' } },
          pending: { type: 'array', items: { type: 'string', minLength: 1 } },
          plannedOutputs: { type: 'array', items: { type: 'string', minLength: 1 } },
          generateDeclarationMaps: { type: 'boolean' }
        }
      }
    }
  }
});

export function normalizeInputFilePath(relativePath: string): string {
  const slashedPath: string = Path.convertToSlashes(relativePath);
  if (!slashedPath || !Path.isDownwardRelative(slashedPath) || path.win32.parse(slashedPath).root) {
    throw new Error(`"${relativePath}" must be a nonempty downward-relative file path`);
  }

  const normalizedPath: string = path.posix.normalize(slashedPath);
  if (normalizedPath === '.' || normalizedPath.endsWith('/')) {
    throw new Error(`"${relativePath}" must name a file`);
  }

  return normalizedPath;
}

export function getRelativeOutputPath(outputPath: string, stateFolder: string): string {
  const relativePath: string = Path.convertToSlashes(path.relative(stateFolder, outputPath));
  if (!relativePath || path.isAbsolute(relativePath) || path.win32.parse(relativePath).root) {
    throw new Error(`Output "${outputPath}" must be on the same volume as the state file`);
  }

  return relativePath;
}

export async function validateOutputFileLocationsAsync(
  sourceFolder: string,
  baseFolder: string,
  outputFilePaths: Iterable<string>,
  retiredFilePaths: ReadonlySet<string> = new Set(),
  stateFilePaths: readonly string[] = []
): Promise<ReadonlyMap<string, boolean>> {
  const statistics: Map<string, Promise<FileSystemStats | undefined>> = new Map();
  const realLocations: Map<string, Promise<string>> = new Map();
  const existing: Map<string, boolean> = new Map();
  const retiredKeys: Set<string> = new Set(
    [...retiredFilePaths].map((file) => (process.platform === 'win32' ? file.toLowerCase() : file))
  );

  function isMissing(error: unknown): boolean {
    return FileSystem.isNotExistError(error as Error) || (error as NodeJS.ErrnoException).code === 'ENOTDIR';
  }

  function getStatisticsAsync(file: string): Promise<FileSystemStats | undefined> {
    let result: Promise<FileSystemStats | undefined> | undefined = statistics.get(file);
    if (!result) {
      result = FileSystem.getLinkStatisticsAsync(file).catch((error: unknown) => {
        if (!isMissing(error)) {
          throw error;
        }

        return undefined;
      });
      statistics.set(file, result);
    }

    return result;
  }

  function resolveLocationAsync(file: string): Promise<string> {
    let result: Promise<string> | undefined = realLocations.get(file);
    if (!result) {
      result = FileSystem.getRealPathAsync(file).catch(async (error: unknown) => {
        const parent: string = path.dirname(file);
        if (!isMissing(error) || parent === file) {
          throw error;
        }

        return path.resolve(await resolveLocationAsync(parent), path.basename(file));
      });
      realLocations.set(file, result);
    }

    return result;
  }

  const realSource: string = (await resolveLocationAsync(sourceFolder)).toLowerCase();
  const realStateFiles: string[] = await Promise.all(
    stateFilePaths.map(async (file) =>
      path.resolve(await resolveLocationAsync(path.dirname(file)), path.basename(file)).toLowerCase()
    )
  );
  const stateFiles: Set<string> = new Set(stateFilePaths);
  const files: Set<string> = new Set([...outputFilePaths, ...stateFilePaths]);
  await Async.forEachAsync(
    files,
    async (file) => {
      let commonFolder: string = baseFolder;
      while (!Path.isUnderOrEqual(path.dirname(file), commonFolder)) {
        const parent: string = path.dirname(commonFolder);
        if (parent === commonFolder) {
          commonFolder = path.parse(file).root;
          break;
        }

        commonFolder = parent;
      }

      let ancestor: string = file;
      for (;;) {
        const stats: FileSystemStats | undefined = await getStatisticsAsync(ancestor);
        if (stats?.isSymbolicLink()) {
          if (ancestor === file || Path.isUnder(ancestor, commonFolder)) {
            throw new Error(`Output "${file}" contains a symbolic link at "${ancestor}"`);
          }
        } else if (stats) {
          if (ancestor === file && !stats.isFile()) {
            throw new Error(`Output "${file}" is an existing directory or non-file`);
          }

          const key: string = process.platform === 'win32' ? ancestor.toLowerCase() : ancestor;
          if (ancestor !== file && !stats.isDirectory() && !retiredKeys.has(key)) {
            throw new Error(`Output "${file}" has a file/directory conflict at "${ancestor}"`);
          }
        }

        if (ancestor === file) {
          existing.set(file, stats !== undefined);
        }

        const parent: string = path.dirname(ancestor);
        if (Path.isEqual(ancestor, commonFolder) || parent === ancestor) {
          break;
        }

        ancestor = parent;
      }

      const realFile: string = path
        .resolve(await resolveLocationAsync(path.dirname(file)), path.basename(file))
        .toLowerCase();
      if (
        Path.isUnderOrEqual(realFile, realSource) ||
        Path.isUnderOrEqual(realSource, realFile) ||
        (!stateFiles.has(file) &&
          realStateFiles.some(
            (reserved) => Path.isUnderOrEqual(realFile, reserved) || Path.isUnderOrEqual(reserved, realFile)
          ))
      ) {
        throw new Error(`Output "${file}" overlaps a resolved source or typings state path`);
      }
    },
    { concurrency: 20 }
  );
  return existing;
}

export async function loadTypingsGeneratorStateAsync(
  stateFilePath: string,
  sourceFolderPath: string
): Promise<Map<string, ITypingsGeneratorInputState> | undefined> {
  let serialized: ISerializedState;
  try {
    serialized = await JsonFile.loadAndValidateAsync(stateFilePath, STATE_SCHEMA);
  } catch (error) {
    if (FileSystem.isNotExistError(error as Error)) {
      return undefined;
    }

    throw error;
  }

  const stateFolder: string = path.dirname(stateFilePath);
  const result: Map<string, ITypingsGeneratorInputState> = new Map();
  function resolveOutput(relativePath: string): string {
    if (path.isAbsolute(relativePath) || path.win32.parse(relativePath).root) {
      throw new Error(`Invalid absolute output path in typings state "${stateFilePath}"`);
    }

    return Path.convertToSlashes(path.resolve(stateFolder, relativePath));
  }

  for (const [
    relativePath,
    { outputs, dependencies, pending, plannedOutputs, generateDeclarationMaps }
  ] of Object.entries(serialized.inputs)) {
    if (normalizeInputFilePath(relativePath) !== relativePath) {
      throw new Error(`Invalid input path "${relativePath}" in typings state "${stateFilePath}"`);
    }

    result.set(relativePath, {
      outputs: outputs.map(resolveOutput),
      dependencies: dependencies.map((dependency) =>
        Path.convertToSlashes(path.resolve(sourceFolderPath, dependency))
      ),
      ...(pending ? { pending: pending.map(resolveOutput) } : {}),
      ...(plannedOutputs ? { plannedOutputs: plannedOutputs.map(resolveOutput) } : {}),
      ...(generateDeclarationMaps === undefined ? {} : { generateDeclarationMaps })
    });
  }

  return result;
}

export async function saveTypingsGeneratorStateAsync(
  stateFilePath: string,
  sourceFolderPath: string,
  inputs: ReadonlyMap<string, ITypingsGeneratorInputState>
): Promise<void> {
  const stateFolder: string = path.dirname(stateFilePath);
  const serializedInputs: Map<string, ITypingsGeneratorInputState> = new Map();
  for (const [relativePath, { outputs, dependencies, pending, plannedOutputs, generateDeclarationMaps }] of [
    ...inputs
  ].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    serializedInputs.set(relativePath, {
      outputs: outputs.map((output) => getRelativeOutputPath(output, stateFolder)).sort(),
      dependencies: dependencies
        .map((dependency) => Path.convertToSlashes(path.relative(sourceFolderPath, dependency)))
        .sort(),
      ...(pending
        ? { pending: pending.map((output) => getRelativeOutputPath(output, stateFolder)).sort() }
        : {}),
      ...(plannedOutputs
        ? {
            plannedOutputs: plannedOutputs.map((output) => getRelativeOutputPath(output, stateFolder)).sort()
          }
        : {}),
      ...(generateDeclarationMaps === undefined ? {} : { generateDeclarationMaps })
    });
  }

  const serialized: ISerializedState = { version: 1, inputs: Object.fromEntries(serializedInputs) };
  const temporaryPath: string = `${stateFilePath}.tmp`;
  await JsonFile.saveAsync(serialized, temporaryPath, { ensureFolderExists: true });
  // FileSystem.moveAsync removes the destination first; rename must preserve the old state on failure.
  await rename(temporaryPath, stateFilePath);
}
