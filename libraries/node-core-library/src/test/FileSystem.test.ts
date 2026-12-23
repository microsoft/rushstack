// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import fs from 'node:fs';
import fsPromises from 'node:fs/promises';
import * as path from 'node:path';

import { Async } from '../Async';
import {
  AlreadyExistsBehavior,
  FileSystem,
  type FileSystemCopyFilesFilter,
  type IFileSystemCopyFileOptions,
  type IFileSystemCopyFilesOptions,
  type IFileSystemMoveOptions
} from '../FileSystem';
import { PosixModeBits } from '../PosixModeBits';

// Use a deterministic path inside the project's output folder for temp files
const testTempFolder: string = `${__dirname}/temp`;

// File symlinks require elevated privileges on Windows; directory junctions do not.
const testFileSymlinks: jest.It = process.platform === 'win32' ? test.skip : test;
const testPosix: jest.It = process.platform === 'win32' ? test.skip : test;

const copyFileOperations: ReadonlyArray<{
  operationName: string;
  runAsync: (options: IFileSystemCopyFileOptions) => Promise<void>;
}> = [
  {
    operationName: FileSystem.copyFile.name,
    runAsync: async (options) => {
      FileSystem.copyFile(options);
    }
  },
  {
    operationName: FileSystem.copyFileAsync.name,
    runAsync: async (options) => {
      await FileSystem.copyFileAsync(options);
    }
  }
];

const copyFilesOperations: ReadonlyArray<{
  operationName: string;
  runAsync: (options: IFileSystemCopyFilesOptions) => Promise<void>;
}> = [
  {
    operationName: FileSystem.copyFiles.name,
    runAsync: async (options) => {
      FileSystem.copyFiles(options);
    }
  },
  {
    operationName: FileSystem.copyFilesAsync.name,
    runAsync: async (options) => {
      await FileSystem.copyFilesAsync(options);
    }
  }
];

const moveOperations: ReadonlyArray<{
  operationName: string;
  isAsync: boolean;
  runAsync: (options: IFileSystemMoveOptions) => Promise<void>;
}> = [
  {
    operationName: FileSystem.move.name,
    isAsync: false,
    runAsync: async (options) => {
      FileSystem.move(options);
    }
  },
  {
    operationName: FileSystem.moveAsync.name,
    isAsync: true,
    runAsync: async (options) => {
      await FileSystem.moveAsync(options);
    }
  }
];

function createDeletionError(code: string): NodeJS.ErrnoException {
  return Object.assign(new Error(`${code}: deletion failed`), {
    code,
    errno: -1,
    syscall: 'unlink',
    path: 'mock-child'
  });
}

function mockCrossDeviceRename(
  isAsync: boolean,
  sourcePath: string,
  destinationPath: string,
  beforeError?: () => void
): void {
  const error: NodeJS.ErrnoException = Object.assign(new Error('cross-device rename'), {
    code: 'EXDEV',
    errno: -1,
    syscall: 'rename',
    path: sourcePath,
    dest: destinationPath
  });
  if (isAsync) {
    jest.spyOn(fsPromises, 'rename').mockImplementationOnce(async () => {
      beforeError?.();
      throw error;
    });
  } else {
    jest.spyOn(fs, 'renameSync').mockImplementationOnce(() => {
      beforeError?.();
      throw error;
    });
  }
}

// Bound fixture growth if a recursive-copy guard regresses.
function createBoundedCopyFilter(): FileSystemCopyFilesFilter {
  let remainingEntries: number = 16;
  return () => {
    if (--remainingEntries < 0) {
      throw new Error('Copy exceeded the test traversal limit');
    }
    return true;
  };
}

