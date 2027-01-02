// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import * as path from 'node:path';

import { FileSystem, JsonFile } from '@rushstack/node-core-library';

import { EnvironmentConfiguration } from '../../../api/EnvironmentConfiguration';
import { getCommonTempFlag, getUnfinishedInstallFlag } from '../../../api/LastInstallFlag';
import { RushConfiguration } from '../../../api/RushConfiguration';
import { RushCommandLineParser } from '../../../cli/RushCommandLineParser';
import { LinkAction } from '../../../cli/actions/LinkAction';
import { PnpmLinkManager } from '../PnpmLinkManager';

class TestLinkAction extends LinkAction {
  public override runAsync(): Promise<void> {
    return super.runAsync();
  }
}

describe(PnpmLinkManager.name, () => {
  const root: string = path.resolve(__dirname, '../../../../temp/test/pnpm-link-manager');
  const temp: string = path.join(root, 'common/temp');
  const projects: string[] = ['app', 'lib'];

  beforeEach(async () => {
    await FileSystem.ensureEmptyFolderAsync(root);
    await JsonFile.saveAsync(
      {
        pnpmVersion: '8.15.9',
        rushVersion: '5.46.1',
        projectFolderMinDepth: 1,
        projectFolderMaxDepth: 99,
        projects: projects.map((name) => ({ packageName: name, projectFolder: name }))
      },
      path.join(root, 'rush.json')
    );
    for (const name of projects) {
      await JsonFile.saveAsync({ name, version: '1.0.0' }, path.join(root, name, 'package.json'), {
        ensureFolderExists: true
      });
    }
    await JsonFile.saveAsync(
      { name: '@rush-temp/lib', version: '0.0.0', private: true },
      path.join(temp, 'projects/lib/package.json'),
      { ensureFolderExists: true }
    );
    await FileSystem.ensureFolderAsync(path.join(root, 'common/config/rush'));
    await FileSystem.writeFileAsync(
      path.join(temp, 'pnpm-lock.yaml'),
      [
        "lockfileVersion: '6.0'",
        'dependencies:',
        ...projects.flatMap((name) => [
          `  '@rush-temp/${name}':`,
          `    specifier: file:./projects/${name}.tgz`,
          `    version: file:projects/${name}.tgz`
        ]),
        'packages:',
        ...projects.flatMap((name) => [
          `  file:projects/${name}.tgz:`,
          `    resolution: {integrity: sha512-test, tarball: file:projects/${name}.tgz}`,
          `    name: '@rush-temp/${name}'`,
          '    version: 0.0.0',
          '    dev: false'
        ])
      ].join('\n'),
      { ensureFolderExists: true }
    );
    jest.spyOn(console, 'log').mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
    EnvironmentConfiguration.reset();
  });

  async function stageAppAsync(staged: object, installed: object): Promise<void> {
    const manifest: object = { name: '@rush-temp/app', version: '0.0.0', private: true };
    await JsonFile.saveAsync({ ...manifest, ...staged }, path.join(temp, 'projects/app/package.json'), {
      ensureFolderExists: true
    });
    await JsonFile.saveAsync(
      { ...manifest, ...installed },
      path.join(temp, 'node_modules/@rush-temp/app/package.json'),
      { ensureFolderExists: true }
    );
  }

  async function linkAppAsync(staged: object, installed: object): Promise<void> {
    await stageAppAsync(staged, installed);
    const config: RushConfiguration = RushConfiguration.loadFromConfigurationFile(
      path.join(root, 'rush.json')
    );
    await new PnpmLinkManager(config).createSymlinksForProjectsAsync(true);
  }

  it.each(['{"packageManager":', '{}', '{"packageManager":"pnpm"}'])(
    'refuses standalone linking with invalid install state: %s',
    async (contents) => {
      const manifest = { rushDependencies: { lib: '1.0.0' } };
      await stageAppAsync(manifest, manifest);
      const parser = new RushCommandLineParser({ cwd: root });
      const config = parser.rushConfiguration;
      const action = new TestLinkAction(parser);
      const flag = getCommonTempFlag(config, config.defaultSubspace);
      const linkFlag = path.join(temp, 'last-link.flag');
      const link = path.join(root, 'app/node_modules/lib');
      await FileSystem.writeFileAsync(flag.path, contents);
      await expect(action.runAsync()).rejects.toThrow('Run "rush install" first');
      expect(await FileSystem.existsAsync(linkFlag)).toBe(false);
      expect(await FileSystem.existsAsync(link)).toBe(false);

      await flag.createAsync();
      await action.runAsync();
      expect(await FileSystem.existsAsync(linkFlag)).toBe(true);
      expect(FileSystem.getRealPath(link)).toBe(FileSystem.getRealPath(path.join(root, 'lib')));
    }
  );

  it.each<[string, Record<string, unknown>, boolean]>([
    ['another checkout', { rushJsonFolder: path.join(root, '../other-checkout') }, false],
    ['another PNPM version', { packageManagerVersion: '8.15.8' }, false],
    ['a filtered installation', { selectedProjectNames: ['app'] }, false],
    // A daemon or another shell can use a different Node.js version, and PNPM applies a changed .npmrc next time.
    ['another Node.js version', { node: '0.0.0', npmrcHash: 'changed' }, true]
  ])('checks that a standalone installation is from %s', async (description, overrides, links) => {
    const manifest = { rushDependencies: { lib: '1.0.0' } };
    await stageAppAsync(manifest, manifest);
    const parser = new RushCommandLineParser({ cwd: root });
    const config = parser.rushConfiguration;
    const action = new TestLinkAction(parser);
    const flag = getCommonTempFlag(config, config.defaultSubspace);
    const link = path.join(root, 'app/node_modules/lib');
    // For example, a copy of common/temp from another checkout.
    flag.mergeFromObject(overrides);
    await flag.createAsync();
    const result: Promise<void> = action.runAsync();
    await (links ? result : expect(result).rejects.toThrow('Run "rush install" first'));
    expect(await FileSystem.existsAsync(link)).toBe(links);
  });

  it('refuses linking until Rush finishes an interrupted installation', async () => {
    const manifest = { rushDependencies: { lib: '1.0.0' } };
    await stageAppAsync(manifest, manifest);
    const parser = new RushCommandLineParser({ cwd: root });
    const config = parser.rushConfiguration;
    const action = new TestLinkAction(parser);
    const linkFlag = path.join(temp, 'last-link.flag');
    const link = path.join(root, 'app/node_modules/lib');
    // Rush stopped after publishing the install flag, before the afterInstall hooks finished.
    await getCommonTempFlag(config, config.defaultSubspace).createAsync();
    const unfinished = getUnfinishedInstallFlag(config.defaultSubspace);
    await unfinished.createAsync();
    await expect(action.runAsync()).rejects.toThrow('Run "rush install" first');
    expect(await FileSystem.existsAsync(linkFlag)).toBe(false);
    expect(await FileSystem.existsAsync(link)).toBe(false);

    await unfinished.clearAsync();
    await action.runAsync();
    expect(await FileSystem.existsAsync(linkFlag)).toBe(true);
  });

  it('links the dependencies that PNPM installed instead of a newer staged manifest', async () => {
    // A resolution-only run can stage a dependency without installing it.
    await linkAppAsync({ dependencies: { added: '1.0.0' } }, {});

    expect(await FileSystem.existsAsync(path.join(temp, 'last-link.flag'))).toBe(true);
  });

  it.each([
    { change: 'added', staged: { rushDependencies: { lib: '1.0.0' } }, installed: {}, linked: true },
    {
      change: 'added in place of an installed dependency',
      staged: { rushDependencies: { lib: '1.0.0' } },
      installed: { dependencies: { lib: '1.0.0' } },
      linked: true
    },
    {
      change: 'replaced with a registry version not yet installed',
      staged: { dependencies: { lib: '2.0.0' } },
      installed: { rushDependencies: { lib: '1.0.0' } },
      linked: true
    },
    { change: 'removed', staged: {}, installed: { rushDependencies: { lib: '1.0.0' } }, linked: false }
  ])(
    'recreates local links after a dependency is $change in the staged manifest',
    async ({ staged, installed, linked }) => {
      // A successful check-only run stages local links, which PNPM doesn't install.
      await linkAppAsync(staged, installed);

      const link: string = path.join(root, 'app/node_modules/lib');
      expect(await FileSystem.existsAsync(link)).toBe(linked);
      if (linked) {
        expect(FileSystem.getRealPath(link)).toBe(FileSystem.getRealPath(path.join(root, 'lib')));
      }
    }
  );

  it('requires an update if the installed local project no longer exists', async () => {
    await expect(
      linkAppAsync({ dependencies: { gone: '2.0.0' } }, { rushDependencies: { gone: '1.0.0' } })
    ).rejects.toThrow('rush update');
    expect(await FileSystem.existsAsync(path.join(temp, 'last-link.flag'))).toBe(false);
  });
});
