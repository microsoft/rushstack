// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import * as path from 'node:path';
import { realpathSync } from 'node:fs';

import { FileSystem, type FolderItem, LockFile, Path } from '@rushstack/node-core-library';
import { Colorize } from '@rushstack/terminal';

import { AsyncRecycler } from '../utilities/AsyncRecycler';
import type { RushConfiguration } from '../api/RushConfiguration';
import type { Subspace } from '../api/Subspace';
import { RushConstants } from './RushConstants';
import type { RushGlobalFolder } from '../api/RushGlobalFolder';
import { PHASED_COMMAND_TURN_LOCK_FILE } from './operations/PhasedCommandLock';
import { getRushInstallCommand, getRushUpdateCommand } from './pnpm/RushUpdateCommand';
import {
  getPatchEditsItemsToKeep,
  getPatchEditsLinkChain,
  getPatchEditsLinkTarget,
  PACK_ENTRY_LOCK_NAME,
  PNPM_PATCH_EDITS_FOLDER_NAME,
  PNPM_PATCH_REFRESH_FLAG_NAME,
  RUSH_PNPM_LOCK_NAME,
  RUSH_PNPM_LOCK_OWNER_FILENAME,
  RUSH_PNPM_ROLLBACK_FILENAME,
  tryGetRecordedInstalledVariant
} from './pnpm/RushPnpmSyncState';

interface ISubspaceTempFolder {
  folder: string;
  // A symbolic link or junction to a folder. Purge removes the link, not what it points to.
  isLink: boolean;
}

function _isFolder(folder: string): boolean {
  try {
    return FileSystem.getStatistics(folder).isDirectory();
  } catch (error) {
    // A link to nothing.
    if (FileSystem.isNotExistError(error)) return false;
    throw error;
  }
}

