// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import { type ChildProcess, execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';

import { Executable, FileSystem, type IExecutableSpawnOptions } from '@rushstack/node-core-library';

import * as GitIndexFile from '../GitIndexFile';
import { getDetailedRepoStateAsync, type IDetailedRepoState } from '../getRepoState';
import { RepoStateCache } from '../RepoStateCache';
import { createFsmonitorHook, type IFsmonitorHook } from './FsmonitorHook';

const originalDateNow: () => number = Date.now;
const originalSpawn: typeof Executable.spawn = Executable.spawn;
const TEST_ROOT: string = `${__dirname}/../../temp/test/repo-state-cache`;
const FIXTURE_ROOT: string = `${__dirname}/fixtures/repo-state`;

// These integration tests launch real Git processes, which can take hundreds of milliseconds each on Windows.
jest.setTimeout(30000);

function getGitEnvironment(): NodeJS.ProcessEnv {
  const environment: NodeJS.ProcessEnv = { ...process.env };
  delete environment.GIT_DIR;
  delete environment.GIT_WORK_TREE;
  delete environment.GIT_INDEX_FILE;
  // Let "git status" save the index that it refreshes
  delete environment.GIT_OPTIONAL_LOCKS;
  return environment;
}

interface IComparableState {
  hasSubmodules: boolean;
  hasUncommittedChanges: boolean;
  files: [string, string][];
  symlinks: [string, string][];
}

function toComparable(state: IDetailedRepoState): IComparableState {
  return {
    hasSubmodules: state.hasSubmodules,
    hasUncommittedChanges: state.hasUncommittedChanges,
    files: Array.from(state.files),
    symlinks: Array.from(state.symlinks)
  };
}

interface IGitCommand {
  command: string | undefined;
  usesPrivateIndex: boolean;
}

interface ITrace2Event {
  category?: string;
  key?: string;
  value?: string;
}

function getExtension(content: Buffer, signature: string): Buffer | undefined {
  const extension: GitIndexFile.IGitIndexExtension | undefined = GitIndexFile.parseGitIndexLayout(
    content,
    20
  ).extensions.find((candidate: GitIndexFile.IGitIndexExtension) => candidate.signature === signature);
  return extension && content.subarray(extension.start, extension.end);
}

// Sets environment variables, and returns a function that restores their previous values
function setEnvironmentVariables(variables: Record<string, string>): () => void {
  const previousValues: [string, string | undefined][] = Object.keys(variables).map((name: string) => [
    name,
    process.env[name]
  ]);
  Object.assign(process.env, variables);
  return () => {
    for (const [name, value] of previousValues) {
      if (value === undefined) {
        delete process.env[name];
      } else {
        process.env[name] = value;
      }
    }
  };
}

function getGitCommand(
  args: ReadonlyArray<string>,
  options: IExecutableSpawnOptions | undefined
): IGitCommand {
  let command: string | undefined;
  for (let i: number = 0; i < args.length && !command; i++) {
    if (args[i] === '-c') {
      // Skip the value of a configuration option
      i++;
    } else if (!args[i].startsWith('-')) {
      command = args[i];
    }
  }

  return { command, usesPrivateIndex: !!options?.environment?.GIT_INDEX_FILE };
}

