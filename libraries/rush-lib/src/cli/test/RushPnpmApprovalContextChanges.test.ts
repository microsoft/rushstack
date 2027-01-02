// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import fs from 'node:fs';
import * as path from 'node:path';

import { FileSystem, JsonFile } from '@rushstack/node-core-library';
import { StringBufferTerminalProvider, Terminal } from '@rushstack/terminal';

import { RushConfiguration } from '../../api/RushConfiguration';
import { Utilities } from '../../utilities/Utilities';
import { RushPnpmCommandLineParser } from '../RushPnpmCommandLineParser';
import { registerApprovalFixture } from './RushPnpmApprovalContextTestUtilities';

describe('rush-pnpm approve-builds repository inputs', () => {
  const folder = path.resolve(__dirname, '../../../temp/rush-pnpm-approval-context-changes-test');
  const rushFile = `${folder}/rush.json`;
  const subspacesFile = `${folder}/common/config/rush/subspaces.json`;

  registerApprovalFixture(folder);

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
      expect(error).toMatch(
        /rush\.json changed while PNPM was running.*"declined".*ignoredBuiltDependencies/
      );
      expect(doRushUpdateAsync).not.toHaveBeenCalled();
      expect(FileSystem.readFile(owner)).toBe(before);
    }
  );

  it.each([true, false])(
    'does not save to an identical copy redirected during PNPM (subspaces: %s)',
    async (subspaces) => {
      if (!subspaces) FileSystem.deleteFile(subspacesFile);
      const directory = `${folder}/common/config/${subspaces ? 'subspaces/consumer-subspace' : 'rush'}`;
      const copy = `${folder}/elsewhere`;
      try {
        const { before, error, doRushUpdateAsync } = await approveAsync(() => {
          FileSystem.copyFiles({ sourcePath: directory, destinationPath: copy });
          fs.renameSync(directory, `${directory}-original`);
          fs.symlinkSync(copy, directory, 'junction');
        });
        expect(process.exitCode).toBe(1);
        expect(error).toMatch(
          /approvals are blocked because .*pnpm-config\.json was replaced or redirected.*"declined"/
        );
        expect(doRushUpdateAsync).not.toHaveBeenCalled();
        expect(FileSystem.readFile(`${copy}/pnpm-config.json`)).toBe(before);
        expect(FileSystem.readFile(`${directory}-original/pnpm-config.json`)).toBe(before);
      } finally {
        if (fs.lstatSync(directory).isSymbolicLink()) fs.unlinkSync(directory);
      }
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

  it('also checks for changed suppression when PNPM 10 records only a denial', async () => {
    const { owner, before, error, doRushUpdateAsync } = await approveAsync(() => {
      FileSystem.writeFile(`${folder}/home/.npmrc`, 'ignore-scripts=true\n');
    });
    expect(process.exitCode).toBe(1);
    expect(error).toMatch(/ignoreScripts.*"declined".*ignoredBuiltDependencies/);
    expect(FileSystem.readFile(owner)).toBe(before);
    expect(doRushUpdateAsync).not.toHaveBeenCalled();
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
        /subspaces\.json changed while PNPM was running.*"declined".*ignoredBuiltDependencies/
      );
      expect(doRushUpdateAsync).not.toHaveBeenCalled();
      expect(FileSystem.readFile(owner)).toBe(before);
    }
  );

  it('never exposes a PNPM 10 approval without the denial from the same prompt', async () => {
    const link = fs.linkSync;
    const writes: unknown[] = [];
    const { owner, error, doRushUpdateAsync } = await approveAsync(() => {
      jest.spyOn(fs, 'linkSync').mockImplementation((from, to) => {
        link(from, to);
        if (path.basename(String(to)) === 'pnpm-config.json') writes.push(JsonFile.load(String(to)));
      });
    }, true);
    expect(error).toBe('');
    expect(process.exitCode).toBe(0);
    expect(doRushUpdateAsync).toHaveBeenCalledTimes(1);
    expect(writes).toEqual([JsonFile.load(owner)]);
    expect(writes[0]).toMatchObject({
      globalOnlyBuiltDependencies: ['allowed'],
      pnpmWorkspaceSettings: { ignoredBuiltDependencies: ['declined'] }
    });
  });
});
