// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import { mkdtemp } from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';

import { FileSystem } from '@rushstack/node-core-library';

import type { Subspace } from '../../api/Subspace';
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