describe(FileSystem.name, () => {
  test('existsAsync returns false for a path containing a null byte', async () => {
    await expect(FileSystem.existsAsync('\0')).resolves.toBe(false);
  });

  test(FileSystem.formatPosixModeBits.name, () => {
    // The PosixModeBits are intended to be used with bitwise operations.
    /* eslint-disable no-bitwise */
    let modeBits: number = PosixModeBits.AllRead | PosixModeBits.AllWrite;

    expect(FileSystem.formatPosixModeBits(modeBits)).toEqual('-rw-rw-rw-');

    modeBits |= PosixModeBits.GroupExecute;
    expect(FileSystem.formatPosixModeBits(modeBits)).toEqual('-rw-rwxrw-');

    // Add the group execute bit
    modeBits |= PosixModeBits.OthersExecute;
    expect(FileSystem.formatPosixModeBits(modeBits)).toEqual('-rw-rwxrwx');

    // Add the group execute bit
    modeBits &= ~PosixModeBits.AllWrite;
    expect(FileSystem.formatPosixModeBits(modeBits)).toEqual('-r--r-xr-x');
    /* eslint-enable no-bitwise */
  });

  describe(FileSystem.isErrnoException.name, () => {
    test('Should return false for a non-ErrnoException', () => {
      const error: Error = new Error('Test error');
      expect(FileSystem.isErrnoException(error)).toBe(false);
    });

    test('Should return true for an error on a path call', () => {
      expect.assertions(1);
      try {
        fs.openSync(`${__dirname}/nonexistent.txt`, 'r');
      } catch (error) {
        expect(FileSystem.isErrnoException(error)).toBe(true);
      }
    });

    test('Should return true for an error on a file descriptor call', () => {
      expect.assertions(1);
      try {
        fs.readFileSync(`${__dirname}/nonexistent.txt`);
      } catch (error) {
        expect(FileSystem.isErrnoException(error)).toBe(true);
      }
    });
  });

  describe.each(copyFileOperations)('$operationName', ({ operationName, runAsync }) => {
    const tempDir: string = `${testTempFolder}/${operationName}`;

    beforeEach(() => {
      FileSystem.ensureFolder(tempDir);
    });

    afterEach(() => {
      FileSystem.deleteFolder(tempDir);
    });

    test('copies a file and creates missing destination folders', async () => {
      const sourcePath: string = `${tempDir}/source.txt`;
      const destinationPath: string = `${tempDir}/nested/destination.txt`;
      FileSystem.writeFile(sourcePath, 'contents');

      await expect(runAsync({ sourcePath, destinationPath })).resolves.toBeUndefined();

      expect(FileSystem.readFile(destinationPath)).toBe('contents');
    });

    test('overwrites an existing destination by default', async () => {
      const sourcePath: string = `${tempDir}/source.txt`;
      const destinationPath: string = `${tempDir}/destination.txt`;
      FileSystem.writeFile(sourcePath, 'new');
      FileSystem.writeFile(destinationPath, 'old');

      await expect(runAsync({ sourcePath, destinationPath })).resolves.toBeUndefined();

      expect(FileSystem.readFile(destinationPath)).toBe('new');
    });

    test('ignores an existing destination when requested', async () => {
      const sourcePath: string = `${tempDir}/source.txt`;
      const destinationPath: string = `${tempDir}/destination.txt`;
      FileSystem.writeFile(sourcePath, 'new');
      FileSystem.writeFile(destinationPath, 'old');

      await expect(
        runAsync({
          sourcePath,
          destinationPath,
          alreadyExistsBehavior: AlreadyExistsBehavior.Ignore
        })
      ).resolves.toBeUndefined();

      expect(FileSystem.readFile(destinationPath)).toBe('old');
    });

    test('reports an existing destination when requested', async () => {
      const sourcePath: string = `${tempDir}/source.txt`;
      const destinationPath: string = `${tempDir}/destination.txt`;
      FileSystem.writeFile(sourcePath, 'new');
      FileSystem.writeFile(destinationPath, 'old');

      await expect(
        runAsync({
          sourcePath,
          destinationPath,
          alreadyExistsBehavior: AlreadyExistsBehavior.Error
        })
      ).rejects.toThrow();

      expect(FileSystem.readFile(destinationPath)).toBe('old');
    });

    test('rejects a folder source', async () => {
      const sourcePath: string = `${tempDir}/source`;
      FileSystem.ensureFolder(sourcePath);

      await expect(runAsync({ sourcePath, destinationPath: `${tempDir}/destination` })).rejects.toThrow(
        /expects a file object/
      );
    });

    testFileSymlinks('copies over a distinct symlink with the same target', async () => {
      const sourcePath: string = `${tempDir}/source`;
      const destinationPath: string = `${tempDir}/destination`;
      FileSystem.writeFile(`${tempDir}/target.txt`, 'contents');
      fs.symlinkSync('target.txt', sourcePath);
      fs.symlinkSync('target.txt', destinationPath);

      await expect(runAsync({ sourcePath, destinationPath })).resolves.toBeUndefined();

      expect(FileSystem.readLink(destinationPath)).toBe('target.txt');
      expect(FileSystem.readFile(destinationPath)).toBe('contents');
      expect(FileSystem.readLink(sourcePath)).toBe('target.txt');
    });
  });

  describe.each(copyFilesOperations)('$operationName', ({ operationName, runAsync }) => {
    const tempDir: string = `${testTempFolder}/${operationName}`;

    beforeEach(() => {
      FileSystem.ensureFolder(tempDir);
    });

    afterEach(() => {
      jest.restoreAllMocks();
      FileSystem.deleteFolder(tempDir);
    });

    test('dereferences directory symlinks recursively when requested', async () => {
      const sourcePath: string = `${tempDir}/source`;
      const destinationPath: string = `${tempDir}/destination`;
      const targetPath: string = `${tempDir}/target`;
      FileSystem.writeFile(`${targetPath}/nested/child.txt`, 'contents', { ensureFolderExists: true });
      FileSystem.ensureFolder(sourcePath);
      FileSystem.createSymbolicLinkJunction({
        linkTargetPath: path.resolve(targetPath),
        newLinkPath: `${sourcePath}/linked`
      });

      await expect(
        runAsync({ sourcePath, destinationPath, dereferenceSymlinks: true })
      ).resolves.toBeUndefined();

      expect(FileSystem.getLinkStatistics(`${destinationPath}/linked`).isDirectory()).toBe(true);
      expect(FileSystem.readFile(`${destinationPath}/linked/nested/child.txt`)).toBe('contents');
    });

    test('rejects a destination beneath the current dereferenced source before overwriting files', async () => {
      const sourcePath: string = `${tempDir}/source`;
      const destinationPath: string = `${tempDir}/destination`;
      const targetPath: string = `${tempDir}/target`;
      FileSystem.ensureFolder(sourcePath);
      FileSystem.ensureFolder(destinationPath);
      FileSystem.writeFile(`${targetPath}/a.txt`, 'source', { ensureFolderExists: true });
      FileSystem.writeFile(`${targetPath}/output/a.txt`, 'retained', { ensureFolderExists: true });
      FileSystem.createSymbolicLinkJunction({
        linkTargetPath: path.resolve(targetPath),
        newLinkPath: `${sourcePath}/linked`
      });
      FileSystem.createSymbolicLinkJunction({
        linkTargetPath: path.resolve(`${targetPath}/output`),
        newLinkPath: `${destinationPath}/linked`
      });

      await expect(
        runAsync({
          sourcePath,
          destinationPath,
          dereferenceSymlinks: true,
          filter: (itemPath) => path.basename(itemPath) !== 'output'
        })
      ).rejects.toThrow(/subdirectory/);

      expect(FileSystem.readFile(`${targetPath}/output/a.txt`)).toBe('retained');
      expect(FileSystem.readFile(`${targetPath}/a.txt`)).toBe('source');
    });

    testPosix('preserves a symlink followed by dotdot in the source prefix', async () => {
      const workPath: string = `${tempDir}/work`;
      const otherPath: string = `${tempDir}/other`;
      const sourcePath: string = `${workPath}/link/../source`;
      const destinationPath: string = `${tempDir}/destination`;
      FileSystem.writeFile(`${workPath}/source/nested/a.txt`, 'unrelated', { ensureFolderExists: true });
      FileSystem.writeFile(`${otherPath}/source/nested/a.txt`, 'source', { ensureFolderExists: true });
      FileSystem.ensureFolder(`${otherPath}/sub`);
      FileSystem.createSymbolicLinkJunction({
        linkTargetPath: path.resolve(`${otherPath}/sub`),
        newLinkPath: `${workPath}/link`
      });

      await expect(runAsync({ sourcePath, destinationPath })).resolves.toBeUndefined();

      expect(FileSystem.readFile(`${destinationPath}/nested/a.txt`)).toBe('source');
      expect(FileSystem.readFile(`${workPath}/source/nested/a.txt`)).toBe('unrelated');
    });

    testPosix('preserves a symlink followed by dotdot in the destination prefix', async () => {
      const workPath: string = `${tempDir}/work`;
      const otherPath: string = `${tempDir}/other`;
      const sourcePath: string = `${tempDir}/source`;
      const destinationPath: string = `${workPath}/link/../destination`;
      FileSystem.writeFile(`${sourcePath}/a.txt`, 'source', { ensureFolderExists: true });
      FileSystem.writeFile(`${workPath}/destination/a.txt`, 'retained', { ensureFolderExists: true });
      FileSystem.ensureFolder(`${otherPath}/sub`);
      FileSystem.createSymbolicLinkJunction({
        linkTargetPath: path.resolve(`${otherPath}/sub`),
        newLinkPath: `${workPath}/link`
      });

      await expect(runAsync({ sourcePath, destinationPath })).resolves.toBeUndefined();

      expect(FileSystem.readFile(`${otherPath}/destination/a.txt`)).toBe('source');
      expect(FileSystem.readFile(`${workPath}/destination/a.txt`)).toBe('retained');
    });

    testPosix.each(['output', 'missing/deeper/output'])(
      'rejects a source alias followed by dotdot before creating %s',
      async (destinationSuffix) => {
        const sourcePath: string = `${tempDir}/source`;
        const outsidePath: string = `${tempDir}/outside`;
        FileSystem.writeFile(`${sourcePath}/inner/a.txt`, 'source', { ensureFolderExists: true });
        FileSystem.ensureFolder(outsidePath);
        FileSystem.createSymbolicLinkJunction({
          linkTargetPath: path.resolve(`${sourcePath}/inner`),
          newLinkPath: `${outsidePath}/link`
        });

        await expect(
          runAsync({
            sourcePath,
            destinationPath: `${outsidePath}/link/../${destinationSuffix}`,
            filter: createBoundedCopyFilter()
          })
        ).rejects.toThrow(/subdirectory/);

        expect(FileSystem.readFolderItemNames(sourcePath)).toEqual(['inner']);
        expect(FileSystem.readFile(`${sourcePath}/inner/a.txt`)).toBe('source');
      }
    );

    testPosix(
      'keeps new directories owner-only while populating them and restores the source mode',
      async () => {
        const sourcePath: string = `${tempDir}/source`;
        const destinationPath: string = `${tempDir}/destination`;
        FileSystem.writeFile(`${sourcePath}/a.txt`, 'contents', { ensureFolderExists: true });
        fs.chmodSync(sourcePath, 0o700);
        const privateDirectoryMode: number = FileSystem.getStatistics(sourcePath).mode;
        fs.chmodSync(sourcePath, 0o751);
        const sourceMode: number = FileSystem.getStatistics(sourcePath).mode;
        const observedModes: number[] = [];
        const previousUmask: number = process.umask(0o022);
        try {
          await expect(
            runAsync({
              sourcePath,
              destinationPath,
              filter: (itemPath) => {
                if (itemPath !== sourcePath) {
                  observedModes.push(FileSystem.getStatistics(destinationPath).mode);
                }
                return true;
              }
            })
          ).resolves.toBeUndefined();
        } finally {
          process.umask(previousUmask);
        }

        expect(observedModes).toEqual([privateDirectoryMode]);
        expect(FileSystem.getStatistics(destinationPath).mode).toBe(sourceMode);
        expect(FileSystem.readFile(`${destinationPath}/a.txt`)).toBe('contents');
      }
    );

    testPosix('leaves a failed directory copy owner-only', async () => {
      const sourcePath: string = `${tempDir}/source`;
      const destinationPath: string = `${tempDir}/destination`;
      FileSystem.writeFile(`${sourcePath}/a.txt`, 'contents', { ensureFolderExists: true });
      fs.chmodSync(sourcePath, 0o700);
      const privateDirectoryMode: number = FileSystem.getStatistics(sourcePath).mode;
      const copyError: Error = new Error('injected filter failure');
      const previousUmask: number = process.umask(0o022);
      try {
        await expect(
          runAsync({
            sourcePath,
            destinationPath,
            filter: (itemPath) => {
              if (itemPath !== sourcePath) {
                throw copyError;
              }
              return true;
            }
          })
        ).rejects.toBe(copyError);
      } finally {
        process.umask(previousUmask);
      }

      expect(FileSystem.getStatistics(destinationPath).mode).toBe(privateDirectoryMode);
      expect(FileSystem.readFile(`${sourcePath}/a.txt`)).toBe('contents');
    });

    test('copies directories when native realpath is unavailable', async () => {
      const sourcePath: string = `${tempDir}/source`;
      const destinationPath: string = `${tempDir}/destination`;
      FileSystem.writeFile(`${sourcePath}/nested/a.txt`, 'contents', { ensureFolderExists: true });
      const nativeError: NodeJS.ErrnoException = Object.assign(new Error('native realpath unavailable'), {
        code: 'ENOENT'
      });
      jest.spyOn(fsPromises, 'realpath').mockRejectedValue(nativeError);
      try {
        await expect(runAsync({ sourcePath, destinationPath })).resolves.toBeUndefined();

        expect(FileSystem.readFile(`${destinationPath}/nested/a.txt`)).toBe('contents');
      } finally {
        jest.restoreAllMocks();
      }
    });

    testFileSymlinks('dereferences a root file symlink when requested', async () => {
      const sourcePath: string = `${tempDir}/source`;
      const destinationPath: string = `${tempDir}/destination`;
      FileSystem.writeFile(`${tempDir}/target.txt`, 'contents');
      fs.symlinkSync('target.txt', sourcePath);

      await expect(
        runAsync({ sourcePath, destinationPath, dereferenceSymlinks: true })
      ).resolves.toBeUndefined();

      expect(FileSystem.getLinkStatistics(destinationPath).isFile()).toBe(true);
      expect(FileSystem.readFile(destinationPath)).toBe('contents');
      expect(FileSystem.readLink(sourcePath)).toBe('target.txt');
    });

    testFileSymlinks.each([
      { existingDestination: false, existingTarget: false },
      { existingDestination: true, existingTarget: false },
      { existingDestination: true, existingTarget: true }
    ])(
      'preserves symlinks with destination=$existingDestination and target=$existingTarget',
      async ({ existingDestination, existingTarget }) => {
        const sourcePath: string = `${tempDir}/source`;
        const destinationPath: string = `${tempDir}/destination`;
        if (existingTarget) {
          FileSystem.writeFile(`${tempDir}/target.txt`, 'contents');
        }
        fs.symlinkSync('target.txt', sourcePath);
        if (existingDestination) {
          fs.symlinkSync('target.txt', destinationPath);
        }

        await expect(runAsync({ sourcePath, destinationPath })).resolves.toBeUndefined();

        expect(FileSystem.readLink(destinationPath)).toBe('target.txt');
        expect(FileSystem.readLink(sourcePath)).toBe('target.txt');
      }
    );

    test('copies through an existing destination directory symlink when dereferencing', async () => {
      const sourcePath: string = `${tempDir}/source`;
      const destinationPath: string = `${tempDir}/destination`;
      const targetPath: string = `${tempDir}/target`;
      FileSystem.writeFile(`${sourcePath}/child.txt`, 'new', { ensureFolderExists: true });
      FileSystem.writeFile(`${targetPath}/retained.txt`, 'old', { ensureFolderExists: true });
      FileSystem.createSymbolicLinkJunction({
        linkTargetPath: path.resolve(targetPath),
        newLinkPath: destinationPath
      });

      await expect(
        runAsync({ sourcePath, destinationPath, dereferenceSymlinks: true })
      ).resolves.toBeUndefined();

      expect(FileSystem.getLinkStatistics(destinationPath).isSymbolicLink()).toBe(true);
      expect(FileSystem.readFile(`${targetPath}/child.txt`)).toBe('new');
      expect(FileSystem.readFile(`${targetPath}/retained.txt`)).toBe('old');
    });

    test('validates the source before applying the root filter', async () => {
      const sourcePath: string = `${tempDir}/missing`;
      const destinationPath: string = `${tempDir}/destination`;

      await expect(runAsync({ sourcePath, destinationPath, filter: () => false })).rejects.toMatchObject({
        code: 'ENOENT'
      });

      expect(FileSystem.exists(destinationPath)).toBe(false);
    });

    test.each([
      { viaLink: false, destinationSuffix: 'nested' },
      { viaLink: true, destinationSuffix: 'nested' },
      { viaLink: true, destinationSuffix: 'missing/deeper/nested' }
    ])(
      'rejects a destination inside the source, via symlink=$viaLink and path=$destinationSuffix',
      async ({ viaLink, destinationSuffix }) => {
        const sourcePath: string = `${tempDir}/source`;
        FileSystem.writeFile(`${sourcePath}/child.txt`, 'contents', { ensureFolderExists: true });
        let destinationPath: string = `${sourcePath}/${destinationSuffix}`;
        if (viaLink) {
          const linkPath: string = `${tempDir}/link`;
          FileSystem.createSymbolicLinkJunction({
            linkTargetPath: path.resolve(sourcePath),
            newLinkPath: linkPath
          });
          destinationPath = `${linkPath}/${destinationSuffix}`;
        }

        await expect(
          runAsync({ sourcePath, destinationPath, filter: createBoundedCopyFilter() })
        ).rejects.toThrow(/subdirectory/);

        expect(FileSystem.readFile(`${sourcePath}/child.txt`)).toBe('contents');
        expect(FileSystem.readFolderItemNames(sourcePath)).toEqual(['child.txt']);
      }
    );

    test('rejects output beneath a dereferenced source directory before traversing it', async () => {
      const sourcePath: string = `${tempDir}/source`;
      const targetPath: string = `${tempDir}/target`;
      const destinationPath: string = `${targetPath}/output`;
      FileSystem.ensureFolder(sourcePath);
      FileSystem.writeFile(`${targetPath}/child.txt`, 'contents', { ensureFolderExists: true });
      FileSystem.createSymbolicLinkJunction({
        linkTargetPath: path.resolve(targetPath),
        newLinkPath: `${sourcePath}/linked`
      });

      await expect(
        runAsync({
          sourcePath,
          destinationPath,
          dereferenceSymlinks: true,
          filter: createBoundedCopyFilter()
        })
      ).rejects.toThrow(/subdirectory/);

      expect(FileSystem.exists(`${destinationPath}/linked`)).toBe(false);
      expect(FileSystem.readFile(`${targetPath}/child.txt`)).toBe('contents');
    });

    test.each(['root', 'nested', 'missing-parents'])(
      'rejects a destination alias into the original source at %s',
      async (aliasLocation) => {
        const sourcePath: string = `${tempDir}/source`;
        const outputPath: string = `${tempDir}/output`;
        FileSystem.writeFile(`${sourcePath}/file.txt`, 'original', { ensureFolderExists: true });
        FileSystem.writeFile(`${sourcePath}/sub/file.txt`, 'nested', { ensureFolderExists: true });
        let destinationPath: string = outputPath;
        if (aliasLocation === 'nested') {
          FileSystem.ensureFolder(outputPath);
          FileSystem.createSymbolicLinkJunction({
            linkTargetPath: path.resolve(sourcePath),
            newLinkPath: `${outputPath}/sub`
          });
        } else {
          FileSystem.createSymbolicLinkJunction({
            linkTargetPath: path.resolve(`${sourcePath}/sub`),
            newLinkPath: outputPath
          });
          if (aliasLocation === 'missing-parents') {
            destinationPath = `${outputPath}/missing/deeper`;
          }
        }

        await expect(
          runAsync({
            sourcePath,
            destinationPath,
            dereferenceSymlinks: true,
            filter: createBoundedCopyFilter()
          })
        ).rejects.toThrow(/subdirectory|must not be the same/);

        expect(FileSystem.readFile(`${sourcePath}/file.txt`)).toBe('original');
        expect(FileSystem.readFile(`${sourcePath}/sub/file.txt`)).toBe('nested');
        expect(FileSystem.readFolderItemNames(`${sourcePath}/sub`)).toEqual(['file.txt']);
      }
    );

    test('recursively copies filtered files and preserves timestamps', async () => {
      const sourcePath: string = `${tempDir}/source`;
      const destinationPath: string = `${tempDir}/destination`;
      const includedPath: string = `${sourcePath}/included.txt`;
      const sourceTime: Date = new Date('2020-01-02T03:04:05.000Z');
      FileSystem.ensureFolder(`${sourcePath}/excluded`);
      FileSystem.writeFile(includedPath, 'included');
      FileSystem.writeFile(`${sourcePath}/excluded/ignored.txt`, 'ignored');
      fs.utimesSync(includedPath, sourceTime, sourceTime);

      await expect(
        runAsync({
          sourcePath,
          destinationPath,
          preserveTimestamps: true,
          filter: (itemPath) => path.basename(itemPath) !== 'excluded'
        })
      ).resolves.toBeUndefined();

      expect(FileSystem.readFile(`${destinationPath}/included.txt`)).toBe('included');
      expect(FileSystem.exists(`${destinationPath}/excluded`)).toBe(false);
      expect(
        Math.abs(
          FileSystem.getStatistics(`${destinationPath}/included.txt`).mtime.getTime() - sourceTime.getTime()
        )
      ).toBeLessThan(1000);
    });
  });

  describe.each([...copyFileOperations, ...copyFilesOperations])(
    '$operationName symlink targets',
    ({ operationName, runAsync }) => {
      const tempDir: string = `${testTempFolder}/${operationName}/symlink-targets`;

      beforeEach(() => {
        FileSystem.ensureFolder(tempDir);
      });

      afterEach(() => {
        FileSystem.deleteFolder(tempDir);
      });

      testFileSymlinks.each([
        { sourceTarget: 'target.txt', destinationTarget: './target.txt' },
        { sourceTarget: './target.txt', destinationTarget: 'target.txt' }
      ])(
        'preserves source spelling $sourceTarget when replacing $destinationTarget',
        async ({ sourceTarget, destinationTarget }) => {
          const sourcePath: string = `${tempDir}/source`;
          const destinationPath: string = `${tempDir}/destination`;
          FileSystem.writeFile(`${tempDir}/target.txt`, 'contents');
          fs.symlinkSync(sourceTarget, sourcePath);
          fs.symlinkSync(destinationTarget, destinationPath);

          await expect(runAsync({ sourcePath, destinationPath })).resolves.toBeUndefined();

          expect(FileSystem.readLink(destinationPath)).toBe(sourceTarget);
          expect(FileSystem.readFile(destinationPath)).toBe('contents');
          expect(FileSystem.readLink(sourcePath)).toBe(sourceTarget);
        }
      );

      testFileSymlinks('anchors relative targets to their own link directories', async () => {
        const sourcePath: string = `${tempDir}/source/link`;
        const destinationPath: string = `${tempDir}/destination/link`;
        FileSystem.writeFile(`${tempDir}/source/foo/bar`, 'source', { ensureFolderExists: true });
        FileSystem.writeFile(`${tempDir}/destination/foo`, 'retained', { ensureFolderExists: true });
        fs.symlinkSync('foo/bar', sourcePath);
        fs.symlinkSync('foo', destinationPath);

        await expect(runAsync({ sourcePath, destinationPath })).resolves.toBeUndefined();

        expect(FileSystem.readLink(destinationPath)).toBe('foo/bar');
        expect(FileSystem.readFile(`${tempDir}/destination/foo`)).toBe('retained');
        expect(FileSystem.readLink(sourcePath)).toBe('foo/bar');
      });

      testFileSymlinks('retains reverse-ancestry protection for directory targets', async () => {
        const sourcePath: string = `${tempDir}/source`;
        const destinationPath: string = `${tempDir}/destination`;
        FileSystem.writeFile(`${tempDir}/target/file.txt`, 'contents', { ensureFolderExists: true });
        fs.symlinkSync('target/file.txt', sourcePath);
        fs.symlinkSync('target', destinationPath, 'dir');

        await expect(runAsync({ sourcePath, destinationPath })).rejects.toThrow(/Cannot overwrite/);

        expect(FileSystem.readLink(destinationPath)).toBe('target');
        expect(FileSystem.readFile(`${tempDir}/target/file.txt`)).toBe('contents');
      });

      testFileSymlinks.each([AlreadyExistsBehavior.Error, AlreadyExistsBehavior.Ignore])(
        'preserves legacy link replacement with the %s file policy',
        async (alreadyExistsBehavior) => {
          const sourcePath: string = `${tempDir}/source`;
          const destinationPath: string = `${tempDir}/destination`;
          FileSystem.writeFile(`${tempDir}/source-target.txt`, 'source');
          FileSystem.writeFile(`${tempDir}/destination-target.txt`, 'retained');
          fs.symlinkSync('source-target.txt', sourcePath);
          fs.symlinkSync('destination-target.txt', destinationPath);

          await expect(
            runAsync({ sourcePath, destinationPath, alreadyExistsBehavior })
          ).resolves.toBeUndefined();

          expect(FileSystem.readLink(destinationPath)).toBe('source-target.txt');
          expect(FileSystem.readFile(`${tempDir}/source-target.txt`)).toBe('source');
          expect(FileSystem.readFile(`${tempDir}/destination-target.txt`)).toBe('retained');
        }
      );
    }
  );

  test('copyFilesAsync supports an asynchronous filter', async () => {
    const tempDir: string = `${testTempFolder}/copyFilesAsyncFilter`;
    const sourcePath: string = `${tempDir}/source`;
    const destinationPath: string = `${tempDir}/destination`;
    FileSystem.writeFile(`${sourcePath}/include.txt`, 'include', { ensureFolderExists: true });
    FileSystem.writeFile(`${sourcePath}/exclude.txt`, 'exclude');
    const filterAsync: (itemPath: string) => Promise<boolean> = async (itemPath) => {
      return path.basename(itemPath) !== 'exclude.txt';
    };

    try {
      await expect(
        FileSystem.copyFilesAsync({
          sourcePath,
          destinationPath,
          filter: filterAsync
        })
      ).resolves.toBeUndefined();

      expect(FileSystem.exists(`${destinationPath}/include.txt`)).toBe(true);
      expect(FileSystem.exists(`${destinationPath}/exclude.txt`)).toBe(false);
    } finally {
      FileSystem.deleteFolder(tempDir);
    }
  });

  describe.each(moveOperations)('$operationName', ({ operationName, isAsync, runAsync }) => {
    const tempDir: string = `${testTempFolder}/${operationName}`;

    beforeEach(() => {
      FileSystem.ensureFolder(tempDir);
    });

    afterEach(() => {
      jest.restoreAllMocks();
      FileSystem.deleteFolder(tempDir);
    });

    test('moves a file and creates missing destination folders', async () => {
      const sourcePath: string = `${tempDir}/source.txt`;
      const destinationPath: string = `${tempDir}/nested/destination.txt`;
      FileSystem.writeFile(sourcePath, 'contents');

      await expect(runAsync({ sourcePath, destinationPath })).resolves.toBeUndefined();

      expect(FileSystem.exists(sourcePath)).toBe(false);
      expect(FileSystem.readFile(destinationPath)).toBe('contents');
    });

    test('overwrites an existing destination by default', async () => {
      const sourcePath: string = `${tempDir}/source.txt`;
      const destinationPath: string = `${tempDir}/destination.txt`;
      FileSystem.writeFile(sourcePath, 'new');
      FileSystem.writeFile(destinationPath, 'old');

      await expect(runAsync({ sourcePath, destinationPath })).resolves.toBeUndefined();

      expect(FileSystem.readFile(destinationPath)).toBe('new');
    });

    test('does not overwrite an existing destination when requested', async () => {
      const sourcePath: string = `${tempDir}/source.txt`;
      const destinationPath: string = `${tempDir}/destination.txt`;
      FileSystem.writeFile(sourcePath, 'new');
      FileSystem.writeFile(destinationPath, 'old');

      await expect(runAsync({ sourcePath, destinationPath, overwrite: false })).rejects.toThrow(
        /dest already exists/
      );

      expect(FileSystem.readFile(sourcePath)).toBe('new');
      expect(FileSystem.readFile(destinationPath)).toBe('old');
    });

    testFileSymlinks('replaces a dangling destination link when overwrite is false', async () => {
      const sourcePath: string = `${tempDir}/source.txt`;
      const destinationPath: string = `${tempDir}/destination`;
      FileSystem.writeFile(sourcePath, 'contents');
      fs.symlinkSync('missing.txt', destinationPath);

      await expect(runAsync({ sourcePath, destinationPath, overwrite: false })).resolves.toBeUndefined();

      expect(FileSystem.exists(sourcePath)).toBe(false);
      expect(FileSystem.getLinkStatistics(destinationPath).isFile()).toBe(true);
      expect(FileSystem.readFile(destinationPath)).toBe('contents');
    });

    test('does not recreate the filesystem root when moving into it', async () => {
      const sourcePath: string = `${tempDir}/source.txt`;
      const destinationPath: string = path.join(
        path.parse(path.resolve(tempDir)).root,
        '.rushstack-node-core-library-move-root-fixture.txt'
      );
      const redirectedDestinationPath: string = `${tempDir}/root-destination.txt`;
      const error: NodeJS.ErrnoException = Object.assign(new Error('Cannot create filesystem root'), {
        code: 'EPERM'
      });
      FileSystem.writeFile(sourcePath, 'contents');
      if (isAsync) {
        const renameAsync: typeof fsPromises.rename = fsPromises.rename;
        jest.spyOn(fsPromises, 'mkdir').mockRejectedValue(error);
        jest.spyOn(fsPromises, 'rename').mockImplementation(async (source) => {
          await renameAsync(source, redirectedDestinationPath);
        });
      } else {
        const rename: typeof fs.renameSync = fs.renameSync;
        jest.spyOn(fs, 'mkdirSync').mockImplementation(() => {
          throw error;
        });
        jest.spyOn(fs, 'renameSync').mockImplementation((source) => {
          rename(source, redirectedDestinationPath);
        });
      }

      await expect(runAsync({ sourcePath, destinationPath, overwrite: false })).resolves.toBeUndefined();

      expect(FileSystem.exists(sourcePath)).toBe(false);
      expect(FileSystem.readFile(redirectedDestinationPath)).toBe('contents');
    });

    test('rejects moving to the same path', async () => {
      const sourcePath: string = `${tempDir}/source.txt`;
      FileSystem.writeFile(sourcePath, 'contents');

      await expect(runAsync({ sourcePath, destinationPath: sourcePath })).rejects.toThrow(
        /must not be the same/
      );

      expect(FileSystem.readFile(sourcePath)).toBe('contents');
    });

    test('rejects moving into a source alias below missing destination parents', async () => {
      const sourcePath: string = `${tempDir}/source`;
      const linkPath: string = `${tempDir}/link`;
      FileSystem.writeFile(`${sourcePath}/child.txt`, 'contents', { ensureFolderExists: true });
      FileSystem.createSymbolicLinkJunction({
        linkTargetPath: path.resolve(sourcePath),
        newLinkPath: linkPath
      });

      await expect(
        runAsync({ sourcePath, destinationPath: `${linkPath}/missing/deeper/output` })
      ).rejects.toThrow(/subdirectory/);

      expect(FileSystem.readFolderItemNames(sourcePath)).toEqual(['child.txt']);
      expect(FileSystem.readFile(`${sourcePath}/child.txt`)).toBe('contents');
    });

    testPosix.each(['output', 'missing/deeper/output'])(
      'rejects moving into a source alias followed by dotdot before creating %s',
      async (destinationSuffix) => {
        const sourcePath: string = `${tempDir}/source`;
        const outsidePath: string = `${tempDir}/outside`;
        FileSystem.writeFile(`${sourcePath}/inner/a.txt`, 'source', { ensureFolderExists: true });
        FileSystem.ensureFolder(outsidePath);
        FileSystem.createSymbolicLinkJunction({
          linkTargetPath: path.resolve(`${sourcePath}/inner`),
          newLinkPath: `${outsidePath}/link`
        });

        await expect(
          runAsync({
            sourcePath,
            destinationPath: `${outsidePath}/link/../${destinationSuffix}`
          })
        ).rejects.toThrow(/subdirectory/);

        expect(FileSystem.readFolderItemNames(sourcePath)).toEqual(['inner']);
        expect(FileSystem.readFile(`${sourcePath}/inner/a.txt`)).toBe('source');
      }
    );

    test('falls back to copying and deleting for cross-device moves without native realpath', async () => {
      const sourcePath: string = `${tempDir}/source`;
      const destinationPath: string = `${tempDir}/destination`;
      FileSystem.writeFile(`${sourcePath}/child.txt`, 'contents', { ensureFolderExists: true });
      mockCrossDeviceRename(isAsync, sourcePath, destinationPath);
      jest
        .spyOn(fsPromises, 'realpath')
        .mockRejectedValue(Object.assign(new Error('native realpath unavailable'), { code: 'ENOENT' }));

      await expect(runAsync({ sourcePath, destinationPath })).resolves.toBeUndefined();

      expect(FileSystem.exists(sourcePath)).toBe(false);
      expect(FileSystem.readFile(`${destinationPath}/child.txt`)).toBe('contents');
    });

    testFileSymlinks('preserves a dangling symlink when moving across devices', async () => {
      const sourcePath: string = `${tempDir}/source`;
      const destinationPath: string = `${tempDir}/destination`;
      fs.symlinkSync('missing.txt', sourcePath);
      mockCrossDeviceRename(isAsync, sourcePath, destinationPath);

      await expect(runAsync({ sourcePath, destinationPath })).resolves.toBeUndefined();

      expect(() => FileSystem.getLinkStatistics(sourcePath)).toThrow();
      expect(FileSystem.readLink(destinationPath)).toBe('missing.txt');
    });

    testFileSymlinks('replaces a dangling destination across devices with overwrite disabled', async () => {
      const sourcePath: string = `${tempDir}/source.txt`;
      const destinationPath: string = `${tempDir}/destination`;
      FileSystem.writeFile(sourcePath, 'contents');
      fs.symlinkSync('missing.txt', destinationPath);
      mockCrossDeviceRename(isAsync, sourcePath, destinationPath);

      await expect(runAsync({ sourcePath, destinationPath, overwrite: false })).resolves.toBeUndefined();

      expect(FileSystem.exists(sourcePath)).toBe(false);
      expect(FileSystem.getLinkStatistics(destinationPath).isFile()).toBe(true);
      expect(FileSystem.readFile(destinationPath)).toBe('contents');
      expect(FileSystem.exists(`${tempDir}/missing.txt`)).toBe(false);
    });

    testFileSymlinks(
      'does not replace a destination link that becomes live before the fallback',
      async () => {
        const sourcePath: string = `${tempDir}/source.txt`;
        const destinationPath: string = `${tempDir}/destination`;
        const targetPath: string = `${tempDir}/missing.txt`;
        FileSystem.writeFile(sourcePath, 'source');
        fs.symlinkSync('missing.txt', destinationPath);
        mockCrossDeviceRename(isAsync, sourcePath, destinationPath, () => {
          FileSystem.writeFile(targetPath, 'retained');
        });

        await expect(runAsync({ sourcePath, destinationPath, overwrite: false })).rejects.toThrow();

        expect(FileSystem.readFile(sourcePath)).toBe('source');
        expect(FileSystem.readLink(destinationPath)).toBe('missing.txt');
        expect(FileSystem.readFile(targetPath)).toBe('retained');
      }
    );
  });

  describe(FileSystem.createReadStream.name, () => {
    const tempDir: string = `${testTempFolder}/createReadStream`;

    beforeEach(async () => {
      await FileSystem.ensureFolderAsync(tempDir);
    });

    afterEach(async () => {
      await FileSystem.deleteFolderAsync(tempDir);
    });

    test('returns a readable stream for an existing file', async () => {
      const filePath: string = `${tempDir}/test.txt`;
      await FileSystem.writeFileAsync(filePath, 'hello world');

      const stream: fs.ReadStream = FileSystem.createReadStream(filePath);
      const chunks: Buffer[] = [];

      for await (const chunk of stream) {
        chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
      }

      const result: string = Buffer.concat(chunks).toString();
      expect(result).toBe('hello world');
    });

    test('stream emits an error for a nonexistent file', async () => {
      const filePath: string = `${tempDir}/nonexistent.txt`;
      const stream: fs.ReadStream = FileSystem.createReadStream(filePath);

      await expect(async () => {
        // eslint-disable-next-line @typescript-eslint/no-unused-vars
        for await (const _chunk of stream) {
          fail();
        }
      }).rejects.toThrow(/ENOENT/);
    });
  });

  describe(FileSystem.createWriteStream.name, () => {
    const tempDir: string = `${testTempFolder}/createWriteStream`;

    beforeEach(async () => {
      await FileSystem.ensureFolderAsync(tempDir);
    });

    afterEach(async () => {
      await FileSystem.deleteFolderAsync(tempDir);
    });

    test('creates a writable stream that writes data to a file', async () => {
      const filePath: string = `${tempDir}/output.txt`;
      const stream: fs.WriteStream = FileSystem.createWriteStream(filePath);

      await new Promise<void>((resolve, reject) => {
        stream.on('error', reject);
        stream.write('hello ');
        stream.write('world');
        stream.end(() => resolve());
      });

      const result: string = await FileSystem.readFileAsync(filePath);
      expect(result).toBe('hello world');
    });

    test('emits an error when the parent folder does not exist and ensureFolderExists is not set', async () => {
      const filePath: string = `${tempDir}/nonexistent-folder/output.txt`;
      const stream: fs.WriteStream = FileSystem.createWriteStream(filePath);

      await expect(
        new Promise<void>((resolve, reject) => {
          stream.on('error', reject);
          stream.on('open', () => resolve());
        })
      ).rejects.toThrow(/ENOENT/);
    });

    test('creates the parent folder when ensureFolderExists is true', async () => {
      const filePath: string = `${tempDir}/new-folder/output.txt`;
      const stream: fs.WriteStream = FileSystem.createWriteStream(filePath, {
        ensureFolderExists: true
      });

      await new Promise<void>((resolve, reject) => {
        stream.on('error', reject);
        stream.write('test data');
        stream.end(() => resolve());
      });

      const result: string = await FileSystem.readFileAsync(filePath);
      expect(result).toBe('test data');
    });
  });

  describe(FileSystem.ensureEmptyFolder.name, () => {
    const tempDir: string = `${testTempFolder}/ensureEmptyFolder`;

    afterEach(() => {
      FileSystem.deleteFolder(tempDir);
    });

    test('empties an existing folder but keeps the folder itself', () => {
      FileSystem.ensureFolder(`${tempDir}/sub`);
      FileSystem.writeFile(`${tempDir}/a.txt`, 'a');
      FileSystem.writeFile(`${tempDir}/sub/b.txt`, 'b');

      FileSystem.ensureEmptyFolder(tempDir);

      expect(fs.existsSync(tempDir)).toBe(true);
      expect(fs.readdirSync(tempDir)).toEqual([]);
    });

    test('creates the folder when it does not exist', () => {
      expect(fs.existsSync(tempDir)).toBe(false);

      FileSystem.ensureEmptyFolder(tempDir);

      expect(fs.existsSync(tempDir)).toBe(true);
      expect(fs.readdirSync(tempDir)).toEqual([]);
    });

    test('re-throws folder read errors other than ENOENT', () => {
      const permError: NodeJS.ErrnoException = Object.assign(new Error('EACCES: permission denied'), {
        code: 'EACCES'
      });
      const spy: jest.SpyInstance = jest.spyOn(fs, 'readdirSync').mockImplementationOnce(() => {
        throw permError;
      });

      try {
        expect(() => FileSystem.ensureEmptyFolder(tempDir)).toThrow(/EACCES/);
      } finally {
        spy.mockRestore();
      }
    });

    test('supports an unbound call with a relative path', () => {
      FileSystem.ensureFolder(`${tempDir}/sub`);
      FileSystem.writeFile(`${tempDir}/sub/a.txt`, 'a');
      const { ensureEmptyFolder } = FileSystem;

      ensureEmptyFolder(path.relative(process.cwd(), tempDir));

      expect(fs.existsSync(tempDir)).toBe(true);
      expect(fs.readdirSync(tempDir)).toEqual([]);
    });

    test('does not delete or replace an existing file', () => {
      FileSystem.ensureFolder(testTempFolder);
      FileSystem.writeFile(tempDir, 'keep');

      expect(() => FileSystem.ensureEmptyFolder(tempDir)).toThrow(/ENOTDIR/);
      expect(FileSystem.readFile(tempDir)).toBe('keep');
    });
  });

  describe(FileSystem.ensureEmptyFolderAsync.name, () => {
    const tempDir: string = `${testTempFolder}/ensureEmptyFolderAsync`;

    afterEach(async () => {
      await FileSystem.deleteFolderAsync(tempDir);
    });

    test('empties an existing folder but keeps the folder itself', async () => {
      await FileSystem.ensureFolderAsync(`${tempDir}/sub`);
      await FileSystem.writeFileAsync(`${tempDir}/a.txt`, 'a');
      await FileSystem.writeFileAsync(`${tempDir}/sub/b.txt`, 'b');

      await FileSystem.ensureEmptyFolderAsync(tempDir);

      expect(fs.existsSync(tempDir)).toBe(true);
      expect(fs.readdirSync(tempDir)).toEqual([]);
    });

    test('creates the folder when it does not exist', async () => {
      expect(fs.existsSync(tempDir)).toBe(false);

      await FileSystem.ensureEmptyFolderAsync(tempDir);

      expect(fs.existsSync(tempDir)).toBe(true);
      expect(fs.readdirSync(tempDir)).toEqual([]);
    });

    test('re-throws folder read errors other than ENOENT', async () => {
      const permError: NodeJS.ErrnoException = Object.assign(new Error('EACCES: permission denied'), {
        code: 'EACCES'
      });
      const spy: jest.SpyInstance = jest.spyOn(fsPromises, 'readdir').mockRejectedValueOnce(permError);

      try {
        await expect(FileSystem.ensureEmptyFolderAsync(tempDir)).rejects.toThrow(/EACCES/);
      } finally {
        spy.mockRestore();
      }
    });

    test('supports an unbound call with a relative path', async () => {
      await FileSystem.ensureFolderAsync(`${tempDir}/sub`);
      await FileSystem.writeFileAsync(`${tempDir}/sub/a.txt`, 'a');
      const { ensureEmptyFolderAsync } = FileSystem;

      await ensureEmptyFolderAsync(path.relative(process.cwd(), tempDir));

      expect(fs.existsSync(tempDir)).toBe(true);
      expect(fs.readdirSync(tempDir)).toEqual([]);
    });

    test('does not delete or replace an existing file', async () => {
      await FileSystem.ensureFolderAsync(testTempFolder);
      await FileSystem.writeFileAsync(tempDir, 'keep');

      await expect(FileSystem.ensureEmptyFolderAsync(tempDir)).rejects.toThrow(/ENOTDIR/);
      expect(FileSystem.readFile(tempDir)).toBe('keep');
    });
  });

  describe.each([
    { name: 'deleteFolder', run: FileSystem.deleteFolder, isAsync: false, emptiesFolder: false },
    { name: 'deleteFolderAsync', run: FileSystem.deleteFolderAsync, isAsync: true, emptiesFolder: false },
    { name: 'ensureEmptyFolder', run: FileSystem.ensureEmptyFolder, isAsync: false, emptiesFolder: true },
    {
      name: 'ensureEmptyFolderAsync',
      run: FileSystem.ensureEmptyFolderAsync,
      isAsync: true,
      emptiesFolder: true
    }
  ])('$name retry policy', ({ run, isAsync, emptiesFolder }) => {
    const folderPath: string = path.join(testTempFolder, 'mock-deletion');
    const platformDescriptor: PropertyDescriptor = Object.getOwnPropertyDescriptor(process, 'platform')!;
    let rmSpy: jest.SpyInstance;
    let readSpy: jest.SpyInstance;
    let sleeps: number[];

    function failOperation(error: Error): Promise<void> | void {
      if (isAsync) {
        return Promise.reject(error);
      }

      throw error;
    }

    beforeEach(() => {
      Object.defineProperty(process, 'platform', { value: 'win32' });
      sleeps = [];
      jest.spyOn(Atomics, 'wait').mockImplementation((array, index, value, delay) => {
        sleeps.push(delay!);
        return 'timed-out';
      });
      jest.spyOn(Async, 'sleepAsync').mockImplementation(async (delay) => {
        sleeps.push(delay);
      });
      readSpy = isAsync ? jest.spyOn(fsPromises, 'readdir') : jest.spyOn(fs, 'readdirSync');
      readSpy.mockImplementation(() => (isAsync ? Promise.resolve(['child']) : ['child']));
      rmSpy = isAsync ? jest.spyOn(fsPromises, 'rm') : jest.spyOn(fs, 'rmSync');
      rmSpy.mockImplementation(() => (isAsync ? Promise.resolve() : undefined));
    });

    afterEach(() => {
      jest.restoreAllMocks();
      Object.defineProperty(process, 'platform', platformDescriptor);
    });

    test('retries a transient error then succeeds', async () => {
      rmSpy.mockImplementationOnce(() => failOperation(createDeletionError('EBUSY')));

      await run(folderPath);

      expect(rmSpy).toHaveBeenCalledTimes(2);
      expect(sleeps).toEqual([100]);
    });

    test('throws the last error after exhausting retries', async () => {
      const errors: NodeJS.ErrnoException[] = ['EBUSY', 'ENOTEMPTY', 'EPERM', 'EPERM'].map(
        createDeletionError
      );
      let attempt: number = 0;
      rmSpy.mockImplementation(() => failOperation(errors[attempt++]));

      await expect(async () => run(folderPath)).rejects.toBe(errors[3]);

      expect(rmSpy).toHaveBeenCalledTimes(4);
      expect(sleeps).toEqual([100, 200, 300]);
    });

    test('does not retry a non-transient error', async () => {
      const error: NodeJS.ErrnoException = createDeletionError('EACCES');
      rmSpy.mockImplementation(() => failOperation(error));

      await expect(async () => run(folderPath)).rejects.toBe(error);

      expect(rmSpy).toHaveBeenCalledTimes(1);
      expect(sleeps).toEqual([]);
    });

    test('does not retry on non-Windows platforms', async () => {
      Object.defineProperty(process, 'platform', { value: 'linux' });
      const error: NodeJS.ErrnoException = createDeletionError('EPERM');
      rmSpy.mockImplementation(() => failOperation(error));

      await expect(async () => run(folderPath)).rejects.toBe(error);

      expect(rmSpy).toHaveBeenCalledTimes(1);
      expect(sleeps).toEqual([]);
    });

    if (emptiesFolder) {
      test('re-reads child names after a partially completed attempt', async () => {
        readSpy
          .mockImplementationOnce(() =>
            isAsync ? Promise.resolve(['first', 'second']) : ['first', 'second']
          )
          .mockImplementation(() => (isAsync ? Promise.resolve(['second']) : ['second']));
        let attempt: number = 0;
        rmSpy.mockImplementation(() => {
          if (++attempt === 2) {
            return failOperation(createDeletionError('ENOTEMPTY'));
          }

          return isAsync ? Promise.resolve() : undefined;
        });

        await run(folderPath);

        expect(rmSpy.mock.calls.map(([childPath]) => childPath)).toEqual(
          ['first', 'second', 'second'].map((name) => path.join(folderPath, name))
        );
        expect(readSpy).toHaveBeenCalledTimes(2);
      });

      test('shares the retry budget between enumeration and child deletion', async () => {
        readSpy.mockImplementationOnce(() => failOperation(createDeletionError('EBUSY')));
        rmSpy.mockImplementation(() => failOperation(createDeletionError('EPERM')));

        await expect(async () => run(folderPath)).rejects.toThrow(/EPERM/);

        expect(readSpy).toHaveBeenCalledTimes(4);
        expect(rmSpy).toHaveBeenCalledTimes(3);
      });
    }
  });

  test('ensureEmptyFolderAsync settles started deletes and stops starting new ones after a failure', async () => {
    const error: NodeJS.ErrnoException = createDeletionError('EACCES');
    const [started, signalStarted] = Async.getSignal();
    const [firstDelete, , rejectFirst] = Async.getSignal();
    const [otherDeletes, resolveOthers] = Async.getSignal();
    const readSpy: jest.SpyInstance = jest.spyOn(fsPromises, 'readdir');
    readSpy.mockImplementation(async () => Array.from({ length: 20 }, (v, i) => `c${i}`));
    let startedDeletes: number = 0;
    const rmSpy: jest.SpyInstance = jest.spyOn(fsPromises, 'rm').mockImplementation(() => {
      if (++startedDeletes === 10) {
        signalStarted();
      }

      return startedDeletes === 1 ? firstDelete : otherDeletes;
    });

    try {
      let settled: boolean = false;
      const operation: Promise<void> = FileSystem.ensureEmptyFolderAsync('mock-folder').finally(() => {
        settled = true;
      });
      const result: Promise<void> = expect(operation).rejects.toBe(error);

      await started;
      rejectFirst(error);
      await new Promise<void>((resolve) => setImmediate(resolve));

      expect(settled).toBe(false);

      resolveOthers();
      await result;

      expect(rmSpy).toHaveBeenCalledTimes(10);
    } finally {
      jest.restoreAllMocks();
    }
  });

  describe(FileSystem.createWriteStreamAsync.name, () => {
    const tempDir: string = `${testTempFolder}/createWriteStreamAsync`;

    beforeEach(async () => {
      await FileSystem.ensureFolderAsync(tempDir);
    });

    afterEach(async () => {
      await FileSystem.deleteFolderAsync(tempDir);
    });

    test('creates a writable stream that writes data to a file', async () => {
      const filePath: string = `${tempDir}/output.txt`;
      const stream: fs.WriteStream = await FileSystem.createWriteStreamAsync(filePath);

      await new Promise<void>((resolve, reject) => {
        stream.on('error', reject);
        stream.write('async hello');
        stream.end(() => resolve());
      });

      const result: string = await FileSystem.readFileAsync(filePath);
      expect(result).toBe('async hello');
    });

    test('creates the parent folder when ensureFolderExists is true', async () => {
      const filePath: string = `${tempDir}/new-folder/output.txt`;
      const stream: fs.WriteStream = await FileSystem.createWriteStreamAsync(filePath, {
        ensureFolderExists: true
      });

      await new Promise<void>((resolve, reject) => {
        stream.on('error', reject);
        stream.write('async test data');
        stream.end(() => resolve());
      });

      const result: string = await FileSystem.readFileAsync(filePath);
      expect(result).toBe('async test data');
    });
  });
});
