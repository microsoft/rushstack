// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import * as fs from 'node:fs';
import * as fsPromises from 'node:fs/promises';
import * as nodeJsPath from 'node:path';

import { Async } from './Async';
import { FileSystem, type IFileSystemMoveOptions } from './FileSystem';

export const FS_RM_DEFAULT_OPTIONS: Partial<fs.RmOptions> = {
  recursive: true,
  force: true,
  // Disable native retries and waits so the whole operation shares one retry budget.
  maxRetries: 0,
  retryDelay: 0
};

interface IMovePathInfo {
  destinationStatistics: fs.BigIntStats | undefined;
  isChangingCase: boolean;
}

export function moveFileSystemObject(options: IFileSystemMoveOptions): void {
  const { sourcePath, destinationPath, overwrite } = options;
  const { destinationStatistics, isChangingCase } = _checkMovePathsSync(sourcePath, destinationPath);

  const destinationParentPath: string = nodeJsPath.dirname(destinationPath);
  if (destinationParentPath !== nodeJsPath.dirname(destinationParentPath)) {
    fs.mkdirSync(destinationParentPath, { recursive: true });
  }
  if (!isChangingCase) {
    if (overwrite) {
      retryFolderDeletion(() => {
        fs.rmSync(destinationPath, FS_RM_DEFAULT_OPTIONS);
      });
    } else if (destinationStatistics && _tryGetStatisticsSync(destinationPath, true)) {
      throw new Error('dest already exists.');
    }
  }

  try {
    fs.renameSync(sourcePath, destinationPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EXDEV') {
      throw error;
    }

    _moveAcrossDeviceSync(sourcePath, destinationPath, !!overwrite);
  }
}

export async function moveFileSystemObjectAsync(options: IFileSystemMoveOptions): Promise<void> {
  const { sourcePath, destinationPath, overwrite } = options;
  const { destinationStatistics, isChangingCase } = await _checkMovePathsAsync(sourcePath, destinationPath);

  const destinationParentPath: string = nodeJsPath.dirname(destinationPath);
  if (destinationParentPath !== nodeJsPath.dirname(destinationParentPath)) {
    await fsPromises.mkdir(destinationParentPath, { recursive: true });
  }
  if (!isChangingCase) {
    if (overwrite) {
      await retryFolderDeletionAsync(() => fsPromises.rm(destinationPath, FS_RM_DEFAULT_OPTIONS));
    } else if (destinationStatistics) {
      const targetStatistics: fs.BigIntStats | undefined = await _tryGetStatisticsAsync(
        destinationPath,
        true
      );
      if (targetStatistics) {
        throw new Error('dest already exists.');
      }
    }
  }

  try {
    await fsPromises.rename(sourcePath, destinationPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EXDEV') {
      throw error;
    }

    await _moveAcrossDeviceAsync(sourcePath, destinationPath, !!overwrite);
  }
}

export function retryFolderDeletion(action: () => void): void {
  for (let retryCount: number = 0; ; retryCount++) {
    try {
      return action();
    } catch (error) {
      if (!_shouldRetryFolderDeletion(error, retryCount)) {
        throw error;
      }

      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, (retryCount + 1) * 100);
    }
  }
}

export async function retryFolderDeletionAsync(action: () => Promise<void>): Promise<void> {
  await Async.runWithRetriesAsync({
    action: (retryCount) => {
      if (retryCount === 0) {
        return action();
      }

      return Async.sleepAsync(retryCount * 100).then(action);
    },
    maxRetries: 3,
    shouldRetry: _shouldRetryFolderDeletion
  });
}

