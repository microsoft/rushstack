// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import * as fs from 'node:fs';
import * as path from 'node:path';
import { execFileSync, spawnSync, type SpawnSyncReturns } from 'node:child_process';
import { stripVTControlCharacters } from 'node:util';

import * as yaml from 'js-yaml';

import { FileSystem, JsonFile, type IPackageJson } from '@rushstack/node-core-library';

import { RushConfiguration } from '../../../api/RushConfiguration';
import { VersionManager } from '../../VersionManager';
import { ChangeFiles } from '../../ChangeFiles';
import { PnpmLockfileEditor, type IPnpmNativeLockfile } from '../PnpmLockfileEditor';
import { PnpmVersionBumpReconciler } from '../PnpmVersionBumpReconciler';
import { PNPM_SHRINKWRAP_YAML_FORMAT } from '../PnpmYamlCommon';

interface IFixture {
  folder: string;
  configuration: RushConfiguration;
  lockfilePath: string;
  statePath: string;
}

describe(PnpmVersionBumpReconciler.name, () => {
  const folders: string[] = [];

  function createFixture(lockfileVersion: number = 9, lockedPeer?: string): IFixture {
    const folder: string = fs.realpathSync.native(
      fs.mkdtempSync(path.join(__dirname, 'version-bump-lockfile-'))
    );
    folders.push(folder);
    const save = (relativePath: string, value: object): void => {
      JsonFile.save(value, path.join(folder, relativePath), { ensureFolderExists: true });
    };
    save('rush.json', {
      rushVersion: '5.183.0',
      pnpmVersion: '10.27.0',
      projectFolderMinDepth: 1,
      projectFolderMaxDepth: 2,
      projects: [
        { packageName: 'tool', projectFolder: 'tool', shouldPublish: true, versionPolicyName: 'tools' },
        { packageName: 'plugin', projectFolder: 'plugin', shouldPublish: true },
        {
          packageName: 'bootstrap',
          projectFolder: 'bootstrap',
          decoupledLocalDependencies: ['tool']
        },
        { packageName: 'consumer', projectFolder: 'consumer', subspaceName: 'tests' }
      ]
    });
    save('common/config/rush/subspaces.json', { subspacesEnabled: true, subspaceNames: ['tests'] });
    save('common/config/rush/pnpm-config.json', {
      useWorkspaces: true,
      autoInstallPeers: false,
      preventManualShrinkwrapChanges: true
    });
    save('common/config/rush/experiments.json', { exemptDecoupledDependenciesBetweenSubspaces: true });
    save('common/config/rush/version-policies.json', [
      { policyName: 'tools', definitionName: 'lockStepVersion', version: '1.0.1', mainProject: 'tool' }
    ]);
    save('tool/package.json', { name: 'tool', version: '1.0.0' });
    save('plugin/package.json', {
      name: 'plugin',
      version: '1.0.0',
      dependencies: { external: '~2.0.0' },
      peerDependencies: { tool: '1.0.0' },
      devDependencies: { bootstrap: 'workspace:*' }
    });
    save('bootstrap/package.json', {
      name: 'bootstrap',
      version: '1.0.0',
      private: true,
      dependencies: { tool: '0.9.9' }
    });
    save('consumer/package.json', {
      name: 'consumer',
      version: '1.0.0',
      private: true,
      dependencies: { plugin: 'workspace:*', tool: 'workspace:*' },
      dependenciesMeta: { plugin: { injected: true }, tool: { injected: true } }
    });

    const dependency = (specifier: string, version: string): string | object =>
      lockfileVersion < 6 ? version : { specifier, version };
    const pluginId: string =
      lockfileVersion >= 9 ? 'plugin@file:../../../plugin' : 'file:../../../plugin(tool@file:../../../tool)';
    const toolId: string = lockfileVersion >= 9 ? 'tool@file:../../../tool' : 'file:../../../tool';
    const pluginSnapshot: Record<string, unknown> = {
      dependencies: { tool: lockedPeer ?? 'file:../../../tool', external: '2.0.1' }
    };
    const testsLockfile: Record<string, unknown> = {
      lockfileVersion: String(lockfileVersion) + '.0',
      settings: { autoInstallPeers: false, excludeLinksFromLockfile: false },
      importers: {
        '.': {},
        '../../../consumer': {
          ...(lockfileVersion < 6 ? { specifiers: { plugin: 'file:../plugin', tool: 'file:../tool' } } : {}),
          dependencies: {
            plugin: dependency(
              'file:../plugin',
              lockfileVersion >= 9 ? 'file:../../../plugin(tool@file:../../../tool)' : pluginId
            ),
            tool: dependency('file:../tool', 'file:../../../tool')
          }
        }
      },
      packages: {
        [pluginId]: {
          resolution: { directory: '../../../plugin', type: 'directory' },
          peerDependencies: { tool: '1.0.0' },
          ...(lockfileVersion < 9 ? pluginSnapshot : {})
        },
        [toolId]: { resolution: { directory: '../../../tool', type: 'directory' } },
        'external@2.0.1': { resolution: { integrity: 'sha512-unchanged-external' } },
        'tool@0.9.9': { resolution: { integrity: 'sha512-unchanged-bootstrap' } }
      },
      ...(lockfileVersion >= 9
        ? {
            snapshots: {
              [`${pluginId}(tool@file:../../../tool)`]: pluginSnapshot,
              [toolId]: {},
              'external@2.0.1': {},
              'tool@0.9.9': {}
            }
          }
        : {})
    };
    const defaultLockfile: Record<string, unknown> = {
      lockfileVersion: String(lockfileVersion) + '.0',
      importers: {
        '.': {},
        '../../../tool': {},
        '../../../plugin': {
          ...(lockfileVersion < 6 ? { specifiers: { external: '~2.0.0', bootstrap: 'workspace:*' } } : {}),
          dependencies: { external: dependency('~2.0.0', '2.0.1') },
          devDependencies: { bootstrap: dependency('workspace:*', 'link:../bootstrap') }
        },
        '../../../bootstrap': {
          ...(lockfileVersion < 6 ? { specifiers: { tool: '0.9.9' } } : {}),
          dependencies: { tool: dependency('0.9.9', '0.9.9') }
        }
      },
      packages: {
        'external@2.0.1': { resolution: { integrity: 'sha512-unchanged-external' } },
        'tool@0.9.9': { resolution: { integrity: 'sha512-unchanged-bootstrap' } }
      },
      ...(lockfileVersion >= 9 ? { snapshots: { 'external@2.0.1': {}, 'tool@0.9.9': {} } } : {})
    };
    for (const [name, data] of [
      ['default', defaultLockfile],
      ['tests', testsLockfile]
    ] as const) {
      FileSystem.writeFile(
        path.join(folder, 'common/config/subspaces', name, 'pnpm-lock.yaml'),
        yaml.dump(data, PNPM_SHRINKWRAP_YAML_FORMAT),
        { ensureFolderExists: true }
      );
    }

    const configuration: RushConfiguration = RushConfiguration.loadFromConfigurationFile(
      path.join(folder, 'rush.json')
    );
    for (const subspace of configuration.subspaces)
      subspace.getRepoState().refreshState(configuration, subspace);
    return {
      folder,
      configuration,
      lockfilePath: configuration.getSubspace('tests').getCommittedShrinkwrapFilePath(),
      statePath: configuration.getSubspace('tests').getRepoStateFilePath()
    };
  }

  afterEach(() => {
    for (const folder of folders.splice(0)) FileSystem.deleteFolder(folder);
  });

  it.each([5, 6, 9])(
    'keeps every resolution frozen when applying a version bump to lockfile format %s',
    (format) => {
      const fixture: IFixture = createFixture(format);
      const before: string = FileSystem.readFile(fixture.lockfilePath);
      const defaultLockfile: string = fixture.configuration.defaultSubspace.getCommittedShrinkwrapFilePath();
      const beforeDefault: string = FileSystem.readFile(defaultLockfile);
      const manager: VersionManager = new VersionManager(
        fixture.configuration,
        'fixture@example.com',
        fixture.configuration.versionPolicyConfiguration
      );

      manager.ensure('tools', true);

      expect(FileSystem.readFile(fixture.lockfilePath)).toBe(before.replace('tool: 1.0.0', 'tool: 1.0.1'));
      expect(FileSystem.readFile(defaultLockfile)).toBe(beforeDefault);
      expect(manager.updatedFiles).toContain(fixture.lockfilePath);
      expect(manager.updatedFiles).toContain(fixture.statePath);
      const configuration: RushConfiguration = RushConfiguration.loadFromConfigurationFile(
        path.join(fixture.folder, 'rush.json')
      );
      expect(configuration.getSubspace('tests').getRepoState().packageJsonInjectedDependenciesHash).toBe(
        configuration.getSubspace('tests').getPackageJsonInjectedDependenciesHash()
      );
      expect([...new PnpmVersionBumpReconciler(configuration).reconcile(configuration)]).toEqual([]);
    }
  );

  it('keeps cross-subspace file references stable when workspace ranges are bumped', () => {
    const fixture: IFixture = createFixture();
    const filePath: string = path.join(fixture.folder, 'consumer/package.json');
    const consumer: IPackageJson = JsonFile.load(filePath);
    consumer.dependencies!.tool = 'workspace:^1.0.0';
    JsonFile.save(consumer, filePath);
    const before: string = FileSystem.readFile(fixture.lockfilePath);
    const configuration: RushConfiguration = RushConfiguration.loadFromConfigurationFile(
      path.join(fixture.folder, 'rush.json')
    );
    const subspace = configuration.getSubspace('tests');
    subspace.getRepoState().refreshState(configuration, subspace);
    const reconciler: PnpmVersionBumpReconciler = new PnpmVersionBumpReconciler(configuration);
    consumer.dependencies!.tool = 'workspace:^1.0.1';
    JsonFile.save(consumer, filePath);
    const toolFile: string = path.join(fixture.folder, 'tool/package.json');
    const tool: IPackageJson = JsonFile.load(toolFile);
    tool.version = '1.0.1';
    JsonFile.save(tool, toolFile);
    const pluginFile: string = path.join(fixture.folder, 'plugin/package.json');
    const plugin: IPackageJson = JsonFile.load(pluginFile);
    plugin.peerDependencies!.tool = '1.0.1';
    JsonFile.save(plugin, pluginFile);
    const after: RushConfiguration = RushConfiguration.loadFromConfigurationFile(
      path.join(fixture.folder, 'rush.json')
    );

    reconciler.reconcile(after);

    expect(FileSystem.readFile(fixture.lockfilePath)).toBe(before.replace('tool: 1.0.0', 'tool: 1.0.1'));
  });

  it('updates same-subspace importer specifiers without selecting another dependency', () => {
    const fixture: IFixture = createFixture();
    const pluginFile: string = path.join(fixture.folder, 'plugin/package.json');
    const plugin: IPackageJson = JsonFile.load(pluginFile);
    plugin.devDependencies!.bootstrap = 'workspace:^1.0.0';
    JsonFile.save(plugin, pluginFile);
    const lockfilePath: string = fixture.configuration.defaultSubspace.getCommittedShrinkwrapFilePath();
    const editor: PnpmLockfileEditor = new PnpmLockfileEditor(FileSystem.readFile(lockfilePath));
    editor.updateScalar(
      ['importers', '../../../plugin', 'devDependencies', 'bootstrap', 'specifier'],
      'workspace:^1.0.0'
    );
    const before: string = editor.serialize();
    FileSystem.writeFile(lockfilePath, before);
    const configuration: RushConfiguration = RushConfiguration.loadFromConfigurationFile(
      path.join(fixture.folder, 'rush.json')
    );
    for (const subspace of configuration.subspaces)
      subspace.getRepoState().refreshState(configuration, subspace);
    const reconciler: PnpmVersionBumpReconciler = new PnpmVersionBumpReconciler(configuration);
    plugin.devDependencies!.bootstrap = 'workspace:^1.0.1';
    JsonFile.save(plugin, pluginFile);
    const bootstrapFile: string = path.join(fixture.folder, 'bootstrap/package.json');
    const bootstrap: IPackageJson = JsonFile.load(bootstrapFile);
    bootstrap.version = '1.0.1';
    JsonFile.save(bootstrap, bootstrapFile);

    reconciler.reconcile(RushConfiguration.loadFromConfigurationFile(path.join(fixture.folder, 'rush.json')));

    expect(FileSystem.readFile(lockfilePath)).toBe(before.replace('workspace:^1.0.0', 'workspace:^1.0.1'));
  });

  it('keeps catalog-backed relative workspace aliases bound to their owning subspace', () => {
    const fixture: IFixture = createFixture();
    JsonFile.save(
      {
        useWorkspaces: true,
        autoInstallPeers: false,
        preventManualShrinkwrapChanges: true,
        globalCatalogs: { default: { alias: 'workspace:../../../tool' } }
      },
      path.join(fixture.folder, 'common/config/rush/pnpm-config.json')
    );
    const pluginPath: string = path.join(fixture.folder, 'plugin/package.json');
    const plugin: IPackageJson = JsonFile.load(pluginPath);
    plugin.dependencies!.alias = 'catalog:';
    JsonFile.save(plugin, pluginPath);
    const defaultLockPath: string = fixture.configuration.defaultSubspace.getCommittedShrinkwrapFilePath();
    const defaultLock: IPnpmNativeLockfile = yaml.load(
      FileSystem.readFile(defaultLockPath)
    ) as IPnpmNativeLockfile;
    defaultLock.importers!['../../../plugin'].dependencies!.alias = {
      specifier: 'catalog:',
      version: 'link:../tool'
    };
    FileSystem.writeFile(defaultLockPath, yaml.dump(defaultLock, PNPM_SHRINKWRAP_YAML_FORMAT));
    const testsLock: IPnpmNativeLockfile = yaml.load(
      FileSystem.readFile(fixture.lockfilePath)
    ) as IPnpmNativeLockfile;
    testsLock.snapshots!['plugin@file:../../../plugin(tool@file:../../../tool)'].dependencies!.alias =
      'file:../../../tool';
    const before: string = yaml.dump(testsLock, PNPM_SHRINKWRAP_YAML_FORMAT);
    FileSystem.writeFile(fixture.lockfilePath, before);
    const configuration: RushConfiguration = RushConfiguration.loadFromConfigurationFile(
      path.join(fixture.folder, 'rush.json')
    );
    for (const subspace of configuration.subspaces)
      subspace.getRepoState().refreshState(configuration, subspace);
    const manager: VersionManager = new VersionManager(
      configuration,
      'fixture@example.com',
      configuration.versionPolicyConfiguration
    );

    manager.ensure('tools', true);

    expect(FileSystem.readFile(fixture.lockfilePath)).toBe(before.replace('tool: 1.0.0', 'tool: 1.0.1'));
    expect(FileSystem.readFile(defaultLockPath)).toBe(yaml.dump(defaultLock, PNPM_SHRINKWRAP_YAML_FORMAT));
  });

  it('rolls back version files and does not rewrite locks or hashes when a peer needs a new resolution', async () => {
    const fixture: IFixture = createFixture(9, '0.9.9');
    const lockfile: string = FileSystem.readFile(fixture.lockfilePath);
    const state: string = FileSystem.readFile(fixture.statePath);
    const manager: VersionManager = new VersionManager(
      fixture.configuration,
      'fixture@example.com',
      fixture.configuration.versionPolicyConfiguration
    );

    expect(() => manager.ensure('tools', true)).toThrow('does not satisfy "1.0.1"');
    expect(FileSystem.readFile(fixture.lockfilePath)).toBe(lockfile);
    expect(FileSystem.readFile(fixture.statePath)).toBe(state);
    expect(JsonFile.load(path.join(fixture.folder, 'tool/package.json')).version).toBe('1.0.0');
    expect(JsonFile.load(path.join(fixture.folder, 'plugin/package.json')).peerDependencies.tool).toBe(
      '1.0.0'
    );
    expect(await new ChangeFiles(fixture.configuration).getAllChangeFilesAsync()).toEqual([]);
  });

  it('does not mutate lockfiles or state during a version dry run', () => {
    const fixture: IFixture = createFixture();
    const lockfile: string = FileSystem.readFile(fixture.lockfilePath);
    const state: string = FileSystem.readFile(fixture.statePath);
    const manager: VersionManager = new VersionManager(
      fixture.configuration,
      'fixture@example.com',
      fixture.configuration.versionPolicyConfiguration
    );

    manager.ensure('tools', false);

    expect(FileSystem.readFile(fixture.lockfilePath)).toBe(lockfile);
    expect(FileSystem.readFile(fixture.statePath)).toBe(state);
    expect(manager.updatedFiles.size).toBe(0);
    expect(JsonFile.load(path.join(fixture.folder, 'tool/package.json')).version).toBe('1.0.0');
  });

  it('does not acknowledge unrelated changes to injected production dependencies', () => {
    const fixture: IFixture = createFixture();
    const filePath: string = path.join(fixture.folder, 'plugin/package.json');
    const plugin: IPackageJson = JsonFile.load(filePath);
    plugin.dependencies!.external = '~3.0.0';
    JsonFile.save(plugin, filePath);
    const configuration: RushConfiguration = RushConfiguration.loadFromConfigurationFile(
      path.join(fixture.folder, 'rush.json')
    );
    const state: string = FileSystem.readFile(fixture.statePath);

    expect(() => new PnpmVersionBumpReconciler(configuration)).toThrow('already outdated');
    expect(FileSystem.readFile(fixture.statePath)).toBe(state);
  });

  it('does not retarget a workspace alias while rewriting a version specifier', () => {
    const fixture: IFixture = createFixture();
    const reconciler: PnpmVersionBumpReconciler = new PnpmVersionBumpReconciler(fixture.configuration);
    const lockfile: string = FileSystem.readFile(fixture.lockfilePath);
    const state: string = FileSystem.readFile(fixture.statePath);
    const filePath: string = path.join(fixture.folder, 'plugin/package.json');
    const plugin: IPackageJson = JsonFile.load(filePath);
    plugin.devDependencies!.bootstrap = 'workspace:tool@*';
    JsonFile.save(plugin, filePath);
    const configuration: RushConfiguration = RushConfiguration.loadFromConfigurationFile(
      path.join(fixture.folder, 'rush.json')
    );

    expect(() => reconciler.reconcile(configuration)).toThrow('dependency target');
    expect(FileSystem.readFile(fixture.lockfilePath)).toBe(lockfile);
    expect(FileSystem.readFile(fixture.statePath)).toBe(state);
  });

  it('does not acknowledge installation-setting changes made during a version operation', () => {
    const fixture: IFixture = createFixture();
    const reconciler: PnpmVersionBumpReconciler = new PnpmVersionBumpReconciler(fixture.configuration);
    const lockfile: string = FileSystem.readFile(fixture.lockfilePath);
    const state: string = FileSystem.readFile(fixture.statePath);
    JsonFile.save(
      { preferredVersions: { external: '~3.0.0' } },
      fixture.configuration.getSubspace('tests').getCommonVersionsFilePath(),
      { ensureFolderExists: true }
    );
    const configuration: RushConfiguration = RushConfiguration.loadFromConfigurationFile(
      path.join(fixture.folder, 'rush.json')
    );

    expect(() => reconciler.reconcile(configuration)).toThrow('Installation settings changed');
    expect(FileSystem.readFile(fixture.lockfilePath)).toBe(lockfile);
    expect(FileSystem.readFile(fixture.statePath)).toBe(state);
  });

  it('migrates the old peer-normalized fingerprint without a dependency update or a new version bump', () => {
    const fixture: IFixture = createFixture();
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
    const configuration: RushConfiguration = RushConfiguration.loadFromConfigurationFile(
      path.join(fixture.folder, 'rush.json')
    );
    const before: string = FileSystem.readFile(fixture.lockfilePath);
    const manager: VersionManager = new VersionManager(
      configuration,
      'fixture@example.com',
      configuration.versionPolicyConfiguration
    );

    manager.ensure('tools', true);

    expect(FileSystem.readFile(fixture.lockfilePath)).toBe(before.replace('tool: 1.0.0', 'tool: 1.0.1'));
    expect(manager.updatedProjects.size).toBe(0);
    expect(manager.updatedFiles).toContain(fixture.lockfilePath);
    const updated: RushConfiguration = RushConfiguration.loadFromConfigurationFile(
      path.join(fixture.folder, 'rush.json')
    );
    expect(updated.getSubspace('tests').getRepoState().packageJsonInjectedDependenciesHash).toBe(
      updated.getSubspace('tests').getPackageJsonInjectedDependenciesHash()
    );
    const editor: PnpmLockfileEditor = new PnpmLockfileEditor(FileSystem.readFile(fixture.lockfilePath));
    expect(editor.data.packages!['tool@0.9.9'].resolution).toEqual({
      integrity: 'sha512-unchanged-bootstrap'
    });
  });

  it.each([
    { command: 'version', migration: false },
    { command: 'version', migration: true },
    { command: 'publish', migration: true }
  ])(
    'automatically commits generated files without unrelated edits ($command, migration: $migration)',
    ({ command, migration }) => {
      const fixture: IFixture = createFixture();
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
    ({ command, input }) => {
      const fixture: IFixture = createFixture();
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

  it('restores an overridden version policy when its new version cannot use the frozen peers', () => {
    const fixture: IFixture = createFixture(9, '0.9.9');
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
