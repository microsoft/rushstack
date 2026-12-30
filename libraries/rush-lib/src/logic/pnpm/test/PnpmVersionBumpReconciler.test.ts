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

  async function editLock(
    fixture: IVersionBumpFixture,
    subspace: string,
    edit: (lock: IPnpmNativeLockfile & Record<string, unknown>) => void
  ): Promise<void> {
    const filePath: string = fixture.configuration.getSubspace(subspace).getCommittedShrinkwrapFilePath();
    const lock = (await PnpmYamlUtilities.createAsync()).parse(
      FileSystem.readFile(filePath)
    ) as IPnpmNativeLockfile & Record<string, unknown>;
    edit(lock);
    FileSystem.writeFile(filePath, (await PnpmYamlUtilities.createAsync()).serialize(lock));
  }

  async function refresh(fixture: IVersionBumpFixture): Promise<RushConfiguration> {
    const configuration: RushConfiguration = RushConfiguration.loadFromConfigurationFile(
      path.join(fixture.folder, 'rush.json')
    );
    for (const subspace of configuration.subspaces) {
      await subspace.getRepoState().refreshStateAsync(configuration, subspace);
    }
    return configuration;
  }

  function editOptions(fixture: IVersionBumpFixture, update: Record<string, unknown>): void {
    const filePath: string = path.join(fixture.folder, 'common/config/rush/pnpm-config.json');
    JsonFile.save({ ...JsonFile.load(filePath), ...update }, filePath);
  }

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

  it('rejects a missing protected hash instead of leaving installation state unusable', async () => {
    const fixture: IVersionBumpFixture = await createVersionBumpFixture(folders);
    const state: Record<string, string> = JsonFile.load(fixture.statePath);
    delete state.pnpmShrinkwrapHash;
    JsonFile.save(state, fixture.statePath, { updateExistingFile: true });

    await expect(PnpmVersionBumpReconciler.createAsync(fixture.configuration)).rejects.toThrow(
      'already outdated'
    );
  });

  it.each(['globalOverrides', 'globalPackageExtensions'])('rejects stale %s settings', async (setting) => {
    const fixture: IVersionBumpFixture = await createVersionBumpFixture(folders);
    editOptions(fixture, {
      [setting]:
        setting === 'globalOverrides'
          ? { external: '2.0.2' }
          : { 'external@2': { dependencies: { extra: '^1.0.0' } } }
    });
    const configuration: RushConfiguration = RushConfiguration.loadFromConfigurationFile(
      path.join(fixture.folder, 'rush.json')
    );

    await expect(PnpmVersionBumpReconciler.createAsync(configuration)).rejects.toThrow('already outdated');
  });

  it('rejects a pre-existing non-injected importer dependency change', async () => {
    const fixture: IVersionBumpFixture = await createVersionBumpFixture(folders);
    updateFixturePackage(fixture, 'consumer', (manifest) => {
      manifest.dependencies!.external = '~2.0.0';
    });
    const configuration: RushConfiguration = RushConfiguration.loadFromConfigurationFile(
      path.join(fixture.folder, 'rush.json')
    );

    await expect(PnpmVersionBumpReconciler.createAsync(configuration)).rejects.toThrow('importer');
  });

  it('rejects an already-incompatible workspace destination before accepting the baseline', async () => {
    const fixture: IVersionBumpFixture = await createVersionBumpFixture(folders);
    updateFixturePackage(fixture, 'plugin', (manifest) => {
      manifest.devDependencies!.bootstrap = 'workspace:^1.0.0';
    });
    updateFixturePackage(fixture, 'bootstrap', (manifest) => {
      manifest.version = '2.0.0';
    });
    await editLock(fixture, 'default', (lock) => {
      lock.importers!['../../../plugin'].devDependencies!.bootstrap = {
        specifier: 'workspace:^1.0.0',
        version: 'link:../bootstrap'
      };
    });

    await expect(PnpmVersionBumpReconciler.createAsync(await refresh(fixture))).rejects.toThrow(
      'incompatible'
    );
    expect(JsonFile.load(path.join(fixture.folder, 'tool/package.json')).version).toBe('1.0.0');
  });

  it('rejects a hook redirecting an importer to another same-version project', async () => {
    const fixture: IVersionBumpFixture = await createVersionBumpFixture(folders);
    updateFixturePackage(fixture, 'plugin', (manifest) => {
      manifest.devDependencies!.bootstrap = 'file:../bootstrap';
    });
    await editLock(fixture, 'default', (lock) => {
      lock.importers!['../../../plugin'].devDependencies!.bootstrap = {
        specifier: 'file:../bootstrap',
        version: 'file:../../../bootstrap'
      };
      lock.packages!['bootstrap@file:../../../bootstrap'] = {
        resolution: { directory: '../../../bootstrap' },
        version: '1.0.0'
      };
      lock.snapshots!['bootstrap@file:../../../bootstrap'] = { dependencies: { tool: '0.9.9' } };
    });
    FileSystem.writeFile(
      fixture.configuration.defaultSubspace.getPnpmfilePath(),
      `module.exports = { hooks: { readPackage(pkg) {
        if (pkg.name === 'plugin' && pkg.version === '2.0.0') {
          pkg.devDependencies.bootstrap = 'file:../tool';
        }
        return pkg;
      } } };`,
      { ensureFolderExists: true }
    );
    const configuration: RushConfiguration = await refresh(fixture);
    const lockfilePath: string = configuration.defaultSubspace.getCommittedShrinkwrapFilePath();
    const before: string = FileSystem.readFile(lockfilePath);
    const reconciler: PnpmVersionBumpReconciler = await PnpmVersionBumpReconciler.createAsync(configuration);
    updateFixturePackage(fixture, 'plugin', (manifest) => {
      manifest.version = '2.0.0';
    });

    await expect(
      reconciler.reconcileAsync(
        RushConfiguration.loadFromConfigurationFile(path.join(fixture.folder, 'rush.json'))
      )
    ).rejects.toThrow('local destination');
    expect(FileSystem.readFile(lockfilePath)).toBe(before);
  });

  it.each([true, false])(
    'rejects stale peer-only importer presence (auto-install=%s)',
    async (autoInstall) => {
      const fixture: IVersionBumpFixture = await createVersionBumpFixture(folders);
      editOptions(fixture, { autoInstallPeers: autoInstall });
      for (const name of ['default', 'tests']) {
        await editLock(fixture, name, (lock) => {
          lock.settings = { autoInstallPeers: autoInstall, excludeLinksFromLockfile: false };
          if (name === 'default' && !autoInstall) {
            lock.importers!['../../../plugin'].dependencies!.tool = {
              specifier: '1.0.0',
              version: 'link:../tool'
            };
          }
        });
      }

      await expect(PnpmVersionBumpReconciler.createAsync(await refresh(fixture))).rejects.toThrow('importer');
    }
  );

  it('updates existing auto-installed peer importer entries without moving their bucket or resolution', async () => {
    const fixture: IVersionBumpFixture = await createVersionBumpFixture(folders);
    editOptions(fixture, { autoInstallPeers: true });
    for (const name of ['default', 'tests']) {
      await editLock(fixture, name, (lock) => {
        lock.settings = { autoInstallPeers: true, excludeLinksFromLockfile: false };
        if (name === 'default') {
          lock.importers!['../../../plugin'].dependencies!.tool = {
            specifier: '1.0.0',
            version: 'link:../tool'
          };
        }
      });
    }
    const configuration: RushConfiguration = await refresh(fixture);
    const reconciler: PnpmVersionBumpReconciler = await PnpmVersionBumpReconciler.createAsync(configuration);

    await reconciler.reconcileAsync(applyFixtureVersionBump(fixture));

    const filePath: string = configuration.defaultSubspace.getCommittedShrinkwrapFilePath();
    const lock = (await PnpmYamlUtilities.createAsync()).parse(
      FileSystem.readFile(filePath)
    ) as IPnpmNativeLockfile;
    expect(lock.importers!['../../../plugin'].dependencies!.tool).toEqual({
      specifier: '1.0.1',
      version: 'link:../tool'
    });
  });

  it('rejects unchanged optional workspace ranges when their local target becomes incompatible', async () => {
    const fixture: IVersionBumpFixture = await createVersionBumpFixture(folders);
    updateFixturePackage(fixture, 'consumer', (manifest) => {
      delete manifest.dependencies!.tool;
      manifest.optionalDependencies = { tool: 'workspace:^1.0.0' };
    });
    await editLock(fixture, 'tests', (lock) => {
      const importer = lock.importers!['../../../consumer'];
      const tool = importer.dependencies!.tool;
      delete importer.dependencies!.tool;
      importer.optionalDependencies = { tool };
    });
    const configuration: RushConfiguration = await refresh(fixture);
    const reconciler: PnpmVersionBumpReconciler = await PnpmVersionBumpReconciler.createAsync(configuration);
    updateFixturePackage(fixture, 'tool', (manifest) => {
      manifest.version = '2.0.0';
    });
    updateFixturePackage(fixture, 'plugin', (manifest) => {
      manifest.peerDependencies!.tool = '2.0.0';
    });

    await expect(
      reconciler.reconcileAsync(
        RushConfiguration.loadFromConfigurationFile(path.join(fixture.folder, 'rush.json'))
      )
    ).rejects.toThrow('incompatible');
  });

  it('uses the consuming subspace root for snapshot link references', async () => {
    const fixture: IVersionBumpFixture = await createVersionBumpFixture(folders);
    await editLock(fixture, 'tests', (lock) => {
      lock.snapshots!['plugin@file:../../../plugin(tool@file:../../../tool)'].dependencies!.tool =
        'link:../../../tool';
    });
    const configuration: RushConfiguration = await refresh(fixture);
    const reconciler: PnpmVersionBumpReconciler = await PnpmVersionBumpReconciler.createAsync(configuration);

    await expect(reconciler.reconcileAsync(applyFixtureVersionBump(fixture))).resolves.toContain(
      fixture.lockfilePath
    );
  });

  it('preserves explicit dev dependencies over an overlapping peer requirement', async () => {
    const fixture: IVersionBumpFixture = await createVersionBumpFixture(folders);
    updateFixturePackage(fixture, 'plugin', (manifest) => {
      manifest.devDependencies!.tool = 'workspace:*';
    });
    await editLock(fixture, 'default', (lock) => {
      lock.importers!['../../../plugin'].devDependencies!.tool = {
        specifier: 'workspace:*',
        version: 'link:../tool'
      };
    });
    const configuration: RushConfiguration = await refresh(fixture);
    const reconciler: PnpmVersionBumpReconciler = await PnpmVersionBumpReconciler.createAsync(configuration);

    await expect(reconciler.reconcileAsync(applyFixtureVersionBump(fixture))).resolves.toContain(
      fixture.lockfilePath
    );
  });

  it('updates explicit dev ranges without moving them into the peer-only bucket', async () => {
    const fixture: IVersionBumpFixture = await createVersionBumpFixture(folders);
    updateFixturePackage(fixture, 'plugin', (manifest) => {
      manifest.devDependencies!.tool = 'workspace:^1.0.0';
    });
    await editLock(fixture, 'default', (lock) => {
      lock.importers!['../../../plugin'].devDependencies!.tool = {
        specifier: 'workspace:^1.0.0',
        version: 'link:../tool'
      };
    });
    const configuration: RushConfiguration = await refresh(fixture);
    const reconciler: PnpmVersionBumpReconciler = await PnpmVersionBumpReconciler.createAsync(configuration);
    updateFixturePackage(fixture, 'plugin', (manifest) => {
      manifest.devDependencies!.tool = 'workspace:^1.0.1';
    });

    await reconciler.reconcileAsync(applyFixtureVersionBump(fixture));

    const lock: IPnpmNativeLockfile = (await PnpmYamlUtilities.createAsync()).parse(
      FileSystem.readFile(configuration.defaultSubspace.getCommittedShrinkwrapFilePath())
    ) as IPnpmNativeLockfile;
    expect(lock.importers!['../../../plugin'].devDependencies!.tool).toEqual({
      specifier: 'workspace:^1.0.1',
      version: 'link:../tool'
    });
    expect(lock.importers!['../../../plugin'].dependencies!.tool).toBeUndefined();
  });

  it('honors effective overrides instead of rejecting a valid importer specifier', async () => {
    const fixture: IVersionBumpFixture = await createVersionBumpFixture(folders);
    editOptions(fixture, { globalOverrides: { bootstrap: '1.0.1' } });
    updateFixturePackage(fixture, 'plugin', (manifest) => {
      manifest.devDependencies!.bootstrap = 'workspace:^1.0.0';
    });
    updateFixturePackage(fixture, 'bootstrap', (manifest) => {
      manifest.version = '1.0.1';
    });
    for (const name of ['default', 'tests']) {
      await editLock(fixture, name, (lock) => {
        lock.overrides = { bootstrap: '1.0.1' };
        if (name === 'default') {
          lock.importers!['../../../plugin'].devDependencies!.bootstrap = {
            specifier: '1.0.1',
            version: 'link:../bootstrap'
          };
        }
      });
    }
    const configuration: RushConfiguration = await refresh(fixture);
    const before: string = FileSystem.readFile(
      configuration.defaultSubspace.getCommittedShrinkwrapFilePath()
    );
    const reconciler: PnpmVersionBumpReconciler = await PnpmVersionBumpReconciler.createAsync(configuration);
    updateFixturePackage(fixture, 'plugin', (manifest) => {
      manifest.devDependencies!.bootstrap = 'workspace:^1.0.1';
    });

    await reconciler.reconcileAsync(
      RushConfiguration.loadFromConfigurationFile(path.join(fixture.folder, 'rush.json'))
    );

    expect(FileSystem.readFile(configuration.defaultSubspace.getCommittedShrinkwrapFilePath())).toBe(before);
  });

  it.each(['hook', 'override'])(
    'uses consuming-subspace %s requirements for injected snapshots',
    async (kind) => {
      const fixture: IVersionBumpFixture = await createVersionBumpFixture(folders);
      updateFixturePackage(fixture, 'plugin', (manifest) => {
        manifest.dependencies!.tool = 'workspace:^1.0.0';
        delete manifest.peerDependencies!.tool;
      });
      if (kind === 'override') {
        editOptions(fixture, { globalOverrides: { tool: '1.0.0' } });
      } else {
        FileSystem.writeFile(
          fixture.configuration.getSubspace('tests').getPnpmfilePath(),
          `module.exports = { hooks: { readPackage(pkg) {
          if (pkg.name === 'plugin') pkg.dependencies.tool = '1.0.0';
          return pkg;
        } } };`,
          { ensureFolderExists: true }
        );
      }
      for (const name of ['default', 'tests']) {
        await editLock(fixture, name, (lock) => {
          if (kind === 'override') {
            lock.overrides = { tool: '1.0.0' };
            for (const importer of Object.values(lock.importers!)) {
              for (const field of ['dependencies', 'devDependencies', 'optionalDependencies'] as const) {
                if (importer[field]?.tool !== undefined) {
                  importer[field]!.tool = { specifier: '1.0.0', version: '1.0.0' };
                }
              }
            }
          }
          lock.packages!['tool@1.0.0'] = structuredClone(lock.packages!['external@2.0.1']);
          lock.snapshots!['tool@1.0.0'] = {};
          if (name === 'default') {
            lock.importers!['../../../plugin'].dependencies!.tool = {
              specifier: kind === 'override' ? '1.0.0' : 'workspace:^1.0.0',
              version: kind === 'override' ? '1.0.0' : 'link:../tool'
            };
          } else {
            delete lock.packages!['plugin@file:../../../plugin'].peerDependencies!.tool;
            const context = lock.snapshots!['plugin@file:../../../plugin(tool@file:../../../tool)'];
            delete lock.snapshots!['plugin@file:../../../plugin(tool@file:../../../tool)'];
            context.dependencies!.tool = '1.0.0';
            lock.snapshots!['plugin@file:../../../plugin'] = context;
            lock.importers!['../../../consumer'].dependencies!.plugin = {
              specifier: 'file:../plugin',
              version: 'file:../../../plugin'
            };
          }
        });
      }
      const configuration: RushConfiguration = await refresh(fixture);
      const before: string = FileSystem.readFile(fixture.lockfilePath);
      const reconciler: PnpmVersionBumpReconciler =
        await PnpmVersionBumpReconciler.createAsync(configuration);
      updateFixturePackage(fixture, 'plugin', (manifest) => {
        manifest.dependencies!.tool = 'workspace:^1.1.0';
      });
      updateFixturePackage(fixture, 'tool', (manifest) => {
        manifest.version = '1.1.0';
      });

      await expect(
        reconciler.reconcileAsync(
          RushConfiguration.loadFromConfigurationFile(path.join(fixture.folder, 'rush.json'))
        )
      ).resolves.toContain(fixture.statePath);
      expect(FileSystem.readFile(fixture.lockfilePath)).toBe(before);
    }
  );

  it.each(['tool@*', 'consumer@1>tool', 'tool@>=1.0.0', 'plugin@2>external', 'extension'])(
    'refuses unsupported workspace rules before version writes: %s',
    async (rule) => {
      const fixture: IVersionBumpFixture = await createVersionBumpFixture(folders);
      const overrides: Record<string, string> = rule === 'extension' ? {} : { [rule]: '1.0.0' };
      editOptions(
        fixture,
        rule === 'extension'
          ? { globalPackageExtensions: { 'tool@*': { dependencies: { extra: '^1.0.0' } } } }
          : { globalOverrides: overrides }
      );
      for (const name of ['default', 'tests']) {
        await editLock(fixture, name, (lock) => {
          lock.overrides = overrides;
        });
      }

      await expect(PnpmVersionBumpReconciler.createAsync(await refresh(fixture))).rejects.toThrow(
        'not supported'
      );
      expect(JsonFile.load(path.join(fixture.folder, 'tool/package.json')).version).toBe('1.0.0');
    }
  );

  it.each(['optional', 'injection', 'excluded-links', 'pnpm12'])(
    'refuses unsupported frozen settings before version writes: %s',
    async (kind) => {
      const fixture: IVersionBumpFixture = await createVersionBumpFixture(folders);
      if (kind === 'optional') {
        editOptions(fixture, { globalIgnoredOptionalDependencies: ['external'] });
      } else if (kind === 'pnpm12') {
        const filePath: string = path.join(fixture.folder, 'rush.json');
        JsonFile.save({ ...JsonFile.load(filePath), pnpmVersion: '12.8.0' }, filePath);
      } else {
        editOptions(fixture, {
          pnpmWorkspaceSettings: {
            [kind === 'injection' ? 'injectWorkspacePackages' : 'excludeLinksFromLockfile']: true
          }
        });
        for (const name of ['default', 'tests']) {
          await editLock(fixture, name, (lock) => {
            lock.settings = {
              autoInstallPeers: false,
              excludeLinksFromLockfile: kind === 'excluded-links',
              ...(kind === 'injection' ? { injectWorkspacePackages: true } : {})
            };
          });
        }
      }
      const configuration: RushConfiguration = await refresh(fixture);
      const before: string = FileSystem.readFile(fixture.lockfilePath);
      const beforeState: string = FileSystem.readFile(fixture.statePath);

      await expect(PnpmVersionBumpReconciler.createAsync(configuration)).rejects.toThrow('not supported');

      expect(FileSystem.readFile(fixture.lockfilePath)).toBe(before);
      expect(FileSystem.readFile(fixture.statePath)).toBe(beforeState);
      expect(JsonFile.load(path.join(fixture.folder, 'tool/package.json')).version).toBe('1.0.0');
    }
  );

  it('refuses environment-driven frozen link settings', async () => {
    const fixture: IVersionBumpFixture = await createVersionBumpFixture(folders);
    const previous: string | undefined = process.env.PNPM_CONFIG_EXCLUDE_LINKS_FROM_LOCKFILE;
    process.env.PNPM_CONFIG_EXCLUDE_LINKS_FROM_LOCKFILE = 'true';
    try {
      await expect(PnpmVersionBumpReconciler.createAsync(fixture.configuration)).rejects.toThrow(
        'Environment overrides'
      );
      expect(JsonFile.load(path.join(fixture.folder, 'tool/package.json')).version).toBe('1.0.0');
    } finally {
      if (previous === undefined) {
        delete process.env.PNPM_CONFIG_EXCLUDE_LINKS_FROM_LOCKFILE;
      } else {
        process.env.PNPM_CONFIG_EXCLUDE_LINKS_FROM_LOCKFILE = previous;
      }
    }
  });

  it.each([undefined, 'false'])('reads shared npmrc with subspace precedence (%s)', async (override) => {
    const fixture: IVersionBumpFixture = await createVersionBumpFixture(folders);
    FileSystem.writeFile(
      path.join(fixture.configuration.commonRushConfigFolder, '.npmrc'),
      'exclude-links-from-lockfile=true\n'
    );
    if (override !== undefined) {
      for (const subspace of fixture.configuration.subspaces) {
        FileSystem.writeFile(
          path.join(subspace.getSubspaceConfigFolderPath(), '.npmrc'),
          `exclude-links-from-lockfile=${override}\n`
        );
      }
    }

    const result: Promise<PnpmVersionBumpReconciler> = PnpmVersionBumpReconciler.createAsync(
      fixture.configuration
    );
    if (override === undefined) {
      await expect(result).rejects.toThrow('frozen peer/link settings');
    } else {
      await expect(result).resolves.toBeDefined();
    }
  });

  it('ignores workspace settings below the installer version gate', async () => {
    const fixture: IVersionBumpFixture = await createVersionBumpFixture(folders);
    editOptions(fixture, { pnpmWorkspaceSettings: { excludeLinksFromLockfile: true } });
    const filePath: string = path.join(fixture.folder, 'rush.json');
    JsonFile.save({ ...JsonFile.load(filePath), pnpmVersion: '9.0.0' }, filePath);

    await expect(PnpmVersionBumpReconciler.createAsync(await refresh(fixture))).resolves.toBeDefined();
  });

  it('accepts a v6 frozen baseline that does not record optional settings', async () => {
    const fixture: IVersionBumpFixture = await createVersionBumpFixture(folders, 6);
    for (const name of ['default', 'tests']) {
      await editLock(fixture, name, (lock) => {
        delete lock.settings;
      });
    }
    const reconciler: PnpmVersionBumpReconciler = await PnpmVersionBumpReconciler.createAsync(
      await refresh(fixture)
    );

    await expect(reconciler.reconcileAsync(applyFixtureVersionBump(fixture))).resolves.toContain(
      fixture.lockfilePath
    );
  });

  it.each(['directory', 'archive'])(
    'distinguishes local directories from file archives: %s',
    async (kind) => {
      const fixture: IVersionBumpFixture = await createVersionBumpFixture(folders);
      const specifier: string = kind === 'directory' ? 'file:../bootstrap' : 'file:../vendor/bootstrap.tgz';
      const directory: string = kind === 'directory' ? '../../../bootstrap' : '../../../vendor/bootstrap.tgz';
      updateFixturePackage(fixture, 'plugin', (manifest) => {
        manifest.devDependencies!.bootstrap = specifier;
      });
      await editLock(fixture, 'default', (lock) => {
        lock.importers!['../../../plugin'].devDependencies!.bootstrap = {
          specifier,
          version: `file:${directory}`
        };
        lock.packages![`bootstrap@file:${directory}`] =
          kind === 'directory'
            ? { resolution: { directory }, version: '1.0.0' }
            : { ...lock.packages!['external@2.0.1'], version: '1.0.0' };
        lock.snapshots![`bootstrap@file:${directory}`] = { dependencies: { tool: '0.9.9' } };
      });
      const reconciler: PnpmVersionBumpReconciler = await PnpmVersionBumpReconciler.createAsync(
        await refresh(fixture)
      );
      updateFixturePackage(fixture, 'bootstrap', (manifest) => {
        manifest.version = '2.0.0';
      });

      await expect(
        reconciler.reconcileAsync(
          RushConfiguration.loadFromConfigurationFile(path.join(fixture.folder, 'rush.json'))
        )
      ).resolves.toBeDefined();
    }
  );

  it.each(['narrow', 'bucket'])('validates effective readPackage changes: %s', async (kind) => {
    const fixture: IVersionBumpFixture = await createVersionBumpFixture(folders);
    FileSystem.writeFile(
      fixture.configuration.defaultSubspace.getPnpmfilePath(),
      `module.exports = { hooks: { readPackage(pkg) { if (pkg.name === 'plugin') {
        ${
          kind === 'narrow'
            ? "pkg.devDependencies.bootstrap = 'workspace:^1.0.0';"
            : "if (pkg.version === '2.0.0' && pkg.dependencies.external !== undefined) { pkg.optionalDependencies = { external: pkg.dependencies.external }; delete pkg.dependencies.external; }"
        }
      } return pkg; } } };`,
      { ensureFolderExists: true }
    );
    if (kind === 'narrow') {
      await editLock(fixture, 'default', (lock) => {
        lock.importers!['../../../plugin'].devDependencies!.bootstrap = {
          specifier: 'workspace:^1.0.0',
          version: 'link:../bootstrap'
        };
      });
    }
    const reconciler: PnpmVersionBumpReconciler = await PnpmVersionBumpReconciler.createAsync(
      await refresh(fixture)
    );
    updateFixturePackage(fixture, kind === 'narrow' ? 'bootstrap' : 'plugin', (manifest) => {
      manifest.version = '2.0.0';
    });

    await expect(
      reconciler.reconcileAsync(
        RushConfiguration.loadFromConfigurationFile(path.join(fixture.folder, 'rush.json'))
      )
    ).rejects.toThrow(kind === 'narrow' ? 'incompatible' : 'dependency bucket');
  });

  it.each([true, false])(
    'uses the root protected-hash policy, not the subspace policy (%s)',
    async (rootPolicy) => {
      const fixture: IVersionBumpFixture = await createVersionBumpFixture(folders);
      editOptions(fixture, { preventManualShrinkwrapChanges: rootPolicy });
      JsonFile.save(
        { useWorkspaces: true, preventManualShrinkwrapChanges: !rootPolicy },
        path.join(
          fixture.configuration.getSubspace('tests').getSubspaceConfigFolderPath(),
          'pnpm-config.json'
        )
      );
      const configuration: RushConfiguration = await refresh(fixture);
      const state: Record<string, string> = JsonFile.load(fixture.statePath);
      delete state.pnpmShrinkwrapHash;
      JsonFile.save(state, fixture.statePath, { updateExistingFile: true });

      if (rootPolicy) {
        await expect(PnpmVersionBumpReconciler.createAsync(configuration)).rejects.toThrow(
          'already outdated'
        );
      } else {
        await expect(PnpmVersionBumpReconciler.createAsync(configuration)).resolves.toBeDefined();
      }
    }
  );

  it('rejects stale metadata on a project outside the injected dependency graph', async () => {
    const fixture: IVersionBumpFixture = await createVersionBumpFixture(folders);
    updateFixturePackage(fixture, 'plugin', (manifest) => {
      delete manifest.devDependencies!.bootstrap;
    });
    await editLock(fixture, 'default', (lock) => {
      delete lock.importers!['../../../plugin'].devDependencies!.bootstrap;
    });
    await refresh(fixture);
    updateFixturePackage(fixture, 'bootstrap', (manifest) => {
      manifest.dependenciesMeta = { tool: { injected: false } };
    });

    await expect(
      PnpmVersionBumpReconciler.createAsync(
        RushConfiguration.loadFromConfigurationFile(path.join(fixture.folder, 'rush.json'))
      )
    ).rejects.toThrow('dependency metadata');
  });

  it('rejects changes to frozen peer-install settings during versioning', async () => {
    const fixture: IVersionBumpFixture = await createVersionBumpFixture(folders);
    const reconciler: PnpmVersionBumpReconciler = await PnpmVersionBumpReconciler.createAsync(
      fixture.configuration
    );
    editOptions(fixture, { autoInstallPeers: true });

    await expect(
      reconciler.reconcileAsync(
        RushConfiguration.loadFromConfigurationFile(path.join(fixture.folder, 'rush.json'))
      )
    ).rejects.toThrow('frozen peer/link settings');
  });

  it('rejects protected-hash policy changes during versioning', async () => {
    const fixture: IVersionBumpFixture = await createVersionBumpFixture(folders);
    const reconciler: PnpmVersionBumpReconciler = await PnpmVersionBumpReconciler.createAsync(
      fixture.configuration
    );
    editOptions(fixture, { preventManualShrinkwrapChanges: false });

    await expect(
      reconciler.reconcileAsync(
        RushConfiguration.loadFromConfigurationFile(path.join(fixture.folder, 'rush.json'))
      )
    ).rejects.toThrow('protected lockfile policy changed');
  });

  it.each(['10.27.0', '11.27.1'])(
    'honors the version-dependent npmrc peer setting (%s)',
    async (pnpmVersion) => {
      const fixture: IVersionBumpFixture = await createVersionBumpFixture(folders);
      const configPath: string = path.join(fixture.folder, 'rush.json');
      JsonFile.save({ ...JsonFile.load(configPath), pnpmVersion }, configPath);
      const optionsPath: string = path.join(fixture.folder, 'common/config/rush/pnpm-config.json');
      const options: Record<string, unknown> = JsonFile.load(optionsPath);
      delete options.autoInstallPeers;
      JsonFile.save(options, optionsPath);
      for (const name of ['default', 'tests']) {
        const subspace = fixture.configuration.getSubspace(name);
        FileSystem.writeFile(
          path.join(subspace.getSubspaceConfigFolderPath(), '.npmrc'),
          'auto-install-peers = true\n'
        );
        await editLock(fixture, name, (lock) => {
          lock.settings = { autoInstallPeers: pnpmVersion === '10.27.0', excludeLinksFromLockfile: false };
          if (name === 'default' && pnpmVersion === '10.27.0') {
            lock.importers!['../../../plugin'].dependencies!.tool = {
              specifier: '1.0.0',
              version: 'link:../tool'
            };
          }
        });
      }

      await expect(PnpmVersionBumpReconciler.createAsync(await refresh(fixture))).resolves.toBeDefined();
    }
  );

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
    await editLock(fixture, 'default', (lock) => {
      lock.importers!['../../../plugin'].devDependencies!.bootstrap = {
        specifier: 'npm:bootstrap@^1.0.0',
        version: 'link:../bootstrap'
      };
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