function _moveAcrossDeviceSync(sourcePath: string, destinationPath: string, overwrite: boolean): void {
  let destinationStatistics: fs.BigIntStats | undefined;
  if (!overwrite) {
    destinationStatistics = _tryGetStatisticsSync(destinationPath);
    if (destinationStatistics) {
      if (!destinationStatistics.isSymbolicLink() || _tryGetStatisticsSync(destinationPath, true)) {
        throw new Error('dest already exists.');
      }
    }
  }

  if (destinationStatistics) {
    _replaceDanglingDestinationSync(sourcePath, destinationPath, destinationStatistics);
  } else {
    _copyForMoveSync(sourcePath, destinationPath, overwrite);
  }
  retryFolderDeletion(() => {
    fs.rmSync(sourcePath, FS_RM_DEFAULT_OPTIONS);
  });
}

async function _moveAcrossDeviceAsync(
  sourcePath: string,
  destinationPath: string,
  overwrite: boolean
): Promise<void> {
  let destinationStatistics: fs.BigIntStats | undefined;
  if (!overwrite) {
    destinationStatistics = await _tryGetStatisticsAsync(destinationPath);
    if (destinationStatistics) {
      if (!destinationStatistics.isSymbolicLink()) {
        throw new Error('dest already exists.');
      }
      const targetStatistics: fs.BigIntStats | undefined = await _tryGetStatisticsAsync(
        destinationPath,
        true
      );
      if (targetStatistics) {
        throw new Error('dest already exists.');
      }
    }
  }

  if (destinationStatistics) {
    await _replaceDanglingDestinationAsync(sourcePath, destinationPath, destinationStatistics);
  } else {
    await _copyForMoveAsync(sourcePath, destinationPath, overwrite);
  }
  await retryFolderDeletionAsync(() => fsPromises.rm(sourcePath, FS_RM_DEFAULT_OPTIONS));
}

function _copyForMoveSync(sourcePath: string, destinationPath: string, overwrite: boolean): void {
  fs.cpSync(sourcePath, destinationPath, {
    recursive: true,
    force: overwrite,
    errorOnExist: true,
    preserveTimestamps: true,
    verbatimSymlinks: true
  });
}

async function _copyForMoveAsync(
  sourcePath: string,
  destinationPath: string,
  overwrite: boolean
): Promise<void> {
  await fsPromises.cp(sourcePath, destinationPath, {
    recursive: true,
    force: overwrite,
    errorOnExist: true,
    preserveTimestamps: true,
    verbatimSymlinks: true
  });
}

function _replaceDanglingDestinationSync(
  sourcePath: string,
  destinationPath: string,
  expectedStatistics: fs.BigIntStats
): void {
  const stagingPath: string = fs.mkdtempSync(`${_getDestinationParentPath(destinationPath)}/.rush-move-`);
  const copiedPath: string = `${stagingPath}/copy`;
  const backupPath: string = `${stagingPath}/previous`;
  let destinationClaimed: boolean = false;
  let preserveStaging: boolean = false;
  try {
    _copyForMoveSync(sourcePath, copiedPath, false);
    const currentStatistics: fs.BigIntStats | undefined = _tryGetStatisticsSync(destinationPath);
    if (
      !currentStatistics ||
      !_areIdenticalFileSystemObjects(expectedStatistics, currentStatistics) ||
      _tryGetStatisticsSync(destinationPath, true)
    ) {
      throw new Error('Destination changed during the move.');
    }

    fs.renameSync(destinationPath, backupPath);
    destinationClaimed = true;
    const claimedStatistics: fs.BigIntStats = fs.lstatSync(backupPath, { bigint: true });
    if (!_areIdenticalFileSystemObjects(expectedStatistics, claimedStatistics)) {
      throw new Error('Destination changed during the move.');
    }
    const linkTarget: string = fs.readlinkSync(backupPath);
    if (_tryGetStatisticsSync(_getLinkTargetPath(destinationPath, linkTarget), true)) {
      throw new Error('dest already exists.');
    }
    _createExclusiveEntrySync(copiedPath, destinationPath);
  } catch (error) {
    if (destinationClaimed) {
      try {
        _createExclusiveEntrySync(backupPath, destinationPath);
      } catch (restoreError) {
        preserveStaging = true;
        throw _createPreservedDestinationError(error, restoreError, backupPath);
      }
    }
    throw error;
  } finally {
    if (!preserveStaging) {
      retryFolderDeletion(() => fs.rmSync(stagingPath, FS_RM_DEFAULT_OPTIONS));
    }
  }
}

