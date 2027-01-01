// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import * as path from 'node:path';
import { FileSystem, JsonFile } from '@rushstack/node-core-library';
import { pinBuildFile, PnpmOptionsConfiguration } from '../PnpmOptionsConfiguration';

const PACKAGE_ROOT: string = path.resolve(__dirname, '../../../..');
const TEST_TEMP_FOLDER: string = `${PACKAGE_ROOT}/temp/pin-build-file-test`;

const fakeCommonTempFolder: string = `${__dirname}/common/temp`;

describe(pinBuildFile.name, () => {
  const repository: string = `${TEST_TEMP_FOLDER}/repo`;
  const configFolder: string = `${repository}/common/config/rush`;
  const filename: string = `${configFolder}/pnpm-config.json`;
  const outsideFile: string = `${TEST_TEMP_FOLDER}/outside/pnpm-config.json`;
  const pin = (): void => {
    const options = PnpmOptionsConfiguration.loadFromJsonFileOrThrow(filename, fakeCommonTempFolder);
    pinBuildFile(options, filename, true, repository);
  };

  beforeEach(async () => {
    await JsonFile.saveAsync({ useWorkspaces: true }, outsideFile, { ensureFolderExists: true });
    await FileSystem.ensureFolderAsync(path.dirname(configFolder));
  });

  afterEach(async () => {
    await FileSystem.deleteFolderAsync(TEST_TEMP_FOLDER);
  });

  it('rejects a configuration that resolves to a file outside the repository', async () => {
    await FileSystem.createSymbolicLinkJunctionAsync({
      linkTargetPath: path.dirname(outsideFile),
      newLinkPath: configFolder
    });
    expect(pin).toThrow(/pnpm-config\.json resolves to .*outside this repository/);
  });

  it('accepts a link within the repository', async () => {
    await JsonFile.saveAsync({ useWorkspaces: true }, `${repository}/shared/pnpm-config.json`, {
      ensureFolderExists: true
    });
    await FileSystem.createSymbolicLinkJunctionAsync({
      linkTargetPath: `${repository}/shared`,
      newLinkPath: configFolder
    });
    expect(pin).not.toThrow();
  });

  it('accepts a hard link, which saving an approval replaces without changing the other file', async () => {
    await FileSystem.createHardLinkAsync({ linkTargetPath: outsideFile, newLinkPath: filename });
    expect(pin).not.toThrow();
    const options = PnpmOptionsConfiguration.loadFromJsonFileOrThrow(filename, fakeCommonTempFolder);
    await options.updateGlobalAllowBuildsAsync({ probe: true });
    expect(JsonFile.load(outsideFile)).toEqual({ useWorkspaces: true });
    expect(JsonFile.load(filename)).toEqual({ useWorkspaces: true, globalAllowBuilds: { probe: true } });
  });
});
