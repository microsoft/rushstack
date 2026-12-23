// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import * as fs from 'node:fs';
import * as fsPromises from 'node:fs/promises';
import * as nodeJsPath from 'node:path';

import type { FileSystemCopyFilesAsyncFilter, FileSystemCopyFilesFilter } from './FileSystem';
import {
  checkFileSystemParentPaths,
  checkFileSystemParentPathsAsync,
  checkFileSystemPaths,
  checkFileSystemPathsAsync,
  isFileSystemSubdirectory,
  pathExistsAsync,
  resolveFileSystemDestinationPath,
  resolveFileSystemDestinationPathAsync,
  tryGetFileSystemStatistics,
  tryGetFileSystemStatisticsAsync,
  type IFileSystemPathInfo
} from './FileSystemPath';

export interface IFileSystemCopyOptions {
  overwrite: boolean;
  errorOnExist: boolean;
  dereferenceSymlinks?: boolean;
  preserveTimestamps?: boolean;
  filter?: FileSystemCopyFilesFilter;
}

export interface IFileSystemCopyAsyncOptions extends Omit<IFileSystemCopyOptions, 'filter'> {
  filter?: FileSystemCopyFilesFilter | FileSystemCopyFilesAsyncFilter;
}

interface IFileSystemCopyRoot {
  sourcePath: string;
  statistics: fs.BigIntStats;
}

// Native cp/cpSync have different symlink and root-filter semantics. Only use them for file contents.
export function copyFileSystemObject(
  sourcePath: string,
  destinationPath: string,
  options: IFileSystemCopyOptions
): void {
  const pathInfo: IFileSystemPathInfo = checkFileSystemPaths(
    sourcePath,
    destinationPath,
    'copy',
    options.dereferenceSymlinks
  );
  checkFileSystemParentPaths(sourcePath, destinationPath, pathInfo.sourceStatistics, 'copy');
  if (options.filter && !options.filter(sourcePath, destinationPath)) {
    return;
  }

  const copyRoot: IFileSystemCopyRoot = {
    sourcePath: pathInfo.sourceStatistics.isDirectory()
      ? resolveFileSystemDestinationPath(sourcePath)
      : sourcePath,
    statistics: pathInfo.sourceStatistics
  };
  if (pathInfo.sourceStatistics.isDirectory()) {
    _checkCopyDestination(copyRoot, destinationPath);
  }

  const destinationParentPath: string = nodeJsPath.dirname(destinationPath);
  if (!fs.existsSync(destinationParentPath)) {
    fs.mkdirSync(destinationParentPath, { recursive: true });
  }

  _copyEntry(sourcePath, destinationPath, options, pathInfo, copyRoot);
}

export async function copyFileSystemObjectAsync(
  sourcePath: string,
  destinationPath: string,
  options: IFileSystemCopyAsyncOptions
): Promise<void> {
  const pathInfo: IFileSystemPathInfo = await checkFileSystemPathsAsync(
    sourcePath,
    destinationPath,
    'copy',
    options.dereferenceSymlinks
  );
  await checkFileSystemParentPathsAsync(sourcePath, destinationPath, pathInfo.sourceStatistics, 'copy');
  if (options.filter && !(await options.filter(sourcePath, destinationPath))) {
    return;
  }

  const copyRoot: IFileSystemCopyRoot = {
    sourcePath: pathInfo.sourceStatistics.isDirectory()
      ? await resolveFileSystemDestinationPathAsync(sourcePath)
      : sourcePath,
    statistics: pathInfo.sourceStatistics
  };
  if (pathInfo.sourceStatistics.isDirectory()) {
    await _checkCopyDestinationAsync(copyRoot, destinationPath);
  }

  const destinationParentPath: string = nodeJsPath.dirname(destinationPath);
  if (!(await pathExistsAsync(destinationParentPath))) {
    await fsPromises.mkdir(destinationParentPath, { recursive: true });
  }

  await _copyEntryAsync(sourcePath, destinationPath, options, pathInfo, copyRoot);
}