// The locks that install commands use to coordinate in the common temp folder. Linux and macOS give each
// process its own file, as in LockFile.getLockFilePath(), and a process creates it before it finds out whether
// it must wait. If purge deleted it, a process that then acquires the lock after purge releases it would
// be invisible to the processes that try next. The same is true of the turns of the packs of a command that
// runs alongside other Rush commands, which a pack takes before it tries the repository lock.
const INSTALL_LOCK_NAMES: ReadonlyArray<string> = ['rush', RUSH_PNPM_LOCK_NAME, PACK_ENTRY_LOCK_NAME];
const INSTALL_LOCK_FILE: RegExp = new RegExp(`^(?:${INSTALL_LOCK_NAMES.join('|')})#\\d+\\.lock$`, 'i');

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
    const itemsToKeep: Map<string, string[]> = this.#getItemsToKeep();
    // Delete everything under common\temp except for the recycler folder itself
    // eslint-disable-next-line no-console
    console.log('Purging ' + this.#rushConfiguration.commonTempFolder);

    const { commonTempFolder } = this.#rushConfiguration;
    const excluded: (string | RegExp)[] = [
      ...this.#getMembersToExclude(commonTempFolder, true),
      RUSH_PNPM_LOCK_OWNER_FILENAME,
      // This process's files, including the companions of Windows locks. The files of other processes are
      // matched as purge reaches them, because a process can start waiting for a lock at any time.
      ...INSTALL_LOCK_NAMES.flatMap((name) =>
        LockFile.getLockFilePaths(commonTempFolder, name).map((filePath) => path.basename(filePath))
      ),
      INSTALL_LOCK_FILE,
      PHASED_COMMAND_TURN_LOCK_FILE
    ];
    const excludedKeys: Set<string> = new Set(
      excluded.filter((name): name is string => typeof name === 'string').map((name) => name.toUpperCase())
    );
    // Items are kept in place, so that a failure or an interruption cannot lose them.
    const purgedFolders: [string, (string | RegExp)[]][] = [[commonTempFolder, excluded]];
    for (const [folder, names] of itemsToKeep) {
      if (folder === commonTempFolder) {
        excluded.push(...names);
      } else if (names.length > 0 && !excludedKeys.has(path.basename(folder).toUpperCase())) {
        excluded.push(path.basename(folder));
        purgedFolders.push([folder, names]);
      }
    }
    for (const [folder, names] of purgedFolders) {
      this.commonTempFolderRecycler.moveAllItemsInFolder(folder, names);
      if (itemsToKeep.get(folder)?.includes(RushConstants.nodeModulesFolderName)) {
        const nodeModules: string = path.join(folder, RushConstants.nodeModulesFolderName);
        this.commonTempFolderRecycler.moveAllItemsInFolder(
          nodeModules,
          getPatchEditsItemsToKeep(nodeModules)
        );
      }
    }
  }

  /**
   * An interrupted `rush-pnpm` command keeps the only copy of what it needs to recover in the subspace's temp
   * folder, such as a patch file that PNPM deleted before Rush saved the change. Check all of them, because the
   * record outlives configuration changes that enable, disable, rename or remove subspaces. Purge also keeps
   * unfinished `pnpm patch` edits and the markers of lockfiles that a patch change has not been applied to,
   * which it cannot do behind a link.
   *
   * @param unsafe - Whether the purge also deletes the shared folders: the global Rush folder and PNPM store.
   */
  public checkNoInterruptedCommands(unsafe: boolean = false): void {
    // "rush purge" also deletes the projects' node_modules folders.
    this.#getItemsToKeep(true, unsafe);
  }

  // The names of the items that purge keeps in each subspace temp folder that it does not remove.
  #getItemsToKeep(removesProjectModules: boolean = false, unsafe: boolean = false): Map<string, string[]> {
    const getKey = (folder: string): string =>
      process.platform === 'win32' ? path.resolve(folder).toLowerCase() : path.resolve(folder);
    const configured: Map<string, Subspace> = new Map(
      this.#rushConfiguration.subspaces.map((subspace): [string, Subspace] => [
        getKey(subspace.getSubspaceTempFolderPath()),
        subspace
      ])
    );
    const itemsToKeep: Map<string, string[]> = new Map();
    for (const { folder, isLink } of this.#getSubspaceTempFolders()) {
      const file: string = path.join(folder, RUSH_PNPM_ROLLBACK_FILENAME);
      if (FileSystem.exists(file)) {
        const subspace: Subspace | undefined = configured.get(getKey(folder));
        throw new Error(
          `A "rush-pnpm" command was interrupted before saving its changes, and purging would delete its` +
            ` recovery file: "${file}". ` +
            (subspace
              ? `Run ${this.#getRecoveryCommands(subspace)} without "--purge" first.`
              : `No subspace in the current configuration uses that folder. Restore the configuration that` +
                ` the command ran with and run "rush install", or delete the file to discard what it would recover.`)
        );
      }

      const nodeModules: string = path.join(folder, RushConstants.nodeModulesFolderName);
      const edits: string = path.join(nodeModules, PNPM_PATCH_EDITS_FOLDER_NAME);
      const hasEdits: boolean = FileSystem.exists(edits);
      if (hasEdits && (isLink || FileSystem.getLinkStatistics(nodeModules).isSymbolicLink())) {
        throw new Error(
          `Purging would remove the link to unfinished "pnpm patch" edits in "${edits}". Move them outside` +
            ` the Rush temp folder, or delete them, then purge again.`
        );
      }
      // Refuse before purging anything.
      if (hasEdits && !isLink) {
        getPatchEditsItemsToKeep(nodeModules);
        this.#checkEditsLinkSurvives(nodeModules, removesProjectModules, unsafe);
      }

      const flags: string[] = FileSystem.readFolderItems(folder)
        .filter(
          (item: FolderItem) =>
            item.isFile() && item.name.startsWith(PNPM_PATCH_REFRESH_FLAG_NAME) && item.name.endsWith('.flag')
        )
        .map((item: FolderItem) => item.name);
      if (isLink) {
        if (flags.length > 0) {
          throw new Error(
            `Purging would remove the link "${folder}", which has the records of lockfiles that a patch change` +
              ` has not been applied to: ${flags.join(', ')}. First run "rush update" for that subspace and for` +
              ` each variant that these file names include.`
          );
        }
      } else {
        itemsToKeep.set(folder, hasEdits ? [...flags, RushConstants.nodeModulesFolderName] : flags);
      }
    }
    return itemsToKeep;
  }

  // A bare "rush install" can be rejected if it cannot select every subspace, or install a different variant than
  // the one that the subspace had installed, which the interrupted command recorded.
  #getRecoveryCommands(subspace: Subspace): string {
    const recorded: string | undefined =
      tryGetRecordedInstalledVariant(subspace.getSubspaceTempFolderPath()) ?? undefined;
    const variant: string | undefined =
      recorded && this.#rushConfiguration.variants.has(recorded) ? recorded : undefined;
    return (
      `"${getRushInstallCommand(this.#rushConfiguration, subspace, variant)}" or ` +
      `"${getRushUpdateCommand(this.#rushConfiguration, subspace, variant)}"`
    );
  }

  // Purge keeps a link to edits but removes everything else in the common temp folder, and "rush purge"
  // also the node_modules folders of the projects, and "--unsafe" the shared folders. What the link points to,
  // and the links that it goes through, must stay outside them.
  #checkEditsLinkSurvives(nodeModules: string, removesProjectModules: boolean, unsafe: boolean): void {
    const target: string | undefined = getPatchEditsLinkTarget(nodeModules);
    if (target === undefined) return;
    const removed: string[] = [realpathSync.native(this.#rushConfiguration.commonTempFolder)];
    if (removesProjectModules) {
      for (const { projectFolder } of this.#rushConfiguration.projects) {
        if (FileSystem.exists(projectFolder)) {
          removed.push(path.join(realpathSync.native(projectFolder), RushConstants.nodeModulesFolderName));
        }
      }
    }
    if (unsafe) {
      const { pnpmOptions } = this.#rushConfiguration;
      const shared: string[] = [this.#rushGlobalFolder.path];
      if (this.#rushConfiguration.isPnpm && pnpmOptions.pnpmStore === 'global' && pnpmOptions.pnpmStorePath) {
        shared.push(pnpmOptions.pnpmStorePath);
      }
      for (const folder of shared) {
        try {
          removed.push(realpathSync.native(folder));
        } catch (error) {
          // A folder that doesn't exist holds nothing.
          if (!FileSystem.isNotExistError(error)) throw error;
        }
      }
    }
    const editsLink: string = path.join(nodeModules, PNPM_PATCH_EDITS_FOLDER_NAME);
    const folder: string | undefined = removed.find((candidate) => Path.isUnderOrEqual(target, candidate));
    if (folder !== undefined) {
      throw new Error(
        `Purging would delete the unfinished "pnpm patch" edits that the link` +
          ` "${editsLink}" points to: "${target}", which is in` +
          ` "${folder}". Move them outside the Rush temp folder, the project folders and any shared folder` +
          ` that the purge deletes, or delete them, then purge again.`
      );
    }
    for (const link of getPatchEditsLinkChain(nodeModules)) {
      const deleted: string | undefined = removed.find((candidate) => Path.isUnderOrEqual(link, candidate));
      if (deleted !== undefined) {
        throw new Error(
          `Purging would delete the link "${link}" that "${editsLink}" goes through to reach the unfinished` +
            ` "pnpm patch" edits in "${target}", which is in "${deleted}". Link "${editsLink}" to them` +
            ` directly, or delete them, then purge again.`
        );
      }
    }
  }

  // Subspace temp folders are the common temp folder or its subfolders, including links to folders.
  #getSubspaceTempFolders(): ISubspaceTempFolder[] {
    const commonTempFolder: string = this.#rushConfiguration.commonTempFolder;
    const folders: ISubspaceTempFolder[] = [{ folder: commonTempFolder, isLink: false }];
    try {
      for (const item of FileSystem.readFolderItems(commonTempFolder)) {
        if (item.name === RushConstants.rushRecyclerFolderName) continue;
        const folder: string = path.join(commonTempFolder, item.name);
        if (item.isDirectory()) {
          folders.push({ folder, isLink: false });
        } else if (item.isSymbolicLink() && _isFolder(folder)) {
          folders.push({ folder, isLink: true });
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
