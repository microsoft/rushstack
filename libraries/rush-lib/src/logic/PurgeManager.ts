// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import * as path from 'node:path';

import { FileSystem, LockFile } from '@rushstack/node-core-library';
import { Colorize } from '@rushstack/terminal';

import { AsyncRecycler } from '../utilities/AsyncRecycler';
import type { RushConfiguration } from '../api/RushConfiguration';
import { RushConstants } from './RushConstants';
import type { RushGlobalFolder } from '../api/RushGlobalFolder';
import {
  PNPM_PATCH_REFRESH_FLAG_NAME,
  RUSH_PNPM_LOCK_NAME,
  RUSH_PNPM_ROLLBACK_FILENAME
} from './pnpm/RushPnpmSyncState';

/**
 * This class implements the logic for "rush purge"
 */
export class PurgeManager {
  #rushConfiguration: RushConfiguration;
  #rushGlobalFolder: RushGlobalFolder;
  #rushUserFolderRecycler: AsyncRecycler;

  public readonly commonTempFolderRecycler: AsyncRecycler;

  public constructor(rushConfiguration: RushConfiguration, rushGlobalFolder: RushGlobalFolder) {
    this.#rushConfiguration = rushConfiguration;
    this.#rushGlobalFolder = rushGlobalFolder;

    const commonAsyncRecyclerPath: string = path.join(
      this.#rushConfiguration.commonTempFolder,
      RushConstants.rushRecyclerFolderName
    );
    this.commonTempFolderRecycler = new AsyncRecycler(commonAsyncRecyclerPath);

    const rushUserAsyncRecyclerPath: string = path.join(
      this.#rushGlobalFolder.path,
      RushConstants.rushRecyclerFolderName
    );
    this.#rushUserFolderRecycler = new AsyncRecycler(rushUserAsyncRecyclerPath);
  }

  /**
   * Performs the AsyncRecycler.deleteAll() operation.  This should be called before
   * the PurgeManager instance is disposed.
   */
  public async startDeleteAllAsync(): Promise<void> {
    await Promise.all([
      this.commonTempFolderRecycler.startDeleteAllAsync(),
      this.#rushUserFolderRecycler.startDeleteAllAsync()
    ]);
  }

  /**
   * Delete everything from the common/temp folder
   */
  public purgeNormal(): void {
    this.checkNoInterruptedCommands();
    // Delete everything under common\temp except for the recycler folder itself
    // eslint-disable-next-line no-console
    console.log('Purging ' + this.#rushConfiguration.commonTempFolder);

    const { commonTempFolder } = this.#rushConfiguration;
    // A pending patch refresh can be the only record that the lockfile of a variant is outdated.
    const refreshFlags: [string, string][] = [];
    for (const folder of this.#getSubspaceTempFolders()) {
      for (const item of FileSystem.readFolderItems(folder)) {
        if (
          item.isFile() &&
          item.name.startsWith(PNPM_PATCH_REFRESH_FLAG_NAME) &&
          item.name.endsWith('.flag')
        ) {
          const file: string = path.join(folder, item.name);
          refreshFlags.push([file, FileSystem.readFile(file)]);
        }
      }
    }
    this.commonTempFolderRecycler.moveAllItemsInFolder(commonTempFolder, [
      ...this.#getMembersToExclude(commonTempFolder, true),
      ...['rush', RUSH_PNPM_LOCK_NAME].flatMap((name) =>
        LockFile.getLockFilePaths(commonTempFolder, name).map((filePath) => path.basename(filePath))
      )
    ]);
    for (const [file, contents] of refreshFlags) {
      FileSystem.writeFile(file, contents, { ensureFolderExists: true });
    }
  }

  /**
   * An interrupted `rush-pnpm` command keeps the only copy of what it needs to recover in the subspace's temp
   * folder, such as a patch file that PNPM deleted before Rush saved the change. Check all of them, because the
   * record outlives configuration changes that enable, disable, rename or remove subspaces.
   */
  public checkNoInterruptedCommands(): void {
    const getKey = (folder: string): string =>
      process.platform === 'win32' ? path.resolve(folder).toLowerCase() : path.resolve(folder);
    const configured: Set<string> = new Set(
      this.#rushConfiguration.subspaces.map((subspace) => getKey(subspace.getSubspaceTempFolderPath()))
    );
    for (const folder of this.#getSubspaceTempFolders()) {
      const file: string = path.join(folder, RUSH_PNPM_ROLLBACK_FILENAME);
      if (FileSystem.exists(file)) {
        throw new Error(
          `A "rush-pnpm" command was interrupted before saving its changes, and purging would delete its` +
            ` recovery file: "${file}". ` +
            (configured.has(getKey(folder))
              ? `Run "rush install" or "rush update" without "--purge" first.`
              : `No subspace in the current configuration uses that folder. Restore the configuration that` +
                ` the command ran with and run "rush install", or delete the file to discard what it would recover.`)
        );
      }
    }
  }

  // Subspace temp folders are the common temp folder or its subfolders.
  #getSubspaceTempFolders(): string[] {
    const commonTempFolder: string = this.#rushConfiguration.commonTempFolder;
    const folders: string[] = [commonTempFolder];
    try {
      for (const item of FileSystem.readFolderItems(commonTempFolder)) {
        if (item.isDirectory() && item.name !== RushConstants.rushRecyclerFolderName) {
          folders.push(path.join(commonTempFolder, item.name));
        }
      }
    } catch (error) {
      if (!FileSystem.isNotExistError(error)) throw error;
      return [];
    }
    return folders;
  }

