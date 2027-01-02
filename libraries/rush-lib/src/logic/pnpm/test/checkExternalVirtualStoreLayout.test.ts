// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import * as path from 'node:path';

import { FileSystem, JsonFile } from '@rushstack/node-core-library';

import type { ILastInstallFlagJson } from '../../../api/LastInstallFlag';
import {
  checkExternalVirtualStoreLayoutAsync,
  readIsolatedPnpmLayoutAsync
} from '../checkExternalVirtualStoreLayout';

describe(checkExternalVirtualStoreLayoutAsync.name, () => {
  const root: string = path.resolve(__dirname, '../../../../temp/test/external-virtual-store');
  const workspace: string = path.join(root, 'workspace');
  const manifest: string = path.join(workspace, 'node_modules/.modules.yaml');
  const store: string = path.join(root, 'external');
  const oldLink: string = path.join(store, 'old-package');
  const workspaceState: string = path.join(workspace, 'node_modules/.pnpm-workspace-state-v1.json');

  function checkAsync(
    maxLength: number | null,
    virtualStoreDir?: string,
    globalVirtualStore: boolean | null = null
  ): Promise<void> {
    return checkExternalVirtualStoreLayoutAsync(workspace, async (key) =>
      JSON.stringify(
        key === 'virtualStoreDirMaxLength'
          ? maxLength
          : key === 'enableGlobalVirtualStore'
            ? globalVirtualStore
            : (virtualStoreDir ?? null)
      )
    );
  }

  beforeEach(async () => {
    await JsonFile.saveAsync(
      { nodeLinker: 'isolated', virtualStoreDir: '../../external', virtualStoreDirMaxLength: 60 },
      manifest,
      { ensureFolderExists: true }
    );
    await FileSystem.ensureFolderAsync(oldLink);
  });

  afterEach(async () => {
    await FileSystem.deleteFolderAsync(root);
  });

  it('refuses to reuse a populated external virtual store across a length change without modifying it', async () => {
    await expect(checkAsync(120, '../external')).rejects.toThrow(/virtualStoreDirMaxLength from 60 to 120/);
    expect(await FileSystem.existsAsync(oldLink)).toBe(true);
    expect(await FileSystem.existsAsync(manifest)).toBe(true);
  });

  it('allows the same layout, a different store, or an emptied external store', async () => {
    await checkAsync(60, '../external');
    await checkAsync(120, '../fresh');
    await checkAsync(120);
    await FileSystem.deleteFolderAsync(oldLink);
    await checkAsync(120, '../external');
  });

  it('allows switching an external virtual store to the global virtual store', async () => {
    await checkAsync(120, '../external', true);
    expect(await FileSystem.existsAsync(oldLink)).toBe(true);
  });

  it('does not interpret a previous global virtual store as an external virtual store', async () => {
    const getConfig = jest.fn();
    // The global virtual store is under the content-addressable store by default.
    await JsonFile.saveAsync(
      {
        nodeLinker: 'isolated',
        storeDir: '../../external',
        virtualStoreDir: '../../external/links',
        virtualStoreDirMaxLength: 60
      },
      manifest
    );
    await checkExternalVirtualStoreLayoutAsync(workspace, getConfig);
    // PNPM 12 can move it with virtualStoreDir, and records the setting in its workspace state.
    await JsonFile.saveAsync(
      { nodeLinker: 'isolated', virtualStoreDir: '../../external', virtualStoreDirMaxLength: 60 },
      manifest
    );
    await JsonFile.saveAsync({ settings: { enableGlobalVirtualStore: true } }, workspaceState);
    await checkExternalVirtualStoreLayoutAsync(workspace, getConfig);
    expect(getConfig).not.toHaveBeenCalled();
    await JsonFile.saveAsync({ settings: { enableGlobalVirtualStore: false } }, workspaceState);
    await expect(checkAsync(120, '../external')).rejects.toThrow(/virtualStoreDirMaxLength from 60 to 120/);
  });

  it.each<[Record<string, unknown>, boolean]>([
    [{ virtualStoreType: 'global' }, true],
    [{ virtualStoreType: 'global', enableGlobalVirtualStore: false }, true],
    [{ virtualStoreType: 'project', enableGlobalVirtualStore: true }, false]
  ])('gives virtualStoreType precedence in the PNPM 12 workspace state %j', async (settings, isGlobal) => {
    await JsonFile.saveAsync(
      {
        nodeLinker: 'isolated',
        packageManager: 'pnpm@12.30.1',
        virtualStoreDir: '../../external',
        virtualStoreDirMaxLength: 60
      },
      manifest
    );
    await JsonFile.saveAsync({ settings }, workspaceState);
    const layout = await readIsolatedPnpmLayoutAsync(workspace);
    if (isGlobal) {
      expect(layout).toBeUndefined();
    } else {
      expect(layout).toMatchObject({ virtualStoreDir: store, isExternal: true });
    }
  });

  it.each(['9.15.9', '10.11.0', '11.0.5', '12.24.0', '12.30.1'])(
    'recognizes a private store at the default global links path on PNPM %s',
    async (version) => {
      await JsonFile.saveAsync(
        {
          nodeLinker: 'isolated',
          packageManager: `pnpm@${version}`,
          storeDir: '../../external',
          virtualStoreDir: '../../external/links',
          virtualStoreDirMaxLength: 60
        },
        manifest
      );
      if (version === '11.0.5' || version === '12.24.0') {
        // PNPM 12 omits enableGlobalVirtualStore when it is off, and early PNPM 11 releases always omit it.
        await JsonFile.saveAsync({ settings: {} }, workspaceState);
      }
      await FileSystem.ensureFolderAsync(path.join(store, 'links', 'old-package'));
      await expect(checkAsync(120, '../external/links')).rejects.toThrow(/virtualStoreDirMaxLength/);
    }
  );

  it.each<[string, string, Record<string, unknown>, boolean]>([
    ['10.27.0', 'a matching global', {}, true],
    ['10.27.0', 'a matching private', { pnpmGlobalVirtualStore: false }, false],
    ['10.27.0', 'another package manager', { packageManager: 'npm' }, false],
    ['10.27.0', 'another PNPM version', { packageManagerVersion: '10.26.0' }, false],
    ['10.27.0', 'a non-string version', { packageManagerVersion: 10 }, false],
    // Early PNPM 11 releases omit enableGlobalVirtualStore from their workspace state.
    ['11.0.5', 'a matching global', {}, true],
    ['11.0.5', 'a matching private', { pnpmGlobalVirtualStore: false }, false],
    ['12.30.1', 'a matching global', {}, true],
    ['12.30.1', 'a matching private', { pnpmGlobalVirtualStore: false }, false],
    ['12.30.1', 'another PNPM version', { packageManagerVersion: '12.24.0' }, false]
  ])(
    'classifies a PNPM %s virtual store in the default global location using %s install flag',
    async (version, description, overrides, isGlobal) => {
      await JsonFile.saveAsync(
        {
          nodeLinker: 'isolated',
          packageManager: `pnpm@${version}`,
          storeDir: '../../external',
          virtualStoreDir: '../../external/links',
          virtualStoreDirMaxLength: 60
        },
        manifest
      );
      if (version !== '12.30.1') {
        // A partial cache restore can omit PNPM 12's entire workspace state file.
        await JsonFile.saveAsync({ settings: {} }, workspaceState);
      }
      const layout = await readIsolatedPnpmLayoutAsync(workspace, {
        packageManager: 'pnpm',
        packageManagerVersion: version,
        pnpmGlobalVirtualStore: true,
        ...overrides
      } as Partial<ILastInstallFlagJson>);
      if (isGlobal) {
        expect(layout).toBeUndefined();
      } else {
        expect(layout).toMatchObject({ virtualStoreDir: path.join(store, 'links'), isExternal: true });
      }
    }
  );

  it.each([
    ['10.34.10', '../../external/custom-links'],
    ['11.29.1', '../../external/custom-links'],
    ['12.30.1', '../../external/custom-links'],
    ['12.30.1', '../../relocated']
  ])(
    'recognizes a PNPM %s global virtual store that virtualStoreDir moves to %s',
    async (version, virtualStoreDir) => {
      // PNPM places its global virtual store at virtualStoreDir, and a partial cache restore can omit the
      // workspace state that records the setting.
      await JsonFile.saveAsync(
        {
          nodeLinker: 'isolated',
          packageManager: `pnpm@${version}`,
          storeDir: '../../external',
          virtualStoreDir,
          virtualStoreDirMaxLength: 60
        },
        manifest
      );
      const flag: Partial<ILastInstallFlagJson> = {
        packageManager: 'pnpm',
        packageManagerVersion: version,
        pnpmGlobalVirtualStore: true
      };
      expect(await readIsolatedPnpmLayoutAsync(workspace, flag)).toBeUndefined();
      expect(
        await readIsolatedPnpmLayoutAsync(workspace, { ...flag, pnpmGlobalVirtualStore: false })
      ).toMatchObject({ isExternal: true, virtualStoreDirMaxLength: 60 });
    }
  );

  it('recognizes the fixed PNPM 8 limit without guessing for an unknown installation', async () => {
    const layout = { nodeLinker: 'isolated', virtualStoreDir: '../../external' };
    await JsonFile.saveAsync({ ...layout, packageManager: 'pnpm@8.14.0' }, manifest);
    await expect(checkAsync(60, '../external')).rejects.toThrow(/virtualStoreDirMaxLength from 120 to 60/);
    await checkAsync(60, '../fresh');
    await JsonFile.saveAsync(layout, manifest);
    const getConfig = jest.fn();
    await checkExternalVirtualStoreLayoutAsync(workspace, getConfig);
    expect(getConfig).not.toHaveBeenCalled();
  });

  it('does not query PNPM for a clean install or a conventional in-tree store', async () => {
    const getConfig = jest.fn();
    await FileSystem.deleteFileAsync(manifest);
    await checkExternalVirtualStoreLayoutAsync(workspace, getConfig);
    await JsonFile.saveAsync(
      { nodeLinker: 'isolated', virtualStoreDir: '.pnpm', virtualStoreDirMaxLength: 60 },
      manifest
    );
    await checkExternalVirtualStoreLayoutAsync(workspace, getConfig);
    expect(getConfig).not.toHaveBeenCalled();
  });
});
