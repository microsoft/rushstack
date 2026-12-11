// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import '../../test/mockRushCommandLineParser';

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import { LockFile } from '@rushstack/node-core-library';

import { RushCommandLineParser } from '../../RushCommandLineParser';
import { DeployAction } from '../DeployAction';
import { EnvironmentConfiguration } from '../../../api/EnvironmentConfiguration';
import type { IPnpmPackageExtension } from '../../../logic/pnpm/PnpmOptionsConfiguration';

const PNPM_STORE_RELATIVE_PATH: string = 'common/temp/node_modules/.pnpm';
const LIB_A_RELATIVE_PATH: string = `${PNPM_STORE_RELATIVE_PATH}/lib-a@1.0.0/node_modules/lib-a`;
const LIB_B_RELATIVE_PATH: string = `${PNPM_STORE_RELATIVE_PATH}/lib-b@2.0.0/node_modules/lib-b`;

function writeJson(filePath: string, value: object): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(value, undefined, 2));
}

function link(linkPath: string, targetPath: string): void {
  fs.mkdirSync(path.dirname(linkPath), { recursive: true });
  fs.symlinkSync(targetPath, linkPath, 'junction');
}

/**
 * Writes a Rush repo with one project, "deploy-app", that depends on "lib-a". The fake PNPM install is
 * laid out the way PNPM lays it out after "globalPackageExtensions" added "lib-b" to "lib-a": the virtual
 * store links "lib-b" next to "lib-a", but lib-a's own package.json does not mention it.
 */
function writeRepo(repoFolder: string, globalPackageExtensions: Record<string, IPnpmPackageExtension>): void {
  writeJson(`${repoFolder}/rush.json`, {
    rushVersion: '5.182.0',
    pnpmVersion: '10.27.0',
    projects: [{ packageName: 'deploy-app', projectFolder: 'apps/deploy-app' }]
  });
  writeJson(`${repoFolder}/common/config/rush/pnpm-config.json`, { globalPackageExtensions });
  writeJson(`${repoFolder}/common/config/rush/deploy.json`, { deploymentProjectNames: ['deploy-app'] });
  writeJson(`${repoFolder}/apps/deploy-app/package.json`, {
    name: 'deploy-app',
    version: '1.0.0',
    dependencies: { 'lib-a': '1.0.0' }
  });

  writeJson(`${repoFolder}/${LIB_A_RELATIVE_PATH}/package.json`, { name: 'lib-a', version: '1.0.0' });
  writeJson(`${repoFolder}/${LIB_B_RELATIVE_PATH}/package.json`, { name: 'lib-b', version: '2.0.0' });
  link(
    `${repoFolder}/${PNPM_STORE_RELATIVE_PATH}/lib-a@1.0.0/node_modules/lib-b`,
    `${repoFolder}/${LIB_B_RELATIVE_PATH}`
  );
  link(
    `${repoFolder}/${PNPM_STORE_RELATIVE_PATH}/node_modules/lib-a`,
    `${repoFolder}/${LIB_A_RELATIVE_PATH}`
  );
  link(
    `${repoFolder}/${PNPM_STORE_RELATIVE_PATH}/node_modules/lib-b`,
    `${repoFolder}/${LIB_B_RELATIVE_PATH}`
  );
  link(`${repoFolder}/apps/deploy-app/node_modules/lib-a`, `${repoFolder}/${LIB_A_RELATIVE_PATH}`);
}

describe(DeployAction.name, () => {
  let tempFolder: string;
  let oldExitCode: number | string | undefined;
  let oldArgs: string[];

  beforeEach(() => {
    tempFolder = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'rush-deploy-')));
    jest.spyOn(process, 'exit').mockImplementation();
    // Suppress "Another Rush command is already running" error
    jest.spyOn(LockFile, 'tryAcquire').mockImplementation(() => ({}) as LockFile);
    oldExitCode = process.exitCode;
    oldArgs = process.argv;
  });

  afterEach(() => {
    jest.restoreAllMocks();
    process.exitCode = oldExitCode;
    process.argv = oldArgs;
    EnvironmentConfiguration.reset();
    fs.rmSync(tempFolder, { recursive: true, force: true });
  });

  async function deployAsync(
    globalPackageExtensions: Record<string, IPnpmPackageExtension>
  ): Promise<string> {
    const repoFolder: string = `${tempFolder}/repo`;
    const targetFolder: string = `${tempFolder}/deploy`;
    writeRepo(repoFolder, globalPackageExtensions);

    const parser: RushCommandLineParser = new RushCommandLineParser({ cwd: repoFolder });
    jest.spyOn(process, 'cwd').mockReturnValue(repoFolder);
    process.argv = [
      'pretend-this-is-node.exe',
      'pretend-this-is-rush',
      'deploy',
      '--target-folder',
      targetFolder
    ];
    await expect(parser.executeAsync()).resolves.toEqual(true);

    // The deployed copy of "lib-a" exists either way
    expect(fs.existsSync(`${targetFolder}/${LIB_A_RELATIVE_PATH}/package.json`)).toBe(true);
    return targetFolder;
  }

  it('copies a dependency that "globalPackageExtensions" adds, and links it where the package resolves it', async () => {
    const targetFolder: string = await deployAsync({
      'lib-a@^1.0.0': { dependencies: { 'lib-b': '^2.0.0' } }
    });

    expect(fs.existsSync(`${targetFolder}/${LIB_B_RELATIVE_PATH}/package.json`)).toBe(true);
    expect(
      fs.realpathSync(`${targetFolder}/${PNPM_STORE_RELATIVE_PATH}/lib-a@1.0.0/node_modules/lib-b`)
    ).toEqual(fs.realpathSync(`${targetFolder}/${LIB_B_RELATIVE_PATH}`));
  });

  it('does not copy that dependency when no extension selects the package', async () => {
    // Control for the test above: the same install, but the selector's range does not match lib-a@1.0.0.
    // This shows "lib-b" reaches the deployment only through the extension.
    const targetFolder: string = await deployAsync({
      'lib-a@^2.0.0': { dependencies: { 'lib-b': '^2.0.0' } }
    });

    expect(fs.existsSync(`${targetFolder}/${LIB_B_RELATIVE_PATH}`)).toBe(false);
  });
});
