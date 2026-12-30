// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import * as fs from 'node:fs';
import * as path from 'node:path';
import { execFileSync, spawnSync, type SpawnSyncReturns } from 'node:child_process';

import { FileSystem, JsonFile } from '@rushstack/node-core-library';
import { StringBufferTerminalProvider, Terminal } from '@rushstack/terminal';

import { RushConfiguration } from '../../api/RushConfiguration';
import { ChangeManager } from '../ChangeManager';
import { ChangeFiles } from '../ChangeFiles';
import { ChangelogGenerator } from '../ChangelogGenerator';
import { VersionManager } from '../VersionManager';
import { VersionFileSnapshot } from '../VersionFileSnapshot';
import { PnpmYamlUtilities } from '../pnpm/PnpmYamlUtilities';
import type { IPnpmNativeLockfile } from '../pnpm/PnpmLockfileEditor';
import {
  createVersionBumpFixture,
  updateFixturePackage,
  type IVersionBumpFixture
} from '../pnpm/test/PnpmVersionBumpTestRepo';

describe('Version-file ownership and rollback', () => {
  const folders: string[] = [];

  afterEach(() => {
    jest.restoreAllMocks();
    for (const folder of folders.splice(0)) {
      FileSystem.deleteFolder(folder);
    }
  });

  function addChange(fixture: IVersionBumpFixture, name: string, type: 'patch' | 'none' = 'patch'): string {
    const filePath: string = path.join(fixture.configuration.changesFolder, 'plugin', name);
    JsonFile.save(
      {
        packageName: 'plugin',
        changes: [{ packageName: 'plugin', type, comment: type === 'none' ? '' : 'Update plugin' }]
      },
      filePath,
      { ensureFolderExists: true }
    );
    return filePath;
  }

  it.each(['manifest', 'changefile'])('restores partial %s writes', async (failure) => {
    const fixture: IVersionBumpFixture = await createVersionBumpFixture(folders);
    const save: typeof JsonFile.save = JsonFile.save.bind(JsonFile);
    jest.spyOn(JsonFile, 'save').mockImplementation((object, filename, options) => {
      const result: boolean = save(object, filename, options);
      if (
        failure === 'manifest'
          ? filename === path.join(fixture.folder, 'plugin/package.json')
          : filename.startsWith(fixture.configuration.changesFolder + path.sep)
      ) {
        throw new Error('Partial write');
      }
      return result;
    });
    const manager: VersionManager = new VersionManager(
      fixture.configuration,
      'fixture@example.com',
      fixture.configuration.versionPolicyConfiguration
    );

    await expect(manager.ensureAsync('tools', true)).rejects.toThrow('Partial write');

    expect(JsonFile.load(path.join(fixture.folder, 'tool/package.json')).version).toBe('1.0.0');
    expect(JsonFile.load(path.join(fixture.folder, 'plugin/package.json')).peerDependencies.tool).toBe(
      '1.0.0'
    );
    expect(await new ChangeFiles(fixture.configuration).getAllChangeFilesAsync()).toEqual([]);
  });

  it.each(['changelog', 'deletion'])('restores partial %s processing', async (failure) => {
    const fixture: IVersionBumpFixture = await createVersionBumpFixture(folders);
    const changePaths: string[] = [addChange(fixture, 'a.json'), addChange(fixture, 'b.json')];
    const original: string[] = changePaths.map((filePath) => FileSystem.readFile(filePath));
    const snapshot: VersionFileSnapshot = await VersionFileSnapshot.createAsync(fixture.configuration);
    const manager: ChangeManager = new ChangeManager(fixture.configuration);
    await manager.loadAsync();
    await manager.applyAsync(true);
    const { jsonFilePath, markdownFilePath } = ChangelogGenerator.getChangelogPaths(
      path.join(fixture.folder, 'plugin')
    );
    if (failure === 'changelog') {
      const write: typeof FileSystem.writeFile = FileSystem.writeFile.bind(FileSystem);
      jest.spyOn(FileSystem, 'writeFile').mockImplementation((filePath, contents, options) => {
        write(filePath, contents, options);
        if (filePath === markdownFilePath) {
          throw new Error('Partial changelog');
        }
      });
    } else {
      const remove: typeof FileSystem.deleteFileAsync = FileSystem.deleteFileAsync.bind(FileSystem);
      jest.spyOn(FileSystem, 'deleteFileAsync').mockImplementation(async (filePath, options) => {
        await remove(filePath, options);
        if (path.resolve(filePath) === path.resolve(changePaths[1])) {
          throw new Error('Partial deletion');
        }
      });
    }

    await expect(
      manager.updateChangelogAsync(new Terminal(new StringBufferTerminalProvider()), true)
    ).rejects.toThrow('Partial');
    jest.restoreAllMocks();
    await snapshot.restoreAsync(manager.updatedFiles);

    expect(changePaths.map((filePath) => FileSystem.readFile(filePath))).toEqual(original);
    expect(FileSystem.exists(jsonFilePath)).toBe(false);
    expect(FileSystem.exists(markdownFilePath)).toBe(false);
    expect(JsonFile.load(path.join(fixture.folder, 'plugin/package.json')).version).toBe('1.0.0');
  });

  it('attempts the remaining restorations and reports the original failure when rollback also fails', async () => {
    const fixture: IVersionBumpFixture = await createVersionBumpFixture(folders);
    const toolPath: string = path.join(fixture.folder, 'tool/package.json');
    const pluginPath: string = path.join(fixture.folder, 'plugin/package.json');
    const save: typeof JsonFile.save = JsonFile.save.bind(JsonFile);
    const write: typeof FileSystem.writeFileAsync = FileSystem.writeFileAsync.bind(FileSystem);
    const originalError: Error = new Error('Partial write');
    jest.spyOn(JsonFile, 'save').mockImplementation((object, filename, options) => {
      const result: boolean = save(object, filename, options);
      if (filename === pluginPath) {
        throw originalError;
      }
      return result;
    });
    jest.spyOn(FileSystem, 'writeFileAsync').mockImplementation(async (filename, contents, options) => {
      if (filename === toolPath) {
        throw new AggregateError(
          [new Error(`Cannot restore "${toolPath}"`), new Error('Repair directory permissions')],
          'Cannot restore tool'
        );
      }
      await write(filename, contents, options);
    });
    const manager: VersionManager = new VersionManager(
      fixture.configuration,
      'fixture@example.com',
      fixture.configuration.versionPolicyConfiguration
    );

    const result: Promise<void> = manager.ensureAsync('tools', true);
    await expect(result).rejects.toThrow('Partial write; restoring version files also failed');
    await expect(result).rejects.toMatchObject({
      message: expect.stringContaining(`Cannot restore "${toolPath}"`),
      errors: [originalError, expect.any(AggregateError)]
    });
    await expect(result).rejects.toThrow('Repair directory permissions');
    expect(JsonFile.load(pluginPath).peerDependencies.tool).toBe('1.0.0');
    expect(JsonFile.load(toolPath).version).toBe('1.0.1');
  });

  it('restores generated release files when a post-checkout hook rejects the publishing branch', async () => {
    const fixture: IVersionBumpFixture = await createVersionBumpFixture(folders);
    const changePath: string = addChange(fixture, 'checkout.json');
    const manifestPath: string = path.join(fixture.folder, 'plugin/package.json');
    const manifest: string = FileSystem.readFile(manifestPath);
    const change: string = FileSystem.readFile(changePath);
    const state: string = FileSystem.readFile(fixture.statePath);
    const git = (...args: string[]): string =>
      execFileSync('git', args, {
        cwd: fixture.folder,
        encoding: 'utf8',
        stdio: ['pipe', 'pipe', 'pipe']
      });
    git('init', '--initial-branch=main');
    git('config', 'user.name', 'Release fixture');
    git('config', 'user.email', 'fixture@example.com');
    git('config', 'core.hooksPath', '.git/no-hooks');
    git('add', '.');
    git('commit', '-m', 'Initial checkout fixture');
    const originalHead: string = git('rev-parse', 'HEAD').trim();
    const hook: string = path.join(fixture.folder, '.git/hooks/post-checkout');
    FileSystem.writeFile(hook, '#!/bin/sh\nprintf "forced post-checkout failure\\n" >&2\nexit 1\n');
    fs.chmodSync(hook, 0o755);
    git('config', 'core.hooksPath', '.git/hooks');

    const result: SpawnSyncReturns<string> = spawnSync(
      process.execPath,
      [
        path.resolve(__dirname, '../../../lib-commonjs/start.js'),
        'publish',
        '--apply',
        '--target-branch',
        'main'
      ],
      {
        cwd: fixture.folder,
        encoding: 'utf8',
        timeout: 20_000,
        env: { ...process.env, RUSH_TEMP_FOLDER: path.join(fixture.folder, 'common/temp') }
      }
    );

    expect(result.status).not.toBe(0);
    expect(result.stdout + result.stderr).toContain('forced post-checkout failure');
    expect(FileSystem.readFile(manifestPath)).toBe(manifest);
    expect(FileSystem.readFile(changePath)).toBe(change);
    expect(FileSystem.readFile(fixture.statePath)).toBe(state);
    expect(git('rev-parse', 'HEAD').trim()).toBe(originalHead);
    expect(git('diff', '--name-only').trim()).toBe('');
  }, 30_000);

  it.each([false, true])(
    'tracks policy-hook manifests and preserves the branch on reconciliation failure (%s)',
    async (fail) => {
      const fixture: IVersionBumpFixture = await createVersionBumpFixture(folders);
      const policyPath: string = fixture.configuration.versionPolicyConfigurationFilePath;
      const policies: Array<Record<string, unknown>> = JsonFile.load(policyPath);
      policies[0].dependencies = { versionFormatForPublish: 'original', versionFormatForCommit: 'wildcard' };
      JsonFile.save(policies, policyPath);
      updateFixturePackage(fixture, 'tool', (manifest) => {
        manifest.dependencies = { bootstrap: 'workspace:^1.0.0' };
      });
      if (fail) {
        FileSystem.writeFile(
          fixture.configuration.defaultSubspace.getPnpmfilePath(),
          `module.exports = { hooks: { readPackage(pkg) {
            if (pkg.name === 'tool' && pkg.dependencies?.bootstrap === '*') {
              pkg.dependencies.bootstrap = 'workspace:bootstrap@^2.0.0';
            }
            return pkg;
          } } };`,
          { ensureFolderExists: true }
        );
      }
      for (const name of ['default', 'tests']) {
        const filePath: string = fixture.configuration.getSubspace(name).getCommittedShrinkwrapFilePath();
        const lock: IPnpmNativeLockfile = (await PnpmYamlUtilities.createAsync()).parse(
          FileSystem.readFile(filePath)
        ) as IPnpmNativeLockfile;
        if (name === 'default') {
          lock.importers!['../../../tool'].dependencies = {
            bootstrap: { specifier: 'workspace:^1.0.0', version: 'link:../bootstrap' }
          };
        } else {
          lock.packages!['bootstrap@file:../../../bootstrap'] = {
            resolution: { directory: '../../../bootstrap' }
          };
          lock.snapshots!['bootstrap@file:../../../bootstrap'] = { dependencies: { tool: '0.9.9' } };
          lock.snapshots!['tool@file:../../../tool'].dependencies = { bootstrap: 'file:../../../bootstrap' };
        }
        FileSystem.writeFile(filePath, (await PnpmYamlUtilities.createAsync()).serialize(lock));
      }
      const configuration: RushConfiguration = RushConfiguration.loadFromConfigurationFile(
        path.join(fixture.folder, 'rush.json')
      );
      for (const subspace of configuration.subspaces) {
        await subspace.getRepoState().refreshStateAsync(configuration, subspace);
      }
      const change: string = addChange(fixture, 'publish.json', fail ? 'patch' : 'none');
      const remote: string = fs.mkdtempSync(path.join(__dirname, 'policy-remote-'));
      folders.push(remote);
      const git = (...args: string[]): string =>
        execFileSync('git', args, {
          cwd: fixture.folder,
          encoding: 'utf8',
          stdio: ['pipe', 'pipe', 'pipe']
        });
      git('init', '--initial-branch=main');
      git('config', 'user.name', 'Release fixture');
      git('config', 'user.email', 'fixture@example.com');
      git('config', 'core.hooksPath', '.git/no-hooks');
      git('init', '--bare', remote);
      git('add', '.');
      git('commit', '-m', 'Initial policy fixture');
      git('remote', 'add', 'origin', remote);
      git('push', '--set-upstream', 'origin', 'main');
      const before: string = git('rev-parse', 'HEAD').trim();

      const result: SpawnSyncReturns<string> = spawnSync(
        process.execPath,
        [
          path.resolve(__dirname, '../../../lib-commonjs/start.js'),
          'publish',
          '--apply',
          '--target-branch',
          'main',
          '--ignore-git-hooks'
        ],
        {
          cwd: fixture.folder,
          encoding: 'utf8',
          timeout: 20_000,
          env: { ...process.env, RUSH_TEMP_FOLDER: path.join(fixture.folder, 'common/temp') }
        }
      );

      if (!fail && result.status !== 0) {
        throw new Error(result.stdout + result.stderr);
      }
      expect(git('branch', '--show-current').trim()).toBe('main');
      if (fail) {
        expect(result.status).not.toBe(0);
        expect(result.stdout + result.stderr).toContain('incompatible');
        expect(git('rev-parse', 'HEAD').trim()).toBe(before);
        expect(FileSystem.exists(change)).toBe(true);
        expect(JsonFile.load(path.join(fixture.folder, 'tool/package.json')).dependencies.bootstrap).toBe(
          'workspace:^1.0.0'
        );
        expect(git('diff', '--name-only').trim()).toBe('');
      } else {
        expect(git('diff', '--name-only', before, 'origin/main')).toContain('tool/package.json');
        expect(JSON.parse(git('show', 'origin/main:tool/package.json')).dependencies.bootstrap).toBe('*');
      }
    },
    30_000
  );
});
