// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import * as path from 'node:path';

import { FileSystem, JsonFile } from '@rushstack/node-core-library';

import { RushConfiguration } from '../../../api/RushConfiguration';
import { getLegacyInjectedDependenciesHash } from '../LegacyInjectedDependenciesHash';
import { PnpmLockfileEditor, type IPnpmNativeLockfile } from '../PnpmLockfileEditor';
import { PnpmVersionBumpReconciler } from '../PnpmVersionBumpReconciler';
import { PnpmYamlUtilities } from '../PnpmYamlUtilities';
import {
  createVersionBumpFixture,
  updateFixturePackage,
  applyFixtureVersionBump,
  type IVersionBumpFixture
} from './PnpmVersionBumpTestRepo';

describe('Legacy injected fingerprint migration', () => {
  const folders: string[] = [];

  afterEach(() => {
    for (const folder of folders.splice(0)) {
      FileSystem.deleteFolder(folder);
    }
  });

  async function prepareLegacyFixture(): Promise<IVersionBumpFixture> {
    const fixture: IVersionBumpFixture = await createVersionBumpFixture(folders);
    applyFixtureVersionBump(fixture);
    updateFixturePackage(fixture, 'plugin', (manifest) => {
      manifest.version = '1.0.1';
    });
    const state: Record<string, string> = JsonFile.load(fixture.statePath);
    state.packageJsonInjectedDependenciesHash = '3534ebd8fce0418d166d2af00c39855c06309dca';
    JsonFile.save(state, fixture.statePath, { updateExistingFile: true });
    return fixture;
  }

  it('migrates an already-versioned repository without another bump or a new dependency selection', async () => {
    const fixture: IVersionBumpFixture = await prepareLegacyFixture();
    const configuration: RushConfiguration = RushConfiguration.loadFromConfigurationFile(
      path.join(fixture.folder, 'rush.json')
    );
    const before: string = FileSystem.readFile(fixture.lockfilePath);
    const reconciler: PnpmVersionBumpReconciler = await PnpmVersionBumpReconciler.createAsync(configuration);

    expect(await reconciler.reconcileAsync(configuration)).toEqual(
      new Set([fixture.lockfilePath, fixture.statePath])
    );

    expect(FileSystem.readFile(fixture.lockfilePath)).toBe(before.replace('tool: 1.0.0', 'tool: 1.0.1'));
    expect(JsonFile.load(path.join(fixture.folder, 'tool/package.json')).version).toBe('1.0.1');
    expect(configuration.getSubspace('tests').getRepoState().packageJsonInjectedDependenciesHash).toBe(
      configuration.getSubspace('tests').getPackageJsonInjectedDependenciesHash()
    );
    const editor: PnpmLockfileEditor = await PnpmLockfileEditor.createAsync(
      FileSystem.readFile(fixture.lockfilePath)
    );
    expect(editor.data.packages!['tool@0.9.9'].resolution).toEqual({
      integrity: 'sha512-unchanged-bootstrap'
    });
  });

  it('does not use a historical fingerprint to acknowledge unrelated dependency changes', async () => {
    const fixture: IVersionBumpFixture = await prepareLegacyFixture();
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

  it('rejects an injected alias even when its target is already an injected root', async () => {
    const fixture: IVersionBumpFixture = await createVersionBumpFixture(folders);
    const state: Record<string, string> = JsonFile.load(fixture.statePath);
    state.packageJsonInjectedDependenciesHash = getLegacyInjectedDependenciesHash(
      fixture.configuration,
      fixture.configuration.getSubspace('tests')
    )!;
    JsonFile.save(state, fixture.statePath, { updateExistingFile: true });
    updateFixturePackage(fixture, 'consumer', (manifest) => {
      manifest.dependencies!['plugin-alias'] = 'workspace:plugin@*';
      manifest.dependenciesMeta!['plugin-alias'] = { injected: true };
    });
    const configuration: RushConfiguration = RushConfiguration.loadFromConfigurationFile(
      path.join(fixture.folder, 'rush.json')
    );
    const before: string = FileSystem.readFile(fixture.lockfilePath);
    const beforeState: string = FileSystem.readFile(fixture.statePath);

    await expect(PnpmVersionBumpReconciler.createAsync(configuration)).rejects.toThrow('already outdated');

    expect(FileSystem.readFile(fixture.lockfilePath)).toBe(before);
    expect(FileSystem.readFile(fixture.statePath)).toBe(beforeState);
    expect(JsonFile.load(path.join(fixture.folder, 'tool/package.json')).version).toBe('1.0.0');
  });

  it('declines historical matching for catalog-backed fingerprint inputs', async () => {
    const fixture: IVersionBumpFixture = await createVersionBumpFixture(folders);
    updateFixturePackage(fixture, 'plugin', (manifest) => {
      manifest.dependencies!.external = 'catalog:';
    });
    JsonFile.save(
      { useWorkspaces: true, globalCatalogs: { default: { external: '~2.0.0' } } },
      path.join(fixture.folder, 'common/config/rush/pnpm-config.json')
    );
    const configuration: RushConfiguration = RushConfiguration.loadFromConfigurationFile(
      path.join(fixture.folder, 'rush.json')
    );

    expect(
      getLegacyInjectedDependenciesHash(configuration, configuration.getSubspace('tests'))
    ).toBeUndefined();
  });

  it.each(['alias', 'catalog-root', 'catalog-dev', 'retarget-peer'])(
    'declines unauthenticated historical edges: %s',
    async (kind) => {
      const fixture: IVersionBumpFixture = await createVersionBumpFixture(folders);
      if (kind === 'alias') {
        updateFixturePackage(fixture, 'consumer', (manifest) => {
          delete manifest.dependencies!.plugin;
          manifest.dependencies!['plugin-alias'] = 'workspace:plugin@*';
          delete manifest.dependenciesMeta!.plugin;
          manifest.dependenciesMeta!['plugin-alias'] = { injected: true };
        });
      } else if (kind === 'retarget-peer') {
        updateFixturePackage(fixture, 'plugin', (manifest) => {
          manifest.peerDependencies!.tool = 'workspace:bootstrap@*';
        });
      } else {
        updateFixturePackage(fixture, kind === 'catalog-root' ? 'consumer' : 'plugin', (manifest) => {
          if (kind === 'catalog-root') {
            manifest.dependencies!.plugin = 'catalog:';
          } else {
            manifest.devDependencies!.bootstrap = 'catalog:';
          }
        });
        JsonFile.save(
          {
            useWorkspaces: true,
            globalCatalogs: { default: { plugin: 'workspace:*', bootstrap: 'workspace:*' } }
          },
          path.join(fixture.folder, 'common/config/rush/pnpm-config.json')
        );
      }
      const configuration: RushConfiguration = RushConfiguration.loadFromConfigurationFile(
        path.join(fixture.folder, 'rush.json')
      );

      expect(
        getLegacyInjectedDependenciesHash(configuration, configuration.getSubspace('tests'))
      ).toBeUndefined();
    }
  );

  it('validates unchanged local peer ranges during legacy migration', async () => {
    const fixture: IVersionBumpFixture = await createVersionBumpFixture(folders);
    updateFixturePackage(fixture, 'tool', (manifest) => {
      manifest.version = '1.0.1';
    });
    const state: Record<string, string> = JsonFile.load(fixture.statePath);
    state.packageJsonInjectedDependenciesHash = '3534ebd8fce0418d166d2af00c39855c06309dca';
    JsonFile.save(state, fixture.statePath, { updateExistingFile: true });
    const configuration: RushConfiguration = RushConfiguration.loadFromConfigurationFile(
      path.join(fixture.folder, 'rush.json')
    );
    const before: string = FileSystem.readFile(fixture.lockfilePath);
    const beforeState: string = FileSystem.readFile(fixture.statePath);
    const reconciler: PnpmVersionBumpReconciler = await PnpmVersionBumpReconciler.createAsync(configuration);

    await expect(reconciler.reconcileAsync(configuration)).rejects.toThrow('does not satisfy "1.0.0"');
    expect(FileSystem.readFile(fixture.lockfilePath)).toBe(before);
    expect(FileSystem.readFile(fixture.statePath)).toBe(beforeState);
  });

  it.each([true, false])(
    'repairs stale directory-package versions only for authenticated legacy state (%s)',
    async (legacy) => {
      const fixture: IVersionBumpFixture = legacy
        ? await prepareLegacyFixture()
        : await createVersionBumpFixture(folders);
      const lock: IPnpmNativeLockfile = (await PnpmYamlUtilities.createAsync()).parse(
        FileSystem.readFile(fixture.lockfilePath)
      ) as IPnpmNativeLockfile;
      lock.packages!['tool@file:../../../tool'].version = legacy ? '1.0.0' : '0.9.9';
      FileSystem.writeFile(fixture.lockfilePath, (await PnpmYamlUtilities.createAsync()).serialize(lock));
      const configuration: RushConfiguration = RushConfiguration.loadFromConfigurationFile(
        path.join(fixture.folder, 'rush.json')
      );
      for (const subspace of configuration.subspaces) {
        await subspace.getRepoState().refreshStateAsync(configuration, subspace);
      }
      if (legacy) {
        const state: Record<string, string> = JsonFile.load(fixture.statePath);
        state.packageJsonInjectedDependenciesHash = getLegacyInjectedDependenciesHash(
          configuration,
          configuration.getSubspace('tests')
        )!;
        JsonFile.save(state, fixture.statePath, { updateExistingFile: true });
      }
      const before: string = FileSystem.readFile(fixture.lockfilePath);
      const beforeState: string = FileSystem.readFile(fixture.statePath);
      const reconciler: PnpmVersionBumpReconciler =
        await PnpmVersionBumpReconciler.createAsync(configuration);
      if (legacy) {
        await reconciler.reconcileAsync(configuration);
        const after: IPnpmNativeLockfile = (await PnpmYamlUtilities.createAsync()).parse(
          FileSystem.readFile(fixture.lockfilePath)
        ) as IPnpmNativeLockfile;
        expect(after.packages!['tool@file:../../../tool'].version).toBe('1.0.1');
      } else {
        await expect(reconciler.reconcileAsync(configuration)).rejects.toThrow('unrelated version changes');
        expect(FileSystem.readFile(fixture.lockfilePath)).toBe(before);
        expect(FileSystem.readFile(fixture.statePath)).toBe(beforeState);
      }
    }
  );

  it('preserves unchanged external peer requirements transformed by an install hook', async () => {
    const fixture: IVersionBumpFixture = await prepareLegacyFixture();
    updateFixturePackage(fixture, 'plugin', (manifest) => {
      manifest.peerDependencies!['external-peer'] = '^2.0.0';
    });
    const lock: IPnpmNativeLockfile = (await PnpmYamlUtilities.createAsync()).parse(
      FileSystem.readFile(fixture.lockfilePath)
    ) as IPnpmNativeLockfile;
    lock.packages!['plugin@file:../../../plugin'].peerDependencies!['external-peer'] = '~2.0.0';
    lock.packages!['external-peer@2.0.1'] = structuredClone(lock.packages!['external@2.0.1']);
    lock.snapshots!['external-peer@2.0.1'] = {};
    lock.snapshots!['plugin@file:../../../plugin(tool@file:../../../tool)'].dependencies!['external-peer'] =
      '2.0.1';
    FileSystem.writeFile(fixture.lockfilePath, (await PnpmYamlUtilities.createAsync()).serialize(lock));
    const configuration: RushConfiguration = RushConfiguration.loadFromConfigurationFile(
      path.join(fixture.folder, 'rush.json')
    );
    for (const subspace of configuration.subspaces) {
      await subspace.getRepoState().refreshStateAsync(configuration, subspace);
    }
    const state: Record<string, string> = JsonFile.load(fixture.statePath);
    state.packageJsonInjectedDependenciesHash = getLegacyInjectedDependenciesHash(
      configuration,
      configuration.getSubspace('tests')
    )!;
    JsonFile.save(state, fixture.statePath, { updateExistingFile: true });
    const reconciler: PnpmVersionBumpReconciler = await PnpmVersionBumpReconciler.createAsync(configuration);

    await expect(reconciler.reconcileAsync(configuration)).resolves.toContain(fixture.statePath);
    const after: IPnpmNativeLockfile = (await PnpmYamlUtilities.createAsync()).parse(
      FileSystem.readFile(fixture.lockfilePath)
    ) as IPnpmNativeLockfile;
    expect(after.packages!['plugin@file:../../../plugin'].peerDependencies!['external-peer']).toBe('~2.0.0');
  });
});
