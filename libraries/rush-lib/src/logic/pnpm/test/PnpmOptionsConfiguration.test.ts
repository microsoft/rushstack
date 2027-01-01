// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import fs from 'node:fs';
import * as path from 'node:path';
import { FileSystem, JsonFile } from '@rushstack/node-core-library';
import { PnpmOptionsConfiguration } from '../PnpmOptionsConfiguration';
import { TestUtilities } from '@rushstack/heft-config-file';

const PACKAGE_ROOT: string = path.resolve(__dirname, '../../../..');
const TEST_TEMP_FOLDER: string = `${PACKAGE_ROOT}/temp/pnpm-config-update-test`;

const fakeCommonTempFolder: string = `${__dirname}/common/temp`;

describe(PnpmOptionsConfiguration.name, () => {
  afterEach(async () => {
    await FileSystem.deleteFolderAsync(TEST_TEMP_FOLDER);
  });

  it('does not treat an interrupted publication as an absent pnpm-config.json', () => {
    const filename = `${TEST_TEMP_FOLDER}/pnpm-config.json`;
    const backup = `${TEST_TEMP_FOLDER}/.pnpm-config.json.rush-pnpm-backup/original`;
    JsonFile.save({ globalAllowBuilds: { existing: false } }, backup, { ensureFolderExists: true });
    expect(() => PnpmOptionsConfiguration.loadFromJsonFileOrThrow(filename, fakeCommonTempFolder)).toThrow(
      /interrupted.*rush-pnpm-backup/
    );
    expect(JsonFile.load(backup)).toEqual({ globalAllowBuilds: { existing: false } });
  });

  it('throw error if pnpm-config.json does not exist', () => {
    expect(() => {
      PnpmOptionsConfiguration.loadFromJsonFileOrThrow(
        `${__dirname}/pnpm-config-not-exist.json`,
        fakeCommonTempFolder
      );
    }).toThrow(/does not exist/);
  });

  it('validates unknown property', () => {
    expect(() =>
      PnpmOptionsConfiguration.loadFromJsonFileOrThrow(
        `${__dirname}/jsonFiles/pnpm-config-unknown.json`,
        fakeCommonTempFolder
      )
    ).toThrow(/must NOT have additional properties/);
  });

  it('loads overrides', () => {
    const pnpmConfiguration: PnpmOptionsConfiguration = PnpmOptionsConfiguration.loadFromJsonFileOrThrow(
      `${__dirname}/jsonFiles/pnpm-config-overrides.json`,
      fakeCommonTempFolder
    );

    expect(TestUtilities.stripAnnotations(pnpmConfiguration.globalOverrides)).toEqual({
      foo: '^1.0.0',
      quux: 'npm:@myorg/quux@^1.0.0',
      'bar@^2.1.0': '3.0.0',
      'qar@1>zoo': '2'
    });

    expect(TestUtilities.stripAnnotations(pnpmConfiguration.environmentVariables)).toEqual({
      NODE_OPTIONS: {
        value: '--max-old-space-size=4096',
        override: false
      }
    });
  });

  it('loads packageExtensions', () => {
    const pnpmConfiguration: PnpmOptionsConfiguration = PnpmOptionsConfiguration.loadFromJsonFileOrThrow(
      `${__dirname}/jsonFiles/pnpm-config-packageExtensions.json`,
      fakeCommonTempFolder
    );

    expect(TestUtilities.stripAnnotations(pnpmConfiguration.globalPackageExtensions)).toEqual({
      'react-redux': {
        peerDependencies: {
          'react-dom': '*'
        }
      }
    });
  });

  it('loads neverBuiltDependencies', () => {
    const pnpmConfiguration: PnpmOptionsConfiguration = PnpmOptionsConfiguration.loadFromJsonFileOrThrow(
      `${__dirname}/jsonFiles/pnpm-config-neverBuiltDependencies.json`,
      fakeCommonTempFolder
    );

    expect(TestUtilities.stripAnnotations(pnpmConfiguration.globalNeverBuiltDependencies)).toEqual([
      'fsevents',
      'level'
    ]);
  });

  it('loads onlyBuiltDependencies', () => {
    const pnpmConfiguration: PnpmOptionsConfiguration = PnpmOptionsConfiguration.loadFromJsonFileOrThrow(
      `${__dirname}/jsonFiles/pnpm-config-onlyBuiltDependencies.json`,
      fakeCommonTempFolder
    );

    expect(TestUtilities.stripAnnotations(pnpmConfiguration.globalOnlyBuiltDependencies)).toEqual([
      'esbuild',
      'playwright',
      '@swc/core'
    ]);
  });

  it('loads allowBuilds', () => {
    const pnpmConfiguration: PnpmOptionsConfiguration = PnpmOptionsConfiguration.loadFromJsonFileOrThrow(
      `${__dirname}/jsonFiles/pnpm-config-allowBuilds.json`,
      fakeCommonTempFolder
    );

    expect(TestUtilities.stripAnnotations(pnpmConfiguration.globalAllowBuilds)).toEqual({
      esbuild: true,
      '@parcel/watcher': true,
      fsevents: false
    });
  });

  it('loads minimumReleaseAgeMinutes', () => {
    const pnpmConfiguration: PnpmOptionsConfiguration = PnpmOptionsConfiguration.loadFromJsonFileOrThrow(
      `${__dirname}/jsonFiles/pnpm-config-minimumReleaseAge.json`,
      fakeCommonTempFolder
    );

    expect(pnpmConfiguration.minimumReleaseAgeMinutes).toEqual(1440);
    expect(TestUtilities.stripAnnotations(pnpmConfiguration.minimumReleaseAgeExclude)).toEqual([
      'webpack',
      '@myorg/*'
    ]);
  });

  it('loads deprecated minimumReleaseAge as minimumReleaseAgeMinutes', () => {
    const pnpmConfiguration: PnpmOptionsConfiguration = PnpmOptionsConfiguration.loadFromJsonFileOrThrow(
      `${__dirname}/jsonFiles/pnpm-config-minimumReleaseAge-deprecated.json`,
      fakeCommonTempFolder
    );

    expect(pnpmConfiguration.minimumReleaseAgeMinutes).toEqual(720);
  });

  it('throws if both minimumReleaseAge and minimumReleaseAgeMinutes are specified', () => {
    expect(() =>
      PnpmOptionsConfiguration.loadFromJsonFileOrThrow(
        `${__dirname}/jsonFiles/pnpm-config-minimumReleaseAge-both.json`,
        fakeCommonTempFolder
      )
    ).toThrow(/Both settings cannot be specified together/);
  });

  it('loads pnpmWorkspaceSettings', () => {
    const pnpmConfiguration: PnpmOptionsConfiguration = PnpmOptionsConfiguration.loadFromJsonObject(
      { pnpmWorkspaceSettings: { hoistPattern: ['*eslint*'], nodeLinker: 'isolated' } },
      fakeCommonTempFolder
    );

    expect(pnpmConfiguration.pnpmWorkspaceSettings).toEqual({
      hoistPattern: ['*eslint*'],
      nodeLinker: 'isolated'
    });
  });

  it.each([
    ['catalogs', 'Use "globalCatalogs" instead.'],
    [
      'dir',
      'Rush selects the folder that PNPM runs in, so the setting is not supported for Rush-managed ' +
        'workspaces. To choose a folder for one command, pass "--dir" to "rush-pnpm".'
    ],
    [
      'enableGlobalVirtualStore',
      'Use the RUSH_PNPM_ENABLE_GLOBAL_VIRTUAL_STORE environment variable instead.'
    ],
    ['overrides', 'Use "globalOverrides" instead.'],
    ['packages', 'Rush adds the projects from rush.json.']
  ])('rejects the "%s" setting in pnpmWorkspaceSettings', (settingName: string, expectedGuidance: string) => {
    expect(() =>
      PnpmOptionsConfiguration.loadFromJsonObject(
        { pnpmWorkspaceSettings: { [settingName]: {} } },
        fakeCommonTempFolder
      )
    ).toThrow(
      `The "${settingName}" setting cannot be specified in the "pnpmWorkspaceSettings" field of ` +
        `pnpm-config.json because Rush provides it to PNPM. ${expectedGuidance}`
    );
  });

  it.each(['allowBuilds', 'onlyBuiltDependencies', 'neverBuiltDependencies'])(
    'explains the PNPM 10 and 11 alternatives for "%s" in pnpmWorkspaceSettings',
    (settingName: string) => {
      expect(() =>
        PnpmOptionsConfiguration.loadFromJsonObject(
          { pnpmWorkspaceSettings: { [settingName]: {} } },
          fakeCommonTempFolder
        )
      ).toThrow(
        /PNPM 10\.x.*"globalOnlyBuiltDependencies".*"globalNeverBuiltDependencies".*PNPM 10\.26.*PNPM 11.*"globalAllowBuilds"/
      );
    }
  );

  it.each(['globalOnlyBuiltDependencies', 'globalNeverBuiltDependencies'])(
    'rejects "%s" combined with "globalAllowBuilds"',
    (legacySettingName: string) => {
      // PNPM 10.26 and newer fails with CONFIG_CONFLICT_BUILT_DEPENDENCIES for the neverBuiltDependencies
      // combination, and merges the others in a way that is hard to reason about
      expect(() =>
        PnpmOptionsConfiguration.loadFromJsonObject(
          { [legacySettingName]: ['esbuild'], globalAllowBuilds: { fsevents: false } },
          fakeCommonTempFolder
        )
      ).toThrow(
        new RegExp(`"${legacySettingName}" and "globalAllowBuilds" settings cannot both be specified`)
      );
    }
  );

  it.each([
    { pnpmWorkspaceSettings: { onlyBuiltDependenciesFile: 'allowed.json' } },
    { unsupportedPackageJsonSettings: { pnpm: { onlyBuiltDependenciesFile: 'allowed.json' } } }
  ])('rejects file approvals combined with globalAllowBuilds but not legacy lists (%j)', (settings) => {
    expect(() =>
      PnpmOptionsConfiguration.loadFromJsonObject(
        { ...settings, globalAllowBuilds: { probe: false } },
        fakeCommonTempFolder
      )
    ).toThrow(/onlyBuiltDependenciesFile.*globalAllowBuilds/);
    expect(() =>
      PnpmOptionsConfiguration.loadFromJsonObject(
        { ...settings, globalOnlyBuiltDependencies: ['other'] },
        fakeCommonTempFolder
      )
    ).not.toThrow();
  });

  it('loads trustPolicy', () => {
    const pnpmConfiguration: PnpmOptionsConfiguration = PnpmOptionsConfiguration.loadFromJsonFileOrThrow(
      `${__dirname}/jsonFiles/pnpm-config-trustPolicy.json`,
      fakeCommonTempFolder
    );

    expect(pnpmConfiguration.trustPolicy).toEqual('no-downgrade');
    expect(TestUtilities.stripAnnotations(pnpmConfiguration.trustPolicyExclude)).toEqual([
      '@myorg/*',
      'chokidar@4.0.3',
      'webpack@4.47.0 || 5.102.1',
      '@babel/core@7.28.5'
    ]);
    expect(pnpmConfiguration.trustPolicyIgnoreAfterMinutes).toEqual(20160);
  });

  it('loads catalog and catalogs', () => {
    const pnpmConfiguration: PnpmOptionsConfiguration = PnpmOptionsConfiguration.loadFromJsonFileOrThrow(
      `${__dirname}/jsonFiles/pnpm-config-catalog.json`,
      fakeCommonTempFolder
    );

    expect(TestUtilities.stripAnnotations(pnpmConfiguration.globalCatalogs)).toEqual({
      default: {
        react: '^18.0.0',
        'react-dom': '^18.0.0',
        typescript: '~5.3.0'
      },
      frontend: {
        vue: '^3.4.0',
        'vue-router': '^4.2.0'
      },
      backend: {
        express: '^4.18.0',
        fastify: '^4.26.0'
      }
    });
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

  describe('$schema handling', () => {
    it('does not fail when $schema is undefined', async () => {
      const testConfigPath: string = `${TEST_TEMP_FOLDER}/pnpm-config-no-schema.json`;

      const configWithoutSchema = {
        globalCatalogs: {
          default: {
            react: '^18.0.0'
          }
        }
      };
      await JsonFile.saveAsync(configWithoutSchema, testConfigPath, { ensureFolderExists: true });

      const pnpmConfiguration: PnpmOptionsConfiguration = PnpmOptionsConfiguration.loadFromJsonFileOrThrow(
        testConfigPath,
        fakeCommonTempFolder
      );

      const updatedCatalogs = {
        default: {
          react: '^18.2.0'
        }
      };

      await expect(pnpmConfiguration.updateGlobalCatalogsAsync(updatedCatalogs)).resolves.not.toThrow();

      const reloadedConfig: PnpmOptionsConfiguration = PnpmOptionsConfiguration.loadFromJsonFileOrThrow(
        testConfigPath,
        fakeCommonTempFolder
      );

      expect(TestUtilities.stripAnnotations(reloadedConfig.globalCatalogs)).toEqual(updatedCatalogs);
    });

    it('preserves $schema when it exists', async () => {
      const testConfigPath: string = `${TEST_TEMP_FOLDER}/pnpm-config-with-schema.json`;

      const configWithSchema = {
        $schema: 'https://developer.microsoft.com/json-schemas/rush/v5/pnpm-config.schema.json',
        globalCatalogs: {
          default: {
            react: '^18.0.0'
          }
        }
      };
      await JsonFile.saveAsync(configWithSchema, testConfigPath, { ensureFolderExists: true });

      const pnpmConfiguration: PnpmOptionsConfiguration = PnpmOptionsConfiguration.loadFromJsonFileOrThrow(
        testConfigPath,
        fakeCommonTempFolder
      );

      const updatedCatalogs = {
        default: {
          react: '^18.2.0'
        }
      };
      await pnpmConfiguration.updateGlobalCatalogsAsync(updatedCatalogs);

      const savedConfig = await JsonFile.loadAsync(testConfigPath);
      expect(savedConfig.$schema).toBe(
        'https://developer.microsoft.com/json-schemas/rush/v5/pnpm-config.schema.json'
      );
    });

    it('handles undefined in updateGlobalOnlyBuiltDependenciesAsync', async () => {
      const testConfigPath: string = `${TEST_TEMP_FOLDER}/pnpm-config-undefined-test.json`;

      const initialConfig = {
        $schema: 'https://developer.microsoft.com/json-schemas/rush/v5/pnpm-config.schema.json',
        globalOnlyBuiltDependencies: ['node-gyp', 'esbuild']
      };
      await JsonFile.saveAsync(initialConfig, testConfigPath, { ensureFolderExists: true });

      const pnpmConfiguration: PnpmOptionsConfiguration = PnpmOptionsConfiguration.loadFromJsonFileOrThrow(
        testConfigPath,
        fakeCommonTempFolder
      );

      expect(TestUtilities.stripAnnotations(pnpmConfiguration.globalOnlyBuiltDependencies)).toEqual([
        'node-gyp',
        'esbuild'
      ]);

      await expect(
        pnpmConfiguration.updateGlobalOnlyBuiltDependenciesAsync(undefined)
      ).resolves.not.toThrow();

      const reloadedConfig: PnpmOptionsConfiguration = PnpmOptionsConfiguration.loadFromJsonFileOrThrow(
        testConfigPath,
        fakeCommonTempFolder
      );
      expect(reloadedConfig.globalOnlyBuiltDependencies).toBeUndefined();

      const savedConfigJson = await JsonFile.loadAsync(testConfigPath);
      expect(savedConfigJson.$schema).toBe(
        'https://developer.microsoft.com/json-schemas/rush/v5/pnpm-config.schema.json'
      );
      expect(savedConfigJson.globalOnlyBuiltDependencies).toBeUndefined();
    });
  });

  describe('updateGlobalAllowBuildsAsync', () => {
    const SCHEMA_URL: string = 'https://developer.microsoft.com/json-schemas/rush/v5/pnpm-config.schema.json';

    async function loadConfigAsync(
      initialConfig: Record<string, unknown>
    ): Promise<{ pnpmConfiguration: PnpmOptionsConfiguration; testConfigPath: string }> {
      const testConfigPath: string = `${TEST_TEMP_FOLDER}/pnpm-config-allow-builds.json`;
      await JsonFile.saveAsync(initialConfig, testConfigPath, { ensureFolderExists: true });
      return {
        pnpmConfiguration: PnpmOptionsConfiguration.loadFromJsonFileOrThrow(
          testConfigPath,
          fakeCommonTempFolder
        ),
        testConfigPath
      };
    }

    it.each([
      ['approval', 'before'],
      ['approval', 'after'],
      ['denial', 'before'],
      ['denial', 'after']
    ])('keeps edits during a staged %s write (%s the copy)', async (decision, when) => {
      const { pnpmConfiguration, testConfigPath } = await loadConfigAsync({
        globalAllowBuilds: { existing: true }
      });
      const edited = { globalAllowBuilds: { existing: false } };
      const copy = fs.promises.copyFile;
      const spy = jest.spyOn(fs.promises, 'copyFile').mockImplementationOnce(async (...args) => {
        if (when === 'before') JsonFile.save(edited, testConfigPath);
        await copy(...args);
        if (when === 'after') JsonFile.save(edited, testConfigPath);
      });
      try {
        await expect(
          decision === 'approval'
            ? pnpmConfiguration.updateGlobalAllowBuildsAsync({ existing: true, probe: true })
            : pnpmConfiguration._addIgnoredBuiltDependenciesAsync(['other'])
        ).rejects.toThrow(/changed/);
      } finally {
        spy.mockRestore();
      }
      expect(JsonFile.load(testConfigPath)).toEqual(edited);
      expect(FileSystem.readFolderItemNames(TEST_TEMP_FOLDER)).toEqual([path.basename(testConfigPath)]);
      expect(TestUtilities.stripAnnotations(pnpmConfiguration.globalAllowBuilds)).toEqual({ existing: true });
      expect(pnpmConfiguration.pnpmWorkspaceSettings).toBeUndefined();
    });

    it('keeps a denial saved at the moment Rush displaces the configuration', async () => {
      const { pnpmConfiguration, testConfigPath } = await loadConfigAsync({ useWorkspaces: true });
      const edited = { globalAllowBuilds: { existing: false } };
      const rename = fs.renameSync;
      const spy = jest.spyOn(fs, 'renameSync').mockImplementationOnce((from, to) => {
        JsonFile.save(edited, testConfigPath);
        rename(from, to);
      });
      try {
        await expect(pnpmConfiguration.updateGlobalAllowBuildsAsync({ existing: true })).rejects.toThrow(
          /changed/
        );
      } finally {
        spy.mockRestore();
      }
      expect(JsonFile.load(testConfigPath)).toEqual(edited);
      expect(pnpmConfiguration.globalAllowBuilds).toBeUndefined();
    });

    it('rejects approval preflight if the folder denies staging a copy despite allowing access', async () => {
      const { pnpmConfiguration, testConfigPath } = await loadConfigAsync({ useWorkspaces: true });
      const before = await FileSystem.readFileAsync(testConfigPath);
      // Windows access(W_OK) can succeed even when the ACL denies creating files.
      await fs.promises.access(path.dirname(testConfigPath), fs.constants.W_OK);
      const copy = jest
        .spyOn(fs.promises, 'copyFile')
        .mockRejectedValueOnce(new Error('EACCES: cannot create'));
      try {
        await expect(pnpmConfiguration._checkCanSaveAsync()).rejects.toThrow(/cannot be written.*EACCES/);
      } finally {
        copy.mockRestore();
      }
      await pnpmConfiguration._checkCanSaveAsync();
      expect(FileSystem.readFolderItemNames(TEST_TEMP_FOLDER)).toEqual([path.basename(testConfigPath)]);
      expect(await FileSystem.readFileAsync(testConfigPath)).toBe(before);
    });

    it.each(['EBUSY', 'EPERM'])('retries transient %s removing only its own preflight copy', async (code) => {
      const { pnpmConfiguration, testConfigPath } = await loadConfigAsync({ useWorkspaces: true });
      const other = '.pnpm-config-other.tmp';
      await FileSystem.writeFileAsync(`${TEST_TEMP_FOLDER}/${other}`, 'other command');
      const remove = jest
        .spyOn(FileSystem, 'deleteFileAsync')
        .mockRejectedValueOnce(Object.assign(new Error(code), { code }));
      try {
        await pnpmConfiguration._checkCanSaveAsync();
        expect(FileSystem.readFolderItemNames(TEST_TEMP_FOLDER).sort()).toEqual([
          other,
          path.basename(testConfigPath)
        ]);
        expect(await FileSystem.readFileAsync(`${TEST_TEMP_FOLDER}/${other}`)).toBe('other command');
      } finally {
        remove.mockRestore();
      }
    });

    it('refuses approval before prompting on a filesystem without hard links', async () => {
      const { pnpmConfiguration, testConfigPath } = await loadConfigAsync({ useWorkspaces: true });
      const link = jest.spyOn(fs, 'linkSync').mockImplementationOnce(() => {
        throw new Error('ENOTSUP');
      });
      try {
        await expect(pnpmConfiguration._checkCanSaveAsync()).rejects.toThrow('ENOTSUP');
      } finally {
        link.mockRestore();
      }
      expect(JsonFile.load(testConfigPath)).toEqual({ useWorkspaces: true });
      expect(FileSystem.readFolderItemNames(TEST_TEMP_FOLDER)).toEqual([path.basename(testConfigPath)]);
    });

    it('reports persistent failure to remove the preflight copy', async () => {
      const { pnpmConfiguration } = await loadConfigAsync({ useWorkspaces: true });
      const remove = jest
        .spyOn(FileSystem, 'deleteFileAsync')
        .mockRejectedValue(Object.assign(new Error('EPERM: cannot clean up'), { code: 'EPERM' }));
      try {
        await expect(pnpmConfiguration._checkCanSaveAsync()).rejects.toThrow('EPERM: cannot clean up');
        expect(remove.mock.calls.length).toBeGreaterThan(1);
        expect(new Set(remove.mock.calls.map(([filename]) => filename)).size).toBe(1);
      } finally {
        remove.mockRestore();
      }
    });

    it('saves a pnpm-config.json that has no $schema property and updates the loaded settings', async () => {
      const { pnpmConfiguration, testConfigPath } = await loadConfigAsync({ useWorkspaces: true });

      await pnpmConfiguration.updateGlobalAllowBuildsAsync({ esbuild: true, fsevents: false });

      // An immediate in-process "rush update" reads the same instance, so it must see the new value
      expect(TestUtilities.stripAnnotations(pnpmConfiguration.globalAllowBuilds)).toEqual({
        esbuild: true,
        fsevents: false
      });
      const savedConfig = await JsonFile.loadAsync(testConfigPath);
      expect(savedConfig).toEqual({
        useWorkspaces: true,
        globalAllowBuilds: { esbuild: true, fsevents: false }
      });
      expect(
        TestUtilities.stripAnnotations(
          PnpmOptionsConfiguration.loadFromJsonFileOrThrow(testConfigPath, fakeCommonTempFolder)
            .globalAllowBuilds
        )
      ).toEqual({ esbuild: true, fsevents: false });
    });

    it('preserves the $schema property', async () => {
      const { pnpmConfiguration, testConfigPath } = await loadConfigAsync({ $schema: SCHEMA_URL });

      await pnpmConfiguration.updateGlobalAllowBuildsAsync({ esbuild: true });

      expect((await JsonFile.loadAsync(testConfigPath)).$schema).toBe(SCHEMA_URL);
    });

    it('replaces the legacy lists, which cannot be combined with globalAllowBuilds', async () => {
      const { pnpmConfiguration, testConfigPath } = await loadConfigAsync({
        globalOnlyBuiltDependencies: ['esbuild'],
        globalNeverBuiltDependencies: ['fsevents']
      });

      await pnpmConfiguration.updateGlobalAllowBuildsAsync({ esbuild: true, fsevents: false, core: true });

      expect(pnpmConfiguration.globalOnlyBuiltDependencies).toBeUndefined();
      expect(pnpmConfiguration.globalNeverBuiltDependencies).toBeUndefined();
      const savedConfig = await JsonFile.loadAsync(testConfigPath);
      expect(savedConfig).toEqual({ globalAllowBuilds: { esbuild: true, fsevents: false, core: true } });
      expect(() =>
        PnpmOptionsConfiguration.loadFromJsonFileOrThrow(testConfigPath, fakeCommonTempFolder)
      ).not.toThrow();
    });

    it('removes globalAllowBuilds when called with undefined', async () => {
      const { pnpmConfiguration, testConfigPath } = await loadConfigAsync({
        globalAllowBuilds: { esbuild: true }
      });

      await pnpmConfiguration.updateGlobalAllowBuildsAsync(undefined);

      expect(pnpmConfiguration.globalAllowBuilds).toBeUndefined();
      expect((await JsonFile.loadAsync(testConfigPath)).globalAllowBuilds).toBeUndefined();
    });

    it('keeps the save error and the loaded settings when staging cleanup needs a retry', async () => {
      const { pnpmConfiguration, testConfigPath } = await loadConfigAsync({
        globalOnlyBuiltDependencies: ['esbuild']
      });
      const writeFileAsync: typeof FileSystem.writeFileAsync = FileSystem.writeFileAsync;
      const saveSpy: jest.SpyInstance = jest
        .spyOn(FileSystem, 'writeFileAsync')
        .mockImplementation(async (filename, contents, options) => {
          if (path.basename(filename).startsWith('.pnpm-config-')) {
            throw new Error('disk full');
          }
          return writeFileAsync(filename, contents, options);
        });
      const remove = jest
        .spyOn(FileSystem, 'deleteFileAsync')
        .mockRejectedValueOnce(Object.assign(new Error('busy'), { code: 'EBUSY' }));
      try {
        await expect(pnpmConfiguration.updateGlobalAllowBuildsAsync({ esbuild: true })).rejects.toThrow(
          'disk full'
        );
      } finally {
        remove.mockRestore();
        saveSpy.mockRestore();
      }

      expect(FileSystem.readFolderItemNames(TEST_TEMP_FOLDER)).toEqual([path.basename(testConfigPath)]);
      expect(pnpmConfiguration.globalAllowBuilds).toBeUndefined();
      expect(TestUtilities.stripAnnotations(pnpmConfiguration.globalOnlyBuiltDependencies)).toEqual([
        'esbuild'
      ]);
      expect((await JsonFile.loadAsync(testConfigPath)).globalOnlyBuiltDependencies).toEqual(['esbuild']);
    });

    it('reports the save error, cleanup error and leftover file if cleanup cannot finish', async () => {
      const { pnpmConfiguration, testConfigPath } = await loadConfigAsync({
        globalAllowBuilds: { old: false }
      });
      const saveError = new Error('ENOSPC: disk full');
      const cleanupError = new Error('EPERM: still in use');
      const rename = jest.spyOn(fs, 'renameSync').mockImplementationOnce(() => {
        throw saveError;
      });
      const remove = jest.spyOn(FileSystem, 'deleteFileAsync').mockRejectedValue(cleanupError);
      try {
        const save = pnpmConfiguration.updateGlobalAllowBuildsAsync({ old: false, probe: true });
        await expect(save).rejects.toThrow(/ENOSPC: disk full.*\.pnpm-config-.*\.tmp.*EPERM: still in use/);
        const [temporary] = remove.mock.calls[0];
        await expect(save).rejects.toThrow(temporary);
        expect(FileSystem.exists(temporary)).toBe(true);
        expect((await JsonFile.loadAsync(testConfigPath)).globalAllowBuilds).toEqual({ old: false });
        expect(pnpmConfiguration.globalAllowBuilds?.probe).toBeUndefined();
      } finally {
        remove.mockRestore();
        rename.mockRestore();
      }
    });

    it('refuses to save a legacy list next to globalAllowBuilds', async () => {
      const { pnpmConfiguration } = await loadConfigAsync({ globalAllowBuilds: { esbuild: true } });

      await expect(pnpmConfiguration.updateGlobalOnlyBuiltDependenciesAsync(['esbuild'])).rejects.toThrow(
        /"globalAllowBuilds" is specified/
      );
    });

    it('updates the loaded legacy list so a following install sees it', async () => {
      const { pnpmConfiguration, testConfigPath } = await loadConfigAsync({ useWorkspaces: true });

      await pnpmConfiguration.updateGlobalOnlyBuiltDependenciesAsync(['esbuild']);

      expect(TestUtilities.stripAnnotations(pnpmConfiguration.globalOnlyBuiltDependencies)).toEqual([
        'esbuild'
      ]);
      expect((await JsonFile.loadAsync(testConfigPath)).globalOnlyBuiltDependencies).toEqual(['esbuild']);
    });

    it('checks an update without packages for a file that defines no build settings', async () => {
      const { pnpmConfiguration } = await loadConfigAsync({ useWorkspaces: true });

      await expect(
        pnpmConfiguration._checkGlobalOnlyBuiltDependenciesUpdateAsync([])
      ).resolves.toBeUndefined();
      await expect(pnpmConfiguration._checkGlobalAllowBuildsUpdateAsync({})).resolves.toBeUndefined();
    });

    it.each([
      {
        settingName: 'globalOnlyBuiltDependencies',
        emptyValue: [],
        updateAsync: (pnpmConfiguration: PnpmOptionsConfiguration) =>
          pnpmConfiguration.updateGlobalOnlyBuiltDependenciesAsync([])
      },
      {
        settingName: 'globalAllowBuilds',
        emptyValue: {},
        updateAsync: (pnpmConfiguration: PnpmOptionsConfiguration) =>
          pnpmConfiguration.updateGlobalAllowBuildsAsync({})
      }
    ])(
      'saves an empty $settingName that it was asked to save',
      async ({
        settingName,
        emptyValue,
        updateAsync
      }: {
        settingName: string;
        emptyValue: unknown;
        updateAsync: (pnpmConfiguration: PnpmOptionsConfiguration) => Promise<void>;
      }) => {
        const { pnpmConfiguration, testConfigPath } = await loadConfigAsync({ useWorkspaces: true });

        await updateAsync(pnpmConfiguration);

        expect(await JsonFile.loadAsync(testConfigPath)).toEqual({
          useWorkspaces: true,
          [settingName]: emptyValue
        });
        // What Rush saved is not a change that somebody else made
        expect(pnpmConfiguration._getBuildSettingsChangedOnDisk()).toEqual([]);
      }
    );

    describe('in a file that extends another file', () => {
      const PARENT_CONFIG_PATH: string = `${TEST_TEMP_FOLDER}/base.json`;
      const CHILD_CONFIG_PATH: string = `${TEST_TEMP_FOLDER}/subspace/pnpm-config.json`;

      async function loadChildAsync(
        parentConfig: Record<string, unknown>,
        childConfig: Record<string, unknown> = {}
      ): Promise<PnpmOptionsConfiguration> {
        await JsonFile.saveAsync(parentConfig, PARENT_CONFIG_PATH, { ensureFolderExists: true });
        await JsonFile.saveAsync({ extends: '../base.json', ...childConfig }, CHILD_CONFIG_PATH, {
          ensureFolderExists: true
        });
        return PnpmOptionsConfiguration.loadFromJsonFileOrThrow(CHILD_CONFIG_PATH, fakeCommonTempFolder);
      }

      it('keeps "extends" and the other settings, and does not change the file that it extends', async () => {
        const pnpmConfiguration: PnpmOptionsConfiguration = await loadChildAsync(
          {
            useWorkspaces: true,
            strictPeerDependencies: true,
            pnpmWorkspaceSettings: { strictDepBuilds: false },
            globalAllowBuilds: { 'unrelated-script': false }
          },
          { minimumReleaseAgeMinutes: 0 }
        );
        const parentContent: string = await FileSystem.readFileAsync(PARENT_CONFIG_PATH);

        await pnpmConfiguration.updateGlobalAllowBuildsAsync({ 'unrelated-script': false, probe: true });

        expect(await JsonFile.loadAsync(CHILD_CONFIG_PATH)).toEqual({
          extends: '../base.json',
          minimumReleaseAgeMinutes: 0,
          '$globalAllowBuilds.inheritanceType': 'merge',
          globalAllowBuilds: { probe: true }
        });
        expect(await FileSystem.readFileAsync(PARENT_CONFIG_PATH)).toEqual(parentContent);

        const reloaded: PnpmOptionsConfiguration = PnpmOptionsConfiguration.loadFromJsonFileOrThrow(
          CHILD_CONFIG_PATH,
          fakeCommonTempFolder
        );
        expect(TestUtilities.stripAnnotations(reloaded.globalAllowBuilds)).toEqual({
          'unrelated-script': false,
          probe: true
        });
        expect(reloaded.useWorkspaces).toBe(true);
        expect(reloaded.strictPeerDependencies).toBe(true);
        expect(reloaded.minimumReleaseAgeMinutes).toBe(0);
        expect(TestUtilities.stripAnnotations(reloaded.pnpmWorkspaceSettings)).toEqual({
          strictDepBuilds: false
        });
      });

      it.each<Record<string, boolean> | undefined>([undefined, {}, { existing: true }])(
        'keeps inheriting changes to %j after the first local decision',
        async (globalAllowBuilds) => {
          const pnpmConfiguration = await loadChildAsync(globalAllowBuilds ? { globalAllowBuilds } : {});
          await pnpmConfiguration.updateGlobalAllowBuildsAsync({ ...globalAllowBuilds, probe: true });
          await JsonFile.saveAsync(
            { globalAllowBuilds: { existing: false, later: false } },
            PARENT_CONFIG_PATH
          );
          expect(TestUtilities.stripAnnotations(loadChild().globalAllowBuilds)).toEqual({
            existing: false,
            later: false,
            probe: true
          });
        }
      );

      it('keeps a replacement map separate from later parent decisions', async () => {
        const pnpmConfiguration = await loadChildAsync(
          { globalAllowBuilds: { old: true } },
          { '$globalAllowBuilds.inheritanceType': 'replace', globalAllowBuilds: {} }
        );
        await pnpmConfiguration.updateGlobalAllowBuildsAsync({ probe: true });
        await JsonFile.saveAsync({ globalAllowBuilds: { old: false, later: true } }, PARENT_CONFIG_PATH);
        expect(TestUtilities.stripAnnotations(loadChild().globalAllowBuilds)).toEqual({ probe: true });
      });

      it('does not change the file when the inherited map would have to be removed', async () => {
        const pnpmConfiguration: PnpmOptionsConfiguration = await loadChildAsync({
          globalAllowBuilds: { 'unrelated-script': false }
        });
        const childContent: string = await FileSystem.readFileAsync(CHILD_CONFIG_PATH);

        await expect(pnpmConfiguration.updateGlobalAllowBuildsAsync(undefined)).rejects.toThrow(
          /Cannot change "globalAllowBuilds".*"unrelated-script" come from a file that it extends/
        );

        expect(await FileSystem.readFileAsync(CHILD_CONFIG_PATH)).toEqual(childContent);
        expect(TestUtilities.stripAnnotations(pnpmConfiguration.globalAllowBuilds)).toEqual({
          'unrelated-script': false
        });
      });

      it('does not copy an inherited map when it does not change', async () => {
        const pnpmConfiguration: PnpmOptionsConfiguration = await loadChildAsync({
          globalAllowBuilds: { 'unrelated-script': false }
        });

        await pnpmConfiguration.updateGlobalAllowBuildsAsync({ 'unrelated-script': false });

        expect(await JsonFile.loadAsync(CHILD_CONFIG_PATH)).toEqual({ extends: '../base.json' });
      });

      it('keeps the inherited pnpmWorkspaceSettings when ignored packages are added', async () => {
        const pnpmConfiguration: PnpmOptionsConfiguration = await loadChildAsync(
          {
            pnpmWorkspaceSettings: { strictDepBuilds: false, ignoredBuiltDependencies: ['existing-ignore'] }
          },
          { minimumReleaseAgeMinutes: 0 }
        );

        await pnpmConfiguration._addIgnoredBuiltDependenciesAsync(['probe']);

        expect(await JsonFile.loadAsync(CHILD_CONFIG_PATH)).toEqual({
          extends: '../base.json',
          minimumReleaseAgeMinutes: 0,
          '$pnpmWorkspaceSettings.inheritanceType': 'merge',
          pnpmWorkspaceSettings: { ignoredBuiltDependencies: ['probe'] }
        });
        await JsonFile.saveAsync(
          { pnpmWorkspaceSettings: { strictDepBuilds: true, ignoredBuiltDependencies: ['later'] } },
          PARENT_CONFIG_PATH
        );
        expect(
          TestUtilities.stripAnnotations(
            PnpmOptionsConfiguration.loadFromJsonFileOrThrow(CHILD_CONFIG_PATH, fakeCommonTempFolder)
              .pnpmWorkspaceSettings
          )
        ).toEqual({ strictDepBuilds: true, ignoredBuiltDependencies: ['later', 'probe'] });
      });

      it('refuses to replace inherited legacy lists, which would make the file fail to load', async () => {
        const pnpmConfiguration: PnpmOptionsConfiguration = await loadChildAsync({
          globalOnlyBuiltDependencies: ['esbuild'],
          globalNeverBuiltDependencies: ['fsevents']
        });
        const childContent: string = await FileSystem.readFileAsync(CHILD_CONFIG_PATH);
        const allowBuilds: Record<string, boolean> = { esbuild: true, fsevents: false, probe: true };

        const expectedError: RegExp =
          /"globalOnlyBuiltDependencies".*"esbuild" come from a file that it extends.*move the packages of the legacy/;
        await expect(pnpmConfiguration._checkGlobalAllowBuildsUpdateAsync(allowBuilds)).rejects.toThrow(
          /"esbuild" come from a file that it extends/
        );
        await expect(pnpmConfiguration.updateGlobalAllowBuildsAsync(allowBuilds)).rejects.toThrow(
          expectedError
        );

        expect(await FileSystem.readFileAsync(CHILD_CONFIG_PATH)).toEqual(childContent);
        expect(() =>
          PnpmOptionsConfiguration.loadFromJsonFileOrThrow(CHILD_CONFIG_PATH, fakeCommonTempFolder)
        ).not.toThrow();
      });

      it.each([
        {
          description: 'the same list is in both files',
          parentConfig: { globalOnlyBuiltDependencies: ['esbuild'] },
          childConfig: { globalOnlyBuiltDependencies: ['esbuild'] }
        },
        {
          description: 'the other file has an empty list',
          parentConfig: { globalOnlyBuiltDependencies: [] },
          childConfig: {}
        },
        {
          description: 'the other file has an empty list and the file has a list',
          parentConfig: { globalOnlyBuiltDependencies: [] },
          childConfig: { globalOnlyBuiltDependencies: ['esbuild'] }
        }
      ])(
        'refuses to migrate the legacy list when $description, because the file would stop loading',
        async ({
          parentConfig,
          childConfig
        }: {
          parentConfig: Record<string, unknown>;
          childConfig: Record<string, unknown>;
        }) => {
          const pnpmConfiguration: PnpmOptionsConfiguration = await loadChildAsync(parentConfig, childConfig);
          const childContent: string = await FileSystem.readFileAsync(CHILD_CONFIG_PATH);

          await expect(
            pnpmConfiguration._checkGlobalAllowBuildsUpdateAsync({ esbuild: true })
          ).rejects.toThrow(/"globalOnlyBuiltDependencies".*file that it extends/);
          await expect(pnpmConfiguration.updateGlobalAllowBuildsAsync({ esbuild: true })).rejects.toThrow(
            /"globalOnlyBuiltDependencies".*file that it extends/
          );

          expect(await FileSystem.readFileAsync(CHILD_CONFIG_PATH)).toEqual(childContent);
          expect(() =>
            PnpmOptionsConfiguration.loadFromJsonFileOrThrow(CHILD_CONFIG_PATH, fakeCommonTempFolder)
          ).not.toThrow();
        }
      );

      it('keeps the null that hides an inherited list when it migrates the legacy lists', async () => {
        const pnpmConfiguration: PnpmOptionsConfiguration = await loadChildAsync(
          { globalOnlyBuiltDependencies: ['esbuild'] },
          { globalOnlyBuiltDependencies: null }
        );

        await pnpmConfiguration.updateGlobalAllowBuildsAsync({ probe: true });

        expect(await JsonFile.loadAsync(CHILD_CONFIG_PATH)).toEqual({
          extends: '../base.json',
          globalOnlyBuiltDependencies: null,
          '$globalAllowBuilds.inheritanceType': 'merge',
          globalAllowBuilds: { probe: true }
        });
        const reloaded: PnpmOptionsConfiguration = PnpmOptionsConfiguration.loadFromJsonFileOrThrow(
          CHILD_CONFIG_PATH,
          fakeCommonTempFolder
        );
        expect(reloaded.globalOnlyBuiltDependencies).toBeUndefined();
        expect(TestUtilities.stripAnnotations(reloaded.globalAllowBuilds)).toEqual({ probe: true });
      });

      it('keeps the null that hides an inherited map', async () => {
        const pnpmConfiguration: PnpmOptionsConfiguration = await loadChildAsync(
          { globalAllowBuilds: { old: true } },
          { globalAllowBuilds: null }
        );

        await pnpmConfiguration.updateGlobalAllowBuildsAsync(undefined);

        expect(await JsonFile.loadAsync(CHILD_CONFIG_PATH)).toEqual({
          extends: '../base.json',
          globalAllowBuilds: null
        });
        expect(
          PnpmOptionsConfiguration.loadFromJsonFileOrThrow(CHILD_CONFIG_PATH, fakeCommonTempFolder)
            .globalAllowBuilds
        ).toBeUndefined();
      });

      it.each([{ inheritedList: ['esbuild'] }, { inheritedList: [] }])(
        'keeps hiding the inherited list $inheritedList when it adds to the legacy list that the file hides',
        async ({ inheritedList }: { inheritedList: string[] }) => {
          const pnpmConfiguration: PnpmOptionsConfiguration = await loadChildAsync(
            { globalOnlyBuiltDependencies: inheritedList },
            { globalOnlyBuiltDependencies: null }
          );

          await pnpmConfiguration._checkGlobalOnlyBuiltDependenciesUpdateAsync([]);
          await pnpmConfiguration.updateGlobalOnlyBuiltDependenciesAsync(['node-gyp']);

          expect(await JsonFile.loadAsync(CHILD_CONFIG_PATH)).toEqual({
            extends: '../base.json',
            '$globalOnlyBuiltDependencies.inheritanceType': 'replace',
            globalOnlyBuiltDependencies: ['node-gyp']
          });
          expect(TestUtilities.stripAnnotations(loadChild().globalOnlyBuiltDependencies)).toEqual([
            'node-gyp'
          ]);
          // A package that the other file lists later stays hidden as well
          await JsonFile.saveAsync({ globalOnlyBuiltDependencies: ['from-parent'] }, PARENT_CONFIG_PATH);
          expect(TestUtilities.stripAnnotations(loadChild().globalOnlyBuiltDependencies)).toEqual([
            'node-gyp'
          ]);
        }
      );

      it('migrates the legacy lists that the file itself defines', async () => {
        const pnpmConfiguration: PnpmOptionsConfiguration = await loadChildAsync(
          { useWorkspaces: true },
          { globalOnlyBuiltDependencies: ['esbuild'] }
        );

        await pnpmConfiguration._checkGlobalAllowBuildsUpdateAsync({ esbuild: true });
        await pnpmConfiguration.updateGlobalAllowBuildsAsync({ esbuild: true, probe: true });

        expect(await JsonFile.loadAsync(CHILD_CONFIG_PATH)).toEqual({
          extends: '../base.json',
          '$globalAllowBuilds.inheritanceType': 'merge',
          globalAllowBuilds: { esbuild: true, probe: true }
        });
      });

      it('adds to the legacy list without copying the inherited packages into the file', async () => {
        const pnpmConfiguration: PnpmOptionsConfiguration = await loadChildAsync({
          globalOnlyBuiltDependencies: ['esbuild']
        });

        await pnpmConfiguration.updateGlobalOnlyBuiltDependenciesAsync(['esbuild', 'node-gyp']);

        expect((await JsonFile.loadAsync(CHILD_CONFIG_PATH)).globalOnlyBuiltDependencies).toEqual([
          'node-gyp'
        ]);
        expect(
          TestUtilities.stripAnnotations(
            PnpmOptionsConfiguration.loadFromJsonFileOrThrow(CHILD_CONFIG_PATH, fakeCommonTempFolder)
              .globalOnlyBuiltDependencies
          )
        ).toEqual(['esbuild', 'node-gyp']);
      });

      it('keeps an explicit "replace" of an inherited legacy list and adds to the list of the file only', async () => {
        const pnpmConfiguration: PnpmOptionsConfiguration = await loadChildAsync(
          { globalOnlyBuiltDependencies: ['esbuild'] },
          {
            '$globalOnlyBuiltDependencies.inheritanceType': 'replace',
            globalOnlyBuiltDependencies: ['node-gyp']
          }
        );

        await pnpmConfiguration._checkGlobalOnlyBuiltDependenciesUpdateAsync(['node-gyp']);
        await pnpmConfiguration.updateGlobalOnlyBuiltDependenciesAsync(['node-gyp', 'probe']);

        expect(await JsonFile.loadAsync(CHILD_CONFIG_PATH)).toEqual({
          extends: '../base.json',
          '$globalOnlyBuiltDependencies.inheritanceType': 'replace',
          globalOnlyBuiltDependencies: ['node-gyp', 'probe']
        });
        expect(
          TestUtilities.stripAnnotations(
            PnpmOptionsConfiguration.loadFromJsonFileOrThrow(CHILD_CONFIG_PATH, fakeCommonTempFolder)
              .globalOnlyBuiltDependencies
          )
        ).toEqual(['node-gyp', 'probe']);
      });

      it('removes the inheritance type of a legacy list together with the list that it migrates', async () => {
        const pnpmConfiguration: PnpmOptionsConfiguration = await loadChildAsync(
          { useWorkspaces: true },
          {
            '$globalOnlyBuiltDependencies.inheritanceType': 'replace',
            globalOnlyBuiltDependencies: ['esbuild']
          }
        );

        await pnpmConfiguration.updateGlobalAllowBuildsAsync({ esbuild: true, probe: true });

        expect(await JsonFile.loadAsync(CHILD_CONFIG_PATH)).toEqual({
          extends: '../base.json',
          '$globalAllowBuilds.inheritanceType': 'merge',
          globalAllowBuilds: { esbuild: true, probe: true }
        });
        expect(() =>
          PnpmOptionsConfiguration.loadFromJsonFileOrThrow(CHILD_CONFIG_PATH, fakeCommonTempFolder)
        ).not.toThrow();
      });

      it('removes the inheritance type of a map together with the map that it removes', async () => {
        const pnpmConfiguration: PnpmOptionsConfiguration = await loadChildAsync(
          { useWorkspaces: true },
          { '$globalAllowBuilds.inheritanceType': 'merge', globalAllowBuilds: { old: true } }
        );

        await pnpmConfiguration.updateGlobalAllowBuildsAsync(undefined);

        expect(await JsonFile.loadAsync(CHILD_CONFIG_PATH)).toEqual({ extends: '../base.json' });
        expect(() =>
          PnpmOptionsConfiguration.loadFromJsonFileOrThrow(CHILD_CONFIG_PATH, fakeCommonTempFolder)
        ).not.toThrow();
      });

      it('keeps the entries that an explicitly merged map hides with null', async () => {
        const pnpmConfiguration: PnpmOptionsConfiguration = await loadChildAsync(
          { globalAllowBuilds: { old: true, kept: false } },
          { '$globalAllowBuilds.inheritanceType': 'merge', globalAllowBuilds: { old: null } }
        );
        expect(TestUtilities.stripAnnotations(pnpmConfiguration.globalAllowBuilds)).toEqual({ kept: false });

        await pnpmConfiguration.updateGlobalAllowBuildsAsync({ kept: false, probe: true });

        // The entries that the parent defines with the same value need not be repeated
        expect(await JsonFile.loadAsync(CHILD_CONFIG_PATH)).toEqual({
          extends: '../base.json',
          '$globalAllowBuilds.inheritanceType': 'merge',
          globalAllowBuilds: { old: null, probe: true }
        });
        expect(
          TestUtilities.stripAnnotations(
            PnpmOptionsConfiguration.loadFromJsonFileOrThrow(CHILD_CONFIG_PATH, fakeCommonTempFolder)
              .globalAllowBuilds
          )
        ).toEqual({ kept: false, probe: true });
      });

      it('does not validate the file that it extends on its own, only the merged settings', async () => {
        // "disallowInsecureSha1" requires "exemptPackageVersions", which only the file itself provides
        const pnpmConfiguration: PnpmOptionsConfiguration = await loadChildAsync(
          { pnpmLockfilePolicies: { disallowInsecureSha1: { enabled: true } } },
          {
            '$pnpmLockfilePolicies.inheritanceType': 'merge',
            pnpmLockfilePolicies: {
              '$disallowInsecureSha1.inheritanceType': 'merge',
              disallowInsecureSha1: { exemptPackageVersions: {} }
            }
          }
        );

        await pnpmConfiguration._checkGlobalAllowBuildsUpdateAsync({ probe: true });
        await pnpmConfiguration.updateGlobalAllowBuildsAsync({ probe: true });

        expect((await JsonFile.loadAsync(CHILD_CONFIG_PATH)).globalAllowBuilds).toEqual({ probe: true });
        expect(() =>
          PnpmOptionsConfiguration.loadFromJsonFileOrThrow(CHILD_CONFIG_PATH, fakeCommonTempFolder)
        ).not.toThrow();
      });

      it('adds ignored packages to the settings of an explicitly merged file without copying the inherited ones', async () => {
        const pnpmConfiguration: PnpmOptionsConfiguration = await loadChildAsync(
          {
            pnpmWorkspaceSettings: { strictDepBuilds: false, ignoredBuiltDependencies: ['existing-ignore'] }
          },
          {
            '$pnpmWorkspaceSettings.inheritanceType': 'merge',
            pnpmWorkspaceSettings: { strictDepBuilds: true }
          }
        );

        await pnpmConfiguration._addIgnoredBuiltDependenciesAsync(['probe']);

        expect(await JsonFile.loadAsync(CHILD_CONFIG_PATH)).toEqual({
          extends: '../base.json',
          '$pnpmWorkspaceSettings.inheritanceType': 'merge',
          pnpmWorkspaceSettings: { strictDepBuilds: true, ignoredBuiltDependencies: ['probe'] }
        });
        expect(
          TestUtilities.stripAnnotations(
            PnpmOptionsConfiguration.loadFromJsonFileOrThrow(CHILD_CONFIG_PATH, fakeCommonTempFolder)
              .pnpmWorkspaceSettings
          )
        ).toEqual({ strictDepBuilds: true, ignoredBuiltDependencies: ['existing-ignore', 'probe'] });
      });

      function loadChild(): PnpmOptionsConfiguration {
        return PnpmOptionsConfiguration.loadFromJsonFileOrThrow(CHILD_CONFIG_PATH, fakeCommonTempFolder);
      }

      it('does not merge the map that the file hides when it writes a new map in its place', async () => {
        const pnpmConfiguration: PnpmOptionsConfiguration = await loadChildAsync(
          { globalAllowBuilds: { old: true } },
          { '$globalAllowBuilds.inheritanceType': 'merge', globalAllowBuilds: null }
        );
        expect(pnpmConfiguration.globalAllowBuilds).toBeUndefined();

        await pnpmConfiguration.updateGlobalAllowBuildsAsync({ probe: true });

        // The hidden parent approval must stay hidden when the file is loaded again
        expect(TestUtilities.stripAnnotations(loadChild().globalAllowBuilds)).toEqual({ probe: true });
        expect(TestUtilities.stripAnnotations(pnpmConfiguration.globalAllowBuilds)).toEqual({ probe: true });
      });

      it('keeps the entries and masks that the file has in an explicitly merged map', async () => {
        const pnpmConfiguration: PnpmOptionsConfiguration = await loadChildAsync(
          { globalAllowBuilds: { old: false } },
          {
            '$globalAllowBuilds.inheritanceType': 'merge',
            globalAllowBuilds: { old: false, dormant: null }
          }
        );

        await pnpmConfiguration.updateGlobalAllowBuildsAsync({ old: false, probe: true });

        expect(await JsonFile.loadAsync(CHILD_CONFIG_PATH)).toEqual({
          extends: '../base.json',
          '$globalAllowBuilds.inheritanceType': 'merge',
          globalAllowBuilds: { old: false, dormant: null, probe: true }
        });

        // A later change of the parent must not allow what the file restricted
        await JsonFile.saveAsync({ globalAllowBuilds: { old: true, dormant: true } }, PARENT_CONFIG_PATH);
        expect(TestUtilities.stripAnnotations(loadChild().globalAllowBuilds)).toEqual({
          old: false,
          probe: true
        });
      });

      it('removes an entry that only the file defines from an explicitly merged map', async () => {
        const pnpmConfiguration: PnpmOptionsConfiguration = await loadChildAsync(
          { globalAllowBuilds: { old: false } },
          {
            '$globalAllowBuilds.inheritanceType': 'merge',
            globalAllowBuilds: { old: true, mine: true }
          }
        );

        await pnpmConfiguration.updateGlobalAllowBuildsAsync({ old: true });

        expect(await JsonFile.loadAsync(CHILD_CONFIG_PATH)).toEqual({
          extends: '../base.json',
          '$globalAllowBuilds.inheritanceType': 'merge',
          globalAllowBuilds: { old: true }
        });
        expect(TestUtilities.stripAnnotations(loadChild().globalAllowBuilds)).toEqual({ old: true });
      });

      interface IConstructorRemovalCase {
        description: string;
        parentMap: Record<string, boolean>;
        childMap: Record<string, boolean>;
        savedMap: Record<string, boolean | null>;
      }
      it.each<IConstructorRemovalCase>([
        {
          description: 'only the file defines',
          parentMap: { old: false },
          childMap: { old: true, constructor: true },
          savedMap: { old: true }
        },
        {
          description: 'the parent defines',
          parentMap: { old: false, constructor: true },
          childMap: { old: true, constructor: false },
          savedMap: { old: true, constructor: null }
        }
      ])(
        'removes a "constructor" entry that $description from an explicitly merged map',
        async ({ parentMap, childMap, savedMap }: IConstructorRemovalCase) => {
          const pnpmConfiguration: PnpmOptionsConfiguration = await loadChildAsync(
            { globalAllowBuilds: parentMap },
            { '$globalAllowBuilds.inheritanceType': 'merge', globalAllowBuilds: childMap }
          );

          await pnpmConfiguration.updateGlobalAllowBuildsAsync({ old: true });

          expect(await JsonFile.loadAsync(CHILD_CONFIG_PATH)).toEqual({
            extends: '../base.json',
            '$globalAllowBuilds.inheritanceType': 'merge',
            globalAllowBuilds: savedMap
          });
          expect(TestUtilities.stripAnnotations(loadChild().globalAllowBuilds)).toEqual({ old: true });
          // The saved text must not keep the old key or repeat it
          const savedText: string = await FileSystem.readFileAsync(CHILD_CONFIG_PATH);
          expect(savedText.match(/"constructor"/g) ?? []).toHaveLength(
            Object.prototype.hasOwnProperty.call(savedMap, 'constructor') ? 1 : 0
          );
        }
      );

      interface IConstructorCommentCase {
        description: string;
        allowBuilds: Record<string, boolean>;
        keepsMapComment: boolean;
      }
      it.each<IConstructorCommentCase>([
        {
          description: 'an unrelated decision',
          allowBuilds: { old: true, constructor: true, probe: true },
          keepsMapComment: true
        },
        {
          description: 'a "constructor" decision',
          allowBuilds: { old: true, constructor: false, probe: true },
          keepsMapComment: false
        }
      ])(
        'keeps the comments and an unrelated "constructor" entry when it saves $description',
        async ({ allowBuilds, keepsMapComment }: IConstructorCommentCase) => {
          await JsonFile.saveAsync({ globalAllowBuilds: { old: false } }, PARENT_CONFIG_PATH, {
            ensureFolderExists: true
          });
          await FileSystem.writeFileAsync(
            CHILD_CONFIG_PATH,
            [
              '{',
              '  // File comment',
              '  "extends": "../base.json",',
              '  "globalCatalogs": {',
              '    "default": { "constructor": "^1.0.0" } // Catalog comment',
              '  },',
              '  "$globalAllowBuilds.inheritanceType": "merge",',
              '  "globalAllowBuilds": {',
              '    // Map comment',
              '    "old": true,',
              '    "constructor": true',
              '  }',
              '}',
              ''
            ].join('\n'),
            { ensureFolderExists: true }
          );

          await loadChild().updateGlobalAllowBuildsAsync(allowBuilds);

          expect(await JsonFile.loadAsync(CHILD_CONFIG_PATH)).toEqual({
            extends: '../base.json',
            globalCatalogs: { default: { constructor: '^1.0.0' } },
            '$globalAllowBuilds.inheritanceType': 'merge',
            globalAllowBuilds: allowBuilds
          });
          const savedText: string = await FileSystem.readFileAsync(CHILD_CONFIG_PATH);
          expect(savedText).toContain('// File comment');
          expect(savedText).toContain('// Catalog comment');
          expect(savedText.includes('// Map comment')).toBe(keepsMapComment);
          expect(savedText.match(/"constructor"/g) ?? []).toHaveLength(2);
        }
      );

      it('refuses to migrate a legacy list when the file that it extends has a value that is not a list', async () => {
        const pnpmConfiguration: PnpmOptionsConfiguration = await loadChildAsync(
          { globalOnlyBuiltDependencies: 'old' },
          { globalOnlyBuiltDependencies: ['here'] }
        );
        const childContent: string = await FileSystem.readFileAsync(CHILD_CONFIG_PATH);

        await expect(pnpmConfiguration._checkGlobalAllowBuildsUpdateAsync({ here: true })).rejects.toThrow(
          /"globalOnlyBuiltDependencies".*file that it extends/
        );
        await expect(pnpmConfiguration.updateGlobalAllowBuildsAsync({ here: true })).rejects.toThrow(
          /"globalOnlyBuiltDependencies".*file that it extends/
        );

        expect(await FileSystem.readFileAsync(CHILD_CONFIG_PATH)).toEqual(childContent);
        expect(() => loadChild()).not.toThrow();
      });

      it('adds to the legacy list that the file replaces after it hid the inherited list', async () => {
        const pnpmConfiguration: PnpmOptionsConfiguration = await loadChildAsync(
          { globalOnlyBuiltDependencies: ['old'] },
          { '$globalOnlyBuiltDependencies.inheritanceType': 'replace', globalOnlyBuiltDependencies: null }
        );
        expect(pnpmConfiguration.globalOnlyBuiltDependencies).toBeUndefined();

        await pnpmConfiguration._checkGlobalOnlyBuiltDependenciesUpdateAsync(['probe']);
        await pnpmConfiguration.updateGlobalOnlyBuiltDependenciesAsync(['probe']);

        expect(await JsonFile.loadAsync(CHILD_CONFIG_PATH)).toEqual({
          extends: '../base.json',
          '$globalOnlyBuiltDependencies.inheritanceType': 'replace',
          globalOnlyBuiltDependencies: ['probe']
        });
        expect(TestUtilities.stripAnnotations(loadChild().globalOnlyBuiltDependencies)).toEqual(['probe']);
      });

      it('does not save settings that the file would fail to load with, and leaves no temporary file', async () => {
        const pnpmConfiguration: PnpmOptionsConfiguration = await loadChildAsync(
          { useWorkspaces: true },
          { globalAllowBuilds: { old: true } }
        );
        const childContent: string = await FileSystem.readFileAsync(CHILD_CONFIG_PATH);

        await expect(
          pnpmConfiguration.updateGlobalAllowBuildsAsync({ probe: 'yes' as unknown as boolean })
        ).rejects.toThrow(/Cannot save .*pnpm-config\.json/);

        expect(await FileSystem.readFileAsync(CHILD_CONFIG_PATH)).toEqual(childContent);
        expect(FileSystem.readFolderItemNames(path.dirname(CHILD_CONFIG_PATH))).toEqual(['pnpm-config.json']);
        expect(TestUtilities.stripAnnotations(pnpmConfiguration.globalAllowBuilds)).toEqual({ old: true });
      });

      it('does not bring back the ignored packages that an explicitly merged file hides', async () => {
        const pnpmConfiguration: PnpmOptionsConfiguration = await loadChildAsync(
          { pnpmWorkspaceSettings: { strictDepBuilds: false, ignoredBuiltDependencies: ['old'] } },
          {
            '$pnpmWorkspaceSettings.inheritanceType': 'merge',
            pnpmWorkspaceSettings: { ignoredBuiltDependencies: null }
          }
        );
        expect(
          TestUtilities.stripAnnotations(pnpmConfiguration.pnpmWorkspaceSettings?.ignoredBuiltDependencies)
        ).toBeUndefined();

        await pnpmConfiguration._addIgnoredBuiltDependenciesAsync(['probe']);

        const expectedSettings: Record<string, unknown> = {
          strictDepBuilds: false,
          ignoredBuiltDependencies: ['probe']
        };
        expect(TestUtilities.stripAnnotations(loadChild().pnpmWorkspaceSettings)).toEqual(expectedSettings);
        expect(TestUtilities.stripAnnotations(pnpmConfiguration.pnpmWorkspaceSettings)).toEqual(
          expectedSettings
        );
      });

      it('does not bring back the settings that a file hides when it adds ignored packages', async () => {
        const pnpmConfiguration: PnpmOptionsConfiguration = await loadChildAsync(
          { pnpmWorkspaceSettings: { strictDepBuilds: false, ignoreScripts: true } },
          { '$pnpmWorkspaceSettings.inheritanceType': 'merge', pnpmWorkspaceSettings: null }
        );
        expect(pnpmConfiguration.pnpmWorkspaceSettings).toBeUndefined();

        await pnpmConfiguration._addIgnoredBuiltDependenciesAsync(['probe']);

        const expectedSettings: Record<string, unknown> = { ignoredBuiltDependencies: ['probe'] };
        expect(TestUtilities.stripAnnotations(loadChild().pnpmWorkspaceSettings)).toEqual(expectedSettings);
        expect(TestUtilities.stripAnnotations(pnpmConfiguration.pnpmWorkspaceSettings)).toEqual(
          expectedSettings
        );
      });

      it('keeps hiding the ignored packages of the other file when it adds ignored packages while there are none', async () => {
        const pnpmConfiguration: PnpmOptionsConfiguration = await loadChildAsync(
          { pnpmWorkspaceSettings: { ignoredBuiltDependencies: [] } },
          {
            '$pnpmWorkspaceSettings.inheritanceType': 'merge',
            pnpmWorkspaceSettings: { ignoredBuiltDependencies: null }
          }
        );

        await pnpmConfiguration._addIgnoredBuiltDependenciesAsync(['declined']);

        expect(await JsonFile.loadAsync(CHILD_CONFIG_PATH)).toEqual({
          extends: '../base.json',
          '$pnpmWorkspaceSettings.inheritanceType': 'merge',
          pnpmWorkspaceSettings: {
            '$ignoredBuiltDependencies.inheritanceType': 'replace',
            ignoredBuiltDependencies: ['declined']
          }
        });
        // A package that the other file ignores later stays hidden
        await JsonFile.saveAsync(
          { pnpmWorkspaceSettings: { ignoredBuiltDependencies: ['from-parent'] } },
          PARENT_CONFIG_PATH
        );
        expect(TestUtilities.stripAnnotations(loadChild().pnpmWorkspaceSettings)).toEqual({
          ignoredBuiltDependencies: ['declined']
        });
      });

      it('does not pass the inheritance types that the other file no longer uses to PNPM', async () => {
        await loadChildAsync(
          { useWorkspaces: true },
          {
            '$pnpmWorkspaceSettings.inheritanceType': 'merge',
            pnpmWorkspaceSettings: {
              '$ignoredBuiltDependencies.inheritanceType': 'replace',
              ignoredBuiltDependencies: ['declined'],
              nested: { '$list.inheritanceType': 'append', list: ['entry'] }
            }
          }
        );

        expect(TestUtilities.stripAnnotations(loadChild().pnpmWorkspaceSettings)).toEqual({
          ignoredBuiltDependencies: ['declined'],
          nested: { list: ['entry'] }
        });
      });

      it('does not mask an inherited denial added while staging the approval', async () => {
        const pnpmConfiguration = await loadChildAsync({ globalAllowBuilds: { existing: true } });
        const copy = fs.promises.copyFile;
        const spy = jest.spyOn(fs.promises, 'copyFile').mockImplementationOnce(async (...args) => {
          await copy(...args);
          JsonFile.save({ globalAllowBuilds: { existing: false } }, PARENT_CONFIG_PATH);
        });
        try {
          await expect(
            pnpmConfiguration.updateGlobalAllowBuildsAsync({ existing: true, probe: true })
          ).rejects.toThrow(/changed/);
        } finally {
          spy.mockRestore();
        }
        expect(TestUtilities.stripAnnotations(loadChild().globalAllowBuilds)).toEqual({ existing: false });
      });

      it('verifies the new content in a private folder, without changing or adding files next to the file', async () => {
        // A file that the verification copy would have used, and that the file extends
        const parentFilename: string = `pnpm-config.${process.pid}.verify.json`;
        const parentPath: string = `${path.dirname(CHILD_CONFIG_PATH)}/${parentFilename}`;
        await JsonFile.saveAsync({ globalAllowBuilds: { old: true } }, parentPath, {
          ensureFolderExists: true
        });
        await JsonFile.saveAsync({ extends: `./${parentFilename}` }, CHILD_CONFIG_PATH);
        const parentContent: string = await FileSystem.readFileAsync(parentPath);
        const pnpmConfiguration: PnpmOptionsConfiguration = loadChild();

        const originalLoad: typeof PnpmOptionsConfiguration.loadFromJsonFileOrThrow =
          PnpmOptionsConfiguration.loadFromJsonFileOrThrow.bind(PnpmOptionsConfiguration);
        const folderItemsSeenByLoads: string[][] = [];
        const loadSpy: jest.SpyInstance = jest
          .spyOn(PnpmOptionsConfiguration, 'loadFromJsonFileOrThrow')
          .mockImplementation((jsonFilePath: string, commonTempFolder: string) => {
            // The final recheck reads the owner again while the replacement is staged.
            if (jsonFilePath !== CHILD_CONFIG_PATH) {
              folderItemsSeenByLoads.push(
                FileSystem.readFolderItemNames(path.dirname(CHILD_CONFIG_PATH)).sort()
              );
            }
            return originalLoad(jsonFilePath, commonTempFolder);
          });
        try {
          await pnpmConfiguration.updateGlobalAllowBuildsAsync({ old: true, probe: true });
        } finally {
          loadSpy.mockRestore();
        }

        expect(folderItemsSeenByLoads.length).toBeGreaterThan(0);
        for (const folderItems of folderItemsSeenByLoads) {
          expect(folderItems).toEqual([parentFilename, 'pnpm-config.json'].sort());
        }
        expect(await FileSystem.readFileAsync(parentPath)).toEqual(parentContent);
        expect(TestUtilities.stripAnnotations(loadChild().globalAllowBuilds)).toEqual({
          old: true,
          probe: true
        });
      });
    });

    describe('_addIgnoredBuiltDependenciesAsync', () => {
      it('merges into the settings that the file has now, not the ones that it had when it was loaded', async () => {
        const { pnpmConfiguration, testConfigPath } = await loadConfigAsync({
          useWorkspaces: true,
          pnpmWorkspaceSettings: { strictDepBuilds: false }
        });
        await JsonFile.saveAsync(
          {
            useWorkspaces: true,
            pnpmWorkspaceSettings: { strictDepBuilds: true, ignoreScripts: true }
          },
          testConfigPath
        );

        await pnpmConfiguration._addIgnoredBuiltDependenciesAsync(['probe']);

        const expectedSettings: Record<string, unknown> = {
          strictDepBuilds: true,
          ignoreScripts: true,
          ignoredBuiltDependencies: ['probe']
        };
        expect((await JsonFile.loadAsync(testConfigPath)).pnpmWorkspaceSettings).toEqual(expectedSettings);
        expect(TestUtilities.stripAnnotations(pnpmConfiguration.pnpmWorkspaceSettings)).toEqual(
          expectedSettings
        );
      });

      it('adds the packages to pnpmWorkspaceSettings and keeps the other settings', async () => {
        const { pnpmConfiguration, testConfigPath } = await loadConfigAsync({
          useWorkspaces: true,
          pnpmWorkspaceSettings: { ignoredBuiltDependencies: ['existing-ignore'], strictDepBuilds: false }
        });

        await pnpmConfiguration._addIgnoredBuiltDependenciesAsync(['existing-ignore', 'probe']);

        const expectedSettings: Record<string, unknown> = {
          ignoredBuiltDependencies: ['existing-ignore', 'probe'],
          strictDepBuilds: false
        };
        expect((await JsonFile.loadAsync(testConfigPath)).pnpmWorkspaceSettings).toEqual(expectedSettings);
        expect(TestUtilities.stripAnnotations(pnpmConfiguration.pnpmWorkspaceSettings)).toEqual(
          expectedSettings
        );
      });

      it('creates pnpmWorkspaceSettings when the file has none', async () => {
        const { pnpmConfiguration, testConfigPath } = await loadConfigAsync({ useWorkspaces: true });

        await pnpmConfiguration._addIgnoredBuiltDependenciesAsync(['probe']);

        expect((await JsonFile.loadAsync(testConfigPath)).pnpmWorkspaceSettings).toEqual({
          ignoredBuiltDependencies: ['probe']
        });
        expect(
          TestUtilities.stripAnnotations(pnpmConfiguration.pnpmWorkspaceSettings?.ignoredBuiltDependencies)
        ).toEqual(['probe']);
      });
    });
  });
});
