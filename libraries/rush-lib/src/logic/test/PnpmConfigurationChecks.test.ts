// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import { mkdtemp } from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';

import { FileSystem } from '@rushstack/node-core-library';

import type { Subspace } from '../../api/Subspace';
import { PnpmfileConfiguration } from '../pnpm/PnpmfileConfiguration';
import {
  getUpdateConfigHookSourcesAsync,
  isMissingConfigImport
} from '../installManager/PnpmConfigurationChecks';

describe(isMissingConfigImport.name, () => {
  it.each(['path', 'file URL'])(
    'recognizes a missing ES module import whose paths contain an apostrophe (importer %s)',
    async (importerKind) => {
      const root: string = await mkdtemp(path.join(os.tmpdir(), "O'Brien-"));
      try {
        const temp: string = path.join(root, 'common', 'temp');
        await FileSystem.ensureFolderAsync(path.join(temp, 'node_modules', '.pnpm-config'));
        const subspace: Subspace = { getSubspaceTempFolderPath: () => temp } as unknown as Subspace;
        const importer: string = path.join(root, '.pnpmfile.mjs');
        const request: string = path.join(temp, 'node_modules', '.pnpm-config', 'cfg', 'index.js');
        const error: Error & { code?: string } = new Error(
          `Cannot find module '${request}' imported from ${
            importerKind === 'path' ? importer : pathToFileURL(importer).href
          }`
        );
        error.code = 'ERR_MODULE_NOT_FOUND';
        expect(isMissingConfigImport(error, subspace, { cfg: '1.0.0' })).toBe(true);
        expect(isMissingConfigImport(error, subspace, { other: '1.0.0' })).toBe(false);
      } finally {
        await FileSystem.deleteFolderAsync(root);
      }
    }
  );

  it('recognizes a missing global pnpmfile in a configuration package that links to an incomplete folder', async () => {
    const root: string = await mkdtemp(path.join(os.tmpdir(), 'config-link-'));
    try {
      const temp: string = path.join(root, 'common', 'temp');
      // PNPM 12 links the package to its global virtual store, which may lack package.json and the pnpmfile.
      const store: string = path.join(root, 'store', 'cfg');
      const dependency: string = path.join(temp, 'node_modules', '.pnpm-config', 'cfg');
      await FileSystem.ensureFolderAsync(store);
      await FileSystem.ensureFolderAsync(path.dirname(dependency));
      await FileSystem.createSymbolicLinkJunctionAsync({ newLinkPath: dependency, linkTargetPath: store });
      const subspace: Subspace = { getSubspaceTempFolderPath: () => temp } as unknown as Subspace;
      const error: unknown = await PnpmfileConfiguration.definesUpdateConfigHookAsync(
        path.join(dependency, 'pnpmfile.cjs'),
        '12.24.0',
        { cwd: temp, env: process.env }
      ).then(
        () => undefined,
        (e: unknown) => e
      );
      expect(isMissingConfigImport(error, subspace, { cfg: '1.0.0' })).toBe(true);
      // A broken relative import inside the installed package is still a hook error.
      await FileSystem.writeFileAsync(path.join(store, 'package.json'), '{"name":"cfg","version":"1.0.0"}');
      const relative: Error & { code?: string; requireStack?: string[] } = new Error(
        "Cannot find module './missing'"
      );
      relative.code = 'MODULE_NOT_FOUND';
      relative.requireStack = [path.join(store, 'index.js')];
      expect(isMissingConfigImport(relative, subspace, { cfg: '1.0.0' })).toBe(false);
      // A parse error while classifying the failure must not replace the original import diagnostic.
      await FileSystem.writeFileAsync(path.join(store, 'package.json'), '{');
      expect(isMissingConfigImport(relative, subspace, { cfg: '1.0.0' })).toBe(false);
    } finally {
      await FileSystem.deleteFolderAsync(root);
    }
  });
});

describe(getUpdateConfigHookSourcesAsync.name, () => {
  it('loads a "~/" global pnpmfile from the home folder of the PNPM environment', async () => {
    const home: string = path.resolve('/pnpm-home');
    const workingDirectory: string = path.resolve('/repo/common/temp');
    const checkGlobalPnpmfileAsync: jest.Mock = jest.fn().mockResolvedValue('its pnpmfile defines one');
    const sources: string[] = await getUpdateConfigHookSourcesAsync(
      '12.24.0',
      { globalPnpmfile: '~/hook.cjs' },
      {},
      workingDirectory,
      [],
      { HOME: home, USERPROFILE: home },
      checkGlobalPnpmfileAsync
    );
    expect(checkGlobalPnpmfileAsync).toHaveBeenCalledWith(path.join(home, 'hook.cjs'));
    expect(sources).toEqual(['the "globalPnpmfile" setting (its pnpmfile defines one)']);
  });
});
