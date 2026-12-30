// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import * as fs from 'node:fs';
import * as path from 'node:path';

import { FileSystem, JsonFile, type IPackageJson } from '@rushstack/node-core-library';

import { RushConfiguration } from '../../../api/RushConfiguration';
import { PnpmLockfileEditor } from '../PnpmLockfileEditor';

export interface IVersionBumpFixture {
  folder: string;
  configuration: RushConfiguration;
  lockfilePath: string;
  statePath: string;
}

export async function createVersionBumpFixture(
  folders: string[],
  lockfileVersion: number = 9,
  lockedPeer?: string
): Promise<IVersionBumpFixture> {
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
        dependenciesMeta: { plugin: { injected: true }, tool: { injected: true } },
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
    settings: { autoInstallPeers: false, excludeLinksFromLockfile: false },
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
      (await PnpmLockfileEditor.loadYamlAsync()).serialize(data),
      { ensureFolderExists: true }
    );
  }

  const configuration: RushConfiguration = RushConfiguration.loadFromConfigurationFile(
    path.join(folder, 'rush.json')
  );
  for (const subspace of configuration.subspaces) {
    await subspace.getRepoState().refreshStateAsync(configuration, subspace);
  }
  return {
    folder,
    configuration,
    lockfilePath: configuration.getSubspace('tests').getCommittedShrinkwrapFilePath(),
    statePath: configuration.getSubspace('tests').getRepoStateFilePath()
  };
}

export function updateFixturePackage(
  fixture: IVersionBumpFixture,
  name: string,
  update: (manifest: IPackageJson) => void
): void {
  const filePath: string = path.join(fixture.folder, name, 'package.json');
  const manifest: IPackageJson = JsonFile.load(filePath);
  update(manifest);
  JsonFile.save(manifest, filePath);
}

export function applyFixtureVersionBump(fixture: IVersionBumpFixture): RushConfiguration {
  updateFixturePackage(fixture, 'tool', (manifest) => {
    manifest.version = '1.0.1';
  });
  updateFixturePackage(fixture, 'plugin', (manifest) => {
    manifest.peerDependencies!.tool = '1.0.1';
  });
  return RushConfiguration.loadFromConfigurationFile(path.join(fixture.folder, 'rush.json'));
}