function _copyEntry(
  sourcePath: string,
  destinationPath: string,
  options: IFileSystemCopyOptions,
  { sourceStatistics, destinationStatistics }: IFileSystemPathInfo,
  copyRoot: IFileSystemCopyRoot
): void {
  if (sourceStatistics.isDirectory()) {
    checkFileSystemParentPaths(sourcePath, destinationPath, sourceStatistics, 'copy');
    _checkCopyDestination(copyRoot, destinationPath);
    if (!destinationStatistics) {
      fs.mkdirSync(destinationPath, { mode: 0o700 });
    }

    for (const entry of fs.readdirSync(sourcePath, { withFileTypes: true })) {
      const sourceEntryPath: string = `${sourcePath}/${entry.name}`;
      const destinationEntryPath: string = `${destinationPath}/${entry.name}`;
      if (!options.filter || options.filter(sourceEntryPath, destinationEntryPath)) {
        _copyEntry(
          sourceEntryPath,
          destinationEntryPath,
          options,
          checkFileSystemPaths(sourceEntryPath, destinationEntryPath, 'copy', options.dereferenceSymlinks),
          copyRoot
        );
      }
    }

    if (!destinationStatistics) {
      fs.chmodSync(destinationPath, Number(sourceStatistics.mode));
    }
  } else if (
    sourceStatistics.isFile() ||
    sourceStatistics.isCharacterDevice() ||
    sourceStatistics.isBlockDevice()
  ) {
    // cpSync requires recursive mode for some dereferenced root file symlinks.
    fs.cpSync(sourcePath, destinationPath, {
      recursive: true,
      dereference: !!options.dereferenceSymlinks,
      force: options.overwrite,
      errorOnExist: options.errorOnExist,
      preserveTimestamps: !!options.preserveTimestamps
    });
  } else if (sourceStatistics.isSymbolicLink()) {
    // Match fs-extra: link replacement does not use the regular-file overwrite policy.
    const sourceTarget: string = fs.readlinkSync(sourcePath);
    if (destinationStatistics) {
      let destinationTarget: string;
      try {
        destinationTarget = fs.readlinkSync(destinationPath);
      } catch (error) {
        if (!_isNonSymlinkError(error)) {
          throw error;
        }

        fs.symlinkSync(sourceTarget, destinationPath);
        return;
      }

      if (
        _checkSymlinkTargets(sourcePath, destinationPath, sourceTarget, destinationTarget) &&
        tryGetFileSystemStatistics(destinationPath)?.isDirectory()
      ) {
        throw new Error(`Cannot overwrite '${destinationTarget}' with '${sourceTarget}'.`);
      }
      fs.unlinkSync(destinationPath);
    }

    fs.symlinkSync(sourceTarget, destinationPath);
  } else {
    _throwUnsupportedFileError(sourcePath, sourceStatistics);
  }
}