async function _replaceDanglingDestinationAsync(
  sourcePath: string,
  destinationPath: string,
  expectedStatistics: fs.BigIntStats
): Promise<void> {
  const stagingPath: string = await fsPromises.mkdtemp(
    `${_getDestinationParentPath(destinationPath)}/.rush-move-`
  );
  const copiedPath: string = `${stagingPath}/copy`;
  const backupPath: string = `${stagingPath}/previous`;
  let destinationClaimed: boolean = false;
  let preserveStaging: boolean = false;
  try {
    await _copyForMoveAsync(sourcePath, copiedPath, false);
    const currentStatistics: fs.BigIntStats | undefined = await _tryGetStatisticsAsync(destinationPath);
    const targetStatistics: fs.BigIntStats | undefined = await _tryGetStatisticsAsync(destinationPath, true);
    if (
      !currentStatistics ||
      !_areIdenticalFileSystemObjects(expectedStatistics, currentStatistics) ||
      targetStatistics
    ) {
      throw new Error('Destination changed during the move.');
    }

    await fsPromises.rename(destinationPath, backupPath);
    destinationClaimed = true;
    const claimedStatistics: fs.BigIntStats = await fsPromises.lstat(backupPath, { bigint: true });
    if (!_areIdenticalFileSystemObjects(expectedStatistics, claimedStatistics)) {
      throw new Error('Destination changed during the move.');
    }
    const linkTarget: string = await fsPromises.readlink(backupPath);
    const claimedTargetStatistics: fs.BigIntStats | undefined = await _tryGetStatisticsAsync(
      _getLinkTargetPath(destinationPath, linkTarget),
      true
    );
    if (claimedTargetStatistics) {
      throw new Error('dest already exists.');
    }
    await _createExclusiveEntryAsync(copiedPath, destinationPath);
  } catch (error) {
    if (destinationClaimed) {
      try {
        await _createExclusiveEntryAsync(backupPath, destinationPath);
      } catch (restoreError) {
        preserveStaging = true;
        throw _createPreservedDestinationError(error, restoreError, backupPath);
      }
    }
    throw error;
  } finally {
    if (!preserveStaging) {
      await retryFolderDeletionAsync(() => fsPromises.rm(stagingPath, FS_RM_DEFAULT_OPTIONS));
    }
  }
}

function _createExclusiveEntrySync(sourcePath: string, destinationPath: string): void {
  // macOS link() follows source symlinks instead of linking the entry itself.
  if (process.platform === 'darwin') {
    const statistics: fs.Stats = FileSystem.getLinkStatistics(sourcePath);
    if (statistics.isSymbolicLink()) {
      fs.symlinkSync(FileSystem.readLink(sourcePath), destinationPath);
      return;
    }
  }
  fs.linkSync(sourcePath, destinationPath);
}

async function _createExclusiveEntryAsync(sourcePath: string, destinationPath: string): Promise<void> {
  if (process.platform === 'darwin') {
    const statistics: fs.Stats = await FileSystem.getLinkStatisticsAsync(sourcePath);
    if (statistics.isSymbolicLink()) {
      const linkTarget: string = await FileSystem.readLinkAsync(sourcePath);
      await fsPromises.symlink(linkTarget, destinationPath);
      return;
    }
  }
  await fsPromises.link(sourcePath, destinationPath);
}

function _getDestinationParentPath(destinationPath: string): string {
  return nodeJsPath.dirname(
    process.platform === 'win32' ? nodeJsPath.resolve(destinationPath) : destinationPath
  );
}

