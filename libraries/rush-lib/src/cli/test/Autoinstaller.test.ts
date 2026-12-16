// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import './mockRushCommandLineParser';

import { FileSystem } from '@rushstack/node-core-library';

import { Autoinstaller } from '../../logic/Autoinstaller';
import { InstallHelpers } from '../../logic/installManager/InstallHelpers';
import { PnpmPackageManager } from '../../api/packageManager/PnpmPackageManager';
import { RushConstants } from '../../logic/RushConstants';
import { Utilities } from '../../utilities/Utilities';
import {
  getCommandLineParserInstanceAsync,
  isolateEnvironmentConfigurationForTests,
  type IEnvironmentConfigIsolation
} from './TestUtils';

describe(Autoinstaller.name, () => {
  let _envIsolation: IEnvironmentConfigIsolation;

  beforeEach(() => {
    _envIsolation = isolateEnvironmentConfigurationForTests();
  });

  afterEach(() => {
    _envIsolation.restore();
    jest.restoreAllMocks();
  });

  it.each(['prepareAsync', 'updateAsync'] as const)(
    'rejects unsupported credentials before %s changes autoinstaller files',
    async (operation) => {
      const { parser, repoPath } = await getCommandLineParserInstanceAsync(
        'pluginWithBuildCommandRepo',
        'update'
      );
      Object.defineProperties(parser.rushConfiguration, {
        packageManager: { value: 'pnpm' },
        isPnpm: { value: true },
        shrinkwrapFilename: { value: 'pnpm-lock.yaml' },
        packageManagerToolVersion: { value: '11.5.3' },
        packageManagerWrapper: { value: new PnpmPackageManager('11.5.3') }
      });
      jest.replaceProperty(parser.rushConfiguration.experimentsConfiguration, 'configuration', {
        provideNpmrcCredentialsViaEnvironment: true
      });
      const ensureSpy = jest
        .spyOn(InstallHelpers, 'ensureLocalPackageManagerAsync')
        .mockResolvedValue(undefined);
      const autoinstallerPath: string = `${repoPath}/common/autoinstallers/plugins`;
      const files: Record<string, string> = {
        [`${autoinstallerPath}/pnpm-lock.yaml`]: 'original-lockfile',
        [`${autoinstallerPath}/node_modules/.pnpm/lock.yaml`]: 'original-internal-lockfile',
        [`${autoinstallerPath}/node_modules/test-package/index.js`]: 'original-package',
        [`${autoinstallerPath}/.npmrc`]: 'original-npmrc'
      };
      for (const [filePath, content] of Object.entries(files)) {
        await FileSystem.writeFileAsync(filePath, content, { ensureFolderExists: true });
      }

      const autoinstaller: Autoinstaller = new Autoinstaller({
        autoinstallerName: 'plugins',
        rushConfiguration: parser.rushConfiguration,
        rushGlobalFolder: parser.rushGlobalFolder
      });
      await expect(autoinstaller[operation]()).rejects.toThrow(
        /provideNpmrcCredentialsViaEnvironment.*not supported/
      );
      expect(ensureSpy).not.toHaveBeenCalled();
      for (const [filePath, content] of Object.entries(files)) {
        await expect(FileSystem.readFileAsync(filePath)).resolves.toBe(content);
      }
    }
  );

  it('migrates inherited registry settings for both pnpm 11 autoinstaller paths', async () => {
    const { parser } = await getCommandLineParserInstanceAsync('pluginWithBuildCommandRepo', 'update');
    Object.defineProperties(parser.rushConfiguration, {
      packageManager: { value: 'pnpm' },
      isPnpm: { value: true },
      shrinkwrapFilename: { value: 'pnpm-lock.yaml' },
      packageManagerToolVersion: { value: '11.29.0' },
      packageManagerWrapper: { value: new PnpmPackageManager('11.29.0') }
    });
    const environmentSpy = jest.replaceProperty(process, 'env', {
      NPM_CONFIG_REGISTRY: 'https://autoinstaller.example/'
    });
    jest.spyOn(InstallHelpers, 'ensureLocalPackageManagerAsync').mockResolvedValue(undefined);
    jest.spyOn(Utilities, 'syncNpmrc').mockImplementation(() => undefined);
    const executeSpy = jest.spyOn(Utilities, 'executeCommandAsync').mockImplementation(async (options) => {
      await FileSystem.ensureFolderAsync(`${options.workingDirectory}/node_modules`);
      await FileSystem.writeFileAsync(`${options.workingDirectory}/pnpm-lock.yaml`, 'lockfileVersion: 9.0');
    });
    const autoinstaller: Autoinstaller = new Autoinstaller({
      autoinstallerName: 'plugins',
      rushConfiguration: parser.rushConfiguration,
      rushGlobalFolder: parser.rushGlobalFolder
    });
    try {
      await autoinstaller.prepareAsync();
      await autoinstaller.updateAsync();
      expect(executeSpy).toHaveBeenCalledTimes(2);
      for (const [options] of executeSpy.mock.calls) {
        expect(options.environment?.PNPM_CONFIG_REGISTRY).toBe('https://autoinstaller.example/');
      }
    } finally {
      environmentSpy.restore();
    }
  });

  it('moves an existing node_modules folder into the Rush recycler before reinstalling', async () => {
    const { parser, repoPath, spawnMock } = await getCommandLineParserInstanceAsync(
      'pluginWithBuildCommandRepo',
      'update'
    );
    const autoinstallerPath: string = `${repoPath}/common/autoinstallers/plugins`;
    const nodeModulesFolder: string = `${autoinstallerPath}/${RushConstants.nodeModulesFolderName}`;
    const staleFilePath: string = `${nodeModulesFolder}/stale-package/index.js`;
    const recyclerFolder: string = `${parser.rushConfiguration.commonTempFolder}/${RushConstants.rushRecyclerFolderName}`;

    await FileSystem.writeFileAsync(staleFilePath, 'stale', {
      ensureFolderExists: true
    });

    let recyclerEntriesBefore: Set<string>;
    try {
      recyclerEntriesBefore = new Set(await FileSystem.readFolderItemNamesAsync(recyclerFolder));
    } catch (error) {
      if (FileSystem.isNotExistError(error)) {
        recyclerEntriesBefore = new Set();
      } else {
        throw error;
      }
    }

    jest.spyOn(InstallHelpers, 'ensureLocalPackageManagerAsync').mockResolvedValue(undefined);
    jest.spyOn(Utilities, 'syncNpmrc').mockImplementation(() => undefined);
    jest
      .spyOn(Utilities, 'executeCommandAsync')
      .mockImplementation(async (options: Parameters<typeof Utilities.executeCommandAsync>[0]) => {
        await FileSystem.ensureFolderAsync(
          `${options.workingDirectory}/${RushConstants.nodeModulesFolderName}`
        );
      });

    const autoinstaller: Autoinstaller = new Autoinstaller({
      autoinstallerName: 'plugins',
      rushConfiguration: parser.rushConfiguration,
      rushGlobalFolder: parser.rushGlobalFolder
    });

    await autoinstaller.prepareAsync();

    const recyclerEntriesAfter: string[] = (await FileSystem.readFolderItemNamesAsync(recyclerFolder)).filter(
      (entry: string) => !recyclerEntriesBefore.has(entry)
    );

    expect(recyclerEntriesAfter).toHaveLength(1);
    await expect(
      FileSystem.existsAsync(`${recyclerFolder}/${recyclerEntriesAfter[0]}/stale-package/index.js`)
    ).resolves.toBe(true);
    await expect(FileSystem.existsAsync(staleFilePath)).resolves.toBe(false);
    await expect(FileSystem.existsAsync(`${nodeModulesFolder}/rush-autoinstaller.flag`)).resolves.toBe(true);

    if (process.platform === 'win32') {
      expect(spawnMock).toHaveBeenCalledWith(
        'cmd.exe',
        expect.arrayContaining(['/c']),
        expect.objectContaining({
          detached: true,
          stdio: 'ignore',
          windowsVerbatimArguments: true
        })
      );
    } else {
      expect(spawnMock).toHaveBeenCalledWith(
        'rm',
        expect.arrayContaining(['-rf']),
        expect.objectContaining({
          detached: true,
          stdio: 'ignore'
        })
      );
    }
  });
});