async function _copyEntryAsync(
  sourcePath: string,
  destinationPath: string,
  options: IFileSystemCopyAsyncOptions,
  { sourceStatistics, destinationStatistics }: IFileSystemPathInfo,
  copyRoot: IFileSystemCopyRoot
): Promise<void> {
  if (sourceStatistics.isDirectory()) {
    await checkFileSystemParentPathsAsync(sourcePath, destinationPath, sourceStatistics, 'copy');
    await _checkCopyDestinationAsync(copyRoot, destinationPath);
    if (!destinationStatistics) {
      await fsPromises.mkdir(destinationPath, { mode: 0o700 });
    }

    for (const entry of await fsPromises.readdir(sourcePath, { withFileTypes: true })) {
      const sourceEntryPath: string = `${sourcePath}/${entry.name}`;
      const destinationEntryPath: string = `${destinationPath}/${entry.name}`;
      if (!options.filter || (await options.filter(sourceEntryPath, destinationEntryPath))) {
        await _copyEntryAsync(
          sourceEntryPath,
          destinationEntryPath,
          options,
          await checkFileSystemPathsAsync(
            sourceEntryPath,
            destinationEntryPath,
            'copy',
            options.dereferenceSymlinks
          ),
          copyRoot
        );
      }
    }

    if (!destinationStatistics) {
      await fsPromises.chmod(destinationPath, Number(sourceStatistics.mode));
    }
  } else if (
    sourceStatistics.isFile() ||
    sourceStatistics.isCharacterDevice() ||
    sourceStatistics.isBlockDevice()
  ) {
    await fsPromises.cp(sourcePath, destinationPath, {
      recursive: true,
      dereference: !!options.dereferenceSymlinks,
      force: options.overwrite,
      errorOnExist: options.errorOnExist,
      preserveTimestamps: !!options.preserveTimestamps
    });
  } else if (sourceStatistics.isSymbolicLink()) {
    const sourceTarget: string = await fsPromises.readlink(sourcePath);
    if (destinationStatistics) {
      let destinationTarget: string;
      try {
        destinationTarget = await fsPromises.readlink(destinationPath);
      } catch (error) {
        if (!_isNonSymlinkError(error)) {
          throw error;
        }

        await fsPromises.symlink(sourceTarget, destinationPath);
        return;
      }

      if (
        _checkSymlinkTargets(sourcePath, destinationPath, sourceTarget, destinationTarget) &&
        (await tryGetFileSystemStatisticsAsync(destinationPath))?.isDirectory()
      ) {
        throw new Error(`Cannot overwrite '${destinationTarget}' with '${sourceTarget}'.`);
      }
      await fsPromises.unlink(destinationPath);
    }

    await fsPromises.symlink(sourceTarget, destinationPath);
  } else {
    _throwUnsupportedFileError(sourcePath, sourceStatistics);
  }
}

function _checkCopyDestination(copyRoot: IFileSystemCopyRoot, destinationPath: string): void {
  const resolvedDestinationPath: string = resolveFileSystemDestinationPath(destinationPath);
  checkFileSystemPaths(copyRoot.sourcePath, resolvedDestinationPath, 'copy', true);
  checkFileSystemParentPaths(copyRoot.sourcePath, resolvedDestinationPath, copyRoot.statistics, 'copy');
}

async function _checkCopyDestinationAsync(
  copyRoot: IFileSystemCopyRoot,
  destinationPath: string
): Promise<void> {
  const resolvedDestinationPath: string = await resolveFileSystemDestinationPathAsync(destinationPath);
  await checkFileSystemPathsAsync(copyRoot.sourcePath, resolvedDestinationPath, 'copy', true);
  await checkFileSystemParentPathsAsync(
    copyRoot.sourcePath,
    resolvedDestinationPath,
    copyRoot.statistics,
    'copy'
  );
}

// Returns whether reverse ancestry requires checking the destination target's directory type.
function _checkSymlinkTargets(
  sourcePath: string,
  destinationPath: string,
  sourceTarget: string,
  destinationTarget: string
): boolean {
  const resolvedSourceTarget: string = nodeJsPath.resolve(nodeJsPath.dirname(sourcePath), sourceTarget);
  const resolvedDestinationTarget: string = nodeJsPath.resolve(
    nodeJsPath.dirname(destinationPath),
    destinationTarget
  );
  if (nodeJsPath.relative(resolvedSourceTarget, resolvedDestinationTarget) === '') {
    return false;
  }
  if (isFileSystemSubdirectory(resolvedSourceTarget, resolvedDestinationTarget)) {
    throw new Error(`Cannot copy '${sourceTarget}' to a subdirectory of itself, '${destinationTarget}'.`);
  }
  return isFileSystemSubdirectory(resolvedDestinationTarget, resolvedSourceTarget);
}

function _isNonSymlinkError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error.code === 'EINVAL' || error.code === 'UNKNOWN')
  );
}

function _throwUnsupportedFileError(sourcePath: string, sourceStatistics: fs.BigIntStats): never {
  if (sourceStatistics.isSocket()) {
    throw new Error(`Cannot copy a socket file: ${sourcePath}`);
  }
  if (sourceStatistics.isFIFO()) {
    throw new Error(`Cannot copy a FIFO pipe: ${sourcePath}`);
  }
  throw new Error(`Unknown file: ${sourcePath}`);
}
