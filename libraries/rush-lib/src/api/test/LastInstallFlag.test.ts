// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import * as path from 'node:path';
import { FileSystem, JsonFile } from '@rushstack/node-core-library';

import {
  LastInstallFlag,
  clearSubspaceInstallFlagsAfterVariantRemovalAsync,
  getCommonTempFlag
} from '../LastInstallFlag';
import { RushConfiguration } from '../RushConfiguration';

const TEMP_DIR_PATH: string = `${__dirname}/temp-${LastInstallFlag.name}`;

describe(LastInstallFlag.name, () => {
  beforeEach(() => {
    FileSystem.ensureEmptyFolder(TEMP_DIR_PATH);
  });

  afterEach(() => {
    FileSystem.ensureEmptyFolder(TEMP_DIR_PATH);
  });

  it('can get correct path', () => {
    const flag: LastInstallFlag = new LastInstallFlag(TEMP_DIR_PATH);
    expect(path.basename(flag.path)).toMatchInlineSnapshot(`"last-install.flag"`);
  });

  it('can create and remove a flag in an empty directory', async () => {
    // preparation
    const flag: LastInstallFlag = new LastInstallFlag(TEMP_DIR_PATH);
    FileSystem.deleteFile(flag.path);

    // test state, should be invalid since the file doesn't exist
    await expect(flag.isValidAsync()).resolves.toEqual(false);

    // test creation
    await flag.createAsync();
    expect(FileSystem.exists(flag.path)).toEqual(true);
    await expect(flag.isValidAsync()).resolves.toEqual(true);

    // test deletion
    await flag.clearAsync();
    expect(FileSystem.exists(flag.path)).toEqual(false);
    await expect(flag.isValidAsync()).resolves.toEqual(false);
  });

  it('can detect if the last flag was in a different state', async () => {
    // preparation
    const flag1: LastInstallFlag = new LastInstallFlag(TEMP_DIR_PATH, { node: '5.0.0' });
    const flag2: LastInstallFlag = new LastInstallFlag(TEMP_DIR_PATH, { node: '8.9.4' });
    FileSystem.deleteFile(flag1.path);

    // test state, should be invalid since the file doesn't exist
    await expect(flag1.isValidAsync()).resolves.toEqual(false);
    await expect(flag2.isValidAsync()).resolves.toEqual(false);

    // test creation
    await flag1.createAsync();
    expect(FileSystem.exists(flag1.path)).toEqual(true);
    await expect(flag1.isValidAsync()).resolves.toEqual(true);

    // the second flag has different state and should be invalid
    await expect(flag2.isValidAsync()).resolves.toEqual(false);

    // test deletion
    await flag1.clearAsync();
    expect(FileSystem.exists(flag1.path)).toEqual(false);
    await expect(flag1.isValidAsync()).resolves.toEqual(false);
    await expect(flag2.isValidAsync()).resolves.toEqual(false);
  });

  it('can detect if the last flag was in a corrupted state', async () => {
    // preparation, write non-json into flag file
    const flag: LastInstallFlag = new LastInstallFlag(TEMP_DIR_PATH);
    FileSystem.writeFile(flag.path, 'sdfjkaklfjksldajgfkld');

    // test state, should be invalid since the file is not JSON
    await expect(flag.isValidAsync()).resolves.toEqual(false);
    FileSystem.deleteFile(flag.path);
  });

  it('reuses a full or superset install only when its PNPM settings still match', async () => {
    const options: { rushVerb: string } = { rushVerb: 'install' };
    for (const selection of [{}, { selectedProjectNames: ['app', 'lib'] }]) {
      const previous: LastInstallFlag = new LastInstallFlag(TEMP_DIR_PATH, {
        packageManager: 'pnpm',
        packageManagerVersion: '8.14.0',
        ...selection
      });
      await previous.createAsync();
      const subset: LastInstallFlag = new LastInstallFlag(TEMP_DIR_PATH, {
        packageManager: 'pnpm',
        packageManagerVersion: '8.14.0',
        selectedProjectNames: ['app']
      });
      expect(await subset.checkValidAndReportStoreIssuesAsync(options)).toBe(true);
      subset.mergeFromObject({ packageManagerVersion: '12.24.0' });
      expect(await subset.checkValidAndReportStoreIssuesAsync(options)).toBe(false);
    }
  });

  it("throws an error if new storePath doesn't match the old one", async () => {
    const flag1: LastInstallFlag = new LastInstallFlag(TEMP_DIR_PATH, {
      packageManager: 'pnpm',
      storePath: `${TEMP_DIR_PATH}/pnpm-store`
    });
    const flag2: LastInstallFlag = new LastInstallFlag(TEMP_DIR_PATH, {
      packageManager: 'pnpm',
      storePath: `${TEMP_DIR_PATH}/temp-store`
    });

    await flag1.createAsync();
    await expect(async () => {
      await flag2.checkValidAndReportStoreIssuesAsync({ rushVerb: 'install' });
    }).rejects.toThrow(/PNPM store path/);
  });

  describe.each([
    { name: 'full install', oldSelectedProjectNames: undefined, selectedProjectNames: undefined },
    {
      name: 'filtered install after full install',
      oldSelectedProjectNames: undefined,
      selectedProjectNames: ['a']
    },
    {
      name: 'filtered install after superset',
      oldSelectedProjectNames: ['a', 'b'],
      selectedProjectNames: ['a']
    }
  ])('$name', ({ oldSelectedProjectNames, selectedProjectNames }) => {
    it.each([true, false])(
      'invalidates the flag without throwing when global virtual store was %s and is toggled',
      async (previouslyEnabled) => {
        const flag1: LastInstallFlag = new LastInstallFlag(TEMP_DIR_PATH, {
          packageManager: 'pnpm',
          storePath: `${TEMP_DIR_PATH}/pnpm-store`,
          ...(previouslyEnabled ? { pnpmGlobalVirtualStore: true } : {}),
          ...(oldSelectedProjectNames ? { selectedProjectNames: oldSelectedProjectNames } : {})
        });
        const flag2: LastInstallFlag = new LastInstallFlag(TEMP_DIR_PATH, {
          packageManager: 'pnpm',
          storePath: `${TEMP_DIR_PATH}/pnpm-store`,
          ...(!previouslyEnabled ? { pnpmGlobalVirtualStore: true } : {}),
          ...(selectedProjectNames ? { selectedProjectNames } : {})
        });

        await flag1.createAsync();
        await expect(flag2.isValidAsync()).resolves.toEqual(false);
        await expect(flag2.checkValidAndReportStoreIssuesAsync({ rushVerb: 'install' })).resolves.toEqual(
          false
        );
      }
    );
  });

  it("doesn't throw an error if conditions for error aren't met", async () => {
    const flag1: LastInstallFlag = new LastInstallFlag(TEMP_DIR_PATH, {
      packageManager: 'pnpm',
      storePath: `${TEMP_DIR_PATH}/pnpm-store`
    });
    const flag2: LastInstallFlag = new LastInstallFlag(TEMP_DIR_PATH, {
      packageManager: 'npm'
    });

    await flag1.createAsync();
    await expect(flag2.checkValidAndReportStoreIssuesAsync({ rushVerb: 'install' })).resolves.not.toThrow();
    await expect(flag2.checkValidAndReportStoreIssuesAsync({ rushVerb: 'install' })).resolves.toEqual(false);
  });

  it.each([
    { installedVariant: 'canary', variants: [], cleared: true },
    { installedVariant: null, variants: [], cleared: false },
    { installedVariant: 'canary', variants: [{ variantName: 'canary', description: '' }], cleared: false }
  ])(
    'clears every subspace flag: $cleared when $installedVariant is installed and variants are $variants',
    async ({ installedVariant, variants, cleared }) => {
      const repoPath: string = `${TEMP_DIR_PATH}/repo`;
      await FileSystem.copyFilesAsync({
        sourcePath: `${__dirname}/../../logic/test/repoWithSubspaces`,
        destinationPath: repoPath
      });
      const rushJson: Record<string, unknown> = await JsonFile.loadAsync(`${repoPath}/rush.json`);
      await JsonFile.saveAsync({ ...rushJson, variants }, `${repoPath}/rush.json`, {
        updateExistingFile: true
      });
      const rushConfiguration: RushConfiguration = RushConfiguration.loadFromConfigurationFile(
        `${repoPath}/rush.json`
      );
      expect(rushConfiguration.subspaces).toHaveLength(2);
      for (const subspace of rushConfiguration.subspaces) {
        await FileSystem.ensureFolderAsync(subspace.getSubspaceTempFolderPath());
        // Older Rush versions wrote subspace flags without the variant.
        await getCommonTempFlag(rushConfiguration, subspace).createAsync();
      }
      await JsonFile.saveAsync({ variant: installedVariant }, rushConfiguration.currentVariantJsonFilePath);

      await clearSubspaceInstallFlagsAfterVariantRemovalAsync(rushConfiguration);

      // Every subspace must install again, including subspaces that a filtered install doesn't select.
      for (const subspace of rushConfiguration.subspaces) {
        expect(FileSystem.exists(getCommonTempFlag(rushConfiguration, subspace).path)).toBe(!cleared);
        await getCommonTempFlag(rushConfiguration, subspace).createAsync();
      }

      // Flags that later subspaces of the same command write must be kept.
      await clearSubspaceInstallFlagsAfterVariantRemovalAsync(rushConfiguration);
      for (const subspace of rushConfiguration.subspaces) {
        expect(FileSystem.exists(getCommonTempFlag(rushConfiguration, subspace).path)).toBe(true);
      }
    }
  );
});
