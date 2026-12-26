// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import * as os from 'node:os';
import * as path from 'node:path';
import { mkdtempSync, rmSync } from 'node:fs';
import { FileSystem, JsonFile, LockFile } from '@rushstack/node-core-library';

import { EnvironmentConfiguration } from '../../../api/EnvironmentConfiguration';
import { InstallHelpers } from '../../../logic/installManager/InstallHelpers';
import * as PolicyValidator from '../../../logic/policy/PolicyValidator';
import { PublishGit } from '../../../logic/PublishGit';
import { PublishUtilities } from '../../../logic/PublishUtilities';
import { RushCommandLineParser } from '../../RushCommandLineParser';

describe('rush publish package manager initialization', () => {
  let repoPath: string;
  let oldPath: string | undefined;
  let oldExitCode: typeof process.exitCode;
  let acquireLock: jest.SpiedFunction<typeof LockFile.tryAcquire>;

  beforeEach(() => {
    oldPath = process.env.PATH;
    oldExitCode = process.exitCode;
    repoPath = mkdtempSync(path.join(os.tmpdir(), 'rush-publish-test-'));
    FileSystem.ensureFolder(path.join(repoPath, 'common/config/rush'));
    acquireLock = jest.spyOn(LockFile, 'tryAcquire');
    jest.spyOn(PolicyValidator, 'validatePolicyAsync').mockResolvedValue(undefined);
    jest.spyOn(PublishGit.prototype, 'hasTagAsync').mockResolvedValue(false);
    jest.spyOn(PublishGit.prototype, 'addTagAsync').mockResolvedValue(undefined);
    jest.spyOn(PublishGit.prototype, 'pushAsync').mockResolvedValue(undefined);
  });

  afterEach(() => {
    const lockResults = acquireLock.mock.results.slice();
    jest.restoreAllMocks();
    EnvironmentConfiguration.reset();
    process.exitCode = oldExitCode;
    if (oldPath === undefined) {
      delete process.env.PATH;
    } else {
      process.env.PATH = oldPath;
    }
    // The CLI normally keeps its repository lock until the process exits. This
    // test stays in-process, so close the handle before removing the fixture.
    for (const { type, value } of lockResults) {
      if (type === 'return' && value && !value.isReleased) {
        value.release();
      }
    }
    rmSync(repoPath, { recursive: true, force: true });
  });

  function createParser(packageManager: 'pnpm' | 'yarn'): RushCommandLineParser {
    const names: string[] = ['first', 'second'];
    JsonFile.save(
      {
        rushVersion: '5.182.0',
        ...(packageManager === 'pnpm' ? { pnpmVersion: '10.27.0' } : { yarnVersion: '1.22.22' }),
        projects: names.map((name) => ({
          packageName: name,
          projectFolder: `packages/${name}`,
          shouldPublish: true
        }))
      },
      path.join(repoPath, 'rush.json')
    );
    for (const name of names) {
      JsonFile.save({ name, version: '1.0.0' }, path.join(repoPath, 'packages', name, 'package.json'), {
        ensureFolderExists: true
      });
    }
    return new RushCommandLineParser({ cwd: repoPath });
  }

  it('initializes PNPM once before the first package is published', async () => {
    const parser: RushCommandLineParser = createParser('pnpm');
    let initialized: boolean = false;
    const bootstrap = jest
      .spyOn(InstallHelpers, 'ensureLocalPackageManagerAsync')
      .mockImplementation(async () => {
        initialized = true;
      });
    const exec = jest.spyOn(PublishUtilities, 'execCommandAsync').mockImplementation(async (options) => {
      expect(initialized).toBe(true);
      expect(options.shouldExecute).toBe(true);
      expect(options.command).toBe(parser.rushConfiguration.packageManagerToolFilename);
      expect(options.args?.[0]).toBe('publish');
    });

    await parser.executeWithoutErrorHandlingAsync(['publish', '--include-all', '--force', '--publish']);

    expect(bootstrap).toHaveBeenCalledTimes(1);
    expect(exec).toHaveBeenCalledTimes(2);
  });

  it('does not initialize PNPM when previewing publish commands', async () => {
    const parser: RushCommandLineParser = createParser('pnpm');
    const bootstrap = jest
      .spyOn(InstallHelpers, 'ensureLocalPackageManagerAsync')
      .mockResolvedValue(undefined);
    const exec = jest.spyOn(PublishUtilities, 'execCommandAsync').mockResolvedValue(undefined);

    await parser.executeWithoutErrorHandlingAsync(['publish', '--include-all', '--force']);

    expect(bootstrap).not.toHaveBeenCalled();
    expect(exec).toHaveBeenCalledTimes(2);
    expect(exec.mock.calls[0][0].shouldExecute).toBe(false);
  });

  it('initializes PNPM for a real pack without publishing', async () => {
    const parser: RushCommandLineParser = createParser('pnpm');
    const bootstrap = jest
      .spyOn(InstallHelpers, 'ensureLocalPackageManagerAsync')
      .mockResolvedValue(undefined);
    jest.spyOn(FileSystem, 'move').mockImplementation(() => {});
    const exec = jest.spyOn(PublishUtilities, 'execCommandAsync').mockImplementation(async (options) => {
      expect(bootstrap).toHaveBeenCalledTimes(1);
      expect(options.args).toEqual(['pack']);
      expect(options.shouldExecute).toBe(true);
    });

    await parser.executeWithoutErrorHandlingAsync(['publish', '--include-all', '--pack', '--publish']);

    expect(bootstrap).toHaveBeenCalledTimes(1);
    expect(exec).toHaveBeenCalledTimes(2);
  });

  it('keeps using the system npm for Yarn publish', async () => {
    const parser: RushCommandLineParser = createParser('yarn');
    const bootstrap = jest
      .spyOn(InstallHelpers, 'ensureLocalPackageManagerAsync')
      .mockResolvedValue(undefined);
    const exec = jest.spyOn(PublishUtilities, 'execCommandAsync').mockResolvedValue(undefined);

    await parser.executeWithoutErrorHandlingAsync(['publish', '--include-all', '--force', '--publish']);

    expect(bootstrap).not.toHaveBeenCalled();
    expect(exec).toHaveBeenCalledTimes(2);
    expect(exec.mock.calls[0][0].command).toBe('npm');
  });
});
