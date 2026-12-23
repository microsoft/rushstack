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

export function getRealPathAsync(path: string): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    fs.realpath(path, (error, resolvedPath) => {
      if (error) {
        reject(error);
      } else {
        resolve(resolvedPath);
      }
    });
  });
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
    if (!_hasFileSystemErrorCode(error, 'ENOENT')) {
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
  if (sourceStatistics.isDirectory() && !isChangingCase) {
    _checkDirectoryPaths(
      sourcePath,
      destinationPath,
      resolveFileSystemDestinationPath(sourcePath),
      resolveFileSystemDestinationPath(destinationPath),
      operation
    );
  }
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
    if (!_hasFileSystemErrorCode(error, 'ENOENT')) {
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
  if (sourceStatistics.isDirectory() && !isChangingCase) {
    _checkDirectoryPaths(
      sourcePath,
      destinationPath,
      await resolveFileSystemDestinationPathAsync(sourcePath),
      await resolveFileSystemDestinationPathAsync(destinationPath),
      operation
    );
  }
  return { sourceStatistics, destinationStatistics, isChangingCase };
}

export function checkFileSystemParentPaths(
  sourcePath: string,
  destinationPath: string,
  sourceStatistics: fs.BigIntStats,
  operation: 'copy' | 'move'
): void {
  const sourceParentPath: string = resolveFileSystemDestinationPath(nodeJsPath.dirname(sourcePath));
  let destinationParentPath: string = resolveFileSystemDestinationPath(nodeJsPath.dirname(destinationPath));
  while (
    destinationParentPath !== sourceParentPath &&
    destinationParentPath !== nodeJsPath.parse(destinationParentPath).root
  ) {
    let destinationParentStatistics: fs.BigIntStats;
    try {
      destinationParentStatistics = fs.statSync(destinationParentPath, { bigint: true });
    } catch (error) {
      if (_hasFileSystemErrorCode(error, 'ENOENT')) {
        destinationParentPath = nodeJsPath.dirname(destinationParentPath);
        continue;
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
  const sourceParentPath: string = await resolveFileSystemDestinationPathAsync(
    nodeJsPath.dirname(sourcePath)
  );
  let destinationParentPath: string = await resolveFileSystemDestinationPathAsync(
    nodeJsPath.dirname(destinationPath)
  );
  while (
    destinationParentPath !== sourceParentPath &&
    destinationParentPath !== nodeJsPath.parse(destinationParentPath).root
  ) {
    let destinationParentStatistics: fs.BigIntStats;
    try {
      destinationParentStatistics = await fsPromises.stat(destinationParentPath, { bigint: true });
    } catch (error) {
      if (_hasFileSystemErrorCode(error, 'ENOENT')) {
        destinationParentPath = nodeJsPath.dirname(destinationParentPath);
        continue;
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

export function resolveFileSystemDestinationPath(destinationPath: string): string {
  if (nodeJsPath.sep === '\\') {
    return _resolveExistingPath(nodeJsPath.resolve(destinationPath));
  }

  const rootPath: string = nodeJsPath.parse(destinationPath).root;
  let resolvedPath: string = nodeJsPath.resolve(rootPath || '.');
  // Resolve symlinks before consuming "..", rather than normalizing the input lexically.
  for (const component of _getPathComponents(destinationPath, rootPath.length)) {
    if (component === '..') {
      resolvedPath = nodeJsPath.dirname(_resolveExistingPath(resolvedPath));
    } else if (component !== '' && component !== '.') {
      resolvedPath = nodeJsPath.join(resolvedPath, component);
    }
  }
  return _resolveExistingPath(resolvedPath);
}

export async function resolveFileSystemDestinationPathAsync(destinationPath: string): Promise<string> {
  if (nodeJsPath.sep === '\\') {
    return await _resolveExistingPathAsync(nodeJsPath.resolve(destinationPath));
  }

  const rootPath: string = nodeJsPath.parse(destinationPath).root;
  let resolvedPath: string = nodeJsPath.resolve(rootPath || '.');
  for (const component of _getPathComponents(destinationPath, rootPath.length)) {
    if (component === '..') {
      resolvedPath = nodeJsPath.dirname(await _resolveExistingPathAsync(resolvedPath));
    } else if (component !== '' && component !== '.') {
      resolvedPath = nodeJsPath.join(resolvedPath, component);
    }
  }
  return await _resolveExistingPathAsync(resolvedPath);
}

function* _getPathComponents(path: string, startingIndex: number): IterableIterator<string> {
  let start: number = startingIndex;
  for (;;) {
    const end: number = path.indexOf(nodeJsPath.sep, start);
    if (end < 0) {
      yield path.slice(start);
      return;
    }
    yield path.slice(start, end);
    start = end + 1;
  }
}

function _resolveExistingPath(path: string): string {
  let existingPath: string = path;
  for (;;) {
    try {
      return nodeJsPath.resolve(fs.realpathSync(existingPath), nodeJsPath.relative(existingPath, path));
    } catch (error) {
      const parentPath: string = nodeJsPath.dirname(existingPath);
      if (!_hasFileSystemErrorCode(error, 'ENOENT') || parentPath === existingPath) {
        throw error;
      }
      existingPath = parentPath;
    }
  }
}

async function _resolveExistingPathAsync(path: string): Promise<string> {
  let existingPath: string = path;
  for (;;) {
    try {
      return nodeJsPath.resolve(
        await getRealPathAsync(existingPath),
        nodeJsPath.relative(existingPath, path)
      );
    } catch (error) {
      const parentPath: string = nodeJsPath.dirname(existingPath);
      if (!_hasFileSystemErrorCode(error, 'ENOENT') || parentPath === existingPath) {
        throw error;
      }
      existingPath = parentPath;
    }
  }
}

export function tryGetFileSystemStatistics(path: string): fs.Stats | undefined {
  try {
    return fs.statSync(path);
  } catch (error) {
    if (!_hasFileSystemErrorCode(error, 'ENOENT') && !_hasFileSystemErrorCode(error, 'ENOTDIR')) {
      throw error;
    }
    return undefined;
  }
}

export async function tryGetFileSystemStatisticsAsync(path: string): Promise<fs.Stats | undefined> {
  try {
    return await fsPromises.stat(path);
  } catch (error) {
    if (!_hasFileSystemErrorCode(error, 'ENOENT') && !_hasFileSystemErrorCode(error, 'ENOTDIR')) {
      throw error;
    }
    return undefined;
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

  return false;
}

function _checkDirectoryPaths(
  sourcePath: string,
  destinationPath: string,
  resolvedSourcePath: string,
  resolvedDestinationPath: string,
  operation: 'copy' | 'move'
): void {
  if (isFileSystemSubdirectory(resolvedSourcePath, resolvedDestinationPath)) {
    throw new Error(`Cannot ${operation} '${sourcePath}' to a subdirectory of itself, '${destinationPath}'.`);
  }
}

function _areIdenticalFileSystemObjects(
  firstStatistics: fs.BigIntStats,
  secondStatistics: fs.BigIntStats
): boolean {
  return firstStatistics.ino === secondStatistics.ino && firstStatistics.dev === secondStatistics.dev;
}

function _hasFileSystemErrorCode(error: unknown, code: string): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === code;
}
