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
    } else if (destinationStatistics && (await _tryGetStatisticsAsync(destinationPath, true))) {
      throw new Error('dest already exists.');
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
  if (!overwrite) {
    const destinationStatistics: fs.BigIntStats | undefined = _tryGetStatisticsSync(destinationPath);
    if (destinationStatistics) {
      if (!destinationStatistics.isSymbolicLink() || _tryGetStatisticsSync(destinationPath, true)) {
        throw new Error('dest already exists.');
      }
      fs.unlinkSync(destinationPath);
    }
  }

  fs.cpSync(sourcePath, destinationPath, {
    recursive: true,
    force: overwrite,
    errorOnExist: true,
    preserveTimestamps: true,
    verbatimSymlinks: true
  });
  retryFolderDeletion(() => {
    fs.rmSync(sourcePath, FS_RM_DEFAULT_OPTIONS);
  });
}

async function _moveAcrossDeviceAsync(
  sourcePath: string,
  destinationPath: string,
  overwrite: boolean
): Promise<void> {
  if (!overwrite) {
    const destinationStatistics: fs.BigIntStats | undefined = await _tryGetStatisticsAsync(destinationPath);
    if (destinationStatistics) {
      if (!destinationStatistics.isSymbolicLink() || (await _tryGetStatisticsAsync(destinationPath, true))) {
        throw new Error('dest already exists.');
      }
      await fsPromises.unlink(destinationPath);
    }
  }

  await fsPromises.cp(sourcePath, destinationPath, {
    recursive: true,
    force: overwrite,
    errorOnExist: true,
    preserveTimestamps: true,
    verbatimSymlinks: true
  });
  await retryFolderDeletionAsync(() => fsPromises.rm(sourcePath, FS_RM_DEFAULT_OPTIONS));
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
  if (typeof error !== 'object' || error === null) {
    return false;
  }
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
