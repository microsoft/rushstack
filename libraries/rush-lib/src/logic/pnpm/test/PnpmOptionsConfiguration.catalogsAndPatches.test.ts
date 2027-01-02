// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import fs from 'node:fs';
import * as path from 'node:path';
import { FileSystem, JsonFile } from '@rushstack/node-core-library';
import { PnpmOptionsConfiguration } from '../PnpmOptionsConfiguration';
import { TestUtilities } from '@rushstack/heft-config-file';

const PACKAGE_ROOT: string = path.resolve(__dirname, '../../../..');
const TEST_TEMP_FOLDER: string = `${PACKAGE_ROOT}/temp/pnpm-config-catalogs-and-patches-test`;

const fakeCommonTempFolder: string = `${__dirname}/common/temp`;

describe(PnpmOptionsConfiguration.name, () => {
  afterEach(async () => {
    await FileSystem.deleteFolderAsync(TEST_TEMP_FOLDER);
  });

  describe('updateGlobalPatchedDependencies', () => {
    function update(
      patchedDependencies: Record<string, string> | undefined
    ): Record<string, string> | undefined {
      const testConfigPath: string = `${TEST_TEMP_FOLDER}/pnpm-config-patched-deps-test.json`;
      JsonFile.save(
        {
          $schema: 'https://developer.microsoft.com/json-schemas/rush/v5/pnpm-config.schema.json'
        },
        testConfigPath,
        { ensureFolderExists: true }
      );

      const pnpmConfiguration: PnpmOptionsConfiguration = PnpmOptionsConfiguration.loadFromJsonFileOrThrow(
        testConfigPath,
        fakeCommonTempFolder
      );
      pnpmConfiguration.updateGlobalPatchedDependencies(patchedDependencies);
      return pnpmConfiguration.globalPatchedDependencies;
    }

    it('converts absolute patch paths under the common temp folder back to relative paths', () => {
      // pnpm >= 9 "patch-commit"/"patch-remove" rewrite pre-existing "patchedDependencies" entries
      // using absolute paths pointing into the common/temp folder
      expect(
        update({
          'example@1.0.0': path.join(fakeCommonTempFolder, 'patches', 'example@1.0.0.patch'),
          '@scope/example2@2.0.0': path.join(fakeCommonTempFolder, 'patches', '@scope__example2@2.0.0.patch')
        })
      ).toEqual({
        'example@1.0.0': 'patches/example@1.0.0.patch',
        '@scope/example2@2.0.0': 'patches/@scope__example2@2.0.0.patch'
      });
    });

    it('leaves relative patch paths unchanged', () => {
      expect(
        update({
          'example@1.0.0': 'patches/example@1.0.0.patch'
        })
      ).toEqual({
        'example@1.0.0': 'patches/example@1.0.0.patch'
      });
    });

    it('leaves absolute patch paths outside the common temp folder unchanged', () => {
      const outsidePath: string = path.join(path.sep, 'somewhere', 'else', 'example@1.0.0.patch');
      expect(
        update({
          'example@1.0.0': outsidePath
        })
      ).toEqual({
        'example@1.0.0': outsidePath
      });
    });

    it('passes through undefined', () => {
      expect(update(undefined)).toBeUndefined();
    });

    it('keeps the previous file if writing the new one fails', () => {
      const testConfigPath: string = `${TEST_TEMP_FOLDER}/pnpm-config-patched-deps-failure-test.json`;
      JsonFile.save({ globalPatchedDependencies: { a: 'patches/a.patch' } }, testConfigPath, {
        ensureFolderExists: true
      });
      const original: string = FileSystem.readFile(testConfigPath);
      const pnpmConfiguration: PnpmOptionsConfiguration = PnpmOptionsConfiguration.loadFromJsonFileOrThrow(
        testConfigPath,
        fakeCommonTempFolder
      );
      const writeFile = FileSystem.writeFile.bind(FileSystem);
      jest.spyOn(FileSystem, 'writeFile').mockImplementation((file, contents, options) => {
        if (!path.basename(file).startsWith('.pnpm-config-')) return writeFile(file, contents, options);
        // Fail after a partial write.
        writeFile(file, String(contents).slice(0, 5));
        throw new Error('ENOSPC');
      });
      try {
        expect(() => pnpmConfiguration.updateGlobalPatchedDependencies({ b: 'patches/b.patch' })).toThrow(
          'ENOSPC'
        );
      } finally {
        jest.restoreAllMocks();
      }
      expect(FileSystem.readFile(testConfigPath)).toBe(original);
      expect(Object.entries(pnpmConfiguration.globalPatchedDependencies!)).toEqual([
        ['a', 'patches/a.patch']
      ]);
      expect(
        FileSystem.readFolderItemNames(TEST_TEMP_FOLDER).filter((name) => name.endsWith('.tmp'))
      ).toEqual([]);
    });
  });

  describe('updateGlobalCatalogs', () => {
    it('updates and saves globalCatalogs to pnpm-config.json', async () => {
      const testConfigPath: string = `${TEST_TEMP_FOLDER}/pnpm-config-update-test.json`;

      const initialConfig = {
        globalCatalogs: {
          default: {
            react: '^18.0.0'
          }
        }
      };
      await JsonFile.saveAsync(initialConfig, testConfigPath, { ensureFolderExists: true });

      const pnpmConfiguration: PnpmOptionsConfiguration = PnpmOptionsConfiguration.loadFromJsonFileOrThrow(
        testConfigPath,
        fakeCommonTempFolder
      );

      const updatedCatalogs = {
        default: {
          react: '^18.2.0',
          'react-dom': '^18.2.0'
        },
        frontend: {
          vue: '^3.4.0'
        }
      };
      await pnpmConfiguration.updateGlobalCatalogsAsync(updatedCatalogs);

      const reloadedConfig: PnpmOptionsConfiguration = PnpmOptionsConfiguration.loadFromJsonFileOrThrow(
        testConfigPath,
        fakeCommonTempFolder
      );

      expect(TestUtilities.stripAnnotations(reloadedConfig.globalCatalogs)).toEqual(updatedCatalogs);
    });

    it('handles undefined catalogs', async () => {
      const testConfigPath: string = `${TEST_TEMP_FOLDER}/pnpm-config-undefined-test.json`;

      const initialConfig = {
        globalCatalogs: {
          default: {
            react: '^18.0.0'
          }
        }
      };
      await JsonFile.saveAsync(initialConfig, testConfigPath, { ensureFolderExists: true });

      const pnpmConfiguration: PnpmOptionsConfiguration = PnpmOptionsConfiguration.loadFromJsonFileOrThrow(
        testConfigPath,
        fakeCommonTempFolder
      );

      await pnpmConfiguration.updateGlobalCatalogsAsync(undefined);

      const reloadedConfig: PnpmOptionsConfiguration = PnpmOptionsConfiguration.loadFromJsonFileOrThrow(
        testConfigPath,
        fakeCommonTempFolder
      );

      expect(reloadedConfig.globalCatalogs).toBeUndefined();
    });

    it('keeps the file and the loaded catalogs when the save fails', async () => {
      const testConfigPath: string = `${TEST_TEMP_FOLDER}/pnpm-config-catalogs-failure.json`;
      const catalogs = { default: { react: '^18.0.0' } };
      await JsonFile.saveAsync({ globalCatalogs: catalogs }, testConfigPath, { ensureFolderExists: true });
      const pnpmConfiguration: PnpmOptionsConfiguration = PnpmOptionsConfiguration.loadFromJsonFileOrThrow(
        testConfigPath,
        fakeCommonTempFolder
      );
      const writeFile = FileSystem.writeFile.bind(FileSystem);
      jest.spyOn(FileSystem, 'writeFile').mockImplementation((filename, contents, options) => {
        if (path.basename(filename).startsWith('.pnpm-config-')) {
          throw new Error('ENOSPC');
        }
        return writeFile(filename, contents, options);
      });
      try {
        await expect(
          pnpmConfiguration.updateGlobalCatalogsAsync({ default: { react: '^19.0.0' } })
        ).rejects.toThrow('ENOSPC');
      } finally {
        jest.restoreAllMocks();
      }

      // A truncated file would prevent Rush from loading the configuration to recover.
      expect((await JsonFile.loadAsync(testConfigPath)).globalCatalogs).toEqual(catalogs);
      expect(TestUtilities.stripAnnotations(pnpmConfiguration.globalCatalogs)).toEqual(catalogs);
    });

    // heft-config-file merges a catalog with the inherited one of the same name only if its file says so.
    it.each<{
      change: string;
      catalogs: Record<string, Record<string, string>>;
      saved: Record<string, unknown>;
    }>([
      {
        change: 'adds an entry to the catalog',
        catalogs: {
          default: { react: '^18.0.0', lodash: '^4.0.0', typescript: '~5.3.0', zod: '^3.0.0' }
        },
        saved: { default: { typescript: '~5.3.0', zod: '^3.0.0' } }
      },
      {
        change: 'adds another catalog',
        catalogs: {
          default: { react: '^18.0.0', lodash: '^4.0.0', typescript: '~5.3.0' },
          tools: { vitest: '^2.0.0' }
        },
        saved: { default: { typescript: '~5.3.0' }, tools: { vitest: '^2.0.0' } }
      }
    ])('keeps a catalog that merges with the inherited one merged when it $change', async (fixture) => {
      const baseConfigPath: string = `${TEST_TEMP_FOLDER}/base.json`;
      const configPath: string = `${TEST_TEMP_FOLDER}/subspace/pnpm-config.json`;
      await JsonFile.saveAsync(
        { globalCatalogs: { default: { react: '^18.0.0', lodash: '^4.0.0' } } },
        baseConfigPath,
        { ensureFolderExists: true }
      );
      await JsonFile.saveAsync(
        {
          extends: '../base.json',
          '$globalCatalogs.inheritanceType': 'merge',
          globalCatalogs: { '$default.inheritanceType': 'merge', default: { typescript: '~5.3.0' } }
        },
        configPath,
        { ensureFolderExists: true }
      );
      const options: PnpmOptionsConfiguration = PnpmOptionsConfiguration.loadFromJsonFileOrThrow(
        configPath,
        fakeCommonTempFolder
      );

      await options.updateGlobalCatalogsAsync(fixture.catalogs);

      // The entries that the file inherits are not copied into it, and it still merges the catalog.
      expect((await JsonFile.loadAsync(configPath)).globalCatalogs).toEqual({
        '$default.inheritanceType': 'merge',
        ...fixture.saved
      });
      await JsonFile.saveAsync(
        { globalCatalogs: { default: { react: '^19.0.0', lodash: '^4.0.0' } } },
        baseConfigPath
      );
      const reloaded: PnpmOptionsConfiguration = PnpmOptionsConfiguration.loadFromJsonFileOrThrow(
        configPath,
        fakeCommonTempFolder
      );
      expect(TestUtilities.stripAnnotations(reloaded.globalCatalogs)).toEqual({
        ...fixture.catalogs,
        default: { ...fixture.catalogs.default, react: '^19.0.0' }
      });
    });
  });

  describe.each([
    {
      setting: 'globalCatalogs',
      before: { default: { react: '^18.0.0' } },
      after: { default: { react: '^19.0.0' } },
      added: { tools: { typescript: '~5.3.0' } },
      changedInherited: { default: { react: '^17.0.0' } },
      saveAsync: (options: PnpmOptionsConfiguration, value: unknown) =>
        options.updateGlobalCatalogsAsync(value as Record<string, Record<string, string>>)
    },
    {
      setting: 'globalPatchedDependencies',
      before: { 'a@1.0.0': 'patches/a@1.0.0.patch' },
      after: { 'a@1.0.0': 'patches/a@1.0.0.patch', 'b@1.0.0': 'patches/b@1.0.0.patch' },
      added: { 'b@1.0.0': 'patches/b@1.0.0.patch' },
      changedInherited: { 'a@1.0.0': 'patches/a@1.0.1.patch' },
      saveAsync: async (options: PnpmOptionsConfiguration, value: unknown) =>
        options.updateGlobalPatchedDependencies(value as Record<string, string>)
    }
  ])(
    'saving the $setting that PNPM changed',
    ({ setting, before, after, added, changedInherited, saveAsync }) => {
      const baseConfigPath: string = `${TEST_TEMP_FOLDER}/base.json`;
      const configPath: string = `${TEST_TEMP_FOLDER}/subspace/pnpm-config.json`;

      function getTemporaryFiles(): string[] {
        return FileSystem.readFolderItemNames(path.dirname(configPath)).filter((name) =>
          name.endsWith('.tmp')
        );
      }

      it('changes only the setting of the file itself, and keeps edits that were saved meanwhile', async () => {
        await JsonFile.saveAsync(
          { useWorkspaces: true, globalAllowBuilds: { existing: true } },
          baseConfigPath,
          {
            ensureFolderExists: true
          }
        );
        await JsonFile.saveAsync({ extends: '../base.json', [setting]: before }, configPath, {
          ensureFolderExists: true
        });
        const options: PnpmOptionsConfiguration = PnpmOptionsConfiguration.loadFromJsonFileOrThrow(
          configPath,
          fakeCommonTempFolder
        );
        // Another process saved a setting after this one was loaded.
        await JsonFile.saveAsync(
          { extends: '../base.json', minimumReleaseAgeMinutes: 5, [setting]: before },
          configPath
        );

        await saveAsync(options, after);

        // The inherited settings are not copied, so a later change of the file that it extends still applies.
        expect(await JsonFile.loadAsync(configPath)).toEqual({
          extends: '../base.json',
          minimumReleaseAgeMinutes: 5,
          [setting]: after
        });
        await JsonFile.saveAsync(
          { useWorkspaces: true, globalAllowBuilds: { existing: false } },
          baseConfigPath
        );
        const reloaded: PnpmOptionsConfiguration = PnpmOptionsConfiguration.loadFromJsonFileOrThrow(
          configPath,
          fakeCommonTempFolder
        );
        expect(TestUtilities.stripAnnotations(reloaded.globalAllowBuilds)).toEqual({ existing: false });
        expect(getTemporaryFiles()).toEqual([]);
      });

      it.each([
        ['while it is being saved', /changed while it was being saved/],
        ['after it was loaded', /setting changed after it was loaded/]
      ])('refuses to replace a change that was saved %s', async (when, error) => {
        await JsonFile.saveAsync({ globalAllowBuilds: { existing: true }, [setting]: before }, configPath, {
          ensureFolderExists: true
        });
        const options: PnpmOptionsConfiguration = PnpmOptionsConfiguration.loadFromJsonFileOrThrow(
          configPath,
          fakeCommonTempFolder
        );
        // A denial after the copy was staged, or a change of the same setting before it.
        const edited: Record<string, unknown> =
          when === 'after it was loaded'
            ? { globalAllowBuilds: { existing: true }, [setting]: {} }
            : { globalAllowBuilds: { existing: false }, [setting]: before };
        const copyFileSync: typeof fs.copyFileSync = fs.copyFileSync.bind(fs);
        jest.spyOn(fs, 'copyFileSync').mockImplementation((source, destination, mode) => {
          if (when === 'after it was loaded') JsonFile.save(edited, configPath);
          copyFileSync(source, destination, mode);
          if (when !== 'after it was loaded') JsonFile.save(edited, configPath);
        });
        try {
          await expect(saveAsync(options, after)).rejects.toThrow(error);
        } finally {
          jest.restoreAllMocks();
        }

        expect(await JsonFile.loadAsync(configPath)).toEqual(edited);
        expect(TestUtilities.stripAnnotations(options[setting as 'globalCatalogs'])).toEqual(before);
        expect(getTemporaryFiles()).toEqual([]);
      });

      it('preserves a save between the final check and displacement', async () => {
        await JsonFile.saveAsync({ [setting]: before }, configPath, { ensureFolderExists: true });
        const options = PnpmOptionsConfiguration.loadFromJsonFileOrThrow(configPath, fakeCommonTempFolder);
        const edited = { [setting]: before, globalAllowBuilds: { existing: false } };
        const rename = fs.renameSync;
        const spy = jest.spyOn(fs, 'renameSync').mockImplementationOnce((from, to) => {
          JsonFile.save(edited, configPath);
          rename(from, to);
        });
        try {
          await expect(saveAsync(options, after)).rejects.toThrow(/changed while it was being saved/);
        } finally {
          spy.mockRestore();
        }
        expect(JsonFile.load(configPath)).toEqual(edited);
        expect(FileSystem.readFolderItemNames(path.dirname(configPath))).toEqual(['pnpm-config.json']);
      });

      it('saves the loaded object that the caller changed, but not over a later change of the file', async () => {
        await JsonFile.saveAsync({ [setting]: before }, configPath, { ensureFolderExists: true });
        const options: PnpmOptionsConfiguration = PnpmOptionsConfiguration.loadFromJsonFileOrThrow(
          configPath,
          fakeCommonTempFolder
        );
        const loaded: Record<string, unknown> = options[setting as 'globalCatalogs']!;
        Object.assign(loaded, after);
        await saveAsync(options, loaded);
        expect((await JsonFile.loadAsync(configPath))[setting]).toEqual(after);

        await JsonFile.saveAsync({ [setting]: before }, configPath);
        Object.assign(loaded, after);
        await expect(saveAsync(options, loaded)).rejects.toThrow(/setting changed after it was loaded/);
        expect((await JsonFile.loadAsync(configPath))[setting]).toEqual(before);
      });

      it('does not copy the inherited entries into a merged map, and refuses to remove them', async () => {
        const inherited: Record<string, unknown> = { inherited: Object.values(before)[0] };
        await JsonFile.saveAsync({ [setting]: inherited }, baseConfigPath, { ensureFolderExists: true });
        await JsonFile.saveAsync(
          { extends: '../base.json', [`$${setting}.inheritanceType`]: 'merge', [setting]: before },
          configPath,
          { ensureFolderExists: true }
        );
        const options: PnpmOptionsConfiguration = PnpmOptionsConfiguration.loadFromJsonFileOrThrow(
          configPath,
          fakeCommonTempFolder
        );

        await saveAsync(options, { ...inherited, ...after });
        expect((await JsonFile.loadAsync(configPath))[setting]).toEqual(after);

        const saved: string = await FileSystem.readFileAsync(configPath);
        await expect(saveAsync(options, after)).rejects.toThrow(
          `the "${setting}" setting would not be what was requested`
        );
        expect(await FileSystem.readFileAsync(configPath)).toBe(saved);
        expect(getTemporaryFiles()).toEqual([]);
      });

      it('merges new entries into the inherited map instead of copying it, and refuses to remove inherited ones', async () => {
        await JsonFile.saveAsync({ [setting]: before }, baseConfigPath, { ensureFolderExists: true });
        await JsonFile.saveAsync({ extends: '../base.json' }, configPath, { ensureFolderExists: true });
        const options: PnpmOptionsConfiguration = PnpmOptionsConfiguration.loadFromJsonFileOrThrow(
          configPath,
          fakeCommonTempFolder
        );

        await saveAsync(options, { ...before, ...added });

        expect(await JsonFile.loadAsync(configPath)).toEqual({
          extends: '../base.json',
          [`$${setting}.inheritanceType`]: 'merge',
          [setting]: added
        });
        // A later change of an inherited entry still applies.
        await JsonFile.saveAsync({ [setting]: changedInherited }, baseConfigPath);
        const reloaded: PnpmOptionsConfiguration = PnpmOptionsConfiguration.loadFromJsonFileOrThrow(
          configPath,
          fakeCommonTempFolder
        );
        expect(TestUtilities.stripAnnotations(reloaded[setting as 'globalCatalogs'])).toEqual({
          ...changedInherited,
          ...added
        });

        const saved: string = await FileSystem.readFileAsync(configPath);
        await expect(saveAsync(reloaded, added)).rejects.toThrow(
          `the "${setting}" setting would not be what was requested`
        );
        expect(await FileSystem.readFileAsync(configPath)).toBe(saved);
        expect(getTemporaryFiles()).toEqual([]);
      });

      it('keeps hiding an inherited entry when it saves another one', async () => {
        const sample: unknown = Object.values(before)[0];
        await JsonFile.saveAsync({ [setting]: { hidden: sample, inherited: sample } }, baseConfigPath, {
          ensureFolderExists: true
        });
        await JsonFile.saveAsync(
          { extends: '../base.json', [`$${setting}.inheritanceType`]: 'merge', [setting]: { hidden: null } },
          configPath,
          { ensureFolderExists: true }
        );
        const options: PnpmOptionsConfiguration = PnpmOptionsConfiguration.loadFromJsonFileOrThrow(
          configPath,
          fakeCommonTempFolder
        );

        await saveAsync(options, { inherited: sample, ...added });

        expect((await JsonFile.loadAsync(configPath))[setting]).toEqual({ hidden: null, ...added });
        // The entry stays hidden, and the others still follow the file that they are inherited from.
        await JsonFile.saveAsync(
          { [setting]: { hidden: sample, inherited: sample, later: sample } },
          baseConfigPath
        );
        const reloaded: PnpmOptionsConfiguration = PnpmOptionsConfiguration.loadFromJsonFileOrThrow(
          configPath,
          fakeCommonTempFolder
        );
        expect(TestUtilities.stripAnnotations(reloaded[setting as 'globalCatalogs'])).toEqual({
          inherited: sample,
          later: sample,
          ...added
        });
        expect(getTemporaryFiles()).toEqual([]);
      });

      it('refuses to save when a link of the configuration changes to another file while it is being saved', async () => {
        const targetFolders: string[] = [`${TEST_TEMP_FOLDER}/first`, `${TEST_TEMP_FOLDER}/second`];
        for (const folder of targetFolders) {
          await JsonFile.saveAsync({ [setting]: before }, `${folder}/pnpm-config.json`, {
            ensureFolderExists: true
          });
        }
        fs.symlinkSync(targetFolders[0], path.dirname(configPath), 'junction');
        const options: PnpmOptionsConfiguration = PnpmOptionsConfiguration.loadFromJsonFileOrThrow(
          configPath,
          fakeCommonTempFolder
        );
        const copyFileSync: typeof fs.copyFileSync = fs.copyFileSync.bind(fs);
        jest.spyOn(fs, 'copyFileSync').mockImplementation((source, destination, mode) => {
          copyFileSync(source, destination, mode);
          // The new target has the same contents as the staged one.
          fs.unlinkSync(path.dirname(configPath));
          fs.symlinkSync(targetFolders[1], path.dirname(configPath), 'junction');
        });
        try {
          await expect(saveAsync(options, after)).rejects.toThrow(/changed while it was being saved/);
        } finally {
          jest.restoreAllMocks();
        }

        for (const folder of targetFolders) {
          expect(await JsonFile.loadAsync(`${folder}/pnpm-config.json`)).toEqual({ [setting]: before });
          expect(FileSystem.readFolderItemNames(folder)).toEqual(['pnpm-config.json']);
        }
      });

      it('reports the original error when it also cannot delete the staged copy', async () => {
        await JsonFile.saveAsync({ [setting]: before }, configPath, { ensureFolderExists: true });
        const options: PnpmOptionsConfiguration = PnpmOptionsConfiguration.loadFromJsonFileOrThrow(
          configPath,
          fakeCommonTempFolder
        );
        const writeFile = FileSystem.writeFile.bind(FileSystem);
        jest.spyOn(FileSystem, 'writeFile').mockImplementation((filename, contents, writeOptions) => {
          if (path.basename(filename).startsWith('.pnpm-config-')) {
            throw new Error('ENOSPC');
          }
          return writeFile(filename, contents, writeOptions);
        });
        jest.spyOn(FileSystem, 'deleteFile').mockImplementation(() => {
          throw new Error('EBUSY');
        });
        let error: unknown;
        try {
          await saveAsync(options, after);
        } catch (e) {
          error = e;
        } finally {
          jest.restoreAllMocks();
        }

        expect(error).toBeInstanceOf(AggregateError);
        expect((error as AggregateError).errors.map((e: Error) => e.message)).toEqual(['ENOSPC', 'EBUSY']);
        expect((error as Error).message).toMatch(/^ENOSPC Rush also could not delete .+\.tmp: EBUSY$/);
        expect(await JsonFile.loadAsync(configPath)).toEqual({ [setting]: before });
      });
    }
  );
});
