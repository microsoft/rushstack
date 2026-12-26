// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import { FileSystem, JsonFile, PackageJsonLookup } from '@rushstack/node-core-library';

import { RushCommandLineParser } from '../../RushCommandLineParser';
import { DeployAction } from '../DeployAction';
import { EnvironmentConfiguration } from '../../../api/EnvironmentConfiguration';

const PACKAGE_ROOT: string = PackageJsonLookup.instance.tryGetPackageFolderFor(__dirname)!;
const TEST_TEMP_FOLDER: string = `${PACKAGE_ROOT}/temp/deploy-action-test`;
const REPO_FOLDER: string = `${TEST_TEMP_FOLDER}/repo`;
const TARGET_FOLDER: string = `${TEST_TEMP_FOLDER}/deploy`;

// The fixture is a Rush repo after a PNPM install in which "globalPackageExtensions" added "lib-b" to "lib-a":
// the virtual store links "lib-b" next to "lib-a", but lib-a's own package.json does not mention it.
const FIXTURE_FOLDER: string = `${__dirname}/deployRepo`;
const PNPM_STORE_RELATIVE_PATH: string = 'common/temp/node_modules/.pnpm';
const LIB_A_RELATIVE_PATH: string = `${PNPM_STORE_RELATIVE_PATH}/lib-a@1.0.0/node_modules/lib-a`;
const LIB_B_RELATIVE_PATH: string = `${PNPM_STORE_RELATIVE_PATH}/lib-b@2.0.0/node_modules/lib-b`;
// Where lib-a resolves "lib-b"
const LIB_B_LINK_RELATIVE_PATH: string = `${PNPM_STORE_RELATIVE_PATH}/lib-a@1.0.0/node_modules/lib-b`;

describe(DeployAction.name, () => {
  let oldExitCode: number | string | undefined;
  let oldArgs: string[];

  beforeEach(async () => {
    jest.spyOn(process, 'exit').mockImplementation();
    oldExitCode = process.exitCode;
    oldArgs = process.argv;

    await FileSystem.deleteFolderAsync(TEST_TEMP_FOLDER);
    await FileSystem.copyFilesAsync({ sourcePath: FIXTURE_FOLDER, destinationPath: REPO_FOLDER });

    // Git does not store symlinks portably, so create the links that PNPM would have created, including
    // its hoisted links in ".pnpm/node_modules"
    for (const [newLinkPath, linkTargetPath] of [
      ['apps/deploy-app/node_modules/lib-a', LIB_A_RELATIVE_PATH],
      [LIB_B_LINK_RELATIVE_PATH, LIB_B_RELATIVE_PATH],
      [`${PNPM_STORE_RELATIVE_PATH}/node_modules/lib-a`, LIB_A_RELATIVE_PATH],
      [`${PNPM_STORE_RELATIVE_PATH}/node_modules/lib-b`, LIB_B_RELATIVE_PATH]
    ]) {
      await FileSystem.createSymbolicLinkJunctionAsync({
        linkTargetPath: `${REPO_FOLDER}/${linkTargetPath}`,
        newLinkPath: `${REPO_FOLDER}/${newLinkPath}`
      });
    }
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    process.exitCode = oldExitCode;
    process.argv = oldArgs;
    EnvironmentConfiguration.reset();
    await FileSystem.deleteFolderAsync(TEST_TEMP_FOLDER);
  });

  async function deployAsync(): Promise<void> {
    const parser: RushCommandLineParser = new RushCommandLineParser({ cwd: REPO_FOLDER });
    jest.spyOn(process, 'cwd').mockReturnValue(REPO_FOLDER);
    process.argv = [
      'pretend-this-is-node.exe',
      'pretend-this-is-rush',
      'deploy',
      '--target-folder',
      TARGET_FOLDER
    ];
    await expect(parser.executeAsync()).resolves.toEqual(true);

    // The deployed copy of "lib-a" exists either way
    await expect(
      FileSystem.existsAsync(`${TARGET_FOLDER}/${LIB_A_RELATIVE_PATH}/package.json`)
    ).resolves.toBe(true);
  }

  it('copies a dependency that "globalPackageExtensions" adds, and links it where the package resolves it', async () => {
    await deployAsync();

    await expect(
      FileSystem.existsAsync(`${TARGET_FOLDER}/${LIB_B_RELATIVE_PATH}/package.json`)
    ).resolves.toBe(true);
    await expect(
      FileSystem.getRealPathAsync(`${TARGET_FOLDER}/${LIB_B_LINK_RELATIVE_PATH}`)
    ).resolves.toEqual(await FileSystem.getRealPathAsync(`${TARGET_FOLDER}/${LIB_B_RELATIVE_PATH}`));
  });

  it('does not copy that dependency when no extension selects the package', async () => {
    // Control for the test above: the same install, but the selector's range does not match lib-a@1.0.0.
    // This shows that "lib-b" reaches the deployment only through the extension.
    await JsonFile.saveAsync(
      { globalPackageExtensions: { 'lib-a@^2.0.0': { dependencies: { 'lib-b': '^2.0.0' } } } },
      `${REPO_FOLDER}/common/config/rush/pnpm-config.json`
    );

    await deployAsync();

    await expect(FileSystem.existsAsync(`${TARGET_FOLDER}/${LIB_B_RELATIVE_PATH}`)).resolves.toBe(false);
  });
});
