// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import { EnvironmentConfiguration } from '../../../api/EnvironmentConfiguration';
import { Git } from '../../../logic/Git';
import { ProjectChangeAnalyzer } from '../../../logic/ProjectChangeAnalyzer';
import { RushCommandLineParser } from '../../RushCommandLineParser';

describe('rush change', () => {
  afterEach(() => {
    jest.restoreAllMocks();
    EnvironmentConfiguration.reset();
  });

  it.each([false, true])(
    'reports why a private project needs no change file (another project can publish: %s)',
    async (otherProjectCanPublish) => {
      const parser: RushCommandLineParser = new RushCommandLineParser({ cwd: `${__dirname}/addRepo` });
      const [changedProject, otherProject] = parser.rushConfiguration.projects;
      jest.spyOn(otherProject, 'shouldPublish', 'get').mockReturnValue(otherProjectCanPublish);
      jest
        .spyOn(ProjectChangeAnalyzer.prototype, 'getChangedProjectsAsync')
        .mockResolvedValue(new Set([changedProject]));
      jest.spyOn(Git.prototype, 'hasUnstagedChangesAsync').mockResolvedValue(false);
      const writeLine: jest.SpyInstance = jest.spyOn(parser.terminal, 'writeLine');
      const writeWarningLine: jest.SpyInstance = jest
        .spyOn(parser.terminal, 'writeWarningLine')
        .mockReturnValue(undefined);

      await expect(parser.executeAsync(['change', '--target-branch', 'main', '--no-fetch'])).resolves.toBe(
        true
      );

      const configurationHint: unknown = expect.stringMatching(/"shouldPublish".*"versionPolicyName"/);
      if (otherProjectCanPublish) {
        expect(writeWarningLine).not.toHaveBeenCalled();
        expect(writeLine).toHaveBeenCalledWith(expect.stringContaining('No changes were detected'));
      } else {
        expect(writeWarningLine).toHaveBeenCalledTimes(1);
        expect(writeWarningLine).toHaveBeenCalledWith(configurationHint);
      }
    }
  );
});