  /**
   * In addition to performing the purgeNormal() operation, this method also cleans the
   * .rush folder in the user's home directory.
   */
  public purgeUnsafe(): void {
    this.purgeNormal();

    // We will delete everything under ~/.rush/ except for the recycler folder itself
    // eslint-disable-next-line no-console
    console.log('Purging ' + this.#rushGlobalFolder.path);

    // If Rush itself is running under a folder such as  ~/.rush/node-v4.5.6/rush-1.2.3,
    // we cannot delete that folder.

    // First purge the node-specific folder, e.g. ~/.rush/node-v4.5.6/* except for rush-1.2.3:
    this.#rushUserFolderRecycler.moveAllItemsInFolder(
      this.#rushGlobalFolder.nodeSpecificPath,
      this.#getMembersToExclude(this.#rushGlobalFolder.nodeSpecificPath, true)
    );

    // Then purge the the global folder, e.g. ~/.rush/* except for node-v4.5.6
    this.#rushUserFolderRecycler.moveAllItemsInFolder(
      this.#rushGlobalFolder.path,
      this.#getMembersToExclude(this.#rushGlobalFolder.path, false)
    );

    if (
      this.#rushConfiguration.isPnpm &&
      this.#rushConfiguration.pnpmOptions.pnpmStore === 'global' &&
      this.#rushConfiguration.pnpmOptions.pnpmStorePath
    ) {
      // eslint-disable-next-line no-console
      console.warn(Colorize.yellow(`Purging the global pnpm-store`));
      this.#rushUserFolderRecycler.moveAllItemsInFolder(this.#rushConfiguration.pnpmOptions.pnpmStorePath);
    }
  }

  #getMembersToExclude(folderToRecycle: string, showWarning: boolean): string[] {
    // Don't recycle the recycler
    const membersToExclude: string[] = [RushConstants.rushRecyclerFolderName];

    // If the current process is running inside one of the folders, don't recycle that either
    // Example: "/home/user/.rush/rush-1.2.3/lib/example.js"
    const currentFolderPath: string = path.resolve(__dirname);

    // Example:
    // folderToRecycle = "/home/user/.rush/node-v4.5.6"
    // relative =  "rush-1.2.3/lib/example.js"
    const relative: string = path.relative(folderToRecycle, currentFolderPath);

    // (The result can be an absolute path if the two folders are on different drive letters)
    if (!path.isAbsolute(relative)) {
      // Get the first path segment:
      const firstPart: string = relative.split(/[\\\/]/)[0];
      if (firstPart.length > 0 && firstPart !== '..') {
        membersToExclude.push(firstPart);

        if (showWarning) {
          // Warn that we won't dispose this folder
          // eslint-disable-next-line no-console
          console.log(
            Colorize.yellow(
              "The active process's folder will not be deleted: " + path.join(folderToRecycle, firstPart)
            )
          );
        }
      }
    }

    return membersToExclude;
  }
}
