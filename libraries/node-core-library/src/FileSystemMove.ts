// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import * as fs from 'node:fs';
import * as fsPromises from 'node:fs/promises';
import * as nodeJsPath from 'node:path';

import { Async } from './Async';
import type { IFileSystemMoveOptions } from './FileSystem';
import { copyFileSystemObject, copyFileSystemObjectAsync } from './FileSystemCopy';
import {
  checkFileSystemParentPaths,
  checkFileSystemParentPathsAsync,
  checkFileSystemPaths,
  checkFileSystemPathsAsync,
  pathExistsAsync,
  tryGetFileSystemStatistics,
  tryGetFileSystemStatisticsAsync
} from './FileSystemPath';

export const FS_RM_DEFAULT_OPTIONS: Partial<fs.RmOptions> = {
  recursive: true,
  force: true,
  // Disable native retries and waits so the whole operation shares one retry budget.
  maxRetries: 0,
  retryDelay: 0
};

export function moveFileSystemObject(options: IFileSystemMoveOptions): void {
  const { sourcePath, destinationPath, overwrite } = options;
  const { sourceStatistics, isChangingCase } = checkFileSystemPaths(sourcePath, destinationPath, 'move');
  checkFileSystemParentPaths(sourcePath, destinationPath, sourceStatistics, 'move');

  const destinationParentPath: string = nodeJsPath.dirname(destinationPath);
  if (destinationParentPath !== nodeJsPath.parse(destinationParentPath).root) {
    fs.mkdirSync(destinationParentPath, { recursive: true });
  }
  if (!isChangingCase) {
    if (overwrite) {
      retryFolderDeletion(() => {
        fs.rmSync(destinationPath, FS_RM_DEFAULT_OPTIONS);
      });
    } else if (fs.existsSync(destinationPath)) {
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
  const { sourceStatistics, isChangingCase } = await checkFileSystemPathsAsync(
    sourcePath,
    destinationPath,
    'move'
  );
  await checkFileSystemParentPathsAsync(sourcePath, destinationPath, sourceStatistics, 'move');

  const destinationParentPath: string = nodeJsPath.dirname(destinationPath);
  if (destinationParentPath !== nodeJsPath.parse(destinationParentPath).root) {
    await fsPromises.mkdir(destinationParentPath, { recursive: true });
  }
  if (!isChangingCase) {
    if (overwrite) {
      await retryFolderDeletionAsync(() => fsPromises.rm(destinationPath, FS_RM_DEFAULT_OPTIONS));
    } else if (await pathExistsAsync(destinationPath)) {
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
    const { destinationStatistics } = checkFileSystemPaths(sourcePath, destinationPath, 'copy');
    if (destinationStatistics) {
      if (!destinationStatistics.isSymbolicLink() || tryGetFileSystemStatistics(destinationPath)) {
        throw new Error('dest already exists.');
      }
      fs.unlinkSync(destinationPath);
    }
  }

  copyFileSystemObject(sourcePath, destinationPath, {
    overwrite,
    errorOnExist: true,
    preserveTimestamps: true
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
    const { destinationStatistics } = await checkFileSystemPathsAsync(sourcePath, destinationPath, 'copy');
    if (destinationStatistics) {
      if (
        !destinationStatistics.isSymbolicLink() ||
        (await tryGetFileSystemStatisticsAsync(destinationPath))
      ) {
        throw new Error('dest already exists.');
      }
      await fsPromises.unlink(destinationPath);
    }
  }

  await copyFileSystemObjectAsync(sourcePath, destinationPath, {
    overwrite,
    errorOnExist: true,
    preserveTimestamps: true
  });
  await retryFolderDeletionAsync(() => fsPromises.rm(sourcePath, FS_RM_DEFAULT_OPTIONS));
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
