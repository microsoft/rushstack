// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import * as path from 'node:path';

import { FileSystem, JsonFile } from '@rushstack/node-core-library';

import { RushConfiguration } from '../../../api/RushConfiguration';
import { getLegacyInjectedDependenciesHash } from '../LegacyInjectedDependenciesHash';
import { PnpmLockfileEditor } from '../PnpmLockfileEditor';
import { PnpmVersionBumpReconciler } from '../PnpmVersionBumpReconciler';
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

  function prepareLegacyFixture(): IVersionBumpFixture {
    const fixture: IVersionBumpFixture = createVersionBumpFixture(folders);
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
    const fixture: IVersionBumpFixture = prepareLegacyFixture();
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
    const editor: PnpmLockfileEditor = new PnpmLockfileEditor(FileSystem.readFile(fixture.lockfilePath));
    expect(editor.data.packages!['tool@0.9.9'].resolution).toEqual({
      integrity: 'sha512-unchanged-bootstrap'
    });
  });

  it('does not use a historical fingerprint to acknowledge unrelated dependency changes', async () => {
    const fixture: IVersionBumpFixture = prepareLegacyFixture();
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

  it('declines historical matching for catalog-backed fingerprint inputs', () => {
    const fixture: IVersionBumpFixture = createVersionBumpFixture(folders);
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
});
