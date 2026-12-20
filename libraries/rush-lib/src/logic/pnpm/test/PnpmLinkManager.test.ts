// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import * as path from 'node:path';

import { FileSystem, JsonFile } from '@rushstack/node-core-library';

import { RushConfiguration } from '../../../api/RushConfiguration';
import { PnpmLinkManager } from '../PnpmLinkManager';

describe(PnpmLinkManager.name, () => {
  const root: string = path.resolve(__dirname, '../../../../temp/test/pnpm-link-manager');
  const temp: string = path.join(root, 'common/temp');

  beforeEach(async () => {
    await FileSystem.ensureEmptyFolderAsync(root);
    await JsonFile.saveAsync(
      {
        pnpmVersion: '8.15.9',
        rushVersion: '5.46.1',
        projectFolderMinDepth: 1,
        projectFolderMaxDepth: 99,
        projects: [{ packageName: 'app', projectFolder: 'app' }]
      },
      path.join(root, 'rush.json')
    );
    await JsonFile.saveAsync({ name: 'app', version: '1.0.0' }, path.join(root, 'app/package.json'), {
      ensureFolderExists: true
    });
    await FileSystem.ensureFolderAsync(path.join(root, 'common/config/rush'));
    await FileSystem.writeFileAsync(
      path.join(temp, 'pnpm-lock.yaml'),
      [
        "lockfileVersion: '6.0'",
        'dependencies:',
        "  '@rush-temp/app':",
        '    specifier: file:./projects/app.tgz',
        '    version: file:projects/app.tgz',
        'packages:',
        '  file:projects/app.tgz:',
        '    resolution: {integrity: sha512-test, tarball: file:projects/app.tgz}',
        "    name: '@rush-temp/app'",
        '    version: 0.0.0',
        '    dev: false'
      ].join('\n'),
      { ensureFolderExists: true }
    );
    jest.spyOn(console, 'log').mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('links the dependencies that PNPM installed instead of a newer staged manifest', async () => {
    const manifest: object = { name: '@rush-temp/app', version: '0.0.0', private: true };
    // A resolution-only run can stage a dependency without installing it.
    await JsonFile.saveAsync(
      { ...manifest, dependencies: { added: '1.0.0' } },
      path.join(temp, 'projects/app/package.json'),
      { ensureFolderExists: true }
    );
    await JsonFile.saveAsync(manifest, path.join(temp, 'node_modules/@rush-temp/app/package.json'), {
      ensureFolderExists: true
    });
    const config: RushConfiguration = RushConfiguration.loadFromConfigurationFile(
      path.join(root, 'rush.json')
    );

    await new PnpmLinkManager(config).createSymlinksForProjectsAsync(true);

    expect(await FileSystem.existsAsync(path.join(temp, 'last-link.flag'))).toBe(true);
  });
});