function _getLinkTargetPath(destinationPath: string, linkTarget: string): string {
  return nodeJsPath.isAbsolute(linkTarget)
    ? linkTarget
    : `${_getDestinationParentPath(destinationPath)}/${linkTarget}`;
}

function _createPreservedDestinationError(
  error: unknown,
  restoreError: unknown,
  backupPath: string
): AggregateError {
  return new AggregateError(
    [error, restoreError],
    `Move failed and the destination could not be restored. Its entry is preserved at '${backupPath}'.`
  );
}

function _checkMovePathsSync(sourcePath: string, destinationPath: string): IMovePathInfo {
  const sourceStatistics: fs.BigIntStats = fs.lstatSync(sourcePath, { bigint: true });
  const destinationStatistics: fs.BigIntStats | undefined = _tryGetStatisticsSync(destinationPath);
  const isChangingCase: boolean = _checkMovePathStatistics(
    sourcePath,
    destinationPath,
    sourceStatistics,
    destinationStatistics
  );

  _checkMoveParentPathsSync(sourcePath, destinationPath, sourceStatistics);
  return { destinationStatistics, isChangingCase };
}

async function _checkMovePathsAsync(sourcePath: string, destinationPath: string): Promise<IMovePathInfo> {
  const sourceStatistics: fs.BigIntStats = await fsPromises.lstat(sourcePath, { bigint: true });
  const destinationStatistics: fs.BigIntStats | undefined = await _tryGetStatisticsAsync(destinationPath);
  const isChangingCase: boolean = _checkMovePathStatistics(
    sourcePath,
    destinationPath,
    sourceStatistics,
    destinationStatistics
  );

  await _checkMoveParentPathsAsync(sourcePath, destinationPath, sourceStatistics);
  return { destinationStatistics, isChangingCase };
}

// Move guards compare bigint inode/device identities; the public statistics APIs return numbers.
function _tryGetStatisticsSync(path: string, dereference: boolean = false): fs.BigIntStats | undefined {
  try {
    return dereference ? fs.statSync(path, { bigint: true }) : fs.lstatSync(path, { bigint: true });
  } catch (error) {
    if (!_isNotExistError(error, dereference)) {
      throw error;
    }

    return undefined;
  }
}

async function _tryGetStatisticsAsync(
  path: string,
  dereference: boolean = false
): Promise<fs.BigIntStats | undefined> {
  try {
    return dereference
      ? await fsPromises.stat(path, { bigint: true })
      : await fsPromises.lstat(path, { bigint: true });
  } catch (error) {
    if (!_isNotExistError(error, dereference)) {
      throw error;
    }

    return undefined;
  }
}

function _checkMovePathStatistics(
  sourcePath: string,
  destinationPath: string,
  sourceStatistics: fs.BigIntStats,
  destinationStatistics: fs.BigIntStats | undefined
): boolean {
  let isChangingCase: boolean = false;
  if (destinationStatistics) {
    if (_areIdenticalFileSystemObjects(sourceStatistics, destinationStatistics)) {
      const sourceBaseName: string = nodeJsPath.basename(sourcePath);
      const destinationBaseName: string = nodeJsPath.basename(destinationPath);
      if (
        sourceBaseName !== destinationBaseName &&
        sourceBaseName.toLowerCase() === destinationBaseName.toLowerCase()
      ) {
        isChangingCase = true;
      } else {
        throw new Error('Source and destination must not be the same.');
      }
    }

    if (sourceStatistics.isDirectory() && !destinationStatistics.isDirectory()) {
      throw new Error(`Cannot overwrite non-directory '${destinationPath}' with directory '${sourcePath}'.`);
    }

    if (!sourceStatistics.isDirectory() && destinationStatistics.isDirectory()) {
      throw new Error(`Cannot overwrite directory '${destinationPath}' with non-directory '${sourcePath}'.`);
    }
  }

  if (sourceStatistics.isDirectory() && _isSubdirectory(sourcePath, destinationPath)) {
    throw new Error(`Cannot move '${sourcePath}' to a subdirectory of itself, '${destinationPath}'.`);
  }

  return isChangingCase;
}

