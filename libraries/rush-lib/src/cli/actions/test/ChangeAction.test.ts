// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

jest.mock(`@rushstack/package-deps-hash`, () => {
  return {
    ...jest.requireActual(`@rushstack/package-deps-hash`),
    getRepoRoot(dir: string): string {
      return dir;
    }
  };
});

import '../../test/mockRushCommandLineParser';

import { LockFile } from '@rushstack/node-core-library';
import { AnsiEscape } from '@rushstack/terminal';

import { ChangeFiles } from '../../../logic/ChangeFiles';
import { Git } from '../../../logic/Git';
import { ProjectChangeAnalyzer } from '../../../logic/ProjectChangeAnalyzer';
import { RushCommandLineParser } from '../../RushCommandLineParser';
import { ChangeAction } from '../ChangeAction';
import { EnvironmentConfiguration } from '../../../api/EnvironmentConfiguration';

describe(ChangeAction.name, () => {
  describe('"rush change --verify" with strictChangefileValidation', () => {
    const repoPath: string = `${__dirname}/changeVerifyRepo`;
    let getChangedFilesMock: jest.SpyInstance;
    let oldExitCode: number | string | undefined;
    let oldArgs: string[];
    let consoleErrorMock: jest.SpyInstance;
    let parser: RushCommandLineParser;

    beforeEach(() => {
      jest.spyOn(process, 'exit').mockImplementation();
      consoleErrorMock = jest.spyOn(console, 'error').mockImplementation();
      jest.spyOn(console, 'log').mockImplementation();
      jest.spyOn(LockFile, 'tryAcquire').mockImplementation(() => ({}) as LockFile);

      // Project "b" is changed, and it is released via the lockstep main project "a"
      jest
        .spyOn(ProjectChangeAnalyzer.prototype, 'getChangedProjectsAsync')
        .mockImplementation(async function () {
          return new Set([parser.rushConfiguration.getProjectByName('b')!]);
        });
      jest.spyOn(Git.prototype, 'getMergeBaseAsync').mockResolvedValue('base');
      jest.spyOn(Git.prototype, 'getBlobContentAsync').mockRejectedValue(new Error('no rush.json'));
      getChangedFilesMock = jest.spyOn(Git.prototype, 'getChangedFilesAsync');

      oldExitCode = process.exitCode;
      oldArgs = process.argv;
      process.exitCode = 0;
      process.argv = [
        'pretend-this-is-node.exe',
        'pretend-this-is-rush',
        'change',
        '--verify',
        '--target-branch',
        'main',
        '--no-fetch'
      ];
    });

    afterEach(() => {
      jest.restoreAllMocks();
      process.exitCode = oldExitCode;
      process.argv = oldArgs;
      EnvironmentConfiguration.reset();
    });

    function getErrorOutput(): string {
      // The error message is colorized and word-wrapped
      return AnsiEscape.removeCodes(consoleErrorMock.mock.calls.join('\n')).replace(/\s+/g, ' ');
    }

    it('fails if only a change file that predates the branch covers a changed project', async () => {
      getChangedFilesMock.mockResolvedValue([]);
      parser = new RushCommandLineParser({ cwd: repoPath });

      await parser.executeAsync();
      expect(process.exitCode).toEqual(1);
      expect(getErrorOutput()).toContain('require change descriptions');
    });

    it('succeeds if a change file added by the branch covers the changed project', async () => {
      getChangedFilesMock.mockResolvedValue(['common/changes/a/added.json']);
      parser = new RushCommandLineParser({ cwd: repoPath });

      await parser.executeAsync();
      expect(process.exitCode).toEqual(0);
    });

    it('still rejects an invalid change file that predates the branch', async () => {
      getChangedFilesMock.mockResolvedValue(['common/changes/a/added.json']);
      jest
        .spyOn(ChangeFiles.prototype, 'getAllChangeFilesAsync')
        .mockResolvedValue([`${repoPath}/unknown-project-change.json`]);
      parser = new RushCommandLineParser({ cwd: repoPath });

      await parser.executeAsync();
      expect(process.exitCode).toEqual(1);
      expect(getErrorOutput()).toContain('nonexistent');
    });
  });
});
