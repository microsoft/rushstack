// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import * as path from 'node:path';
import { rename } from 'node:fs/promises';

import { FileSystem, JsonFile, JsonSchema, Path } from '@rushstack/node-core-library';

export interface ITypingsGeneratorInputState {
  outputs: string[];
  dependencies: string[];
  pending?: string[];
  plannedOutputs?: string[];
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
          plannedOutputs: { type: 'array', items: { type: 'string', minLength: 1 } }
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

  for (const [relativePath, { outputs, dependencies, pending, plannedOutputs }] of Object.entries(
    serialized.inputs
  )) {
    if (normalizeInputFilePath(relativePath) !== relativePath) {
      throw new Error(`Invalid input path "${relativePath}" in typings state "${stateFilePath}"`);
    }

    result.set(relativePath, {
      outputs: outputs.map(resolveOutput),
      dependencies: dependencies.map((dependency) =>
        Path.convertToSlashes(path.resolve(sourceFolderPath, dependency))
      ),
      ...(pending ? { pending: pending.map(resolveOutput) } : {}),
      ...(plannedOutputs ? { plannedOutputs: plannedOutputs.map(resolveOutput) } : {})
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
  for (const [relativePath, { outputs, dependencies, pending, plannedOutputs }] of [...inputs].sort(
    ([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)
  )) {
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
        : {})
    });
  }

  const serialized: ISerializedState = { version: 1, inputs: Object.fromEntries(serializedInputs) };
  const temporaryPath: string = `${stateFilePath}.tmp`;
  await JsonFile.saveAsync(serialized, temporaryPath, { ensureFolderExists: true });
  // FileSystem.moveAsync removes the destination first; rename must preserve the old state on failure.
  await rename(temporaryPath, stateFilePath);
}
