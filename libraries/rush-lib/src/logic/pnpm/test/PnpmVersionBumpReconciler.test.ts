// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import * as path from 'node:path';

import { FileSystem, JsonFile } from '@rushstack/node-core-library';

import { RushConfiguration } from '../../../api/RushConfiguration';
import { PnpmLockfileEditor, type IPnpmNativeLockfile } from '../PnpmLockfileEditor';
import { PnpmVersionBumpReconciler } from '../PnpmVersionBumpReconciler';
import { PnpmYamlUtilities } from '../PnpmYamlUtilities';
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
      const fixture: IVersionBumpFixture = await createVersionBumpFixture(folders, format);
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
    const fixture: IVersionBumpFixture = await createVersionBumpFixture(folders);
    updateFixturePackage(fixture, 'consumer', (manifest) => {
      manifest.dependencies!.tool = 'workspace:^1.0.0';
    });
    const configuration: RushConfiguration = RushConfiguration.loadFromConfigurationFile(
      path.join(fixture.folder, 'rush.json')
    );
    await configuration
      .getSubspace('tests')
      .getRepoState()
      .refreshStateAsync(configuration, configuration.getSubspace('tests'));
    const before: string = FileSystem.readFile(fixture.lockfilePath);
    const reconciler: PnpmVersionBumpReconciler = await PnpmVersionBumpReconciler.createAsync(configuration);
    updateFixturePackage(fixture, 'consumer', (manifest) => {
      manifest.dependencies!.tool = 'workspace:^1.0.1';
    });

    await reconciler.reconcileAsync(applyFixtureVersionBump(fixture));

    expect(FileSystem.readFile(fixture.lockfilePath)).toBe(before.replace('tool: 1.0.0', 'tool: 1.0.1'));
  });

  it('updates same-subspace importer specifiers without selecting another dependency', async () => {
    const fixture: IVersionBumpFixture = await createVersionBumpFixture(folders);
    updateFixturePackage(fixture, 'plugin', (manifest) => {
      manifest.devDependencies!.bootstrap = 'workspace:^1.0.0';
    });
    const lockfilePath: string = fixture.configuration.defaultSubspace.getCommittedShrinkwrapFilePath();
    const editor: PnpmLockfileEditor = await PnpmLockfileEditor.createAsync(
      FileSystem.readFile(lockfilePath)
    );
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
      await subspace.getRepoState().refreshStateAsync(configuration, subspace);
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
    const fixture: IVersionBumpFixture = await createVersionBumpFixture(folders);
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
    const defaultLock: IPnpmNativeLockfile = (await PnpmYamlUtilities.createAsync()).parse(
      FileSystem.readFile(defaultPath)
    ) as IPnpmNativeLockfile;
    defaultLock.importers!['../../../plugin'].dependencies!.alias = {
      specifier: 'catalog:',
      version: 'link:../tool'
    };
    FileSystem.writeFile(defaultPath, (await PnpmYamlUtilities.createAsync()).serialize(defaultLock));
    const testsLock: IPnpmNativeLockfile = (await PnpmYamlUtilities.createAsync()).parse(
      FileSystem.readFile(fixture.lockfilePath)
    ) as IPnpmNativeLockfile;
    testsLock.snapshots!['plugin@file:../../../plugin(tool@file:../../../tool)'].dependencies!.alias =
      'file:../../../tool';
    const before: string = (await PnpmYamlUtilities.createAsync()).serialize(testsLock);
    FileSystem.writeFile(fixture.lockfilePath, before);
    const configuration: RushConfiguration = RushConfiguration.loadFromConfigurationFile(
      path.join(fixture.folder, 'rush.json')
    );
    for (const subspace of configuration.subspaces) {
      await subspace.getRepoState().refreshStateAsync(configuration, subspace);
    }
    const reconciler: PnpmVersionBumpReconciler = await PnpmVersionBumpReconciler.createAsync(configuration);

    await reconciler.reconcileAsync(applyFixtureVersionBump(fixture));

    expect(FileSystem.readFile(fixture.lockfilePath)).toBe(before.replace('tool: 1.0.0', 'tool: 1.0.1'));
    expect(FileSystem.readFile(defaultPath)).toBe(
      (await PnpmYamlUtilities.createAsync()).serialize(defaultLock)
    );
  });

  it('leaves locks and hashes unchanged when a peer requires a new resolution, and can restore version files', async () => {
    const fixture: IVersionBumpFixture = await createVersionBumpFixture(folders, 9, '0.9.9');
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
    const fixture: IVersionBumpFixture = await createVersionBumpFixture(folders);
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
    const fixture: IVersionBumpFixture = await createVersionBumpFixture(folders);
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
    const fixture: IVersionBumpFixture = await createVersionBumpFixture(folders);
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

  it.each(['lockfile', 'state'])(
    'rejects a concurrent change to a snapshotted %s with no planned edits',
    async (kind: string) => {
      const fixture: IVersionBumpFixture = await createVersionBumpFixture(folders);
      updateFixturePackage(fixture, 'plugin', (manifest) => {
        manifest.peerDependencies!.tool = 'workspace:^1.0.0';
      });
      const editor: PnpmLockfileEditor = await PnpmLockfileEditor.createAsync(
        FileSystem.readFile(fixture.lockfilePath)
      );
      editor.updateScalar(['packages', 'plugin@file:../../../plugin', 'peerDependencies', 'tool'], '^1.0.0');
      FileSystem.writeFile(fixture.lockfilePath, editor.serialize());
      const configPath: string = path.join(fixture.folder, 'rush.json');
      const configuration: RushConfiguration = RushConfiguration.loadFromConfigurationFile(configPath);
      for (const subspace of configuration.subspaces) {
        await subspace.getRepoState().refreshStateAsync(configuration, subspace);
      }
      const beforeState: string = FileSystem.readFile(fixture.statePath);
      const reconciler: PnpmVersionBumpReconciler =
        await PnpmVersionBumpReconciler.createAsync(configuration);
      updateFixturePackage(fixture, 'plugin', (manifest) => {
        manifest.peerDependencies!.tool = '^1.0.0';
      });
      const filePath: string =
        kind === 'lockfile' ? fixture.lockfilePath : configuration.defaultSubspace.getRepoStateFilePath();
      const concurrentContents: string = FileSystem.readFile(filePath) + '\n';
      FileSystem.writeFile(filePath, concurrentContents);
      const write: jest.SpyInstance = jest.spyOn(FileSystem, 'writeFileAsync');

      await expect(
        reconciler.reconcileAsync(RushConfiguration.loadFromConfigurationFile(configPath))
      ).rejects.toThrow('changed while versions were being updated');

      expect(write).not.toHaveBeenCalled();
      expect(FileSystem.readFile(filePath)).toBe(concurrentContents);
      expect(FileSystem.readFile(fixture.statePath)).toBe(beforeState);
    }
  );

  it.each([
    { version: '1.0.1-beta.0', compatible: true },
    { version: '1.0.0-beta.0', compatible: true },
    { version: '2.0.0-beta.0', compatible: false }
  ])('uses PNPM peer compatibility for $version', async ({ version, compatible }) => {
    const fixture: IVersionBumpFixture = await createVersionBumpFixture(folders);
    updateFixturePackage(fixture, 'plugin', (manifest) => {
      manifest.peerDependencies!.tool = '^1.0.0';
    });
    const editor: PnpmLockfileEditor = await PnpmLockfileEditor.createAsync(
      FileSystem.readFile(fixture.lockfilePath)
    );
    editor.updateScalar(['packages', 'plugin@file:../../../plugin', 'peerDependencies', 'tool'], '^1.0.0');
    const before: string = editor.serialize();
    FileSystem.writeFile(fixture.lockfilePath, before);
    const configPath: string = path.join(fixture.folder, 'rush.json');
    const configuration: RushConfiguration = RushConfiguration.loadFromConfigurationFile(configPath);
    for (const subspace of configuration.subspaces) {
      await subspace.getRepoState().refreshStateAsync(configuration, subspace);
    }
    const reconciler: PnpmVersionBumpReconciler = await PnpmVersionBumpReconciler.createAsync(configuration);
    updateFixturePackage(fixture, 'tool', (manifest) => {
      manifest.version = version;
    });
    const result: Promise<ReadonlySet<string>> = reconciler.reconcileAsync(
      RushConfiguration.loadFromConfigurationFile(configPath)
    );

    if (compatible) {
      await expect(result).resolves.toEqual(new Set());
    } else {
      await expect(result).rejects.toThrow('does not satisfy "^1.0.0"');
    }
    expect(FileSystem.readFile(fixture.lockfilePath)).toBe(before);
  });

  it('restores an earlier lockfile write if saving its state fails', async () => {
    const fixture: IVersionBumpFixture = await createVersionBumpFixture(folders);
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
    const fixture: IVersionBumpFixture = await createVersionBumpFixture(folders);
    FileSystem.deleteFile(fixture.lockfilePath);

    await expect(PnpmVersionBumpReconciler.createAsync(fixture.configuration)).rejects.toThrow(
      'no committed lockfile'
    );
    expect(JsonFile.load(path.join(fixture.folder, 'tool/package.json')).version).toBe('1.0.0');
  });

  it('refuses multiple existing variant lockfiles before applying any version edits', async () => {
    const fixture: IVersionBumpFixture = await createVersionBumpFixture(folders);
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

  it.each([
    { peer: 'tool', reference: 'file:../../../tool' },
    { peer: 'tool-alias', reference: 'file:../../../tool' },
    { peer: 'tool-alias', reference: 'link:../../../tool' }
  ])('refuses registry peer $peer bound to $reference', async ({ peer, reference }) => {
    const fixture: IVersionBumpFixture = await createVersionBumpFixture(folders);
    const lock: IPnpmNativeLockfile = (await PnpmYamlUtilities.createAsync()).parse(
      FileSystem.readFile(fixture.lockfilePath)
    ) as IPnpmNativeLockfile;
    lock.packages!['registry@2.0.0'] = { peerDependencies: { [peer]: '^1.0.0' } };
    lock.snapshots![`registry@2.0.0(${peer}@${reference})`] = {
      dependencies: { [peer]: reference }
    };
    FileSystem.writeFile(fixture.lockfilePath, (await PnpmYamlUtilities.createAsync()).serialize(lock));

    await expect(PnpmVersionBumpReconciler.createAsync(fixture.configuration)).rejects.toThrow(
      'registry peer contexts'
    );
  });

  it('does not treat an unrelated file peer as a workspace binding because of its name', async () => {
    const fixture: IVersionBumpFixture = await createVersionBumpFixture(folders);
    const lock: IPnpmNativeLockfile = (await PnpmYamlUtilities.createAsync()).parse(
      FileSystem.readFile(fixture.lockfilePath)
    ) as IPnpmNativeLockfile;
    lock.packages!['registry@2.0.0'] = { peerDependencies: { tool: '^1.0.0' } };
    lock.snapshots!['registry@2.0.0(tool@file:../../../external-file)'] = {
      dependencies: { tool: 'file:../../../external-file' }
    };
    FileSystem.writeFile(fixture.lockfilePath, (await PnpmYamlUtilities.createAsync()).serialize(lock));
    for (const subspace of fixture.configuration.subspaces) {
      await subspace.getRepoState().refreshStateAsync(fixture.configuration, subspace);
    }

    await expect(PnpmVersionBumpReconciler.createAsync(fixture.configuration)).resolves.toBeInstanceOf(
      PnpmVersionBumpReconciler
    );
  });

  it('rejects workspace/registry alias protocol switches without modifying frozen files', async () => {
    const fixture: IVersionBumpFixture = await createVersionBumpFixture(folders);
    updateFixturePackage(fixture, 'plugin', (manifest) => {
      manifest.devDependencies!.bootstrap = 'npm:bootstrap@^1.0.0';
    });
    const configuration: RushConfiguration = RushConfiguration.loadFromConfigurationFile(
      path.join(fixture.folder, 'rush.json')
    );
    for (const subspace of configuration.subspaces) {
      await subspace.getRepoState().refreshStateAsync(configuration, subspace);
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
    const fixture: IVersionBumpFixture = await createVersionBumpFixture(folders);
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
