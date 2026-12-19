// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import * as fs from 'node:fs';
import * as path from 'node:path';

import { FileSystem, JsonFile } from '@rushstack/node-core-library';
import { StringBufferTerminalProvider, Terminal } from '@rushstack/terminal';

import { RushConfiguration } from '../../api/RushConfiguration';
import { Utilities } from '../../utilities/Utilities';
import { RushPnpmCommandLineParser } from '../RushPnpmCommandLineParser';

describe('rush-pnpm approve-builds repository inputs', () => {
  const fixture = path.resolve(__dirname, '../../logic/pnpm/test/repoWithInjectedSubspaceCatalogs');
  const folder = path.resolve(__dirname, '../../../temp/rush-pnpm-approval-context-test');
  const rushFile = `${folder}/rush.json`;
  const subspacesFile = `${folder}/common/config/rush/subspaces.json`;
  const originalExitCode = process.exitCode;

  beforeEach(async () => {
    await FileSystem.deleteFolderAsync(folder);
    await FileSystem.copyFilesAsync({ sourcePath: fixture, destinationPath: folder });
    JsonFile.save({ ...JsonFile.load(rushFile), rushVersion: '5.183.0', pnpmVersion: '10.25.0' }, rushFile);
  });

  afterEach(async () => {
    process.exitCode = originalExitCode;
    jest.restoreAllMocks();
    await FileSystem.deleteFolderAsync(folder);
  });

  async function approveAsync(
    change: () => void,
    approveFirst: boolean = false
  ): Promise<{ owner: string; before: string; error: string; doRushUpdateAsync: jest.Mock }> {
    const rushConfiguration = RushConfiguration.loadFromConfigurationFile(rushFile);
    const subspace = rushConfiguration.subspacesFeatureEnabled
      ? rushConfiguration.getSubspace('consumer-subspace')
      : rushConfiguration.defaultSubspace;
    const terminalProvider = new StringBufferTerminalProvider();
    const doRushUpdateAsync = jest.fn();
    const options = {
      commandName: 'approve-builds',
      rushConfiguration,
      subspace,
      terminal: new Terminal(terminalProvider),
      doRushUpdateAsync
    };
    const owner = subspace.getPnpmConfigFilePath();
    const before = FileSystem.readFile(owner);
    await RushPnpmCommandLineParser._validatePnpmUsageForTestingAsync(['approve-builds'], options);
    const executeCommandAsync: jest.Mock = jest.fn(async () => {
      change();
      const pnpm = {
        ...(approveFirst && { onlyBuiltDependencies: ['allowed'] }),
        ignoredBuiltDependencies: ['declined']
      };
      JsonFile.save({ name: 'rush-common', pnpm }, `${subspace.getSubspaceTempFolderPath()}/package.json`, {
        ensureFolderExists: true
      });
      return { exitCode: 0, signal: null };
    });
    jest.spyOn(Utilities, 'executeCommandAsync').mockImplementation(executeCommandAsync);
    await RushPnpmCommandLineParser._runForTestingAsync(options);
    const error = terminalProvider.getErrorOutput({ normalizeSpecialCharacters: false }).replace(/\s+/g, ' ');
    return { owner, before, error, doRushUpdateAsync };
  }

  it.each(['Rush downgrade', 'injected provider move', 'injected provider relocation', 'comment'])(
    'stops after a change to rush.json during approval: %s',
    async (change) => {
      const { owner, before, error, doRushUpdateAsync } = await approveAsync(() => {
        const rush = JsonFile.load(rushFile);
        // The consumer injects catalog-provider, which depends on transitive-provider in another subspace.
        const provider = rush.projects.find(
          (project: { packageName: string }) => project.packageName === 'transitive-provider'
        );
        if (change === 'Rush downgrade') {
          rush.rushVersion = '5.182.2';
        } else if (change === 'injected provider move') {
          provider.subspaceName = 'unrelated-subspace';
        } else if (change === 'injected provider relocation') {
          fs.renameSync(`${folder}/transitive-provider`, `${folder}/moved`);
          provider.projectFolder = 'moved';
        } else {
          fs.appendFileSync(rushFile, '\n// Editing rush.json\n');
          return;
        }
        JsonFile.save(rush, rushFile);
      });
      expect(process.exitCode).toBe(1);
      expect(error).toMatch(/rush\.json changed while PNPM was running.*PNPM recorded "declined": false/);
      expect(doRushUpdateAsync).not.toHaveBeenCalled();
      expect(FileSystem.readFile(owner)).toBe(before);
    }
  );

  it('accepts a byte-identical rewrite of both files', async () => {
    const { owner, doRushUpdateAsync } = await approveAsync(() => {
      for (const filename of [rushFile, subspacesFile]) {
        FileSystem.writeFile(filename, FileSystem.readFileToBuffer(filename));
      }
    });
    expect(process.exitCode).toBe(0);
    expect(doRushUpdateAsync).toHaveBeenCalledTimes(1);
    expect(JsonFile.load(owner).pnpmWorkspaceSettings.ignoredBuiltDependencies).toEqual(['declined']);
  });

  it.each(['created', 'edited', 'removed'])(
    'stops if subspaces.json is %s during approval',
    async (change) => {
      if (change === 'created') {
        FileSystem.deleteFile(subspacesFile);
      }
      const { owner, before, error, doRushUpdateAsync } = await approveAsync(() => {
        if (change === 'removed') {
          FileSystem.deleteFile(subspacesFile);
        } else if (change === 'created') {
          JsonFile.save({ subspacesEnabled: false, subspaceNames: [] }, subspacesFile);
        } else {
          fs.appendFileSync(subspacesFile, '\n');
        }
      });
      expect(process.exitCode).toBe(1);
      expect(error).toMatch(
        /subspaces\.json changed while PNPM was running.*PNPM recorded "declined": false/
      );
      expect(doRushUpdateAsync).not.toHaveBeenCalled();
      expect(FileSystem.readFile(owner)).toBe(before);
    }
  );

  it('checks again between the two PNPM 10 saves and reports only the outstanding denial', async () => {
    const rename = fs.promises.rename;
    const { owner, error, doRushUpdateAsync } = await approveAsync(() => {
      jest.spyOn(fs.promises, 'rename').mockImplementationOnce(async (from, to) => {
        await rename(from, to);
        fs.appendFileSync(rushFile, '\n');
      });
    }, true);
    expect(process.exitCode).toBe(1);
    expect(error).toMatch(/rush\.json changed while PNPM was running.*PNPM recorded "declined": false\./);
    expect(doRushUpdateAsync).not.toHaveBeenCalled();
    expect(JsonFile.load(owner).globalOnlyBuiltDependencies).toEqual(['allowed']);
    expect(JsonFile.load(owner).pnpmWorkspaceSettings).toBeUndefined();
  });
});
