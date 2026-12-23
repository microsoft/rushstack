// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import * as fs from 'node:fs';
import * as fsPromises from 'node:fs/promises';
import * as nodeJsPath from 'node:path';

export interface IFileSystemPathInfo {
  sourceStatistics: fs.BigIntStats;
  destinationStatistics: fs.BigIntStats | undefined;
  isChangingCase: boolean;
}

export function pathExistsAsync(path: string): Promise<boolean> {
  return new Promise<boolean>((resolve) => fs.exists(path, resolve));
}

export function checkFileSystemPaths(
  sourcePath: string,
  destinationPath: string,
  operation: 'copy' | 'move',
  dereferenceSymlinks: boolean = false
): IFileSystemPathInfo {
  const sourceStatistics: fs.BigIntStats = dereferenceSymlinks
    ? fs.statSync(sourcePath, { bigint: true })
    : fs.lstatSync(sourcePath, { bigint: true });
  let destinationStatistics: fs.BigIntStats | undefined;
  try {
    destinationStatistics = dereferenceSymlinks
      ? fs.statSync(destinationPath, { bigint: true })
      : fs.lstatSync(destinationPath, { bigint: true });
  } catch (error) {
    if (!_isNotExistError(error)) {
      throw error;
    }
  }

  const isChangingCase: boolean = _checkPathStatistics(
    sourcePath,
    destinationPath,
    sourceStatistics,
    destinationStatistics,
    operation
  );
  return { sourceStatistics, destinationStatistics, isChangingCase };
}

export async function checkFileSystemPathsAsync(
  sourcePath: string,
  destinationPath: string,
  operation: 'copy' | 'move',
  dereferenceSymlinks: boolean = false
): Promise<IFileSystemPathInfo> {
  const sourceStatistics: fs.BigIntStats = dereferenceSymlinks
    ? await fsPromises.stat(sourcePath, { bigint: true })
    : await fsPromises.lstat(sourcePath, { bigint: true });
  let destinationStatistics: fs.BigIntStats | undefined;
  try {
    destinationStatistics = dereferenceSymlinks
      ? await fsPromises.stat(destinationPath, { bigint: true })
      : await fsPromises.lstat(destinationPath, { bigint: true });
  } catch (error) {
    if (!_isNotExistError(error)) {
      throw error;
    }
  }

  const isChangingCase: boolean = _checkPathStatistics(
    sourcePath,
    destinationPath,
    sourceStatistics,
    destinationStatistics,
    operation
  );
  return { sourceStatistics, destinationStatistics, isChangingCase };
}

export function checkFileSystemParentPaths(
  sourcePath: string,
  destinationPath: string,
  sourceStatistics: fs.BigIntStats,
  operation: 'copy' | 'move'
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
      throw new Error(
        `Cannot ${operation} '${sourcePath}' to a subdirectory of itself, '${destinationPath}'.`
      );
    }

    destinationParentPath = nodeJsPath.dirname(destinationParentPath);
  }
}

export async function checkFileSystemParentPathsAsync(
  sourcePath: string,
  destinationPath: string,
  sourceStatistics: fs.BigIntStats,
  operation: 'copy' | 'move'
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
      throw new Error(
        `Cannot ${operation} '${sourcePath}' to a subdirectory of itself, '${destinationPath}'.`
      );
    }

    destinationParentPath = nodeJsPath.dirname(destinationParentPath);
  }
}

export function isFileSystemSubdirectory(sourcePath: string, destinationPath: string): boolean {
  const relativePath: string = nodeJsPath.relative(
    nodeJsPath.resolve(sourcePath),
    nodeJsPath.resolve(destinationPath)
  );
  return (
    relativePath !== '..' &&
    !relativePath.startsWith(`..${nodeJsPath.sep}`) &&
    !nodeJsPath.isAbsolute(relativePath)
  );
}

function _checkPathStatistics(
  sourcePath: string,
  destinationPath: string,
  sourceStatistics: fs.BigIntStats,
  destinationStatistics: fs.BigIntStats | undefined,
  operation: 'copy' | 'move'
): boolean {
  if (destinationStatistics) {
    if (_areIdenticalFileSystemObjects(sourceStatistics, destinationStatistics)) {
      const sourceBaseName: string = nodeJsPath.basename(sourcePath);
      const destinationBaseName: string = nodeJsPath.basename(destinationPath);
      if (
        operation === 'move' &&
        sourceBaseName !== destinationBaseName &&
        sourceBaseName.toLowerCase() === destinationBaseName.toLowerCase()
      ) {
        return true;
      }

      throw new Error('Source and destination must not be the same.');
    }

    if (sourceStatistics.isDirectory() && !destinationStatistics.isDirectory()) {
      throw new Error(`Cannot overwrite non-directory '${destinationPath}' with directory '${sourcePath}'.`);
    }

    if (!sourceStatistics.isDirectory() && destinationStatistics.isDirectory()) {
      throw new Error(`Cannot overwrite directory '${destinationPath}' with non-directory '${sourcePath}'.`);
    }
  }

  if (sourceStatistics.isDirectory() && isFileSystemSubdirectory(sourcePath, destinationPath)) {
    throw new Error(`Cannot ${operation} '${sourcePath}' to a subdirectory of itself, '${destinationPath}'.`);
  }

  return false;
}

function _areIdenticalFileSystemObjects(
  firstStatistics: fs.BigIntStats,
  secondStatistics: fs.BigIntStats
): boolean {
  return firstStatistics.ino === secondStatistics.ino && firstStatistics.dev === secondStatistics.dev;
}

function _isNotExistError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as NodeJS.ErrnoException).code === 'ENOENT'
  );
}
