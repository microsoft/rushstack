// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import * as path from 'node:path';
import { FileSystem, JsonFile } from '@rushstack/node-core-library';
import { PnpmOptionsConfiguration } from '../PnpmOptionsConfiguration';
import { TestUtilities } from '@rushstack/heft-config-file';

const PACKAGE_ROOT: string = path.resolve(__dirname, '../../../..');
// Distinct from the folder in PnpmOptionsConfiguration.test.ts, because Jest runs test files in parallel
const TEST_TEMP_FOLDER: string = `${PACKAGE_ROOT}/temp/pnpm-config-schema-test`;

const fakeCommonTempFolder: string = `${__dirname}/common/temp`;

describe(`${PnpmOptionsConfiguration.name} $schema handling`, () => {
  afterEach(async () => {
    await FileSystem.deleteFolderAsync(TEST_TEMP_FOLDER);
  });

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

    await expect(pnpmConfiguration.updateGlobalOnlyBuiltDependenciesAsync(undefined)).resolves.not.toThrow();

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
