// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import fs from 'node:fs';
import fsPromises from 'node:fs/promises';
import * as path from 'node:path';
import { spawnSync, type SpawnSyncReturns } from 'node:child_process';

import { Async } from '../Async';
import {
  AlreadyExistsBehavior,
  FileSystem,
  type IFileSystemCopyFileOptions,
  type IFileSystemCopyFilesOptions,
  type IFileSystemMoveOptions
} from '../FileSystem';
import { PosixModeBits } from '../PosixModeBits';

// Use a deterministic path inside the project's output folder for temp files
const testTempFolder: string = `${__dirname}/temp`;
const testFileSymlinks: jest.It = process.platform === 'win32' ? test.skip : test;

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
  const failRename: () => never = () => {
    beforeError?.();
    throw error;
  };
  if (isAsync) {
    jest.spyOn(fsPromises, 'rename').mockImplementationOnce(async () => failRename());
  } else {
    jest.spyOn(fs, 'renameSync').mockImplementationOnce(failRename);
  }
}

function simulateDarwinHardLinks(isAsync: boolean): void {
  Object.defineProperty(process, 'platform', { value: 'darwin' });
  if (isAsync) {
    const linkAsync: typeof fsPromises.link = fsPromises.link;
    jest.spyOn(fsPromises, 'link').mockImplementation(async (source, destination) => {
      const statistics: fs.Stats = await fsPromises.lstat(source);
      let target: fs.PathLike = source;
      if (statistics.isSymbolicLink()) {
        target = await fsPromises.realpath(source);
      }
      await linkAsync(target, destination);
    });
  } else {
    const link: typeof fs.linkSync = fs.linkSync;
    jest.spyOn(fs, 'linkSync').mockImplementation((source, destination) => {
      const target: fs.PathLike = fs.lstatSync(source).isSymbolicLink() ? fs.realpathSync(source) : source;
      link(target, destination);
    });
  }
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
    test.each([undefined, null, false, 0, 'not an error'])(
      'missing-path checks return false for %s without throwing',
      (error: unknown) => {
        expect(FileSystem.isNotExistError(error as Error)).toBe(false);
      }
    );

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
  });

  describe.each(copyFilesOperations)('$operationName', ({ operationName, runAsync }) => {
    const tempDir: string = `${testTempFolder}/${operationName}`;

    beforeEach(() => {
      FileSystem.ensureFolder(tempDir);
    });

    afterEach(() => {
      FileSystem.deleteFolder(tempDir);
    });

    test('dereferences a source directory symlink when requested', async () => {
      const sourcePath: string = `${tempDir}/source`;
      const destinationPath: string = `${tempDir}/destination`;
      const targetPath: string = `${__dirname}/test-data/example-package`;
      FileSystem.createSymbolicLinkJunction({
        linkTargetPath: targetPath,
        newLinkPath: sourcePath
      });

      await expect(
        runAsync({ sourcePath, destinationPath, dereferenceSymlinks: true })
      ).resolves.toBeUndefined();

      expect(FileSystem.getLinkStatistics(destinationPath).isDirectory()).toBe(true);
      expect(FileSystem.readFile(`${destinationPath}/package.json`)).toBe(
        FileSystem.readFile(`${targetPath}/package.json`)
      );
      expect(FileSystem.getLinkStatistics(sourcePath).isSymbolicLink()).toBe(true);
    });

    // File symlinks require elevated privileges on Windows.
    (process.platform === 'win32' ? test.skip : test).each([undefined, false])(
      'preserves raw symlink targets with dereferenceSymlinks=%s',
      async (dereferenceSymlinks) => {
        const sourcePath: string = `${tempDir}/source`;
        const destinationPath: string = `${tempDir}/destination`;
        const targetPath: string = `${__dirname}/test-data/example-package/package.json`;
        const linkTarget: string = path.relative(sourcePath, targetPath);
        FileSystem.ensureFolder(sourcePath);
        fs.symlinkSync(linkTarget, `${sourcePath}/linked.json`);

        await expect(runAsync({ sourcePath, destinationPath, dereferenceSymlinks })).resolves.toBeUndefined();

        expect(FileSystem.readLink(`${destinationPath}/linked.json`)).toBe(linkTarget);
        expect(FileSystem.readFile(`${destinationPath}/linked.json`)).toBe(FileSystem.readFile(targetPath));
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
    const fixturePath: string = `${__dirname}/test-data/example-package/package.json`;
    const platformDescriptor: PropertyDescriptor = Object.getOwnPropertyDescriptor(process, 'platform')!;

    beforeEach(() => {
      FileSystem.ensureFolder(tempDir);
    });

    afterEach(() => {
      jest.restoreAllMocks();
      Object.defineProperty(process, 'platform', platformDescriptor);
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

    testFileSymlinks.each([
      { acrossDevices: false, nonDirectoryParent: false },
      { acrossDevices: true, nonDirectoryParent: false },
      { acrossDevices: false, nonDirectoryParent: true },
      { acrossDevices: true, nonDirectoryParent: true }
    ])(
      'replaces a dangling destination with overwrite disabled, across devices=$acrossDevices and target parent is a file=$nonDirectoryParent',
      async ({ acrossDevices, nonDirectoryParent }) => {
        const sourcePath: string = `${tempDir}/source.json`;
        const destinationPath: string = `${tempDir}/destination`;
        const linkTarget: string = nonDirectoryParent ? 'not-directory/missing.json' : 'missing.json';
        FileSystem.copyFile({ sourcePath: fixturePath, destinationPath: sourcePath });
        if (nonDirectoryParent) {
          FileSystem.copyFile({
            sourcePath: fixturePath,
            destinationPath: `${tempDir}/not-directory`
          });
        }
        fs.symlinkSync(linkTarget, destinationPath);
        if (acrossDevices) {
          mockCrossDeviceRename(isAsync, sourcePath, destinationPath);
        }

        await expect(runAsync({ sourcePath, destinationPath, overwrite: false })).resolves.toBeUndefined();

        expect(FileSystem.exists(sourcePath)).toBe(false);
        expect(FileSystem.getLinkStatistics(destinationPath).isFile()).toBe(true);
        expect(FileSystem.readFile(destinationPath)).toBe(FileSystem.readFile(fixturePath));
        expect(FileSystem.exists(`${tempDir}/${linkTarget}`)).toBe(false);
      }
    );

    testFileSymlinks(
      'preserves a destination that becomes live before the cross-device fallback',
      async () => {
        const sourcePath: string = `${tempDir}/source.json`;
        const destinationPath: string = `${tempDir}/destination`;
        const targetPath: string = `${tempDir}/missing.json`;
        const retainedFixturePath: string = `${__dirname}/test-data/example-package-no-version/package.json`;
        FileSystem.copyFile({ sourcePath: fixturePath, destinationPath: sourcePath });
        fs.symlinkSync('missing.json', destinationPath);
        mockCrossDeviceRename(isAsync, sourcePath, destinationPath, () => {
          FileSystem.copyFile({ sourcePath: retainedFixturePath, destinationPath: targetPath });
        });

        await expect(runAsync({ sourcePath, destinationPath, overwrite: false })).rejects.toThrow();

        expect(FileSystem.readLink(destinationPath)).toBe('missing.json');
        expect(FileSystem.readFile(sourcePath)).toBe(FileSystem.readFile(fixturePath));
        expect(FileSystem.readFile(targetPath)).toBe(FileSystem.readFile(retainedFixturePath));
      }
    );

    testFileSymlinks('retains the dangling destination when staging the copy fails', async () => {
      const sourcePath: string = `${tempDir}/source.json`;
      const destinationPath: string = `${tempDir}/destination`;
      const copyError: Error = new Error('injected copy failure');
      FileSystem.copyFile({ sourcePath: fixturePath, destinationPath: sourcePath });
      fs.symlinkSync('missing.json', destinationPath);
      mockCrossDeviceRename(isAsync, sourcePath, destinationPath);
      if (isAsync) {
        jest.spyOn(fsPromises, 'cp').mockRejectedValueOnce(copyError);
      } else {
        jest.spyOn(fs, 'cpSync').mockImplementationOnce(() => {
          throw copyError;
        });
      }

      await expect(runAsync({ sourcePath, destinationPath, overwrite: false })).rejects.toBe(copyError);

      expect(FileSystem.readLink(destinationPath)).toBe('missing.json');
      expect(FileSystem.readFile(sourcePath)).toBe(FileSystem.readFile(fixturePath));
      expect(FileSystem.readFolderItemNames(tempDir).sort()).toEqual(['destination', 'source.json']);
    });

    testFileSymlinks('restores another writer entry captured during the destination claim', async () => {
      const sourcePath: string = `${tempDir}/source.json`;
      const destinationPath: string = `${tempDir}/destination`;
      const retainedFixturePath: string = `${__dirname}/test-data/example-package-no-version/package.json`;
      const rename: typeof fs.renameSync = fs.renameSync;
      const renameAsync: typeof fsPromises.rename = fsPromises.rename;
      FileSystem.copyFile({ sourcePath: fixturePath, destinationPath: sourcePath });
      fs.symlinkSync('missing.json', destinationPath);
      mockCrossDeviceRename(isAsync, sourcePath, destinationPath);
      const replaceDestination: () => void = () => {
        fs.unlinkSync(destinationPath);
        fs.copyFileSync(retainedFixturePath, destinationPath);
      };
      if (isAsync) {
        jest.spyOn(fsPromises, 'rename').mockImplementationOnce(async (source, destination) => {
          replaceDestination();
          await renameAsync(source, destination);
        });
      } else {
        jest.spyOn(fs, 'renameSync').mockImplementationOnce((source, destination) => {
          replaceDestination();
          rename(source, destination);
        });
      }

      await expect(runAsync({ sourcePath, destinationPath, overwrite: false })).rejects.toThrow();

      expect(FileSystem.getLinkStatistics(destinationPath).isFile()).toBe(true);
      expect(FileSystem.readFile(destinationPath)).toBe(FileSystem.readFile(retainedFixturePath));
      expect(FileSystem.readFile(sourcePath)).toBe(FileSystem.readFile(fixturePath));
      expect(FileSystem.readFolderItemNames(tempDir).sort()).toEqual(['destination', 'source.json']);
    });

    testFileSymlinks('restores the original link if exclusive publication fails', async () => {
      const sourcePath: string = `${tempDir}/source.json`;
      const destinationPath: string = `${tempDir}/destination`;
      const publicationError: Error = new Error('injected link failure');
      FileSystem.copyFile({ sourcePath: fixturePath, destinationPath: sourcePath });
      fs.symlinkSync('missing.json', destinationPath);
      mockCrossDeviceRename(isAsync, sourcePath, destinationPath);
      if (isAsync) {
        jest.spyOn(fsPromises, 'link').mockRejectedValueOnce(publicationError);
      } else {
        jest.spyOn(fs, 'linkSync').mockImplementationOnce(() => {
          throw publicationError;
        });
      }

      await expect(runAsync({ sourcePath, destinationPath, overwrite: false })).rejects.toBe(
        publicationError
      );

      expect(FileSystem.readLink(destinationPath)).toBe('missing.json');
      expect(FileSystem.readFile(sourcePath)).toBe(FileSystem.readFile(fixturePath));
      expect(FileSystem.readFolderItemNames(tempDir).sort()).toEqual(['destination', 'source.json']);
    });

    testFileSymlinks('restores a dangling link when Darwin hard links follow symlinks', async () => {
      const sourcePath: string = `${tempDir}/source.json`;
      const destinationPath: string = `${tempDir}/destination`;
      const publicationError: Error = new Error('injected publication failure');
      FileSystem.copyFile({ sourcePath: fixturePath, destinationPath: sourcePath });
      fs.symlinkSync('missing.json', destinationPath);
      mockCrossDeviceRename(isAsync, sourcePath, destinationPath);
      simulateDarwinHardLinks(isAsync);
      if (isAsync) {
        jest.spyOn(fsPromises, 'link').mockRejectedValueOnce(publicationError);
      } else {
        jest.spyOn(fs, 'linkSync').mockImplementationOnce(() => {
          throw publicationError;
        });
      }

      await expect(runAsync({ sourcePath, destinationPath, overwrite: false })).rejects.toBe(
        publicationError
      );

      expect(FileSystem.readLink(destinationPath)).toBe('missing.json');
      expect(FileSystem.readFile(sourcePath)).toBe(FileSystem.readFile(fixturePath));
      expect(FileSystem.readFolderItemNames(tempDir).sort()).toEqual(['destination', 'source.json']);
    });

    testFileSymlinks('publishes the source symlink itself with Darwin hard-link semantics', async () => {
      const sourcePath: string = `${tempDir}/source`;
      const destinationPath: string = `${tempDir}/destination`;
      fs.symlinkSync(fixturePath, sourcePath);
      fs.symlinkSync('missing.json', destinationPath);
      mockCrossDeviceRename(isAsync, sourcePath, destinationPath);
      simulateDarwinHardLinks(isAsync);

      await expect(runAsync({ sourcePath, destinationPath, overwrite: false })).resolves.toBeUndefined();

      expect(FileSystem.readLink(destinationPath)).toBe(fixturePath);
      expect(FileSystem.readFile(destinationPath)).toBe(FileSystem.readFile(fixturePath));
      expect(FileSystem.exists(sourcePath)).toBe(false);
      expect(FileSystem.readFolderItemNames(tempDir)).toEqual(['destination']);
    });

    testFileSymlinks.each([
      { moment: 'during-copy', expectedRenames: 1 },
      { moment: 'after-claim', expectedRenames: 2 }
    ])(
      'preserves source, link and target when the target becomes live $moment',
      async ({ moment, expectedRenames }) => {
        const sourcePath: string = `${tempDir}/source.json`;
        const destinationPath: string = `${tempDir}/destination`;
        const targetPath: string = `${tempDir}/missing.json`;
        const targetFixturePath: string = `${__dirname}/test-data/example-package-no-version/package.json`;
        const copy: typeof fs.cpSync = fs.cpSync;
        const copyAsync: typeof fsPromises.cp = fsPromises.cp;
        const rename: typeof fs.renameSync = fs.renameSync;
        const renameAsync: typeof fsPromises.rename = fsPromises.rename;
        FileSystem.copyFile({ sourcePath: fixturePath, destinationPath: sourcePath });
        fs.symlinkSync('missing.json', destinationPath);
        mockCrossDeviceRename(isAsync, sourcePath, destinationPath);
        const renameSpy: jest.SpyInstance = isAsync
          ? jest.spyOn(fsPromises, 'rename')
          : jest.spyOn(fs, 'renameSync');
        const createTarget: () => void = () => fs.copyFileSync(targetFixturePath, targetPath);
        if (moment === 'during-copy') {
          if (isAsync) {
            jest.spyOn(fsPromises, 'cp').mockImplementationOnce(async (source, destination, options) => {
              await copyAsync(source, destination, options);
              createTarget();
            });
          } else {
            jest.spyOn(fs, 'cpSync').mockImplementationOnce((source, destination, options) => {
              copy(source, destination, options);
              createTarget();
            });
          }
        } else if (isAsync) {
          jest.spyOn(fsPromises, 'rename').mockImplementationOnce(async (source, destination) => {
            await renameAsync(source, destination);
            createTarget();
          });
        } else {
          jest.spyOn(fs, 'renameSync').mockImplementationOnce((source, destination) => {
            rename(source, destination);
            createTarget();
          });
        }

        await expect(runAsync({ sourcePath, destinationPath, overwrite: false })).rejects.toThrow();

        expect(FileSystem.readLink(destinationPath)).toBe('missing.json');
        expect(FileSystem.readFile(sourcePath)).toBe(FileSystem.readFile(fixturePath));
        expect(FileSystem.readFile(targetPath)).toBe(FileSystem.readFile(targetFixturePath));
        expect(renameSpy).toHaveBeenCalledTimes(expectedRenames);
        expect(FileSystem.readFolderItemNames(tempDir).sort()).toEqual([
          'destination',
          'missing.json',
          'source.json'
        ]);
      }
    );

    (process.platform === 'win32' ? test : test.skip)(
      'stages a drive-relative destination in its actual current directory',
      () => {
        const sourcePath: string = `${tempDir}/source.json`;
        const destinationPath: string = `${tempDir}/destination`;
        FileSystem.copyFile({ sourcePath: fixturePath, destinationPath: sourcePath });
        FileSystem.createSymbolicLinkJunction({
          linkTargetPath: path.resolve(`${tempDir}/missing`),
          newLinkPath: destinationPath
        });
        const script: string = `
          const fs = require('node:fs');
          const fsp = require('node:fs/promises');
          const path = require('node:path');
          const { FileSystem } = require(process.argv[1]);
          const isAsync = process.argv[2] === 'true';
          let stagingParent;
          if (isAsync) {
            const rename = fsp.rename;
            fsp.rename = async () => {
              fsp.rename = rename;
              throw Object.assign(new Error('cross-device rename'), { code: 'EXDEV' });
            };
            const mkdtemp = fsp.mkdtemp;
            fsp.mkdtemp = async (...args) => {
              const folder = await mkdtemp(...args);
              stagingParent = path.dirname(path.resolve(folder));
              return folder;
            };
          } else {
            const rename = fs.renameSync;
            fs.renameSync = () => {
              fs.renameSync = rename;
              throw Object.assign(new Error('cross-device rename'), { code: 'EXDEV' });
            };
            const mkdtemp = fs.mkdtempSync;
            fs.mkdtempSync = (...args) => {
              const folder = mkdtemp(...args);
              stagingParent = path.dirname(path.resolve(folder));
              return folder;
            };
          }
          (async () => {
            const drive = path.parse(process.cwd()).root.slice(0, 2);
            const options = { sourcePath: 'source.json', destinationPath: drive + 'destination', overwrite: false };
            if (isAsync) await FileSystem.moveAsync(options);
            else FileSystem.move(options);
            process.stdout.write(JSON.stringify({ stagingParent }));
          })().catch((error) => { console.error(error); process.exitCode = 1; });
        `;
        const result: SpawnSyncReturns<string> = spawnSync(
          process.execPath,
          ['-e', script, require.resolve('../FileSystem'), String(isAsync)],
          { cwd: tempDir, encoding: 'utf8', timeout: 15_000 }
        );

        expect(result.stderr).toBe('');
        expect(result.status).toBe(0);
        expect(result.stdout).toBe(JSON.stringify({ stagingParent: path.resolve(tempDir) }));
        expect(FileSystem.readFile(destinationPath)).toBe(FileSystem.readFile(fixturePath));
        expect(FileSystem.exists(sourcePath)).toBe(false);
      },
      20_000
    );

    testFileSymlinks(
      'preserves both destination entries if rollback is blocked by another writer',
      async () => {
        const sourcePath: string = `${tempDir}/source.json`;
        const destinationPath: string = `${tempDir}/destination`;
        const retainedFixturePath: string = `${__dirname}/test-data/example-package-no-version/package.json`;
        const link: typeof fs.linkSync = fs.linkSync;
        const linkAsync: typeof fsPromises.link = fsPromises.link;
        FileSystem.copyFile({ sourcePath: fixturePath, destinationPath: sourcePath });
        fs.symlinkSync('missing.json', destinationPath);
        mockCrossDeviceRename(isAsync, sourcePath, destinationPath);
        if (isAsync) {
          jest.spyOn(fsPromises, 'link').mockImplementationOnce(async (source, destination) => {
            fs.copyFileSync(retainedFixturePath, destinationPath);
            await linkAsync(source, destination);
          });
        } else {
          jest.spyOn(fs, 'linkSync').mockImplementationOnce((source, destination) => {
            fs.copyFileSync(retainedFixturePath, destinationPath);
            link(source, destination);
          });
        }
        let moveError: Error | undefined;
        try {
          await runAsync({ sourcePath, destinationPath, overwrite: false });
        } catch (error) {
          moveError = error as Error;
        }

        expect(moveError).toBeInstanceOf(AggregateError);
        expect(FileSystem.readFile(destinationPath)).toBe(FileSystem.readFile(retainedFixturePath));
        expect(FileSystem.readFile(sourcePath)).toBe(FileSystem.readFile(fixturePath));
        const stagingFolders: fs.Dirent[] = fs
          .readdirSync(tempDir, { withFileTypes: true })
          .filter((entry) => entry.isDirectory());
        expect(stagingFolders).toHaveLength(1);
        const stagingPath: string = `${tempDir}/${stagingFolders[0].name}`;
        const savedLinks: fs.Dirent[] = fs
          .readdirSync(stagingPath, { withFileTypes: true })
          .filter((entry) => entry.isSymbolicLink());
        expect(savedLinks).toHaveLength(1);
        const backupPath: string = `${stagingPath}/${savedLinks[0].name}`;
        expect(FileSystem.readLink(backupPath)).toBe('missing.json');
        expect(moveError?.message).toContain(backupPath);
      }
    );

    test('does not recreate the filesystem root before moving into it', async () => {
      const sourcePath: string = `${tempDir}/source.json`;
      const destinationPath: string = path.join(
        path.parse(path.resolve(tempDir)).root,
        '.rushstack-node-core-library-move-root-fixture.json'
      );
      const redirectedPath: string = `${tempDir}/root-destination.json`;
      const error: NodeJS.ErrnoException = Object.assign(new Error('Cannot create filesystem root'), {
        code: 'EPERM'
      });
      FileSystem.copyFile({ sourcePath: fixturePath, destinationPath: sourcePath });
      if (isAsync) {
        const renameAsync: typeof fsPromises.rename = fsPromises.rename;
        jest.spyOn(fsPromises, 'mkdir').mockRejectedValue(error);
        jest.spyOn(fsPromises, 'rename').mockImplementation(async (source) => {
          await renameAsync(source, redirectedPath);
        });
      } else {
        const rename: typeof fs.renameSync = fs.renameSync;
        jest.spyOn(fs, 'mkdirSync').mockImplementation(() => {
          throw error;
        });
        jest.spyOn(fs, 'renameSync').mockImplementation((source) => {
          rename(source, redirectedPath);
        });
      }

      await expect(runAsync({ sourcePath, destinationPath, overwrite: false })).resolves.toBeUndefined();

      expect(FileSystem.exists(sourcePath)).toBe(false);
      expect(FileSystem.readFile(redirectedPath)).toBe(FileSystem.readFile(fixturePath));
    });

    test('rejects moving to the same path', async () => {
      const sourcePath: string = `${tempDir}/source.txt`;
      FileSystem.writeFile(sourcePath, 'contents');

      await expect(runAsync({ sourcePath, destinationPath: sourcePath })).rejects.toThrow(
        /must not be the same/
      );

      expect(FileSystem.readFile(sourcePath)).toBe('contents');
    });

    test('falls back to copying and deleting for cross-device moves', async () => {
      const sourcePath: string = `${tempDir}/source`;
      const destinationPath: string = `${tempDir}/destination`;
      FileSystem.writeFile(`${sourcePath}/child.txt`, 'contents', { ensureFolderExists: true });
      mockCrossDeviceRename(isAsync, sourcePath, destinationPath);

      await expect(runAsync({ sourcePath, destinationPath })).resolves.toBeUndefined();

      expect(FileSystem.exists(sourcePath)).toBe(false);
      expect(FileSystem.readFile(`${destinationPath}/child.txt`)).toBe('contents');
    });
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
