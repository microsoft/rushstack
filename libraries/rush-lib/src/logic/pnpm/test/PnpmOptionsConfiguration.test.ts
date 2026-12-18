// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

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
    ['enableGlobalVirtualStore', 'Use the RUSH_PNPM_ENABLE_GLOBAL_VIRTUAL_STORE environment variable instead.'],
    ['overrides', 'Use "globalOverrides" instead.'],
    ['packages', 'Rush adds the projects from rush.json.']
  ])(
    'rejects the "%s" setting in pnpmWorkspaceSettings',
    (settingName: string, expectedGuidance: string) => {
      expect(() =>
        PnpmOptionsConfiguration.loadFromJsonObject(
          { pnpmWorkspaceSettings: { [settingName]: {} } },
          fakeCommonTempFolder
        )
      ).toThrow(
        `The "${settingName}" setting cannot be specified in the "pnpmWorkspaceSettings" field of ` +
          `pnpm-config.json because Rush provides it to PNPM. ${expectedGuidance}`
      );
    }
  );

  it.each(['allowBuilds', 'onlyBuiltDependencies', 'neverBuiltDependencies'])(
    'explains the PNPM 10 and 11 alternatives for "%s" in pnpmWorkspaceSettings',
    (settingName: string) => {
      expect(() =>
        PnpmOptionsConfiguration.loadFromJsonObject(
          { pnpmWorkspaceSettings: { [settingName]: {} } },
          fakeCommonTempFolder
        )
      ).toThrow(
        /PNPM 10\.x.*"globalOnlyBuiltDependencies".*"globalNeverBuiltDependencies".*PNPM 11.*"globalAllowBuilds"/
      );
    }
  );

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
  });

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
});