function _checkMoveParentPathsSync(
  sourcePath: string,
  destinationPath: string,
  sourceStatistics: fs.BigIntStats
): void {
  const sourceParentPath: string = nodeJsPath.resolve(nodeJsPath.dirname(sourcePath));
  let destinationParentPath: string = nodeJsPath.resolve(nodeJsPath.dirname(destinationPath));
  while (
    destinationParentPath !== sourceParentPath &&
    destinationParentPath !== nodeJsPath.parse(destinationParentPath).root
  ) {
    let destinationParentStatistics: fs.BigIntStats;
    try {
      destinationParentStatistics = fs.statSync(destinationParentPath, { bigint: true });
    } catch (error) {
      if (_isNotExistError(error)) {
        return;
      }

      throw error;
    }

    if (_areIdenticalFileSystemObjects(sourceStatistics, destinationParentStatistics)) {
      throw new Error(`Cannot move '${sourcePath}' to a subdirectory of itself, '${destinationPath}'.`);
    }

    destinationParentPath = nodeJsPath.dirname(destinationParentPath);
  }
}

async function _checkMoveParentPathsAsync(
  sourcePath: string,
  destinationPath: string,
  sourceStatistics: fs.BigIntStats
): Promise<void> {
  const sourceParentPath: string = nodeJsPath.resolve(nodeJsPath.dirname(sourcePath));
  let destinationParentPath: string = nodeJsPath.resolve(nodeJsPath.dirname(destinationPath));
  while (
    destinationParentPath !== sourceParentPath &&
    destinationParentPath !== nodeJsPath.parse(destinationParentPath).root
  ) {
    let destinationParentStatistics: fs.BigIntStats;
    try {
      destinationParentStatistics = await fsPromises.stat(destinationParentPath, { bigint: true });
    } catch (error) {
      if (_isNotExistError(error)) {
        return;
      }

      throw error;
    }

    if (_areIdenticalFileSystemObjects(sourceStatistics, destinationParentStatistics)) {
      throw new Error(`Cannot move '${sourcePath}' to a subdirectory of itself, '${destinationPath}'.`);
    }

    destinationParentPath = nodeJsPath.dirname(destinationParentPath);
  }
}

function _areIdenticalFileSystemObjects(
  firstStatistics: fs.BigIntStats,
  secondStatistics: fs.BigIntStats
): boolean {
  return firstStatistics.ino === secondStatistics.ino && firstStatistics.dev === secondStatistics.dev;
}

function _isSubdirectory(sourcePath: string, destinationPath: string): boolean {
  const relativePath: string = nodeJsPath.relative(
    nodeJsPath.resolve(sourcePath),
    nodeJsPath.resolve(destinationPath)
  );
  return (
    relativePath.length > 0 &&
    relativePath !== '..' &&
    !relativePath.startsWith(`..${nodeJsPath.sep}`) &&
    !nodeJsPath.isAbsolute(relativePath)
  );
}

function _isNotExistError(error: unknown, includeNotDirectory: boolean = false): boolean {
  return includeNotDirectory
    ? FileSystem.isNotExistError(error as Error)
    : FileSystem.isFileDoesNotExistError(error as Error);
}

export function isTransientFolderDeletionError(error: unknown): boolean {
  if (typeof error !== 'object' || error === null || !('code' in error)) {
    return false;
  }

  const { code } = error;
  return code === 'EBUSY' || code === 'ENOTEMPTY' || code === 'EPERM';
}

function _shouldRetryFolderDeletion(error: unknown, retryCount: number): boolean {
  return process.platform === 'win32' && retryCount < 3 && isTransientFolderDeletionError(error);
}
