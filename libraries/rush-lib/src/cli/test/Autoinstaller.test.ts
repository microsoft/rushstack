// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import './mockRushCommandLineParser';

import { createHash } from 'node:crypto';
import * as path from 'node:path';

import { FileSystem, JsonFile } from '@rushstack/node-core-library';

import { Autoinstaller, type IAutoinstallerUpdateOptions } from '../../logic/Autoinstaller';
import { LastInstallFlag } from '../../api/LastInstallFlag';
import { InstallHelpers } from '../../logic/installManager/InstallHelpers';
import { PnpmPackageManager } from '../../api/packageManager/PnpmPackageManager';
import { RushConstants } from '../../logic/RushConstants';
import { AsyncRecycler } from '../../utilities/AsyncRecycler';
import { Utilities } from '../../utilities/Utilities';
import { PnpmWorkspaceFile } from '../../logic/pnpm/PnpmWorkspaceFile';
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

  it.each([
    ['10.0.0', false],
    ['12.24.0', true]
  ] as const)(
    'migrates autoinstaller pnpm settings to workspace YAML for pnpm %s',
    async (version, shouldMigrate) => {
      const { parser, repoPath } = await getCommandLineParserInstanceAsync(
        'pluginWithBuildCommandRepo',
        'update'
      );
      Object.defineProperties(parser.rushConfiguration, {
        packageManager: { value: 'pnpm' },
        isPnpm: { value: true },
        shrinkwrapFilename: { value: 'pnpm-lock.yaml' },
        packageManagerToolVersion: { value: version },
        packageManagerWrapper: { value: new PnpmPackageManager(version) }
      });

      const autoinstallerPath: string = `${repoPath}/common/autoinstallers/plugins`;
      const packageJsonPath: string = `${autoinstallerPath}/package.json`;
      await FileSystem.writeFileAsync(
        packageJsonPath,
        JSON.stringify({
          name: 'plugins',
          version: '1.0.0',
          private: true,
          dependencies: {
            'test-package': '1.0.0'
          },
          pnpm: {
            catalogs: {
              default: {
                react: '^19.0.0'
              }
            },
            overrides: {
              'test-package>transitive': '2.0.0'
            },
            packageExtensions: {
              'tool@2': { peerDependencies: { peer: '^2' } },
              tool: { peerDependencies: { peer: '^1' } }
            },
            onlyBuiltDependencies: ['allowed-package'],
            ignoredBuiltDependencies: ['ignored-package']
          }
        })
      );

      jest.spyOn(InstallHelpers, 'ensureLocalPackageManagerAsync').mockResolvedValue(undefined);
      jest.spyOn(Utilities, 'syncNpmrc').mockImplementation(() => undefined);
      jest.spyOn(Utilities, 'executeCommandAsync').mockImplementation(async (options) => {
        await FileSystem.ensureFolderAsync(`${options.workingDirectory}/node_modules`);
        await FileSystem.writeFileAsync(`${options.workingDirectory}/pnpm-lock.yaml`, 'lockfileVersion: 9.0');
      });

      const autoinstaller: Autoinstaller = new Autoinstaller({
        autoinstallerName: 'plugins',
        rushConfiguration: parser.rushConfiguration,
        rushGlobalFolder: parser.rushGlobalFolder
      });

      await autoinstaller.prepareAsync();
      await autoinstaller.updateAsync();

      const workspaceFilePath: string = `${autoinstallerPath}/${RushConstants.pnpmWorkspaceFileName}`;
      if (shouldMigrate) {
        const workspaceFile: PnpmWorkspaceFile | undefined =
          await PnpmWorkspaceFile.tryLoadAsync(workspaceFilePath);
        expect(workspaceFile?.catalogs).toEqual({ default: { react: '^19.0.0' } });
        expect(workspaceFile?.overrides).toEqual({ 'test-package>transitive': '2.0.0' });
        expect(Object.keys(workspaceFile?.packageExtensions ?? {})).toEqual(['tool@2', 'tool']);
        expect(workspaceFile?.allowBuilds).toEqual({
          'allowed-package': true,
          'ignored-package': false
        });

        await FileSystem.writeFileAsync(
          packageJsonPath,
          JSON.stringify({
            name: 'plugins',
            version: '1.0.0',
            private: true,
            dependencies: {
              'test-package': '1.0.0'
            }
          })
        );
        await autoinstaller.updateAsync();
        expect(await FileSystem.existsAsync(workspaceFilePath)).toBe(false);
      } else {
        expect(await FileSystem.existsAsync(workspaceFilePath)).toBe(false);
      }
    }
  );

  it('preserves edited workspace settings and lockfiles on a failed update', async () => {
    const { parser, repoPath } = await getCommandLineParserInstanceAsync(
      'pluginWithBuildCommandRepo',
      'update'
    );
    Object.defineProperties(parser.rushConfiguration, {
      packageManager: { value: 'pnpm' },
      isPnpm: { value: true },
      shrinkwrapFilename: { value: 'pnpm-lock.yaml' },
      packageManagerToolVersion: { value: '12.24.0' }
    });
    const folder: string = `${repoPath}/common/autoinstallers/plugins`;
    const manifest = {
      name: 'plugins',
      version: '1.0.0',
      dependencies: { tool: '1.0.0' },
      pnpm: { overrides: { tool: '1.0.0' } }
    };
    await FileSystem.writeFileAsync(`${folder}/package.json`, JSON.stringify(manifest));
    jest.spyOn(InstallHelpers, 'ensureLocalPackageManagerAsync').mockResolvedValue(undefined);
    jest.spyOn(Utilities, 'syncNpmrc').mockImplementation(() => undefined);
    const install = jest.spyOn(Utilities, 'executeCommandAsync').mockImplementation(async () => {
      await FileSystem.writeFileAsync(`${folder}/pnpm-lock.yaml`, 'previous lock');
    });
    const autoinstaller: Autoinstaller = new Autoinstaller({
      autoinstallerName: 'plugins',
      rushConfiguration: parser.rushConfiguration,
      rushGlobalFolder: parser.rushGlobalFolder
    });
    await autoinstaller.updateAsync();
    const workspacePath: string = `${folder}/pnpm-workspace.yaml`;
    const edited: string = (await FileSystem.readFileAsync(workspacePath)) + 'hoist: false\n';
    await FileSystem.writeFileAsync(workspacePath, edited);
    await expect(autoinstaller.updateAsync()).rejects.toThrow(/already exists/);
    await expect(FileSystem.readFileAsync(workspacePath)).resolves.toBe(edited);
    await expect(FileSystem.readFileAsync(`${folder}/pnpm-lock.yaml`)).resolves.toBe('previous lock');
    await FileSystem.deleteFileAsync(workspacePath);
    await FileSystem.writeFileAsync(
      `${folder}/package.json`,
      JSON.stringify({
        ...manifest,
        pnpm: { onlyBuiltDependenciesFile: 'allowed.json' }
      })
    );
    await expect(autoinstaller.updateAsync()).rejects.toThrow(/pnpm.onlyBuiltDependenciesFile/);
    await FileSystem.writeFileAsync(
      `${folder}/package.json`,
      JSON.stringify({ ...manifest, pnpm: { neverBuiltDependencies: ['tool'] } })
    );
    await expect(autoinstaller.updateAsync()).rejects.toThrow(/explicit build approvals/);
    await expect(FileSystem.readFileAsync(`${folder}/pnpm-lock.yaml`)).resolves.toBe('previous lock');
    expect(install).toHaveBeenCalledTimes(1);
  });

  it('reinstalls an autoinstaller with legacy install state when PNPM 11 settings are introduced', async () => {
    const { parser, repoPath } = await getCommandLineParserInstanceAsync(
      'pluginWithBuildCommandRepo',
      'update'
    );
    Object.defineProperties(parser.rushConfiguration, {
      packageManager: { value: 'pnpm' },
      isPnpm: { value: true },
      shrinkwrapFilename: { value: 'pnpm-lock.yaml' },
      packageManagerToolVersion: { value: '12.24.0' },
      packageManagerWrapper: { value: new PnpmPackageManager('12.24.0') }
    });

    const autoinstallerPath: string = `${repoPath}/common/autoinstallers/plugins`;
    const packageJsonPath: string = `${autoinstallerPath}/package.json`;
    const packageJson = {
      name: 'plugins',
      version: '1.0.0',
      private: true,
      dependencies: {
        'test-package': '1.0.0'
      },
      pnpm: {
        overrides: {
          transitive: '2.0.0'
        }
      }
    };
    await FileSystem.writeFileAsync(packageJsonPath, JSON.stringify(packageJson));

    const legacyInstallFlag: LastInstallFlag = new LastInstallFlag(
      `${autoinstallerPath}/${RushConstants.projectRushFolderName}/temp`,
      {
        node: process.versions.node,
        packageManager: 'pnpm',
        packageManagerVersion: '12.24.0',
        packageJson,
        rushJsonFolder: parser.rushConfiguration.rushJsonFolder
      }
    );
    await legacyInstallFlag.createAsync();
    await FileSystem.writeFileAsync(
      `${autoinstallerPath}/node_modules/rush-autoinstaller.flag`,
      'previous install',
      { ensureFolderExists: true }
    );

    jest.spyOn(InstallHelpers, 'ensureLocalPackageManagerAsync').mockResolvedValue(undefined);
    jest.spyOn(Utilities, 'syncNpmrc').mockImplementation(() => undefined);
    const executeSpy = jest.spyOn(Utilities, 'executeCommandAsync').mockImplementation(async (options) => {
      await FileSystem.ensureFolderAsync(`${options.workingDirectory}/node_modules`);
    });

    const autoinstaller: Autoinstaller = new Autoinstaller({
      autoinstallerName: 'plugins',
      rushConfiguration: parser.rushConfiguration,
      rushGlobalFolder: parser.rushGlobalFolder
    });
    await autoinstaller.prepareAsync();

    expect(executeSpy).toHaveBeenCalledTimes(1);
    expect(await FileSystem.existsAsync(`${autoinstallerPath}/${RushConstants.pnpmWorkspaceFileName}`)).toBe(
      true
    );
    await autoinstaller.prepareAsync();
    expect(executeSpy).toHaveBeenCalledTimes(1);
    await FileSystem.writeFileAsync(packageJsonPath, JSON.stringify({ ...packageJson, pnpm: {} }));
    await FileSystem.writeFileAsync(
      `${autoinstallerPath}/${RushConstants.pnpmWorkspaceFileName}`,
      'hoist: false\n'
    );
    await autoinstaller.prepareAsync();
    await autoinstaller.prepareAsync();
    expect(executeSpy).toHaveBeenCalledTimes(2);
    await FileSystem.writeFileAsync(
      `${autoinstallerPath}/${RushConstants.pnpmWorkspaceFileName}`,
      'hoist: true\n'
    );
    await autoinstaller.prepareAsync();
    expect(executeSpy).toHaveBeenCalledTimes(3);
    await FileSystem.writeFileAsync(autoinstaller.shrinkwrapFilePath, 'different patch hash');
    await autoinstaller.prepareAsync();
    expect(executeSpy).toHaveBeenCalledTimes(4);
  });

  it.each(['8.14.0', '10.34.9', '12.24.0'])(
    'passes the pnpm %s virtual store relative to the autoinstaller working directory on both install paths',
    async (version) => {
      const { parser, repoPath } = await getCommandLineParserInstanceAsync(
        'pluginWithBuildCommandRepo',
        'update'
      );
      Object.defineProperties(parser.rushConfiguration, {
        packageManager: { value: 'pnpm' },
        isPnpm: { value: true },
        shrinkwrapFilename: { value: 'pnpm-lock.yaml' },
        packageManagerToolVersion: { value: version },
        packageManagerWrapper: { value: new PnpmPackageManager(version) }
      });
      jest.spyOn(InstallHelpers, 'ensureLocalPackageManagerAsync').mockResolvedValue(undefined);
      jest.spyOn(Utilities, 'syncNpmrc').mockImplementation(() => undefined);
      const executeSpy = jest.spyOn(Utilities, 'executeCommandAsync').mockImplementation(async (options) => {
        await FileSystem.ensureFolderAsync(`${options.workingDirectory}/node_modules`);
        await FileSystem.writeFileAsync(`${options.workingDirectory}/pnpm-lock.yaml`, 'lockfileVersion: 6.0');
      });
      const autoinstaller: Autoinstaller = new Autoinstaller({
        autoinstallerName: 'plugins',
        rushConfiguration: parser.rushConfiguration,
        rushGlobalFolder: parser.rushGlobalFolder
      });

      await autoinstaller.prepareAsync();
      await autoinstaller.updateAsync();

      const workingDirectory: string = path.join(repoPath, 'common', 'autoinstallers', 'plugins');
      const store: string = path.join('node_modules', '.pnpm');
      expect(executeSpy.mock.calls.map(([options]) => [options.workingDirectory, ...options.args])).toEqual([
        [workingDirectory, 'install', '--frozen-lockfile', '--virtual-store-dir', store],
        [workingDirectory, 'install', '--virtual-store-dir', store]
      ]);
    }
  );

  it.each([
    ['isolated', false],
    ['hoisted', false],
    ['isolated', true],
    ['hoisted', true]
  ] as const)(
    'recycles only local modules when migrating a PNPM %s store (preserveLockfile: %s)',
    async (nodeLinker, preserveLockfile) => {
      const { parser, repoPath } = await getCommandLineParserInstanceAsync(
        'pluginWithBuildCommandRepo',
        'update'
      );
      Object.defineProperties(parser.rushConfiguration, {
        packageManager: { value: 'pnpm' },
        isPnpm: { value: true },
        shrinkwrapFilename: { value: 'pnpm-lock.yaml' },
        packageManagerToolVersion: { value: '10.34.9' },
        packageManagerWrapper: { value: new PnpmPackageManager('10.34.9') }
      });
      const autoinstaller: Autoinstaller = new Autoinstaller({
        autoinstallerName: 'plugins',
        rushConfiguration: parser.rushConfiguration,
        rushGlobalFolder: parser.rushGlobalFolder
      });
      const modules: string = path.join(autoinstaller.folderFullPath, 'node_modules');
      const manifest: string = path.join(modules, '.modules.yaml');
      const shared: string = path.join(repoPath, 'shared');
      const sharedLock: string = path.join(shared, 'lock.yaml');
      const virtualStoreDir: string = nodeLinker === 'isolated' ? path.relative(modules, shared) : shared;
      await FileSystem.writeFileAsync(sharedLock, 'shared lock', { ensureFolderExists: true });
      await FileSystem.writeFileAsync(autoinstaller.shrinkwrapFilePath, 'old lock');
      await FileSystem.writeFileAsync(manifest, JSON.stringify({ nodeLinker, virtualStoreDir }), {
        ensureFolderExists: true
      });
      jest.spyOn(InstallHelpers, 'ensureLocalPackageManagerAsync').mockResolvedValue(undefined);
      jest.spyOn(Utilities, 'syncNpmrc').mockImplementation(() => undefined);
      const install = jest.spyOn(Utilities, 'executeCommandAsync').mockImplementation(async () => {
        if (preserveLockfile) {
          await expect(FileSystem.readFileAsync(autoinstaller.shrinkwrapFilePath)).resolves.toBe('old lock');
        } else {
          expect(await FileSystem.existsAsync(autoinstaller.shrinkwrapFilePath)).toBe(false);
          await FileSystem.writeFileAsync(autoinstaller.shrinkwrapFilePath, 'new lock');
        }
      });

      jest.spyOn(AsyncRecycler.prototype, 'moveFolder').mockImplementationOnce(() => {
        throw new Error('Cannot recycle modules');
      });
      await expect(autoinstaller.updateAsync({ preserveLockfile })).rejects.toThrow('Cannot recycle modules');
      await expect(FileSystem.readFileAsync(autoinstaller.shrinkwrapFilePath)).resolves.toBe('old lock');
      expect(install).not.toHaveBeenCalled();

      await autoinstaller.updateAsync({ preserveLockfile });
      expect(await FileSystem.existsAsync(modules)).toBe(false);
      await expect(FileSystem.readFileAsync(sharedLock)).resolves.toBe('shared lock');

      await FileSystem.writeFileAsync(manifest, 'virtualStoreDir: .pnpm\n', { ensureFolderExists: true });
      await autoinstaller.updateAsync({ preserveLockfile });
      expect(await FileSystem.existsAsync(manifest)).toBe(true);
      expect(install).toHaveBeenCalledTimes(2);
    }
  );

  it.each([false, true])(
    'refreshes old PNPM installations and tracks lockfile-only changes (workspace YAML: %s)',
    async (hasWorkspaceFile) => {
      const { parser } = await getCommandLineParserInstanceAsync('pluginWithBuildCommandRepo', 'update');
      Object.defineProperties(parser.rushConfiguration, {
        packageManager: { value: 'pnpm' },
        isPnpm: { value: true },
        shrinkwrapFilename: { value: 'pnpm-lock.yaml' },
        packageManagerToolVersion: { value: '12.24.0' },
        packageManagerWrapper: { value: new PnpmPackageManager('12.24.0') }
      });
      const autoinstaller: Autoinstaller = new Autoinstaller({
        autoinstallerName: 'plugins',
        rushConfiguration: parser.rushConfiguration,
        rushGlobalFolder: parser.rushGlobalFolder
      });
      const folder: string = autoinstaller.folderFullPath;
      const workspace: string = 'packages: []\n';
      const lockfile: string = 'lockfileVersion: "9.0"\n';
      await FileSystem.writeFileAsync(autoinstaller.shrinkwrapFilePath, lockfile);
      if (hasWorkspaceFile) {
        await FileSystem.writeFileAsync(`${folder}/pnpm-workspace.yaml`, workspace);
      }

      // Older Rush wrote this state even if the packages were linked to an external virtual store.
      const legacyFlag: LastInstallFlag = new LastInstallFlag(`${folder}/.rush/temp`, {
        node: process.versions.node,
        packageManager: 'pnpm',
        packageManagerVersion: '12.24.0',
        packageJson: JSON.parse(await FileSystem.readFileAsync(autoinstaller.packageJsonPath)),
        rushJsonFolder: parser.rushConfiguration.rushJsonFolder,
        ...(hasWorkspaceFile && {
          pnpmWorkspaceHash: createHash('sha256').update(workspace).digest('hex'),
          pnpmLockfileHash: createHash('sha256').update(lockfile).digest('hex')
        })
      });
      await legacyFlag.createAsync();
      await FileSystem.writeFileAsync(`${folder}/node_modules/rush-autoinstaller.flag`, 'previous install', {
        ensureFolderExists: true
      });
      jest.spyOn(InstallHelpers, 'ensureLocalPackageManagerAsync').mockResolvedValue(undefined);
      jest.spyOn(Utilities, 'syncNpmrc').mockImplementation(() => undefined);
      const install = jest
        .spyOn(Utilities, 'executeCommandAsync')
        .mockImplementation(async () => FileSystem.ensureFolderAsync(`${folder}/node_modules`));

      await autoinstaller.prepareAsync();
      expect(install).toHaveBeenCalledTimes(1);
      await autoinstaller.prepareAsync();
      expect(install).toHaveBeenCalledTimes(1);
      await FileSystem.writeFileAsync(autoinstaller.shrinkwrapFilePath, `${lockfile}overrides: {}\n`);
      await autoinstaller.prepareAsync();
      expect(install).toHaveBeenCalledTimes(2);
    }
  );

  it.each(['10.34.9', '12.24.0'])('revalidates the active default hook on PNPM %s', async (version) => {
    const { parser } = await getCommandLineParserInstanceAsync('pluginWithBuildCommandRepo', 'update');
    Object.defineProperties(parser.rushConfiguration, {
      packageManager: { value: 'pnpm' },
      isPnpm: { value: true },
      shrinkwrapFilename: { value: 'pnpm-lock.yaml' },
      packageManagerToolVersion: { value: version },
      packageManagerWrapper: { value: new PnpmPackageManager(version) }
    });
    const autoinstaller: Autoinstaller = new Autoinstaller({
      autoinstallerName: 'plugins',
      rushConfiguration: parser.rushConfiguration,
      rushGlobalFolder: parser.rushGlobalFolder
    });
    const folder: string = autoinstaller.folderFullPath;
    const cjs: string = `${folder}/.pnpmfile.cjs`;
    const esm: string = `${folder}/.pnpmfile.mjs`;
    jest.spyOn(InstallHelpers, 'ensureLocalPackageManagerAsync').mockResolvedValue(undefined);
    jest.spyOn(Utilities, 'syncNpmrc').mockImplementation(() => undefined);
    const install = jest
      .spyOn(Utilities, 'executeCommandAsync')
      .mockImplementation(async () => FileSystem.ensureFolderAsync(`${folder}/node_modules`));

    await autoinstaller.prepareAsync();
    await FileSystem.writeFileAsync(cjs, 'module.exports = {};\n');
    await autoinstaller.prepareAsync();
    expect(install).toHaveBeenCalledTimes(2);
    await FileSystem.writeFileAsync(cjs, 'module.exports = {};\r\n');
    await autoinstaller.prepareAsync();
    expect(install).toHaveBeenCalledTimes(2);

    await FileSystem.writeFileAsync(esm, 'export const hooks = {};\n');
    await autoinstaller.prepareAsync();
    expect(install).toHaveBeenCalledTimes(version === '12.24.0' ? 3 : 2);
    await FileSystem.writeFileAsync(cjs, 'module.exports = { hooks: {} };\n');
    await autoinstaller.prepareAsync();
    expect(install).toHaveBeenCalledTimes(3);
    await FileSystem.deleteFileAsync(cjs);
    await FileSystem.deleteFileAsync(esm);
    await autoinstaller.prepareAsync();
    expect(install).toHaveBeenCalledTimes(4);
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

  describe('updateAsync', () => {
    async function createAutoinstallerAsync(): Promise<Autoinstaller> {
      const { parser } = await getCommandLineParserInstanceAsync('repo', 'update-autoinstaller');
      const autoinstaller: Autoinstaller = new Autoinstaller({
        autoinstallerName: 'tools',
        rushConfiguration: parser.rushConfiguration,
        rushGlobalFolder: parser.rushGlobalFolder,
        restrictConsoleOutput: true
      });
      await JsonFile.saveAsync(
        { name: 'tools', version: '1.0.0', dependencies: { 'example-tool': '1.0.0' } },
        autoinstaller.packageJsonPath,
        { ensureFolderExists: true }
      );
      jest.spyOn(InstallHelpers, 'ensureLocalPackageManagerAsync').mockResolvedValue(undefined);
      jest.spyOn(Utilities, 'syncNpmrc').mockImplementation(() => undefined);
      return autoinstaller;
    }

    it.each([undefined, { preserveLockfile: false }, { preserveLockfile: true }])(
      'only retains both PNPM lockfiles when explicitly requested: %j',
      async (options: IAutoinstallerUpdateOptions | undefined) => {
        const autoinstaller: Autoinstaller = await createAutoinstallerAsync();
        const internalLockfilePath: string = `${autoinstaller.folderFullPath}/node_modules/.pnpm/lock.yaml`;
        await FileSystem.writeFileAsync(autoinstaller.shrinkwrapFilePath, 'old lockfile\r\n');
        await FileSystem.writeFileAsync(internalLockfilePath, 'old internal lockfile\r\n', {
          ensureFolderExists: true
        });

        const executeSpy = jest.spyOn(Utilities, 'executeCommandAsync').mockImplementation(async (cmd) => {
          const expectedArgs: string[] = ['install'];
          if (options?.preserveLockfile) {
            expect(await FileSystem.readFileAsync(autoinstaller.shrinkwrapFilePath)).toBe('old lockfile\r\n');
            expect(await FileSystem.readFileAsync(internalLockfilePath)).toBe('old internal lockfile\r\n');
            expectedArgs.push(
              '--ignore-workspace',
              '--no-frozen-lockfile',
              '--lockfile',
              '--lockfile-dir',
              '.',
              '--config.use-lockfile=true',
              '--config.save-lockfile=true',
              '--config.git-branch-lockfile=false',
              '--config.merge-git-branch-lockfiles=false'
            );
          } else {
            expect(await FileSystem.existsAsync(autoinstaller.shrinkwrapFilePath)).toBe(false);
            expect(await FileSystem.existsAsync(internalLockfilePath)).toBe(false);
          }
          expect(cmd).toEqual(
            expect.objectContaining({
              args: [...expectedArgs, '--virtual-store-dir', path.join('node_modules', '.pnpm')],
              workingDirectory: autoinstaller.folderFullPath,
              keepEnvironment: true,
              useShell: true
            })
          );
          await FileSystem.writeFileAsync(autoinstaller.shrinkwrapFilePath, 'new lockfile\n');
        });

        await autoinstaller.updateAsync(options);

        expect(executeSpy).toHaveBeenCalledTimes(1);
        expect(Utilities.syncNpmrc).toHaveBeenCalledWith(
          expect.objectContaining({
            targetNpmrcFolder: autoinstaller.folderFullPath,
            supportEnvVarFallbackSyntax: true
          })
        );
        expect(
          await FileSystem.existsAsync(`${autoinstaller.folderFullPath}/node_modules/rush-autoinstaller.flag`)
        ).toBe(false);
      }
    );

    it('requires an existing lockfile instead of silently performing a full update', async () => {
      const autoinstaller: Autoinstaller = await createAutoinstallerAsync();
      const executeSpy = jest.spyOn(Utilities, 'executeCommandAsync');

      await expect(autoinstaller.updateAsync({ preserveLockfile: true })).rejects.toThrow(
        'requires an existing lockfile'
      );
      expect(executeSpy).not.toHaveBeenCalled();
      expect(Utilities.syncNpmrc).not.toHaveBeenCalled();
    });

    it('propagates installation failures without deleting the existing lockfile', async () => {
      const autoinstaller: Autoinstaller = await createAutoinstallerAsync();
      await FileSystem.writeFileAsync(autoinstaller.shrinkwrapFilePath, 'old lockfile\n');
      jest.spyOn(Utilities, 'executeCommandAsync').mockRejectedValue(new Error('install failed'));

      await expect(autoinstaller.updateAsync({ preserveLockfile: true })).rejects.toThrow('install failed');
      expect(await FileSystem.readFileAsync(autoinstaller.shrinkwrapFilePath)).toBe('old lockfile\n');
    });

    it.each(['npm', 'yarn'])(
      'rejects preservation with %s before installing anything',
      async (packageManager) => {
        const { parser } = await getCommandLineParserInstanceAsync('repo', 'update-autoinstaller');
        Object.assign(parser.rushConfiguration, { isPnpm: false, packageManager });
        const ensureSpy = jest.spyOn(InstallHelpers, 'ensureLocalPackageManagerAsync');
        const autoinstaller: Autoinstaller = new Autoinstaller({
          autoinstallerName: 'tools',
          rushConfiguration: parser.rushConfiguration,
          rushGlobalFolder: parser.rushGlobalFolder
        });

        await expect(autoinstaller.updateAsync({ preserveLockfile: true })).rejects.toThrow(
          'only supported when using PNPM'
        );
        expect(ensureSpy).not.toHaveBeenCalled();
      }
    );
  });

  it.each([false, true])('passes the CLI preserve-lockfile option through: %s', async (preserveLockfile) => {
    const { parser } = await getCommandLineParserInstanceAsync('repo', 'update-autoinstaller');
    process.argv.push('--name', 'tools', ...(preserveLockfile ? ['--preserve-lockfile'] : []));
    const updateSpy = jest.spyOn(Autoinstaller.prototype, 'updateAsync').mockResolvedValue(undefined);
    const prepareSpy = jest.spyOn(Autoinstaller.prototype, 'prepareAsync').mockResolvedValue(undefined);

    await expect(parser.executeAsync()).resolves.toBe(true);

    expect(updateSpy).toHaveBeenCalledWith({ preserveLockfile });
    expect(prepareSpy).not.toHaveBeenCalled();
  });
});
