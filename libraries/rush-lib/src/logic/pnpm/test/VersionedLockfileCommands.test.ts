// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import * as fs from 'node:fs';
import * as path from 'node:path';
import { execFileSync, spawnSync, type SpawnSyncReturns } from 'node:child_process';
import { stripVTControlCharacters } from 'node:util';

import { FileSystem, JsonFile, type IPackageJson } from '@rushstack/node-core-library';
import { StringBufferTerminalProvider, Terminal } from '@rushstack/terminal';

import { VersionManager } from '../../VersionManager';
import { ChangeFiles } from '../../ChangeFiles';
import { ChangelogGenerator } from '../../ChangelogGenerator';
import { RushConfiguration } from '../../../api/RushConfiguration';
import { BumpType } from '../../../api/VersionPolicy';
import { PnpmYamlUtilities } from '../PnpmYamlUtilities';
import type { IPnpmNativeLockfile } from '../PnpmLockfileEditor';
import { createVersionBumpFixture, type IVersionBumpFixture } from './PnpmVersionBumpTestRepo';

describe('Versioned lockfile commands', () => {
  const folders: string[] = [];

  afterEach(() => {
    jest.restoreAllMocks();
    for (const folder of folders.splice(0)) {
      FileSystem.deleteFolder(folder);
    }
  });

  it('keeps a no-op policy check from validating unrelated pre-existing version mismatches', async () => {
    const fixture: IVersionBumpFixture = await createVersionBumpFixture(folders);
    const rushPath: string = path.join(fixture.folder, 'rush.json');
    JsonFile.save(
      { ensureConsistentVersions: true },
      fixture.configuration.defaultSubspace.getCommonVersionsFilePath(),
      { ensureFolderExists: true }
    );
    const policies: Array<Record<string, unknown>> = JsonFile.load(
      fixture.configuration.versionPolicyConfigurationFilePath
    );
    policies[0].version = '1.0.0';
    JsonFile.save(policies, fixture.configuration.versionPolicyConfigurationFilePath);
    const bootstrapPath: string = path.join(fixture.folder, 'bootstrap/package.json');
    const bootstrap: IPackageJson = JsonFile.load(bootstrapPath);
    bootstrap.dependencies!.external = '^3.0.0';
    JsonFile.save(bootstrap, bootstrapPath);
    const lockPath: string = fixture.configuration.defaultSubspace.getCommittedShrinkwrapFilePath();
    const lock: IPnpmNativeLockfile = (await PnpmYamlUtilities.createAsync()).parse(
      FileSystem.readFile(lockPath)
    ) as IPnpmNativeLockfile;
    lock.importers!['../../../bootstrap'].dependencies!.external = { specifier: '^3.0.0', version: '3.0.1' };
    lock.packages!['external@3.0.1'] = structuredClone(lock.packages!['external@2.0.1']);
    lock.snapshots!['external@3.0.1'] = {};
    FileSystem.writeFile(lockPath, (await PnpmYamlUtilities.createAsync()).serialize(lock));
    const configuration: RushConfiguration = RushConfiguration.loadFromConfigurationFile(rushPath);
    for (const subspace of configuration.subspaces) {
      await subspace.getRepoState().refreshStateAsync(configuration, subspace);
    }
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
    git('commit', '-m', 'Initial no-op fixture');

    const result: SpawnSyncReturns<string> = spawnSync(
      process.execPath,
      [
        path.resolve(__dirname, '../../../../lib-commonjs/start.js'),
        'version',
        '--ensure-version-policy',
        '--version-policy',
        'tools',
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
    if (result.status !== 0) {
      throw new Error(result.stdout + result.stderr);
    }

    expect(git('branch', '--show-current').trim()).toBe('main');
    expect(git('diff', '--name-only').trim()).toBe('');
  }, 30_000);

  it.each([false, true])(
    'does not rewrite pending inputs without --apply (publish=%s)',
    async (publish) => {
      const fixture: IVersionBumpFixture = await createVersionBumpFixture(folders);
      const policyPath: string = fixture.configuration.versionPolicyConfigurationFilePath;
      const policies: Array<Record<string, unknown>> = JsonFile.load(policyPath);
      policies[0].dependencies = { versionFormatForPublish: 'exact', versionFormatForCommit: 'original' };
      JsonFile.save(policies, policyPath);
      const toolPath: string = path.join(fixture.folder, 'tool/package.json');
      const tool: IPackageJson = JsonFile.load(toolPath);
      tool.dependencies = { bootstrap: 'workspace:^1.0.0' };
      tool.description = 'user edit to preserve';
      JsonFile.save(tool, toolPath);
      JsonFile.save(
        {
          packageName: 'plugin',
          changes: [{ packageName: 'plugin', type: 'patch', comment: 'Update plugin' }]
        },
        path.join(fixture.configuration.changesFolder, 'plugin', 'preview.json'),
        { ensureFolderExists: true }
      );
      const configuration: RushConfiguration = RushConfiguration.loadFromConfigurationFile(
        path.join(fixture.folder, 'rush.json')
      );
      for (const subspace of configuration.subspaces) {
        await subspace.getRepoState().refreshStateAsync(configuration, subspace);
      }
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
      git('commit', '-m', 'Initial preview fixture');
      const original: string = FileSystem.readFile(toolPath);
      const head: string = git('rev-parse', 'HEAD').trim();

      const result: SpawnSyncReturns<string> = spawnSync(
        process.execPath,
        [
          path.resolve(__dirname, '../../../../lib-commonjs/start.js'),
          'publish',
          '--target-branch',
          'main',
          ...(publish ? ['--publish'] : []),
          '--ignore-git-hooks'
        ],
        {
          cwd: fixture.folder,
          encoding: 'utf8',
          timeout: 20_000,
          env: { ...process.env, RUSH_TEMP_FOLDER: path.join(fixture.folder, 'common/temp') }
        }
      );

      if (publish) {
        expect(result.status).not.toBe(0);
        expect(stripVTControlCharacters(result.stdout + result.stderr)).toMatch(/requires\s+--apply/);
      } else if (result.status !== 0) {
        throw new Error(result.stdout + result.stderr);
      }
      expect(FileSystem.readFile(toolPath)).toBe(original);
      expect(git('rev-parse', 'HEAD').trim()).toBe(head);
      expect(git('branch', '--show-current').trim()).toBe('main');
      expect(git('diff', '--name-only').trim()).toBe('');
    },
    30_000
  );

  it('does not let policy editors overwrite bumped versions with cached manifest data', async () => {
    const fixture: IVersionBumpFixture = await createVersionBumpFixture(folders);
    const policies: Array<Record<string, unknown>> = JsonFile.load(
      fixture.configuration.versionPolicyConfigurationFilePath
    );
    policies[0].version = '1.0.0';
    policies[0].dependencies = { versionFormatForPublish: 'exact', versionFormatForCommit: 'wildcard' };
    JsonFile.save(policies, fixture.configuration.versionPolicyConfigurationFilePath);
    const toolPath: string = path.join(fixture.folder, 'tool/package.json');
    JsonFile.save({ ...JsonFile.load(toolPath), dependencies: { bootstrap: 'workspace:^1.0.0' } }, toolPath);
    const pluginPath: string = path.join(fixture.folder, 'plugin/package.json');
    const plugin: IPackageJson = JsonFile.load(pluginPath);
    plugin.peerDependencies!.tool = '^1.0.0';
    JsonFile.save(plugin, pluginPath);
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
        lock.packages!['plugin@file:../../../plugin'].peerDependencies!.tool = '^1.0.0';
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
    JsonFile.save(
      { packageName: 'tool', changes: [{ packageName: 'tool', type: 'patch', comment: 'Update tool' }] },
      path.join(fixture.configuration.changesFolder, 'tool', 'change.json'),
      { ensureFolderExists: true }
    );
    const git = (...args: string[]): string =>
      execFileSync('git', args, { cwd: fixture.folder, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] });
    git('init', '--initial-branch=main');
    git('config', 'user.name', 'Release fixture');
    git('config', 'user.email', 'fixture@example.com');

    const result: SpawnSyncReturns<string> = spawnSync(
      process.execPath,
      [
        path.resolve(__dirname, '../../../../lib-commonjs/start.js'),
        'publish',
        '--apply',
        '--ignore-git-hooks'
      ],
      {
        cwd: fixture.folder,
        encoding: 'utf8',
        timeout: 20_000,
        env: { ...process.env, RUSH_TEMP_FOLDER: path.join(fixture.folder, 'common/temp') }
      }
    );
    if (result.status !== 0) {
      throw new Error(result.stdout + result.stderr);
    }

    expect(JsonFile.load(toolPath).version).toBe('1.0.1');
    expect(JsonFile.load(toolPath).dependencies.bootstrap).toBe('*');
  }, 30_000);

  it.each([5, 6, 9])('integrates applied version policies with native lockfile format %s', async (format) => {
    const fixture: IVersionBumpFixture = await createVersionBumpFixture(folders, format);
    const lockfile: string = FileSystem.readFile(fixture.lockfilePath);
    const manager: VersionManager = new VersionManager(
      fixture.configuration,
      'fixture@example.com',
      fixture.configuration.versionPolicyConfiguration
    );

    await manager.ensureAsync('tools', true);

    expect(FileSystem.readFile(fixture.lockfilePath)).toBe(lockfile.replace('tool: 1.0.0', 'tool: 1.0.1'));
    expect(manager.updatedFiles).toContain(fixture.lockfilePath);
    expect(manager.updatedFiles).toContain(fixture.statePath);
  });

  it('does not mutate lockfiles or state during a version dry run', async () => {
    const fixture: IVersionBumpFixture = await createVersionBumpFixture(folders);
    const lockfile: string = FileSystem.readFile(fixture.lockfilePath);
    const state: string = FileSystem.readFile(fixture.statePath);
    const manager: VersionManager = new VersionManager(
      fixture.configuration,
      'fixture@example.com',
      fixture.configuration.versionPolicyConfiguration
    );

    await manager.ensureAsync('tools', false);

    expect(FileSystem.readFile(fixture.lockfilePath)).toBe(lockfile);
    expect(FileSystem.readFile(fixture.statePath)).toBe(state);
    expect(manager.updatedFiles.size).toBe(0);
    expect(JsonFile.load(path.join(fixture.folder, 'tool/package.json')).version).toBe('1.0.0');
  });

  it('restores generated version files when a peer cannot use the frozen resolution', async () => {
    const fixture: IVersionBumpFixture = await createVersionBumpFixture(folders, 9, '0.9.9');
    const lockfile: string = FileSystem.readFile(fixture.lockfilePath);
    const state: string = FileSystem.readFile(fixture.statePath);
    const manager: VersionManager = new VersionManager(
      fixture.configuration,
      'fixture@example.com',
      fixture.configuration.versionPolicyConfiguration
    );

    await expect(manager.ensureAsync('tools', true)).rejects.toThrow('does not satisfy "1.0.1"');

    expect(FileSystem.readFile(fixture.lockfilePath)).toBe(lockfile);
    expect(FileSystem.readFile(fixture.statePath)).toBe(state);
    expect(JsonFile.load(path.join(fixture.folder, 'tool/package.json')).version).toBe('1.0.0');
    expect(JsonFile.load(path.join(fixture.folder, 'plugin/package.json')).peerDependencies.tool).toBe(
      '1.0.0'
    );
    expect(await new ChangeFiles(fixture.configuration).getAllChangeFilesAsync()).toEqual([]);
  });

  it('restores earlier changelogs when a later changelog write fails', async () => {
    const fixture: IVersionBumpFixture = await createVersionBumpFixture(folders);
    const before: Map<string, string> = new Map(
      [
        fixture.lockfilePath,
        fixture.statePath,
        fixture.configuration.versionPolicyConfigurationFilePath,
        path.join(fixture.folder, 'tool/package.json'),
        path.join(fixture.folder, 'plugin/package.json')
      ].map((filePath) => [filePath, FileSystem.readFile(filePath)])
    );
    const changelogPaths = fixture.configuration.projects.map((project) =>
      ChangelogGenerator.getChangelogPaths(project.projectFolder)
    );
    const markdownFiles: Set<string> = new Set(
      changelogPaths.map(({ markdownFilePath }) => markdownFilePath)
    );
    let markdownAttempts: number = 0;
    const write: typeof FileSystem.writeFile = FileSystem.writeFile.bind(FileSystem);
    jest.spyOn(FileSystem, 'writeFile').mockImplementation((filePath, contents, options) => {
      if (markdownFiles.has(filePath) && ++markdownAttempts === 2) {
        throw new Error('Cannot write second changelog');
      }
      write(filePath, contents, options);
    });
    const manager: VersionManager = new VersionManager(
      fixture.configuration,
      'fixture@example.com',
      fixture.configuration.versionPolicyConfiguration
    );

    await expect(
      manager.bumpAsync(
        new Terminal(new StringBufferTerminalProvider()),
        'tools',
        BumpType.patch,
        undefined,
        true
      )
    ).rejects.toThrow('Cannot write second changelog');

    expect(markdownAttempts).toBe(2);
    for (const [filePath, contents] of before) {
      expect(FileSystem.readFile(filePath)).toBe(contents);
    }
    for (const { jsonFilePath, markdownFilePath } of changelogPaths) {
      expect(FileSystem.exists(jsonFilePath)).toBe(false);
      expect(FileSystem.exists(markdownFilePath)).toBe(false);
    }
    expect(await new ChangeFiles(fixture.configuration).getAllChangeFilesAsync()).toEqual([]);
  });

  it.each([
    { command: 'version', migration: false },
    { command: 'version', migration: true },
    { command: 'publish', migration: true }
  ])(
    'automatically commits generated files without unrelated edits ($command, migration: $migration)',
    async ({ command, migration }) => {
      const fixture: IVersionBumpFixture = await createVersionBumpFixture(folders);
      if (migration) {
        for (const name of ['tool', 'plugin']) {
          const filePath: string = path.join(fixture.folder, name, 'package.json');
          const manifest: IPackageJson = JsonFile.load(filePath);
          manifest.version = '1.0.1';
          if (manifest.peerDependencies) manifest.peerDependencies.tool = '1.0.1';
          JsonFile.save(manifest, filePath);
        }
        const state: Record<string, string> = JsonFile.load(fixture.statePath);
        state.packageJsonInjectedDependenciesHash = '3534ebd8fce0418d166d2af00c39855c06309dca';
        JsonFile.save(state, fixture.statePath, { updateExistingFile: true });
      }
      if (command === 'publish') {
        JsonFile.save(
          {
            packageName: 'plugin',
            changes: [{ packageName: 'plugin', type: 'none', comment: '' }]
          },
          path.join(fixture.folder, 'common/changes/plugin/migrate.json'),
          { ensureFolderExists: true }
        );
      }

      const remote: string = fs.realpathSync.native(
        fs.mkdtempSync(path.join(__dirname, 'version-bump-remote-'))
      );
      folders.push(remote);
      const git = (...args: string[]): string =>
        execFileSync('git', args, { cwd: fixture.folder, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] });
      git('init', '--initial-branch=main');
      git('config', 'user.name', 'Release fixture');
      git('config', 'user.email', 'fixture@example.com');
      git('config', 'core.hooksPath', '.git/no-hooks');
      git('init', '--bare', remote);
      FileSystem.writeFile(path.join(fixture.folder, 'unrelated.txt'), 'original\n');
      git('add', '.');
      git('commit', '-m', 'Initial release fixture');
      const initial: string = git('rev-parse', 'HEAD').trim();
      git('remote', 'add', 'origin', remote);
      git('push', '--set-upstream', 'origin', 'main');
      FileSystem.writeFile(path.join(fixture.folder, 'unrelated.txt'), 'uncommitted user edit\n');

      const result: SpawnSyncReturns<string> = spawnSync(
        process.execPath,
        [
          path.resolve(__dirname, '../../../../lib-commonjs/start.js'),
          command,
          ...(command === 'version' ? ['--ensure-version-policy', '--version-policy', 'tools'] : ['--apply']),
          '--target-branch',
          'main',
          '--ignore-git-hooks'
        ],
        {
          cwd: fixture.folder,
          encoding: 'utf8',
          env: { ...process.env, RUSH_TEMP_FOLDER: path.join(fixture.folder, 'common/temp') },
          timeout: 20_000
        }
      );
      if (result.status !== 0) throw new Error(result.stdout + result.stderr);

      const changed: string[] = git('diff', '--name-only', initial, 'origin/main').trim().split('\n');
      expect(changed).toContain('common/config/subspaces/tests/pnpm-lock.yaml');
      expect(changed).toContain('common/config/subspaces/tests/repo-state.json');
      expect(changed).not.toContain('unrelated.txt');
      if (!migration) expect(changed.some((filePath) => filePath.startsWith('common/changes/'))).toBe(true);
      expect(git('show', 'origin/main:unrelated.txt')).toBe('original\n');
      expect(FileSystem.readFile(path.join(fixture.folder, 'unrelated.txt'))).toBe('uncommitted user edit\n');
      expect(git('branch', '--show-current').trim()).toBe('main');
    },
    30_000
  );

  it.each([
    { command: 'version', input: 'manifest' },
    { command: 'publish', input: 'manifest' },
    { command: 'version', input: 'untracked-changefile' }
  ])(
    'rejects pre-existing $input edits before $command automatically commits anything',
    async ({ command, input }) => {
      const fixture: IVersionBumpFixture = await createVersionBumpFixture(folders);
      JsonFile.save(
        {
          packageName: 'plugin',
          changes: [{ packageName: 'plugin', type: 'none', comment: '' }]
        },
        path.join(fixture.folder, 'common/changes/plugin/change.json'),
        { ensureFolderExists: true }
      );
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
      git('commit', '-m', 'Initial release fixture');
      const initial: string = git('rev-parse', 'HEAD').trim();
      const manifestPath: string = path.join(fixture.folder, 'plugin/package.json');
      const manifest: IPackageJson = JsonFile.load(manifestPath);
      if (input === 'manifest') {
        manifest.description = 'uncommitted user edit';
        JsonFile.save(manifest, manifestPath);
      } else {
        JsonFile.save(
          {
            packageName: 'plugin',
            changes: [{ packageName: 'plugin', type: 'none', comment: '' }]
          },
          path.join(fixture.folder, 'common/changes/untracked/input.json'),
          { ensureFolderExists: true }
        );
      }
      const state: string = FileSystem.readFile(fixture.statePath);

      const result: SpawnSyncReturns<string> = spawnSync(
        process.execPath,
        [
          path.resolve(__dirname, '../../../../lib-commonjs/start.js'),
          command,
          ...(command === 'version' ? ['--ensure-version-policy', '--version-policy', 'tools'] : ['--apply']),
          '--target-branch',
          'main',
          '--ignore-git-hooks'
        ],
        {
          cwd: fixture.folder,
          encoding: 'utf8',
          env: { ...process.env, RUSH_TEMP_FOLDER: path.join(fixture.folder, 'common/temp') },
          timeout: 20_000
        }
      );

      expect(result.status).not.toBe(0);
      expect(result.stdout + result.stderr).toContain('pre-existing edits');
      expect(git('rev-parse', 'HEAD').trim()).toBe(initial);
      expect(git('branch', '--show-current').trim()).toBe('main');
      expect(git('diff', '--cached', '--name-only')).toBe('');
      if (input === 'manifest') {
        expect(JsonFile.load(manifestPath).description).toBe('uncommitted user edit');
      } else {
        expect(FileSystem.exists(path.join(fixture.folder, 'common/changes/untracked/input.json'))).toBe(
          true
        );
      }
      expect(JsonFile.load(manifestPath).version).toBe('1.0.0');
      expect(FileSystem.readFile(fixture.statePath)).toBe(state);
    },
    30_000
  );

  it('restores an overridden version policy when its new version cannot use the frozen peers', async () => {
    const fixture: IVersionBumpFixture = await createVersionBumpFixture(folders, 9, '0.9.9');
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
    git('commit', '-m', 'Initial release fixture');
    const policyPath: string = fixture.configuration.versionPolicyConfigurationFilePath;
    const originalPolicy: string = FileSystem.readFile(policyPath);
    const state: string = FileSystem.readFile(fixture.statePath);
    const initial: string = git('rev-parse', 'HEAD').trim();

    const result: SpawnSyncReturns<string> = spawnSync(
      process.execPath,
      [
        path.resolve(__dirname, '../../../../lib-commonjs/start.js'),
        'version',
        '--ensure-version-policy',
        '--version-policy',
        'tools',
        '--override-version',
        '2.0.0',
        '--target-branch',
        'main',
        '--ignore-git-hooks'
      ],
      {
        cwd: fixture.folder,
        encoding: 'utf8',
        env: { ...process.env, RUSH_TEMP_FOLDER: path.join(fixture.folder, 'common/temp') },
        timeout: 20_000
      }
    );

    expect(result.status).not.toBe(0);
    expect(stripVTControlCharacters(result.stdout + result.stderr)).toMatch(/does not satisfy\s+"2\.0\.0"/);
    expect(FileSystem.readFile(policyPath)).toBe(originalPolicy);
    expect(FileSystem.readFile(fixture.statePath)).toBe(state);
    expect(JsonFile.load(path.join(fixture.folder, 'tool/package.json')).version).toBe('1.0.0');
    expect(git('rev-parse', 'HEAD').trim()).toBe(initial);
  }, 30_000);
});
