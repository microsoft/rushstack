// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import * as path from 'node:path';

import { FileSystem, JsonFile } from '@rushstack/node-core-library';

import { RushConfiguration } from '../../../api/RushConfiguration';
import { PnpmLockfileEditor, type IPnpmNativeLockfile } from '../PnpmLockfileEditor';
import { PnpmVersionBumpReconciler } from '../PnpmVersionBumpReconciler';
import { parsePnpmYaml, serializePnpmYaml } from '../PnpmYamlUtilities';
import {
  createVersionBumpFixture,
  updateFixturePackage,
  applyFixtureVersionBump,
  type IVersionBumpFixture
} from './PnpmVersionBumpTestRepo';

describe(PnpmVersionBumpReconciler.name, () => {
  const folders: string[] = [];

  afterEach(() => {
    jest.restoreAllMocks();
    for (const folder of folders.splice(0)) {
      FileSystem.deleteFolder(folder);
    }
  });

  it.each([5, 6, 9])(
    'preserves every resolution and unrelated byte in lockfile format %s',
    async (format) => {
      const fixture: IVersionBumpFixture = createVersionBumpFixture(folders, format);
      const before: string = FileSystem.readFile(fixture.lockfilePath);
      const defaultPath: string = fixture.configuration.defaultSubspace.getCommittedShrinkwrapFilePath();
      const beforeDefault: string = FileSystem.readFile(defaultPath);
      const reconciler: PnpmVersionBumpReconciler = await PnpmVersionBumpReconciler.createAsync(
        fixture.configuration
      );
      const configuration: RushConfiguration = applyFixtureVersionBump(fixture);

      const files: ReadonlySet<string> = await reconciler.reconcileAsync(configuration);

      expect(FileSystem.readFile(fixture.lockfilePath)).toBe(before.replace('tool: 1.0.0', 'tool: 1.0.1'));
      expect(FileSystem.readFile(defaultPath)).toBe(beforeDefault);
      expect(files).toEqual(new Set([fixture.lockfilePath, fixture.statePath]));
      expect(configuration.getSubspace('tests').getRepoState().packageJsonInjectedDependenciesHash).toBe(
        configuration.getSubspace('tests').getPackageJsonInjectedDependenciesHash()
      );
      const next: PnpmVersionBumpReconciler = await PnpmVersionBumpReconciler.createAsync(configuration);
      expect(await next.reconcileAsync(configuration)).toEqual(new Set());
    }
  );

  it('keeps cross-subspace file references stable when workspace ranges are bumped', async () => {
    const fixture: IVersionBumpFixture = createVersionBumpFixture(folders);
    updateFixturePackage(fixture, 'consumer', (manifest) => {
      manifest.dependencies!.tool = 'workspace:^1.0.0';
    });
    const configuration: RushConfiguration = RushConfiguration.loadFromConfigurationFile(
      path.join(fixture.folder, 'rush.json')
    );
    configuration
      .getSubspace('tests')
      .getRepoState()
      .refreshState(configuration, configuration.getSubspace('tests'));
    const before: string = FileSystem.readFile(fixture.lockfilePath);
    const reconciler: PnpmVersionBumpReconciler = await PnpmVersionBumpReconciler.createAsync(configuration);
    updateFixturePackage(fixture, 'consumer', (manifest) => {
      manifest.dependencies!.tool = 'workspace:^1.0.1';
    });

    await reconciler.reconcileAsync(applyFixtureVersionBump(fixture));

    expect(FileSystem.readFile(fixture.lockfilePath)).toBe(before.replace('tool: 1.0.0', 'tool: 1.0.1'));
  });

  it('updates same-subspace importer specifiers without selecting another dependency', async () => {
    const fixture: IVersionBumpFixture = createVersionBumpFixture(folders);
    updateFixturePackage(fixture, 'plugin', (manifest) => {
      manifest.devDependencies!.bootstrap = 'workspace:^1.0.0';
    });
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
    for (const subspace of configuration.subspaces) {
      subspace.getRepoState().refreshState(configuration, subspace);
    }
    const reconciler: PnpmVersionBumpReconciler = await PnpmVersionBumpReconciler.createAsync(configuration);
    updateFixturePackage(fixture, 'plugin', (manifest) => {
      manifest.devDependencies!.bootstrap = 'workspace:^1.0.1';
    });
    updateFixturePackage(fixture, 'bootstrap', (manifest) => {
      manifest.version = '1.0.1';
    });

    await reconciler.reconcileAsync(
      RushConfiguration.loadFromConfigurationFile(path.join(fixture.folder, 'rush.json'))
    );

    expect(FileSystem.readFile(lockfilePath)).toBe(before.replace('workspace:^1.0.0', 'workspace:^1.0.1'));
  });

  it('keeps catalog-backed relative workspace aliases bound to their owning subspace', async () => {
    const fixture: IVersionBumpFixture = createVersionBumpFixture(folders);
    JsonFile.save(
      {
        useWorkspaces: true,
        autoInstallPeers: false,
        preventManualShrinkwrapChanges: true,
        globalCatalogs: { default: { alias: 'workspace:../../../tool' } }
      },
      path.join(fixture.folder, 'common/config/rush/pnpm-config.json')
    );
    updateFixturePackage(fixture, 'plugin', (manifest) => {
      manifest.dependencies!.alias = 'catalog:';
    });
    const defaultPath: string = fixture.configuration.defaultSubspace.getCommittedShrinkwrapFilePath();
    const defaultLock: IPnpmNativeLockfile = parsePnpmYaml(
      FileSystem.readFile(defaultPath)
    ) as IPnpmNativeLockfile;
    defaultLock.importers!['../../../plugin'].dependencies!.alias = {
      specifier: 'catalog:',
      version: 'link:../tool'
    };
    FileSystem.writeFile(defaultPath, serializePnpmYaml(defaultLock));
    const testsLock: IPnpmNativeLockfile = parsePnpmYaml(
      FileSystem.readFile(fixture.lockfilePath)
    ) as IPnpmNativeLockfile;
    testsLock.snapshots!['plugin@file:../../../plugin(tool@file:../../../tool)'].dependencies!.alias =
      'file:../../../tool';
    const before: string = serializePnpmYaml(testsLock);
    FileSystem.writeFile(fixture.lockfilePath, before);
    const configuration: RushConfiguration = RushConfiguration.loadFromConfigurationFile(
      path.join(fixture.folder, 'rush.json')
    );
    for (const subspace of configuration.subspaces) {
      subspace.getRepoState().refreshState(configuration, subspace);
    }
    const reconciler: PnpmVersionBumpReconciler = await PnpmVersionBumpReconciler.createAsync(configuration);

    await reconciler.reconcileAsync(applyFixtureVersionBump(fixture));

    expect(FileSystem.readFile(fixture.lockfilePath)).toBe(before.replace('tool: 1.0.0', 'tool: 1.0.1'));
    expect(FileSystem.readFile(defaultPath)).toBe(serializePnpmYaml(defaultLock));
  });

  it('leaves locks and hashes unchanged when a peer requires a new resolution, and can restore version files', async () => {
    const fixture: IVersionBumpFixture = createVersionBumpFixture(folders, 9, '0.9.9');
    const before: string = FileSystem.readFile(fixture.lockfilePath);
    const state: string = FileSystem.readFile(fixture.statePath);
    const reconciler: PnpmVersionBumpReconciler = await PnpmVersionBumpReconciler.createAsync(
      fixture.configuration
    );
    const after: RushConfiguration = applyFixtureVersionBump(fixture);
    const newChangePath: string = path.join(fixture.configuration.changesFolder, 'plugin', 'new.json');
    JsonFile.save({}, newChangePath, { ensureFolderExists: true });

    await expect(reconciler.reconcileAsync(after)).rejects.toThrow('does not satisfy "1.0.1"');
    await reconciler.restoreVersionFilesAsync([
      path.join(fixture.folder, 'tool/package.json'),
      path.join(fixture.folder, 'plugin/package.json'),
      newChangePath
    ]);

    expect(FileSystem.readFile(fixture.lockfilePath)).toBe(before);
    expect(FileSystem.readFile(fixture.statePath)).toBe(state);
    expect(JsonFile.load(path.join(fixture.folder, 'tool/package.json')).version).toBe('1.0.0');
    expect(JsonFile.load(path.join(fixture.folder, 'plugin/package.json')).peerDependencies.tool).toBe(
      '1.0.0'
    );
    expect(FileSystem.exists(newChangePath)).toBe(false);
  });

  it('rejects pre-existing injected dependency changes instead of acknowledging their hash', async () => {
    const fixture: IVersionBumpFixture = createVersionBumpFixture(folders);
    updateFixturePackage(fixture, 'plugin', (manifest) => {
      manifest.dependencies!.external = '~3.0.0';
    });
    const configuration: RushConfiguration = RushConfiguration.loadFromConfigurationFile(
      path.join(fixture.folder, 'rush.json')
    );
    const state: string = FileSystem.readFile(fixture.statePath);

    await expect(PnpmVersionBumpReconciler.createAsync(configuration)).rejects.toThrow('already outdated');
    expect(FileSystem.readFile(fixture.statePath)).toBe(state);
  });

  it('rejects workspace alias retargeting', async () => {
    const fixture: IVersionBumpFixture = createVersionBumpFixture(folders);
    const reconciler: PnpmVersionBumpReconciler = await PnpmVersionBumpReconciler.createAsync(
      fixture.configuration
    );
    const before: string = FileSystem.readFile(fixture.lockfilePath);
    updateFixturePackage(fixture, 'plugin', (manifest) => {
      manifest.devDependencies!.bootstrap = 'workspace:tool@*';
    });
    const configuration: RushConfiguration = RushConfiguration.loadFromConfigurationFile(
      path.join(fixture.folder, 'rush.json')
    );

    await expect(reconciler.reconcileAsync(configuration)).rejects.toThrow('dependency target');
    expect(FileSystem.readFile(fixture.lockfilePath)).toBe(before);
  });

  it('rejects installation-setting changes during a version operation', async () => {
    const fixture: IVersionBumpFixture = createVersionBumpFixture(folders);
    const reconciler: PnpmVersionBumpReconciler = await PnpmVersionBumpReconciler.createAsync(
      fixture.configuration
    );
    const before: string = FileSystem.readFile(fixture.lockfilePath);
    JsonFile.save(
      { preferredVersions: { external: '~3.0.0' } },
      fixture.configuration.getSubspace('tests').getCommonVersionsFilePath(),
      { ensureFolderExists: true }
    );
    const configuration: RushConfiguration = RushConfiguration.loadFromConfigurationFile(
      path.join(fixture.folder, 'rush.json')
    );

    await expect(reconciler.reconcileAsync(configuration)).rejects.toThrow('Installation settings changed');
    expect(FileSystem.readFile(fixture.lockfilePath)).toBe(before);
  });

  it('restores an earlier lockfile write if saving its state fails', async () => {
    const fixture: IVersionBumpFixture = createVersionBumpFixture(folders);
    const before: string = FileSystem.readFile(fixture.lockfilePath);
    const state: string = FileSystem.readFile(fixture.statePath);
    const reconciler: PnpmVersionBumpReconciler = await PnpmVersionBumpReconciler.createAsync(
      fixture.configuration
    );
    const configuration: RushConfiguration = applyFixtureVersionBump(fixture);
    const writeFileAsync: typeof FileSystem.writeFileAsync = FileSystem.writeFileAsync;
    jest.spyOn(FileSystem, 'writeFileAsync').mockImplementation(async (filePath, contents, options) => {
      if (filePath === fixture.statePath) {
        throw new Error('Cannot save state');
      }
      await writeFileAsync(filePath, contents, options);
    });

    await expect(reconciler.reconcileAsync(configuration)).rejects.toThrow('Cannot save state');
    expect(FileSystem.readFile(fixture.lockfilePath)).toBe(before);
    expect(FileSystem.readFile(fixture.statePath)).toBe(state);
  });

  it('refuses dependent subspaces without a committed frozen baseline', async () => {
    const fixture: IVersionBumpFixture = createVersionBumpFixture(folders);
    FileSystem.deleteFile(fixture.lockfilePath);

    await expect(PnpmVersionBumpReconciler.createAsync(fixture.configuration)).rejects.toThrow(
      'no committed lockfile'
    );
    expect(JsonFile.load(path.join(fixture.folder, 'tool/package.json')).version).toBe('1.0.0');
  });

  it('refuses multiple existing variant lockfiles before applying any version edits', async () => {
    const fixture: IVersionBumpFixture = createVersionBumpFixture(folders);
    const configPath: string = path.join(fixture.folder, 'rush.json');
    JsonFile.save(
      { ...JsonFile.load(configPath), variants: [{ variantName: 'other', description: 'Other variant' }] },
      configPath
    );
    const configuration: RushConfiguration = RushConfiguration.loadFromConfigurationFile(configPath);
    FileSystem.writeFile(
      configuration.getSubspace('tests').getCommittedShrinkwrapFilePath('other'),
      FileSystem.readFile(fixture.lockfilePath),
      { ensureFolderExists: true }
    );

    await expect(PnpmVersionBumpReconciler.createAsync(configuration)).rejects.toThrow(
      'multiple existing variant lockfiles'
    );
    expect(JsonFile.load(path.join(fixture.folder, 'tool/package.json')).version).toBe('1.0.0');
  });

  it('refuses unsupported registry peer contexts linked to workspace projects', async () => {
    const fixture: IVersionBumpFixture = createVersionBumpFixture(folders);
    const lock: IPnpmNativeLockfile = parsePnpmYaml(
      FileSystem.readFile(fixture.lockfilePath)
    ) as IPnpmNativeLockfile;
    lock.packages!['registry@2.0.0'] = { peerDependencies: { tool: '^1.0.0' } };
    lock.snapshots!['registry@2.0.0(tool@file:../../../tool)'] = {
      dependencies: { tool: 'file:../../../tool' }
    };
    FileSystem.writeFile(fixture.lockfilePath, serializePnpmYaml(lock));

    await expect(PnpmVersionBumpReconciler.createAsync(fixture.configuration)).rejects.toThrow(
      'registry peer contexts'
    );
  });

  it('rejects workspace/registry alias protocol switches without modifying frozen files', async () => {
    const fixture: IVersionBumpFixture = createVersionBumpFixture(folders);
    updateFixturePackage(fixture, 'plugin', (manifest) => {
      manifest.devDependencies!.bootstrap = 'npm:bootstrap@^1.0.0';
    });
    const configuration: RushConfiguration = RushConfiguration.loadFromConfigurationFile(
      path.join(fixture.folder, 'rush.json')
    );
    for (const subspace of configuration.subspaces) {
      subspace.getRepoState().refreshState(configuration, subspace);
    }
    const before: string = FileSystem.readFile(fixture.lockfilePath);
    const reconciler: PnpmVersionBumpReconciler = await PnpmVersionBumpReconciler.createAsync(configuration);
    updateFixturePackage(fixture, 'plugin', (manifest) => {
      manifest.devDependencies!.bootstrap = 'workspace:bootstrap@^1.0.0';
    });

    await expect(
      reconciler.reconcileAsync(
        RushConfiguration.loadFromConfigurationFile(path.join(fixture.folder, 'rush.json'))
      )
    ).rejects.toThrow('dependency protocol');
    expect(FileSystem.readFile(fixture.lockfilePath)).toBe(before);
  });

  it('restores every attempted metadata write even if one rollback also reports failure', async () => {
    const fixture: IVersionBumpFixture = createVersionBumpFixture(folders);
    const lockfile: string = FileSystem.readFile(fixture.lockfilePath);
    const state: string = FileSystem.readFile(fixture.statePath);
    const reconciler: PnpmVersionBumpReconciler = await PnpmVersionBumpReconciler.createAsync(
      fixture.configuration
    );
    const configuration: RushConfiguration = applyFixtureVersionBump(fixture);
    const write: typeof FileSystem.writeFileAsync = FileSystem.writeFileAsync.bind(FileSystem);
    jest.spyOn(FileSystem, 'writeFileAsync').mockImplementation(async (filePath, contents, options) => {
      await write(filePath, contents, options);
      if (filePath === fixture.statePath) {
        throw new Error('Partially written state');
      }
    });

    await expect(reconciler.reconcileAsync(configuration)).rejects.toThrow(
      'restoring lockfile metadata also failed'
    );
    expect(FileSystem.readFile(fixture.lockfilePath)).toBe(lockfile);
    expect(FileSystem.readFile(fixture.statePath)).toBe(state);
  });
});