describe(RepoStateCache.name, () => {
  let repoPath: string;
  let temporaryFolderPath: string;
  let cache: RepoStateCache;
  let gitCommands: IGitCommand[];
  let isRecordingGitCommands: boolean;
  let beforeSpawn: ((gitCommand: IGitCommand) => void) | undefined;
  let afterSpawn: ((gitCommand: IGitCommand, childProcess: ChildProcess) => void) | undefined;

  function runGit(...args: string[]): string {
    return execFileSync('git', args, { cwd: repoPath, env: getGitEnvironment(), encoding: 'utf8' });
  }

  function writeFile(relativePath: string, content: string): void {
    const filePath: string = `${repoPath}/${relativePath}`;
    FileSystem.writeFile(filePath, content, { ensureFolderExists: true });
    // The first read can update ctime on Windows. Settle that metadata before tests memoize the stamp.
    FileSystem.readFileToBuffer(filePath);
  }

  function commit(): void {
    runGit('add', '--all');
    runGit('commit', '--quiet', '--allow-empty', '-m', 'Commit');
  }

  function getPrivateIndexPath(): string {
    const [folderName] = FileSystem.readFolderItemNames(temporaryFolderPath);
    return path.join(temporaryFolderPath, folderName, 'index');
  }

  // Treat every file as settled, so that the cache memoizes the hashes of files that just changed
  function settleFiles(): void {
    jest.spyOn(Date, 'now').mockImplementation(() => originalDateNow() + 10000);
  }

  // Treat every file as changed recently, however slowly the test runs
  function unsettleFiles(): void {
    jest.spyOn(Date, 'now').mockImplementation(() => originalDateNow() - 60000);
  }

  // Changes the recorded times of a file, but not its content, so that "git status" saves the refreshed index
  function touchSettledFile(relativePath: string): void {
    const time: number = Math.floor(originalDateNow() / 1000) - 100;
    FileSystem.updateTimes(path.join(repoPath, relativePath), { accessedTime: time, modifiedTime: time });
  }

  function takeGitCommands(): IGitCommand[] {
    const commands: IGitCommand[] = gitCommands;
    gitCommands = [];
    return commands;
  }

  // The commands that the cache ran, sorted, since some run concurrently
  function takeGitCommandNames(): (string | undefined)[] {
    return takeGitCommands()
      .map(({ command }: IGitCommand) => command)
      .sort();
  }

  function takeUsesPrivateIndex(): boolean {
    return takeGitCommands().some(({ usesPrivateIndex }: IGitCommand) => usesPrivateIndex);
  }

  async function getStateAsync(
    additionalRelativePathsToHash?: string[],
    filterPath?: string[]
  ): Promise<IDetailedRepoState> {
    return await cache.getDetailedRepoStateAsync(additionalRelativePathsToHash, filterPath);
  }

  async function expectUncachedStateAsync(
    state: IDetailedRepoState,
    additionalRelativePathsToHash?: string[],
    filterPath?: string[]
  ): Promise<void> {
    isRecordingGitCommands = false;
    try {
      const expected: IDetailedRepoState = await getDetailedRepoStateAsync(
        repoPath,
        additionalRelativePathsToHash,
        undefined,
        filterPath
      );
      expect(toComparable(state)).toEqual(toComparable(expected));
    } finally {
      isRecordingGitCommands = true;
    }
  }

  beforeEach(() => {
    FileSystem.ensureFolder(TEST_ROOT);
    const testFolder: string = fs.mkdtempSync(`${TEST_ROOT}/case-`);
    repoPath = `${testFolder}/repo`;
    temporaryFolderPath = `${testFolder}/private`;
    FileSystem.copyFiles({ sourcePath: `${FIXTURE_ROOT}/repo`, destinationPath: repoPath });
    repoPath = FileSystem.getRealPath(repoPath);
    FileSystem.ensureFolder(temporaryFolderPath);
    runGit('init', '--quiet');
    FileSystem.appendToFile(
      `${repoPath}/.git/config`,
      FileSystem.readFileToBuffer(`${FIXTURE_ROOT}/git-config`)
    );
    commit();

    cache = new RepoStateCache({ rootDirectory: repoPath, temporaryFolderPath });
    gitCommands = [];
    isRecordingGitCommands = true;
    beforeSpawn = undefined;
    afterSpawn = undefined;
    jest
      .spyOn(Executable, 'spawn')
      .mockImplementation((filename: string, args: string[], options?: IExecutableSpawnOptions) => {
        const gitCommand: IGitCommand = getGitCommand(args, options);
        beforeSpawn?.(gitCommand);
        if (isRecordingGitCommands) {
          gitCommands.push(gitCommand);
        }

        const childProcess: ChildProcess = originalSpawn.call(Executable, filename, args, options);
        afterSpawn?.(gitCommand, childProcess);
        return childProcess;
      });
  });

  afterEach(() => {
    cache.dispose();
    jest.restoreAllMocks();
  });

  it('initializes the fixture with the expected local Git configuration', () => {
    const configuration: Map<string, string> = new Map(
      runGit('config', '--local', '--null', '--list')
        .split('\0')
        .filter((entry: string) => entry)
        .map((entry: string): [string, string] => {
          const separator: number = entry.indexOf('\n');
          return [entry.slice(0, separator), entry.slice(separator + 1)];
        })
    );
    expect(Object.fromEntries(configuration)).toMatchObject({
      'core.bare': 'false',
      'user.name': 'Test',
      'user.email': 'test@example.com',
      'commit.gpgsign': 'false',
      'core.autocrlf': 'false',
      'core.safecrlf': 'false',
      'core.fsmonitor': 'false',
      'core.untrackedcache': 'true',
      'maintenance.auto': 'false'
    });
  });

  it('creates fixture files whose change times are unchanged by reading', () => {
    const filePath: string = `${repoPath}/untracked.txt`;
    for (const content of ['first\n', 'changed\n']) {
      writeFile('untracked.txt', content);
      const { ctimeNs } = fs.statSync(filePath, { bigint: true });
      FileSystem.readFileToBuffer(filePath);
      expect(fs.statSync(filePath, { bigint: true }).ctimeNs).toBe(ctimeNs);
    }
  });

  it('returns the same state as getDetailedRepoStateAsync, and the same object while nothing changes', async () => {
    writeFile('a.txt', 'modified\n');
    writeFile('untracked.txt', 'untracked\n');
    settleFiles();

    const state: IDetailedRepoState = await getStateAsync(['untracked.txt']);
    expect(
      takeGitCommands()
        .map(({ command, usesPrivateIndex }: IGitCommand) => `${command} ${usesPrivateIndex}`)
        .sort()
    ).toEqual(['hash-object false', 'hash-object false', 'ls-files true', 'rev-parse false', 'status true']);
    await expectUncachedStateAsync(state, ['untracked.txt']);
    expect(state.hasUncommittedChanges).toBe(true);

    await expect(getStateAsync(['untracked.txt'])).resolves.toBe(state);
    expect(takeGitCommandNames()).toEqual(['status']);
  });

  it('follows changes to the working tree', async () => {
    let previousState: IDetailedRepoState = await getStateAsync();
    await expectUncachedStateAsync(previousState);
    expect(previousState.hasUncommittedChanges).toBe(false);

    const changes: (() => void)[] = [
      () => writeFile('a.txt', 'modified\n'),
      () => writeFile('a.txt', 'modified again\n'),
      () => writeFile('new.txt', 'new\n'),
      () => FileSystem.deleteFile(path.join(repoPath, 'b.txt'), { throwIfNotExists: true }),
      () => runGit('checkout', '--', 'b.txt'),
      () => FileSystem.deleteFile(path.join(repoPath, 'new.txt'), { throwIfNotExists: true }),
      () => runGit('checkout', '--', 'a.txt')
    ];
    for (const change of changes) {
      change();
      const state: IDetailedRepoState = await getStateAsync();
      await expectUncachedStateAsync(state);
      expect(state).not.toBe(previousState);
      previousState = state;
    }

    expect(previousState.hasUncommittedChanges).toBe(false);
  });

  it('hashes a file that changed recently each time', async () => {
    unsettleFiles();
    writeFile('a.txt', 'modified\n');
    await getStateAsync();
    takeGitCommands();

    // The file may change again without changing its stamp
    await getStateAsync();
    expect(takeGitCommandNames()).toEqual(['hash-object', 'status']);
  });

  it('hashes a settled file only while its stamp changes', async () => {
    settleFiles();
    writeFile('a.txt', 'modified\n');
    writeFile('untracked.txt', 'untracked\n');
    await getStateAsync(['untracked.txt']);
    takeGitCommands();

    await getStateAsync(['untracked.txt']);
    expect(takeGitCommandNames()).toEqual(['status']);

    writeFile('untracked.txt', 'untracked and modified\n');
    const state: IDetailedRepoState = await getStateAsync(['untracked.txt']);
    expect(takeGitCommandNames()).toEqual(['hash-object', 'status']);
    await expectUncachedStateAsync(state, ['untracked.txt']);
  });

  it('hashes a file that changed recently again even when its stamp stays the same', async () => {
    settleFiles();
    writeFile('untracked.txt', 'one\n');
    const filePath: string = path.join(repoPath, 'untracked.txt');
    // Only this file changed recently. Its stamp stays the same when it changes again, as it can when the file
    // changes twice within the granularity of the file times.
    const recentTimeNs: bigint = BigInt(Date.now()) * BigInt(1e6);
    const recentStats: fs.BigIntStats = Object.create(fs.lstatSync(filePath, { bigint: true }), {
      mtimeNs: { value: recentTimeNs },
      ctimeNs: { value: recentTimeNs }
    });
    const lstatAsync: typeof fs.promises.lstat = fs.promises.lstat;
    jest
      .spyOn(fs.promises, 'lstat')
      .mockImplementation(async (lstatPath: fs.PathLike, options?: fs.StatOptions) =>
        lstatPath === filePath ? recentStats : await lstatAsync(lstatPath, options)
      );
    await getStateAsync(['untracked.txt']);

    writeFile('untracked.txt', 'two\n');
    takeGitCommands();
    const state: IDetailedRepoState = await getStateAsync(['untracked.txt']);
    expect(takeGitCommandNames()).toEqual(['hash-object', 'hash-object', 'status']);
    expect(state.files.get('untracked.txt')).toBe(hashText('two\n'));
  });

  it('hashes a file that changed recently again even when only its change time is recent', async () => {
    settleFiles();
    writeFile('untracked.txt', 'one\n');
    const filePath: string = path.join(repoPath, 'untracked.txt');
    // As after a write that put back the modification time of the file. The stamp stays the same when the file
    // changes again within the granularity of the file times.
    const recentTimeNs: bigint = BigInt(Date.now()) * BigInt(1e6);
    const oldTimeNs: bigint = BigInt(originalDateNow() - 100000) * BigInt(1e6);
    const recentStats: fs.BigIntStats = Object.create(fs.lstatSync(filePath, { bigint: true }), {
      mtimeNs: { value: oldTimeNs },
      ctimeNs: { value: recentTimeNs }
    });
    const lstatAsync: typeof fs.promises.lstat = fs.promises.lstat;
    jest
      .spyOn(fs.promises, 'lstat')
      .mockImplementation(async (lstatPath: fs.PathLike, options?: fs.StatOptions) =>
        lstatPath === filePath ? recentStats : await lstatAsync(lstatPath, options)
      );
    await getStateAsync(['untracked.txt']);

    writeFile('untracked.txt', 'two\n');
    takeGitCommands();
    const state: IDetailedRepoState = await getStateAsync(['untracked.txt']);
    expect(takeGitCommandNames()).toEqual(['hash-object', 'hash-object', 'status']);
    expect(state.files.get('untracked.txt')).toBe(hashText('two\n'));
  });

  it('hashes a settled file again when it changes at the same size and its modification time is put back', async () => {
    settleFiles();
    const filePath: string = path.join(repoPath, 'untracked.txt');
    const time: number = Math.floor(originalDateNow() / 1000) - 100;
    writeFile('untracked.txt', 'one\n');
    FileSystem.updateTimes(filePath, { accessedTime: time, modifiedTime: time });
    await getStateAsync(['untracked.txt']);

    // Only the change time of the file reveals the change, since userspace can't set it
    writeFile('untracked.txt', 'two\n');
    FileSystem.updateTimes(filePath, { accessedTime: time, modifiedTime: time });
    takeGitCommands();
    const state: IDetailedRepoState = await getStateAsync(['untracked.txt']);
    expect(takeGitCommandNames()).toEqual(['hash-object', 'status']);
    expect(state.files.get('untracked.txt')).toBe(hashText('two\n'));
  });

  it('copies the index again when the files that it records change', async () => {
    settleFiles();
    const writeFileSpy: jest.SpyInstance = jest.spyOn(fs.promises, 'writeFile');
    await getStateAsync();
    expect(writeFileSpy).toHaveBeenCalledTimes(1);

    writeFile('a.txt', 'modified\n');
    runGit('add', 'a.txt');
    let state: IDetailedRepoState = await getStateAsync();
    expect(takeGitCommandNames()).toContain('ls-files');
    await expectUncachedStateAsync(state);
    expect(writeFileSpy).toHaveBeenCalledTimes(2);

    // Committing doesn't change the files that the index records
    runGit('commit', '--quiet', '-m', 'Modify');
    state = await getStateAsync();
    await expectUncachedStateAsync(state);
    expect(state.hasUncommittedChanges).toBe(false);
    expect(writeFileSpy).toHaveBeenCalledTimes(2);

    runGit('rm', '--cached', '--quiet', 'b.txt');
    state = await getStateAsync();
    await expectUncachedStateAsync(state);
    expect(writeFileSpy).toHaveBeenCalledTimes(3);
  });

  it('follows a checkout between commits that record the same files with the same sizes', async () => {
    settleFiles();
    const firstCommit: string = runGit('rev-parse', 'HEAD').trim();
    writeFile('a.txt', 'A\n');
    commit();
    const secondCommit: string = runGit('rev-parse', 'HEAD').trim();
    let state: IDetailedRepoState = await getStateAsync();
    expect(state.files.get('a.txt')).toBe(hashText('A\n'));

    // The working tree stays clean, so "git status" reports the same output each time. Only the list of the
    // files in the index tells the states apart.
    runGit('reset', '--quiet', '--hard', firstCommit);
    state = await getStateAsync();
    await expectUncachedStateAsync(state);
    expect(state.hasUncommittedChanges).toBe(false);
    expect(state.files.get('a.txt')).toBe(hashText('a\n'));

    runGit('checkout', '--quiet', secondCommit);
    state = await getStateAsync();
    await expectUncachedStateAsync(state);
    expect(state.hasUncommittedChanges).toBe(false);
    expect(state.files.get('a.txt')).toBe(hashText('A\n'));
  });

  it('lists the files in the copy of the index while "git status" refreshes it', async () => {
    await getStateAsync();
    writeFile('a.txt', 'modified\n');
    runGit('add', 'a.txt');
    const events: string[] = [];
    afterSpawn = ({ command }: IGitCommand, childProcess: ChildProcess) => {
      if (command === 'ls-files' || command === 'status') {
        events.push(`start ${command}`);
        childProcess.once('exit', () => events.push(`exit ${command}`));
      }
    };

    const state: IDetailedRepoState = await getStateAsync();
    afterSpawn = undefined;
    await expectUncachedStateAsync(state);
    // Both commands start before either one exits
    expect(events.slice(0, 2).sort()).toEqual(['start ls-files', 'start status']);
    expect(events.slice(2).sort()).toEqual(['exit ls-files', 'exit status']);
  });

  it('keeps the copy of the index when Git only refreshes the index', async () => {
    settleFiles();
    const writeFileSpy: jest.SpyInstance = jest.spyOn(fs.promises, 'writeFile');
    await getStateAsync();

    const indexPath: string = path.join(repoPath, '.git', 'index');
    const indexInode: number = FileSystem.getStatistics(indexPath).ino;
    const time: number = Math.floor(originalDateNow() / 1000) - 100;
    FileSystem.updateTimes(path.join(repoPath, 'a.txt'), { accessedTime: time, modifiedTime: time });
    runGit('status', '--porcelain');
    // Git replaced the index
    expect(FileSystem.getStatistics(indexPath).ino).not.toBe(indexInode);

    takeGitCommands();
    const state: IDetailedRepoState = await getStateAsync();
    expect(takeGitCommandNames()).toEqual(['status']);
    await expectUncachedStateAsync(state);
    expect(writeFileSpy).toHaveBeenCalledTimes(1);
  });

  it('detects a change that the recorded times and size of a file cannot reveal', async () => {
    // Git then compares only the whole seconds of the modification time, and the size
    runGit('config', 'core.trustctime', 'false');
    runGit('config', 'core.checkStat', 'minimal');
    const time: number = Math.floor(originalDateNow() / 1000) - 100;
    const filePath: string = path.join(repoPath, 'a.txt');
    FileSystem.updateTimes(filePath, { accessedTime: time, modifiedTime: time });
    runGit('update-index', '--refresh');
    // The index was saved in the same second as the file changed, so Git must not trust the recorded times
    FileSystem.updateTimes(path.join(repoPath, '.git', 'index'), { accessedTime: time, modifiedTime: time });
    FileSystem.writeFile(filePath, 'A\n');
    FileSystem.updateTimes(filePath, { accessedTime: time, modifiedTime: time });

    const state: IDetailedRepoState = await getStateAsync();
    await expectUncachedStateAsync(state);
    expect(state.files.get('a.txt')).toBe(runGit('hash-object', 'a.txt').trim());
  });

  it('detects a change that the recorded times and size of a file cannot reveal, even where Git trusts them', async () => {
    runGit('config', 'core.trustctime', 'false');
    runGit('config', 'core.checkStat', 'minimal');
    const time: number = Math.floor(originalDateNow() / 1000) - 100;
    const filePath: string = path.join(repoPath, 'a.txt');
    FileSystem.updateTimes(filePath, { accessedTime: time, modifiedTime: time });
    runGit('update-index', '--refresh');
    // The index was saved a second after the file changed, so Git trusts the recorded times and size, and
    // getDetailedRepoStateAsync misses the change. The copy of the index is older.
    FileSystem.updateTimes(path.join(repoPath, '.git', 'index'), {
      accessedTime: time + 1,
      modifiedTime: time + 1
    });
    FileSystem.writeFile(filePath, 'A\n');
    FileSystem.updateTimes(filePath, { accessedTime: time, modifiedTime: time });

    const state: IDetailedRepoState = await getStateAsync();
    expect(state.files.get('a.txt')).toBe(runGit('hash-object', 'a.txt').trim());
  });

  // Git for Windows reports the creation time of a file as its change time, and an edit in place keeps that, so
  // no Git setting can reveal this kind of edit there. The other platforms report the real change time.
  const itWithChangeTime: jest.It = process.platform === 'win32' ? it.skip : it;
  itWithChangeTime(
    'detects a change that the recorded times and size of a file cannot reveal, after the copy of the index has recorded the file',
    async () => {
      // Git then compares only the whole seconds of the modification time, and the size
      runGit('config', 'core.trustctime', 'false');
      runGit('config', 'core.checkStat', 'minimal');
      const time: number = Math.floor(originalDateNow() / 1000) - 100;
      const filePath: string = path.join(repoPath, 'a.txt');
      FileSystem.updateTimes(filePath, { accessedTime: time, modifiedTime: time });
      runGit('update-index', '--refresh');
      // The first "git status" records the settled file in the copy of the index
      const initialState: IDetailedRepoState = await getStateAsync();
      expect(initialState.files.get('a.txt')).toBe(runGit('hash-object', 'a.txt').trim());

      // Only the change time of the file reveals this change, and Git compares it in whole seconds. The kernel
      // stamps it from a clock that can lag Date.now(), so repeat the edit until the stamp itself is in a later
      // second than the one that the copy of the index recorded.
      const recordedChangeTime: number = Math.floor(fs.statSync(filePath).ctimeMs / 1000);
      for (let attempt: number = 0; ; attempt++) {
        FileSystem.writeFile(filePath, 'A\n');
        FileSystem.updateTimes(filePath, { accessedTime: time, modifiedTime: time });
        if (Math.floor(fs.statSync(filePath).ctimeMs / 1000) > recordedChangeTime) {
          break;
        }
        if (attempt >= 100) {
          throw new Error('The change time of the file did not move to a later second');
        }
        await new Promise<void>((resolve) => setTimeout(resolve, 50));
      }

      const state: IDetailedRepoState = await getStateAsync();
      expect(state.files.get('a.txt')).toBe(runGit('hash-object', 'a.txt').trim());
    }
  );

  it('copies the index again when the recorded size of a file changes', async () => {
    settleFiles();
    runGit('config', 'core.autocrlf', 'true');
    const additionalPaths: string[] = ['b.txt'];
    await getStateAsync(additionalPaths);
    writeFile('a.txt', 'modified\n');
    await expectUncachedStateAsync(await getStateAsync(additionalPaths), additionalPaths);
    const writeFileSpy: jest.SpyInstance = jest.spyOn(fs.promises, 'writeFile');

    // Git writes the file with other line endings, and records its new size in the index but not in the copy
    runGit('checkout', '--', 'a.txt');
    takeGitCommands();
    const state: IDetailedRepoState = await getStateAsync(additionalPaths);
    await expectUncachedStateAsync(state, additionalPaths);
    expect(state.hasUncommittedChanges).toBe(false);
    expect(writeFileSpy).toHaveBeenCalledTimes(1);
    // The files that the index records didn't change, so the list of files and the hashes are reused
    expect(takeGitCommandNames()).toEqual(['status']);
  });

  it('copies the index again when the configuration of the repository changes', async () => {
    settleFiles();
    runGit('config', 'core.autocrlf', 'true');
    // Git writes the file with CRLF line endings
    FileSystem.deleteFile(path.join(repoPath, 'a.txt'), { throwIfNotExists: true });
    runGit('checkout', '--', 'a.txt');
    await getStateAsync();
    // Git refreshes the recorded times of the file in the copy of the index, but not in the index
    touchSettledFile('a.txt');
    let state: IDetailedRepoState = await getStateAsync();
    await expectUncachedStateAsync(state);
    expect(state.hasUncommittedChanges).toBe(false);
    const writeFileSpy: jest.SpyInstance = jest.spyOn(fs.promises, 'writeFile');

    // Git no longer converts the line endings, so the file no longer matches the index
    runGit('config', 'core.autocrlf', 'false');
    takeGitCommands();
    state = await getStateAsync();
    await expectUncachedStateAsync(state);
    expect(state.files.get('a.txt')).toBe(hashText('a\r\n'));
    expect(writeFileSpy).toHaveBeenCalledTimes(1);
    expect(takeGitCommandNames()).toEqual(['hash-object', 'status']);
  });

  it('copies the index again on each call while the configuration of the repository may still change', async () => {
    runGit('config', 'core.autocrlf', 'true');
    // Git writes the file with CRLF line endings
    FileSystem.deleteFile(path.join(repoPath, 'a.txt'), { throwIfNotExists: true });
    runGit('checkout', '--', 'a.txt');
    // Git refreshes the recorded times of the file in the copy of the index, but not in the index
    touchSettledFile('a.txt');
    // The configuration may change again without changing its stamp
    unsettleFiles();
    const writeFileSpy: jest.SpyInstance = jest.spyOn(fs.promises, 'writeFile');
    let state: IDetailedRepoState = await getStateAsync();
    await expectUncachedStateAsync(state);
    expect(state.files.get('a.txt')).toBe(hashText('a\n'));
    expect(writeFileSpy).toHaveBeenCalledTimes(1);

    const changes: [string, string][] = [
      ['false', 'a\r\n'],
      ['true', 'a\n']
    ];
    for (const [autocrlf, content] of changes) {
      runGit('config', 'core.autocrlf', autocrlf);
      state = await getStateAsync();
      await expectUncachedStateAsync(state);
      expect(state.files.get('a.txt')).toBe(hashText(content));
    }

    expect(writeFileSpy).toHaveBeenCalledTimes(3);
  });

  it('copies the index again when a .gitattributes file changes, after computing the state without the cache', async () => {
    settleFiles();
    writeFile('crlf.txt', 'a\r\n');
    commit();
    await getStateAsync();
    // Git refreshes the recorded times of the file in the copy of the index, but not in the index
    touchSettledFile('crlf.txt');
    await getStateAsync();
    const writeFileSpy: jest.SpyInstance = jest.spyOn(fs.promises, 'writeFile');

    // Git now converts the line endings of the file, so it no longer matches the index
    writeFile('.gitattributes', '*.txt text eol=lf\n');
    let state: IDetailedRepoState = await getStateAsync();
    await expectUncachedStateAsync(state);
    expect(state.files.get('crlf.txt')).toBe(hashText('a\n'));
    expect(writeFileSpy).not.toHaveBeenCalled();

    takeGitCommands();
    state = await getStateAsync();
    await expectUncachedStateAsync(state);
    expect(writeFileSpy).toHaveBeenCalledTimes(1);
    expect(takeGitCommandNames()).toEqual(['hash-object', 'status']);
  });

  it('copies the index again when a .gitattributes file in a folder that contains the filter changes', async () => {
    settleFiles();
    writeFile('sub/.gitattributes', '*.txt -text\n');
    writeFile('sub/dir/crlf.txt', 'a\r\n');
    writeFile('sub/dir/modified.txt', 'm\n');
    commit();
    const filterPath: string[] = ['sub/dir'];
    await getStateAsync([], filterPath);
    // Git refreshes the recorded times of the file in the copy of the index, but not in the index
    touchSettledFile('sub/dir/crlf.txt');
    writeFile('sub/dir/modified.txt', 'modified\r\n');
    let state: IDetailedRepoState = await getStateAsync([], filterPath);
    await expectUncachedStateAsync(state, [], filterPath);

    // "git status" doesn't list the file, which is outside the filter
    writeFile('sub/.gitattributes', '*.txt text eol=lf\n');
    state = await getStateAsync([], filterPath);
    await expectUncachedStateAsync(state, [], filterPath);
    expect(state.files.get('sub/dir/crlf.txt')).toBe(hashText('a\n'));
    expect(state.files.get('sub/dir/modified.txt')).toBe(hashText('modified\n'));

    takeGitCommands();
    state = await getStateAsync([], filterPath);
    await expectUncachedStateAsync(state, [], filterPath);
    expect(takeUsesPrivateIndex()).toBe(true);
  });

  it.each([
    ['--assume-unchanged', '.gitattributes', 2],
    ['--assume-unchanged', 'dir/.gitattributes', 2],
    ['--assume-unchanged', 'dir/.gitattributes', 4],
    ['--skip-worktree', '.gitattributes', 3],
    ['--skip-worktree', 'dir/.gitattributes', 3],
    ['--skip-worktree', 'dir/.gitattributes', 4]
  ])(
    'copies the index again when a .gitattributes file that the index marks %s changes (%s, index version %i)',
    async (flag: string, attributesPath: string, indexVersion: number) => {
      settleFiles();
      writeFile('dir/crlf.txt', 'a\r\n');
      writeFile(attributesPath, '# No attributes\n');
      commit();
      runGit('update-index', flag, '--', attributesPath);
      runGit('update-index', `--index-version=${indexVersion}`);
      expect(FileSystem.readFileToBuffer(path.join(repoPath, '.git', 'index')).readUInt32BE(4)).toBe(
        indexVersion
      );
      await getStateAsync();
      // Git refreshes the recorded times of the file in the copy of the index, but not in the index
      touchSettledFile('dir/crlf.txt');
      await getStateAsync();
      takeGitCommands();
      await getStateAsync();
      expect(takeGitCommandNames()).toEqual(['status']);

      // "git status" doesn't list the attributes file, since Git doesn't examine it. Git now converts the line
      // endings of the other file, so it no longer matches the index.
      writeFile(attributesPath, '*.txt text eol=lf\n');
      let state: IDetailedRepoState = await getStateAsync();
      await expectUncachedStateAsync(state);
      expect(state.files.get('dir/crlf.txt')).toBe(hashText('a\n'));

      takeGitCommands();
      state = await getStateAsync();
      await expectUncachedStateAsync(state);
      expect(takeUsesPrivateIndex()).toBe(true);
    }
  );

  it('copies the index again when a .gitattributes file within the filter that the index marks --skip-worktree changes', async () => {
    settleFiles();
    writeFile('sub/dir/crlf.txt', 'a\r\n');
    writeFile('sub/dir/.gitattributes', '# No attributes\n');
    commit();
    runGit('update-index', '--skip-worktree', '--', 'sub/dir/.gitattributes');
    const filterPath: string[] = ['sub'];
    await getStateAsync([], filterPath);
    touchSettledFile('sub/dir/crlf.txt');
    await getStateAsync([], filterPath);

    // The attributes file is neither listed by "git status" nor in a folder that contains the filter
    writeFile('sub/dir/.gitattributes', '*.txt text eol=lf\n');
    const state: IDetailedRepoState = await getStateAsync([], filterPath);
    await expectUncachedStateAsync(state, [], filterPath);
    expect(state.files.get('sub/dir/crlf.txt')).toBe(hashText('a\n'));
  });

  it('copies the index again when the filter changes, instead of computing the state without the cache', async () => {
    settleFiles();
    writeFile('dir/crlf.txt', 'a\r\n');
    commit();
    await getStateAsync();
    touchSettledFile('dir/crlf.txt');
    await getStateAsync();
    const writeFileSpy: jest.SpyInstance = jest.spyOn(fs.promises, 'writeFile');

    // An untracked file outside the filter, which "git status" doesn't list
    writeFile('.gitattributes', '*.txt text eol=lf\n');
    const state: IDetailedRepoState = await getStateAsync([], ['dir']);
    await expectUncachedStateAsync(state, [], ['dir']);
    expect(state.files.get('dir/crlf.txt')).toBe(hashText('a\n'));
    expect(writeFileSpy).toHaveBeenCalledTimes(1);
  });

  it('hashes a file again when an ignored .gitattributes file in a folder that contains it changes', async () => {
    settleFiles();
    writeFile('.gitignore', 'ignored/\n');
    commit();
    writeFile('ignored/dir/crlf.txt', 'a\r\n');
    const additionalPaths: string[] = ['ignored/dir/crlf.txt'];
    let state: IDetailedRepoState = await getStateAsync(additionalPaths);
    await expectUncachedStateAsync(state, additionalPaths);
    expect(state.files.get('ignored/dir/crlf.txt')).toBe(hashText('a\r\n'));

    // "git status" doesn't list the ignored file
    writeFile('ignored/.gitattributes', '*.txt text eol=lf\n');
    takeGitCommands();
    state = await getStateAsync(additionalPaths);
    await expectUncachedStateAsync(state, additionalPaths);
    expect(state.files.get('ignored/dir/crlf.txt')).toBe(hashText('a\n'));
    expect(takeGitCommandNames()).toEqual(['hash-object', 'status']);

    await getStateAsync(additionalPaths);
    expect(takeGitCommandNames()).toEqual(['status']);
  });

  it('hashes a file each time while a .gitattributes file in a folder that contains it may still change', async () => {
    settleFiles();
    writeFile('.gitignore', 'ignored/\n');
    writeFile('.gitattributes', '*.txt -text\n');
    commit();
    writeFile('ignored/crlf.txt', 'a\r\n');
    // The attributes file changes after the calls start, but "git status" doesn't list it
    const time: number = Math.floor(originalDateNow() / 1000) + 60;
    FileSystem.updateTimes(path.join(repoPath, '.gitattributes'), { accessedTime: time, modifiedTime: time });
    const additionalPaths: string[] = ['ignored/crlf.txt'];
    await getStateAsync(additionalPaths);
    takeGitCommands();

    await getStateAsync(additionalPaths);
    expect(takeGitCommandNames()).toEqual(['hash-object', 'status']);
  });

  it('hashes files again when a modified .gitattributes file changes', async () => {
    settleFiles();
    writeFile('.gitattributes', '# No attributes\n');
    // "git status" doesn't report an ignored file, so only the additional files include it
    writeFile('.gitignore', 'ignored.txt\n');
    commit();
    writeFile('a.txt', 'modified\r\n');
    writeFile('untracked.txt', 'untracked\r\n');
    writeFile('ignored.txt', 'ignored\r\n');
    const additionalPaths: string[] = ['untracked.txt', 'ignored.txt'];
    await expectUncachedStateAsync(await getStateAsync(additionalPaths), additionalPaths);

    writeFile('.gitattributes', '*.txt text eol=lf\n');
    let state: IDetailedRepoState = await getStateAsync(additionalPaths);
    await expectUncachedStateAsync(state, additionalPaths);
    expect(state.files.get('a.txt')).toBe(hashText('modified\n'));
    expect(state.files.get('ignored.txt')).toBe(hashText('ignored\n'));

    runGit('checkout', '--', '.gitattributes');
    state = await getStateAsync(additionalPaths);
    await expectUncachedStateAsync(state, additionalPaths);
    expect(state.files.get('a.txt')).toBe(hashText('modified\r\n'));
    expect(state.files.get('ignored.txt')).toBe(hashText('ignored\r\n'));
  });

  it('hashes files again when the configuration of the repository changes', async () => {
    settleFiles();
    writeFile('a.txt', 'modified\r\n');
    let state: IDetailedRepoState = await getStateAsync();
    await expectUncachedStateAsync(state);
    expect(state.files.get('a.txt')).toBe(hashText('modified\r\n'));

    runGit('config', 'core.autocrlf', 'true');
    state = await getStateAsync();
    await expectUncachedStateAsync(state);
    expect(state.files.get('a.txt')).toBe(hashText('modified\n'));
  });

  it('reuses the copy of the index and the hashes when Git rewrites its configuration with the same content', async () => {
    settleFiles();
    writeFile('a.txt', 'modified\n');
    await getStateAsync();
    const configurationPath: string = path.join(repoPath, '.git', 'config');
    const { ino } = FileSystem.getStatistics(configurationPath);
    const writeFileSpy: jest.SpyInstance = jest.spyOn(fs.promises, 'writeFile');

    // Git writes a new file with the same content when it deletes a branch that has no configuration
    runGit('branch', 'other');
    runGit('branch', '-D', 'other');
    expect(FileSystem.getStatistics(configurationPath).ino).not.toBe(ino);
    takeGitCommands();
    const state: IDetailedRepoState = await getStateAsync();
    await expectUncachedStateAsync(state);
    expect(writeFileSpy).not.toHaveBeenCalled();
    expect(takeGitCommandNames()).toEqual(['status']);
  });

  it('reuses the copy of the index when a missing configuration file is created empty', async () => {
    settleFiles();
    writeFile('a.txt', 'modified\n');
    await getStateAsync();
    const writeFileSpy: jest.SpyInstance = jest.spyOn(fs.promises, 'writeFile');

    // Git reads a missing file as an empty one
    writeFile('.git/info/attributes', '');
    takeGitCommands();
    const state: IDetailedRepoState = await getStateAsync();
    await expectUncachedStateAsync(state);
    expect(writeFileSpy).not.toHaveBeenCalled();
    expect(takeGitCommandNames()).toEqual(['status']);
  });

  it('reads a configuration file that cannot be read as an empty one, as Git does', async () => {
    settleFiles();
    writeFile('a.txt', 'modified\n');
    // Git ignores a folder in place of the file
    const attributesPath: string = path.join(repoPath, '.git', 'info', 'attributes');
    FileSystem.ensureFolder(attributesPath);
    await getStateAsync();
    const writeFileSpy: jest.SpyInstance = jest.spyOn(fs.promises, 'writeFile');
    takeGitCommands();
    await expectUncachedStateAsync(await getStateAsync());
    expect(writeFileSpy).not.toHaveBeenCalled();
    expect(takeGitCommandNames()).toEqual(['status']);

    fs.rmdirSync(attributesPath);
    writeFile('.git/info/attributes', '');
    await expectUncachedStateAsync(await getStateAsync());
    expect(writeFileSpy).not.toHaveBeenCalled();
    expect(takeGitCommandNames()).toEqual(['status']);
  });

  it('hashes files again when a configuration file changes during a call, even if it changes back', async () => {
    settleFiles();
    writeFile('a.txt', 'modified\r\n');
    await getStateAsync();
    const configurationPath: string = path.join(repoPath, '.git', 'config');
    const configuration: Buffer = FileSystem.readFileToBuffer(configurationPath);
    // The next call hashes the file under another configuration, which is gone again when the call ends
    writeFile('a.txt', 'changed\r\n');
    beforeSpawn = ({ command }: IGitCommand) => {
      if (command === 'hash-object') {
        runGit('config', 'core.autocrlf', 'true');
      }
    };
    afterSpawn = ({ command }: IGitCommand, childProcess: ChildProcess) => {
      if (command === 'hash-object') {
        childProcess.once('exit', () => FileSystem.writeFile(configurationPath, configuration));
      }
    };
    let state: IDetailedRepoState = await getStateAsync();
    expect(state.files.get('a.txt')).toBe(hashText('changed\n'));
    expect(FileSystem.readFileToBuffer(configurationPath)).toEqual(configuration);

    beforeSpawn = undefined;
    afterSpawn = undefined;
    const writeFileSpy: jest.SpyInstance = jest.spyOn(fs.promises, 'writeFile');
    takeGitCommands();
    state = await getStateAsync();
    await expectUncachedStateAsync(state);
    expect(state.files.get('a.txt')).toBe(hashText('changed\r\n'));
    expect(writeFileSpy).toHaveBeenCalledTimes(1);
    expect(takeGitCommandNames()).toEqual(['hash-object', 'status']);
  });

  it('copies the index again after a call that started while a configuration file could change unseen', async () => {
    const configurationPath: string = path.join(repoPath, '.git', 'config');
    const changeTimeMs: number = Number(
      fs.statSync(configurationPath, { bigint: true }).ctimeNs / BigInt(1e6)
    );
    // A write right after the last change might not change the stamp of the file
    const dateNowSpy: jest.SpyInstance = jest.spyOn(Date, 'now').mockReturnValue(changeTimeMs + 50);
    await getStateAsync();
    const writeFileSpy: jest.SpyInstance = jest.spyOn(fs.promises, 'writeFile');
    await expectUncachedStateAsync(await getStateAsync());
    expect(writeFileSpy).toHaveBeenCalledTimes(1);

    // Any later write changes the stamp, so the call after the next one reuses the copy
    dateNowSpy.mockReturnValue(changeTimeMs + 5000);
    await getStateAsync();
    expect(writeFileSpy).toHaveBeenCalledTimes(2);
    await expectUncachedStateAsync(await getStateAsync());
    expect(writeFileSpy).toHaveBeenCalledTimes(2);
  });

  it('reads the index again while its stamp may still change', async () => {
    settleFiles();
    const summarizeSpy: jest.SpyInstance = jest.spyOn(GitIndexFile, 'summarizeGitIndex');
    // The index changes after the calls start, but the configuration doesn't
    const indexPath: string = path.join(repoPath, '.git', 'index');
    const futureTime: number = Math.floor(originalDateNow() / 1000) + 60;
    FileSystem.updateTimes(indexPath, { accessedTime: futureTime, modifiedTime: futureTime });
    await getStateAsync();
    await getStateAsync();
    expect(summarizeSpy).toHaveBeenCalledTimes(2);

    const pastTime: number = Math.floor(originalDateNow() / 1000) - 100;
    FileSystem.updateTimes(indexPath, { accessedTime: pastTime, modifiedTime: pastTime });
    await getStateAsync();
    expect(summarizeSpy).toHaveBeenCalledTimes(3);
    await getStateAsync();
    expect(summarizeSpy).toHaveBeenCalledTimes(3);
  });

  it('reuses the hashes of files when the files that the index records change', async () => {
    settleFiles();
    const additionalPaths: string[] = ['b.txt'];
    writeFile('a.txt', 'modified\n');
    await getStateAsync(additionalPaths);

    runGit('add', 'a.txt');
    takeGitCommands();
    const state: IDetailedRepoState = await getStateAsync(additionalPaths);
    await expectUncachedStateAsync(state, additionalPaths);
    // "git status" still lists the staged file
    expect(takeGitCommandNames()).toEqual(['ls-files', 'status']);
  });

  it('reuses the hash of a file when only the index has the .gitattributes file that applies to it', async () => {
    settleFiles();
    writeFile('.gitignore', 'ignored/\n');
    writeFile('.gitattributes', '*.txt -text\n');
    commit();
    writeFile('ignored/crlf.txt', 'a\r\n');
    FileSystem.deleteFile(path.join(repoPath, '.gitattributes'), { throwIfNotExists: true });
    const additionalPaths: string[] = ['ignored/crlf.txt'];
    await getStateAsync(additionalPaths);

    // "git status" uses the version in the index in place of the missing file, but "git hash-object" doesn't
    writeFile('attributes.tmp', '*.txt text eol=lf\n');
    const objectId: string = runGit('hash-object', '-w', 'attributes.tmp').trim();
    FileSystem.deleteFile(path.join(repoPath, 'attributes.tmp'), { throwIfNotExists: true });
    runGit('update-index', '--cacheinfo', `100644,${objectId},.gitattributes`);
    takeGitCommands();
    const state: IDetailedRepoState = await getStateAsync(additionalPaths);
    await expectUncachedStateAsync(state, additionalPaths);
    expect(state.files.get('ignored/crlf.txt')).toBe(hashText('a\r\n'));
    expect(takeGitCommandNames()).toEqual(['ls-files', 'status']);
  });

  it('copies the index again when its copy is deleted or emptied', async () => {
    const writeFileSpy: jest.SpyInstance = jest.spyOn(fs.promises, 'writeFile');
    settleFiles();
    writeFile('a.txt', 'modified\n');
    await getStateAsync();
    await getStateAsync();

    FileSystem.deleteFile(getPrivateIndexPath(), { throwIfNotExists: true });
    await expectUncachedStateAsync(await getStateAsync());
    expect(writeFileSpy).toHaveBeenCalledTimes(2);

    runGit('rm', '--cached', '--quiet', '-r', '.');
    FileSystem.copyFile({
      sourcePath: path.join(repoPath, '.git', 'index'),
      destinationPath: getPrivateIndexPath()
    });
    runGit('reset', '--quiet');
    await expectUncachedStateAsync(await getStateAsync());
    expect(writeFileSpy).toHaveBeenCalledTimes(3);
  });

  it('copies the index to a new folder when its folder is deleted', async () => {
    await getStateAsync();
    fs.rmSync(path.dirname(getPrivateIndexPath()), { recursive: true });

    takeGitCommands();
    await expectUncachedStateAsync(await getStateAsync());
    expect(takeUsesPrivateIndex()).toBe(false);
    await expectUncachedStateAsync(await getStateAsync());
    expect(takeUsesPrivateIndex()).toBe(true);
    expect(FileSystem.readFolderItemNames(temporaryFolderPath)).toHaveLength(1);
  });

  it('creates the temporary folder', async () => {
    fs.rmSync(temporaryFolderPath, { recursive: true });
    await getStateAsync();
    expect(takeUsesPrivateIndex()).toBe(true);
    expect(FileSystem.readFolderItemNames(temporaryFolderPath)).toHaveLength(1);
  });

  it('resolves a relative temporary folder path against the current working directory, since Git runs in the repository', async () => {
    // A file that Git takes from the index, since it isn't on disk
    runGit('update-index', '--assume-unchanged', 'b.txt');
    FileSystem.deleteFile(path.join(repoPath, 'b.txt'), { throwIfNotExists: true });
    // The temp folder of the package is under the current working directory, and the repository isn't
    const packageTemporaryFolderPath: string = path.resolve(__dirname, '../../temp/test/RepoStateCache');
    FileSystem.ensureFolder(packageTemporaryFolderPath);
    const absoluteFolderPath: string = fs.mkdtempSync(path.join(packageTemporaryFolderPath, 'relative-'));
    const relativeFolderPath: string = path.relative(process.cwd(), absoluteFolderPath);
    expect(path.isAbsolute(relativeFolderPath)).toBe(false);

    const relativeCache: RepoStateCache = new RepoStateCache({
      rootDirectory: repoPath,
      temporaryFolderPath: relativeFolderPath
    });
    try {
      const state: IDetailedRepoState = await relativeCache.getDetailedRepoStateAsync();
      expect(takeUsesPrivateIndex()).toBe(true);
      expect(FileSystem.readFolderItemNames(absoluteFolderPath)).toHaveLength(1);
      // Only the copy of the index records the file that isn't on disk
      expect(state.files.has('b.txt')).toBe(true);
      expect(state.hasUncommittedChanges).toBe(false);
      await expectUncachedStateAsync(state);
    } finally {
      relativeCache.dispose();
      fs.rmSync(absoluteFolderPath, { recursive: true, force: true });
    }
  });

  it('falls back to getDetailedRepoStateAsync when the copy of the index disappears while Git reads it', async () => {
    await getStateAsync();
    let isPrivateIndexDeleted: boolean = false;
    beforeSpawn = ({ command, usesPrivateIndex }: IGitCommand) => {
      if (command === 'status' && usesPrivateIndex && !isPrivateIndexDeleted) {
        isPrivateIndexDeleted = true;
        fs.rmSync(getPrivateIndexPath());
      }
    };

    await expectUncachedStateAsync(await getStateAsync());
    expect(isPrivateIndexDeleted).toBe(true);
    takeGitCommands();
    await expectUncachedStateAsync(await getStateAsync());
    expect(takeUsesPrivateIndex()).toBe(true);
  });

  it('removes a lock file that an interrupted "git status" left behind', async () => {
    await getStateAsync();
    const privateIndexContent: Buffer = FileSystem.readFileToBuffer(getPrivateIndexPath());
    const lockPath: string = `${getPrivateIndexPath()}.lock`;
    FileSystem.writeFile(lockPath, '');
    touchSettledFile('a.txt');

    await expectUncachedStateAsync(await getStateAsync());
    expect(FileSystem.exists(lockPath)).toBe(false);
    expect(FileSystem.readFileToBuffer(getPrivateIndexPath())).not.toEqual(privateIndexContent);
  });

  it('starts "git status" before it examines the additional files', async () => {
    const additionalPaths: string[] = ['b.txt', 'dir/c.txt'];
    await getStateAsync(additionalPaths);
    const lstatSpy: jest.SpyInstance = jest.spyOn(fs.promises, 'lstat');
    let lstatCallCountAtStatus: number | undefined;
    beforeSpawn = ({ command, usesPrivateIndex }: IGitCommand) => {
      if (command === 'status' && usesPrivateIndex) {
        lstatCallCountAtStatus = lstatSpy.mock.calls.length;
      }
    };

    const state: IDetailedRepoState = await getStateAsync(additionalPaths);
    expect(lstatCallCountAtStatus).toBe(0);
    expect(lstatSpy).toHaveBeenCalledTimes(additionalPaths.length);
    await expectUncachedStateAsync(state, additionalPaths);
  });

  it('lets "git status" save the copy of the index when the environment disables optional locks', async () => {
    const optionalLocks: string | undefined = process.env.GIT_OPTIONAL_LOCKS;
    process.env.GIT_OPTIONAL_LOCKS = '0';
    try {
      await getStateAsync();
      const privateIndexContent: Buffer = FileSystem.readFileToBuffer(getPrivateIndexPath());
      touchSettledFile('a.txt');

      await expectUncachedStateAsync(await getStateAsync());
      expect(FileSystem.readFileToBuffer(getPrivateIndexPath())).not.toEqual(privateIndexContent);
    } finally {
      if (optionalLocks === undefined) {
        delete process.env.GIT_OPTIONAL_LOCKS;
      } else {
        process.env.GIT_OPTIONAL_LOCKS = optionalLocks;
      }
    }
  });

  it('limits the state to the filter', async () => {
    settleFiles();
    writeFile('dir/d.txt', 'd\n');
    writeFile('e.txt', 'e\n');
    const state: IDetailedRepoState = await getStateAsync([], ['dir/']);
    takeGitCommands();
    await expectUncachedStateAsync(state, [], ['dir/']);
    expect(Array.from(state.files.keys())).toEqual(['dir/c.txt', 'dir/d.txt']);

    await expect(getStateAsync([], ['dir/'])).resolves.toBe(state);
    expect(takeGitCommandNames()).toEqual(['status']);

    // The files outside the filter
    await expectUncachedStateAsync(await getStateAsync());
    expect(takeGitCommandNames()).toEqual(['hash-object', 'ls-files', 'status']);

    await expectUncachedStateAsync(await getStateAsync([], ['dir/']), [], ['dir/']);
    expect(takeGitCommandNames()).toEqual(['ls-files', 'status']);
  });

  it('computes the state of a repository without an index', async () => {
    FileSystem.deleteFile(path.join(repoPath, '.git', 'index'), { throwIfNotExists: true });
    let state: IDetailedRepoState = await getStateAsync();
    expect(takeUsesPrivateIndex()).toBe(false);
    await expectUncachedStateAsync(state);

    runGit('reset', '--quiet');
    state = await getStateAsync();
    expect(takeUsesPrivateIndex()).toBe(true);
    await expectUncachedStateAsync(state);
  });

  it('stops using the cache for a split index', async () => {
    await getStateAsync();
    runGit('update-index', '--split-index');
    writeFile('a.txt', 'modified\n');
    await expectUncachedStateAsync(await getStateAsync());
    expect(FileSystem.readFolderItemNames(temporaryFolderPath)).toEqual([]);

    runGit('update-index', '--no-split-index');
    takeGitCommands();
    const state: IDetailedRepoState = await getStateAsync();
    expect(takeUsesPrivateIndex()).toBe(false);
    await expectUncachedStateAsync(state);
  });

  it('stops using the cache for a repository with submodules', async () => {
    const submodulePath: string = fs.mkdtempSync(`${TEST_ROOT}/submodule-`);
    execFileSync('git', ['init', '--quiet'], { cwd: submodulePath, env: getGitEnvironment() });
    FileSystem.writeFile(`${submodulePath}/inner.txt`, 'inner\n');
    execFileSync('git', ['-c', 'core.autocrlf=false', 'add', '--all'], {
      cwd: submodulePath,
      env: getGitEnvironment()
    });
    execFileSync(
      'git',
      ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '--quiet', '-m', 'Inner'],
      { cwd: submodulePath, env: getGitEnvironment() }
    );
    runGit('-c', 'protocol.file.allow=always', 'submodule', '--quiet', 'add', submodulePath, 'sub');
    commit();

    const state: IDetailedRepoState = await getStateAsync();
    await expectUncachedStateAsync(state);
    expect(state.hasSubmodules).toBe(true);
    expect(state.files.has('sub/inner.txt')).toBe(true);
    expect(FileSystem.readFolderItemNames(temporaryFolderPath)).toEqual([]);
  });

  it('falls back to getDetailedRepoStateAsync when it fails, and stops after repeated failures', async () => {
    // Read the index on every call
    unsettleFiles();
    const summarizeSpy: jest.SpyInstance = jest
      .spyOn(GitIndexFile, 'summarizeGitIndex')
      .mockImplementation(() => {
        throw new Error('Test failure');
      });
    writeFile('a.txt', 'modified\n');
    await expectUncachedStateAsync(await getStateAsync());
    await expectUncachedStateAsync(await getStateAsync());

    // A success resets the count
    summarizeSpy.mockRestore();
    await getStateAsync();
    jest.spyOn(GitIndexFile, 'summarizeGitIndex').mockImplementation(() => {
      throw new Error('Test failure');
    });
    await expectUncachedStateAsync(await getStateAsync());
    await expectUncachedStateAsync(await getStateAsync());
    await expectUncachedStateAsync(await getStateAsync());
    expect(GitIndexFile.summarizeGitIndex).toHaveBeenCalledTimes(3);

    await expectUncachedStateAsync(await getStateAsync());
    expect(GitIndexFile.summarizeGitIndex).toHaveBeenCalledTimes(3);
    expect(FileSystem.readFolderItemNames(temporaryFolderPath)).toEqual([]);
  });

  it('reports the error of getDetailedRepoStateAsync, without counting it as a failure of the cache', async () => {
    const expectedError: Error = await getDetailedRepoStateAsync(repoPath, ['missing.txt']).then(
      () => new Error('Expected an error'),
      (error: Error) => error
    );
    expect(expectedError.message).toMatch(/^git hash-object exited with code/);

    for (let i: number = 0; i < 4; i++) {
      await expect(getStateAsync(['missing.txt'])).rejects.toThrow(expectedError.message);
    }

    takeGitCommands();
    await getStateAsync();
    expect(takeUsesPrivateIndex()).toBe(true);
  });

  it('computes the state without the cache after it is disposed', async () => {
    const exitListenerCount: number = process.listenerCount('exit');
    await getStateAsync();
    expect(FileSystem.readFolderItemNames(temporaryFolderPath)).toHaveLength(1);
    expect(process.listenerCount('exit')).toBe(exitListenerCount + 1);

    cache.dispose();
    expect(FileSystem.readFolderItemNames(temporaryFolderPath)).toEqual([]);
    expect(process.listenerCount('exit')).toBe(exitListenerCount);

    takeGitCommands();
    const state: IDetailedRepoState = await getStateAsync();
    expect(takeUsesPrivateIndex()).toBe(false);
    await expectUncachedStateAsync(state);
  });

  it('shares one exit listener between caches', async () => {
    const exitListeners: NodeJS.ExitListener[] = process.listeners('exit');
    const otherCache: RepoStateCache = new RepoStateCache({ rootDirectory: repoPath, temporaryFolderPath });
    try {
      await getStateAsync();
      await otherCache.getDetailedRepoStateAsync();
      expect(FileSystem.readFolderItemNames(temporaryFolderPath)).toHaveLength(2);
      const addedExitListeners: NodeJS.ExitListener[] = process
        .listeners('exit')
        .filter((listener: NodeJS.ExitListener) => !exitListeners.includes(listener));
      expect(addedExitListeners).toHaveLength(1);

      addedExitListeners[0](0);
      expect(FileSystem.readFolderItemNames(temporaryFolderPath)).toEqual([]);

      cache.dispose();
      expect(process.listenerCount('exit')).toBe(exitListeners.length + 1);
    } finally {
      otherCache.dispose();
    }

    expect(process.listenerCount('exit')).toBe(exitListeners.length);
  });

  it('runs one call at a time', async () => {
    writeFile('a.txt', 'modified\n');
    const states: IDetailedRepoState[] = await Promise.all([
      getStateAsync(),
      getStateAsync(),
      getStateAsync()
    ]);
    await expectUncachedStateAsync(states[0]);
    expect(states[1]).toBe(states[0]);
    expect(states[2]).toBe(states[0]);
  });

  if (process.platform !== 'win32') {
    it('removes a symbolic link that was replaced by a file', async () => {
      fs.symlinkSync('a.txt', path.join(repoPath, 'link'));
      commit();
      let state: IDetailedRepoState = await getStateAsync();
      await expectUncachedStateAsync(state);
      expect(state.symlinks.has('link')).toBe(true);

      FileSystem.deleteFile(path.join(repoPath, 'link'), { throwIfNotExists: true });
      writeFile('link', 'not a link\n');
      state = await getStateAsync();
      await expectUncachedStateAsync(state);
      expect(state.symlinks.has('link')).toBe(false);
    });
  }

  describe('when the index records the same paths as the copy', () => {
    // "git status" keeps no untracked cache on Windows, so no copy keeps that of the previous copy there
    const itUnlessWindows: jest.It = process.platform === 'win32' ? it.skip : it;

    // Git doesn't trust the recorded times of a folder that changed in the same second as the index was saved
    function settleFolders(...relativePaths: string[]): void {
      const time: number = Math.floor(originalDateNow() / 1000) - 100;
      for (const relativePath of relativePaths) {
        FileSystem.updateTimes(path.join(repoPath, relativePath), { accessedTime: time, modifiedTime: time });
      }
    }

    // Returns the state, and the numbers of folders that "git status" read rather than finding their untracked
    // files in the untracked cache
    async function getStateAndOpenedFolderCountsAsync(): Promise<[IDetailedRepoState, number[]]> {
      const tracePath: string = path.join(repoPath, '.git', 'trace2.json');
      const restoreEnvironment: () => void = setEnvironmentVariables({
        GIT_TRACE2_EVENT: tracePath,
        // Git reports the statistics of the untracked cache in a nested region
        GIT_TRACE2_EVENT_NESTING: '10'
      });
      let state: IDetailedRepoState;
      try {
        state = await getStateAsync();
      } finally {
        restoreEnvironment();
      }

      const events: ITrace2Event[] = fs
        .readFileSync(tracePath, 'utf8')
        .split('\n')
        .filter((line: string) => line)
        .map((line: string) => JSON.parse(line));
      FileSystem.deleteFile(tracePath, { throwIfNotExists: true });
      const openedFolderCounts: number[] = events
        .filter(({ category, key }: ITrace2Event) => category === 'read_directory' && key === 'opendir')
        .map(({ value }: ITrace2Event) => Number(value));
      return [state, openedFolderCounts];
    }

    beforeEach(() => {
      // Otherwise the configuration files may still change, and the cache copies the index as it is
      settleFiles();
    });

    itUnlessWindows('keeps the untracked cache of the previous copy', async () => {
      writeFile('untracked.txt', 'untracked\n');
      writeFile('dir/untracked.txt', 'untracked\n');
      settleFolders('.', 'dir');
      await getStateAsync();
      const previousPath: string = getPrivateIndexPath();
      const previousContent: Buffer = FileSystem.readFileToBuffer(previousPath);
      expect(getExtension(previousContent, 'UNTR')).toBeDefined();
      // Git saved the copy after the index
      const previousTime: number = Math.floor(originalDateNow() / 1000) - 50;
      FileSystem.updateTimes(previousPath, { accessedTime: previousTime, modifiedTime: previousTime });

      writeFile('a.txt', 'modified\n');
      runGit('add', 'a.txt');
      const writeFileSpy: jest.SpyInstance = jest.spyOn(fs.promises, 'writeFile');
      const utimesSpy: jest.SpyInstance = jest.spyOn(fs.promises, 'utimes');
      const [state, openedFolderCounts] = await getStateAndOpenedFolderCountsAsync();
      await expectUncachedStateAsync(state);
      expect(state.files.get('dir/untracked.txt')).toBe(hashText('untracked\n'));
      expect(openedFolderCounts).toEqual([0]);
      expect(writeFileSpy).toHaveBeenCalledTimes(1);
      expect(getExtension(writeFileSpy.mock.calls[0][1], 'UNTR')).toEqual(
        getExtension(previousContent, 'UNTR')
      );
      // The new copy is older than the previous copy, so that Git doesn't trust the recorded times of any folder
      // that it didn't trust in the previous copy
      expect(utimesSpy).toHaveBeenCalledWith(expect.any(String), previousTime - 1, previousTime - 1);
    });

    it('finds the untracked files that changed since the previous copy', async () => {
      writeFile('untracked.txt', 'untracked\n');
      settleFolders('.', 'dir');
      await getStateAsync();

      writeFile('dir/untracked.txt', 'untracked\n');
      FileSystem.deleteFile(path.join(repoPath, 'untracked.txt'), { throwIfNotExists: true });
      writeFile('a.txt', 'modified\n');
      runGit('add', 'a.txt');
      const [state, openedFolderCounts] = await getStateAndOpenedFolderCountsAsync();
      await expectUncachedStateAsync(state);
      expect(state.files.get('dir/untracked.txt')).toBe(hashText('untracked\n'));
      expect(state.files.has('untracked.txt')).toBe(false);
      // Git counts the folders only while it uses an untracked cache
      expect(openedFolderCounts).toEqual(process.platform === 'win32' ? [] : [2]);
    });

    it('copies the index as it is when the index records other paths', async () => {
      writeFile('untracked.txt', 'untracked\n');
      settleFolders('.', 'dir');
      await getStateAsync();

      // The index records as many files as the copy
      runGit('rm', '--cached', '--quiet', 'b.txt');
      runGit('add', 'untracked.txt');
      const carryOverSpy: jest.SpyInstance = jest.spyOn(GitIndexFile, 'tryCarryOverGitIndexCaches');
      const state: IDetailedRepoState = await getStateAsync();
      await expectUncachedStateAsync(state);
      expect(state.files.get('b.txt')).toBe(hashText('b\n'));
      expect(carryOverSpy.mock.results).toEqual([{ type: 'return', value: undefined }]);
    });

    it('returns the same state as getDetailedRepoStateAsync after each command', async () => {
      const carryOverSpy: jest.SpyInstance = jest.spyOn(GitIndexFile, 'tryCarryOverGitIndexCaches');
      const commands: (() => void)[] = [
        () => writeFile('untracked.txt', 'untracked\n'),
        () => writeFile('a.txt', 'modified\n'),
        () => runGit('add', 'a.txt'),
        () => runGit('restore', '--staged', 'a.txt'),
        () => runGit('stash', '--quiet'),
        () => runGit('stash', 'pop', '--quiet'),
        () => runGit('checkout', '--', 'a.txt'),
        () => writeFile('dir/sub/untracked.txt', 'untracked\n'),
        () => runGit('add', 'dir/sub/untracked.txt'),
        () => FileSystem.deleteFile(path.join(repoPath, 'untracked.txt'), { throwIfNotExists: true }),
        () => runGit('rm', '--cached', '--quiet', 'b.txt'),
        () => runGit('mv', 'dir/c.txt', 'dir/d.txt'),
        () => writeFile('dir/d.txt', 'modified\n'),
        () => runGit('add', '--all')
      ];
      await getStateAsync();
      for (const command of commands) {
        command();
        await expectUncachedStateAsync(await getStateAsync());
      }

      if (process.platform !== 'win32') {
        expect(
          carryOverSpy.mock.results.filter(({ value }: jest.MockResult<Buffer | undefined>) => value)
        ).not.toHaveLength(0);
      }
    });

    itUnlessWindows(
      'computes the state without the cache when the attributes changed since the previous copy',
      async () => {
        writeFile('crlf.txt', 'a\r\n');
        // A time in the future makes Git examine the file again, under the new attributes, in both the index and the
        // older copy. Otherwise, if the second changed between this write and commit(), Git would examine it only in
        // the copy.
        const futureTime: number = Math.floor(originalDateNow() / 1000) + 3600;
        FileSystem.updateTimes(path.join(repoPath, 'crlf.txt'), {
          accessedTime: futureTime,
          modifiedTime: futureTime
        });
        commit();
        await getStateAsync();
        const writeFileSpy: jest.SpyInstance = jest.spyOn(fs.promises, 'writeFile');

        writeFile('.gitattributes', '*.txt text eol=lf\n');
        writeFile('a.txt', 'modified\n');
        runGit('add', 'a.txt');
        takeGitCommands();
        let state: IDetailedRepoState = await getStateAsync();
        await expectUncachedStateAsync(state);
        expect(writeFileSpy).toHaveBeenCalledTimes(1);
        // The cache ran "git status" on the new copy, and then computed the state without it
        expect(takeGitCommands().some(({ usesPrivateIndex }: IGitCommand) => !usesPrivateIndex)).toBe(true);

        takeGitCommands();
        state = await getStateAsync();
        await expectUncachedStateAsync(state);
        expect(writeFileSpy).toHaveBeenCalledTimes(2);
        expect(takeUsesPrivateIndex()).toBe(true);
      }
    );

    if (process.platform !== 'win32') {
      describe('with a file system monitor', () => {
        let hook: IFsmonitorHook;
        let restoreEnvironment: () => void;

        function modifyFile(relativePath: string): void {
          writeFile(relativePath, 'modified\n');
          hook.logChange(relativePath);
        }

        beforeEach(() => {
          hook = createFsmonitorHook(path.join(repoPath, '.git'));
          // Git applies the configuration in the environment after that of the repository
          const count: number = Number(process.env.GIT_CONFIG_COUNT || 0);
          restoreEnvironment = setEnvironmentVariables({
            [`GIT_CONFIG_KEY_${count}`]: 'core.fsmonitor',
            [`GIT_CONFIG_VALUE_${count}`]: hook.hookPath,
            GIT_CONFIG_COUNT: String(count + 1)
          });
        });

        afterEach(() => {
          restoreEnvironment();
        });

        it('marks the files whose entries changed as changed', async () => {
          const carryOverSpy: jest.SpyInstance = jest.spyOn(GitIndexFile, 'tryCarryOverGitIndexCaches');
          await getStateAsync();
          modifyFile('a.txt');
          await expectUncachedStateAsync(await getStateAsync());
          runGit('add', 'a.txt');
          await expectUncachedStateAsync(await getStateAsync());
          // Git found the file unchanged since it was added, but the index no longer records its content
          expect(runGit('ls-files', '-f', 'a.txt')).toBe('H a.txt\n');
          runGit('restore', '--staged', 'a.txt');

          const state: IDetailedRepoState = await getStateAsync();
          await expectUncachedStateAsync(state);
          expect(state.files.get('a.txt')).toBe(hashText('modified\n'));
          expect(
            carryOverSpy.mock.results.map(({ value }: jest.MockResult<Buffer | undefined>) => !!value)
          ).toEqual([true, true]);
        });

        it('keeps the token of the previous copy rather than that of the index', async () => {
          await getStateAsync();
          // Git saves the index with a later token, after the untracked file was created
          writeFile('dir/new.txt', 'new\n');
          hook.logChange('dir/new.txt');
          runGit('status', '--porcelain');
          modifyFile('b.txt');
          runGit('add', 'b.txt');

          const state: IDetailedRepoState = await getStateAsync();
          await expectUncachedStateAsync(state);
          expect(state.files.get('dir/new.txt')).toBe(hashText('new\n'));
        });
      });
    }
  });

  function hashText(text: string): string {
    return execFileSync('git', ['hash-object', '--stdin', '--no-filters'], {
      cwd: repoPath,
      env: getGitEnvironment(),
      input: text,
      encoding: 'utf8'
    }).trim();
  }
});
