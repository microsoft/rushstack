// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import * as path from 'node:path';

import { Async, FileSystem } from '@rushstack/node-core-library';

import type { RushConfiguration } from '../api/RushConfiguration';
import { ChangeFiles } from './ChangeFiles';
import { ChangelogGenerator } from './ChangelogGenerator';

export class VersionFileSnapshot {
  readonly #changesFolder: string;
  readonly #files: Map<string, string | undefined> = new Map();

  private constructor(changesFolder: string) {
    this.#changesFolder = changesFolder;
  }

  public static async createAsync(
    configuration: RushConfiguration,
    variant?: string
  ): Promise<VersionFileSnapshot> {
    const snapshot: VersionFileSnapshot = new VersionFileSnapshot(configuration.changesFolder);
    const files: Set<string> = new Set([configuration.versionPolicyConfigurationFilePath]);
    for (const project of configuration.projects) {
      files.add(path.join(project.projectFolder, 'package.json'));
      for (const filePath of Object.values(ChangelogGenerator.getChangelogPaths(project.projectFolder))) {
        files.add(filePath);
      }
    }
    for (const subspace of configuration.subspaces) {
      files.add(subspace.getCommittedShrinkwrapFilePath(variant));
      files.add(subspace.getRepoStateFilePath());
    }
    for (const filePath of await new ChangeFiles(configuration).getAllChangeFilesAsync()) {
      files.add(filePath);
    }
    await Async.forEachAsync(
      files,
      async (filePath) => {
        snapshot.#files.set(path.resolve(filePath), await readOptionalVersionFileAsync(filePath));
      },
      { concurrency: 10 }
    );
    return snapshot;
  }

  public getFileContents(filePath: string): string | undefined {
    return this.#files.get(path.resolve(filePath));
  }

  public async restoreAsync(files: Iterable<string>): Promise<void> {
    const errors: unknown[] = [];
    for (const inputPath of files) {
      const filePath: string = path.resolve(inputPath);
      try {
        if (this.#files.has(filePath)) {
          const contents: string | undefined = this.#files.get(filePath);
          if (contents === undefined) {
            await FileSystem.deleteFileAsync(filePath, { throwIfNotExists: false });
          } else {
            await FileSystem.writeFileAsync(filePath, contents);
          }
        } else if (filePath.startsWith(path.resolve(this.#changesFolder) + path.sep)) {
          await FileSystem.deleteFileAsync(filePath, { throwIfNotExists: false });
        }
      } catch (error) {
        errors.push(error);
      }
    }
    if (errors.length > 0) {
      throw new AggregateError(errors, 'Could not restore all version files.');
    }
  }
}

export async function readOptionalVersionFileAsync(filePath: string): Promise<string | undefined> {
  try {
    return await FileSystem.readFileAsync(filePath);
  } catch (error) {
    if (!FileSystem.isNotExistError(error as Error)) {
      throw error;
    }
    return undefined;
  }
}
