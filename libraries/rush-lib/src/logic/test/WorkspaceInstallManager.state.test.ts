// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import * as path from 'node:path';

import { AlreadyReportedError, Async, FileSystem, JsonFile } from '@rushstack/node-core-library';
import { StringBufferTerminalProvider, Terminal } from '@rushstack/terminal';

import { getCommonTempFlag, LastInstallFlag } from '../../api/LastInstallFlag';
import { DependencyType } from '../../api/PackageJsonEditor';
import type { RushConfiguration } from '../../api/RushConfiguration';
import type { Subspace } from '../../api/Subspace';
import type { IConfigurationEnvironment } from '../base/BasePackageManagerOptionsConfiguration';
import { InstallHelpers } from '../installManager/InstallHelpers';
import { PnpmfileConfiguration } from '../pnpm/PnpmfileConfiguration';
import { PnpmShrinkwrapFile } from '../pnpm/PnpmShrinkwrapFile';
import { ProjectImpactGraphGenerator } from '../ProjectImpactGraphGenerator';
import { HotlinkManager } from '../../utilities/HotlinkManager';
import { Utilities } from '../../utilities/Utilities';
import {
  cleanupWorkspaceTestAsync,
  configResult,
  createInstallManager,
  getShrinkwrapText,
  installedInjectedLockfile,
  createFixtureRepoAsync,
  setupWorkspaceTestAsync,
  type TestWorkspaceInstallManager
} from './WorkspaceInstallManagerTestUtilities';

describe('WorkspaceInstallManager install state', () => {
  const tempFolderPath: string = `${__dirname}/temp/WorkspaceInstallManagerState`;
  const prepareFixtureRepoAsync = createFixtureRepoAsync.bind(undefined, tempFolderPath);
  let configQuery: jest.SpyInstance;
  beforeEach(async () => {
    configQuery = await setupWorkspaceTestAsync(tempFolderPath);
  });
  afterEach(async () => {
    await cleanupWorkspaceTestAsync(tempFolderPath);
  });

  async function prepareInstalledSubspaceAsync(pnpmVersion?: string): Promise<{
    config: RushConfiguration;
    subspace: Subspace;
    installedLockfile: string;
  }> {
    const config: RushConfiguration = await prepareFixtureRepoAsync({ injected: true, pnpmVersion });
    const subspace: Subspace = config.getSubspace('consumer-subspace');
    const installedLockfile: string = `${subspace.getSubspaceTempFolderPath()}/node_modules/.pnpm/lock.yaml`;
    await FileSystem.writeFileAsync(installedLockfile, 'installed', { ensureFolderExists: true });
    await FileSystem.writeFileAsync(subspace.getTempShrinkwrapFilename(), 'wanted');
    await JsonFile.saveAsync({ variant: null }, config.currentVariantJsonFilePath);
    jest.spyOn(InstallHelpers, 'ensureLocalPackageManagerAsync').mockResolvedValue(undefined);
    return { config, subspace, installedLockfile };
  }

  it.each(['missing lockfile', 'outdated lockfile', 'successful check-only', 'store path mismatch'])(
    'preserves the installed variant, lockfiles and PNPM hook settings on a %s',
    async (scenario) => {
      const { config, subspace, installedLockfile } = await prepareInstalledSubspaceAsync();
      if (scenario !== 'outdated lockfile') {
        await subspace.getRepoState().refreshStateAsync(config, subspace, 'canary');
      }
      // rush-pnpm loads these settings, so they must keep describing the installed variant.
      const pnpmfileSettings: string = `${subspace.getSubspaceTempFolderPath()}/pnpmfileSettings.json`;
      await FileSystem.writeFileAsync(pnpmfileSettings, '{ "installed": "default" }');
      const checkOnly: boolean = scenario === 'successful check-only';
      const manager: TestWorkspaceInstallManager = createInstallManager(config, subspace, 'canary', {
        allowShrinkwrapUpdates: false,
        checkOnly
      });
      if (scenario === 'missing lockfile') {
        await expect(manager.doInstallAsync()).rejects.toThrow(AlreadyReportedError);
      } else {
        await FileSystem.writeFileAsync(
          subspace.getCommittedShrinkwrapFilePath('canary'),
          installedInjectedLockfile
        );
        if (scenario === 'outdated lockfile') {
          await expect(manager.doInstallAsync()).rejects.toThrow(AlreadyReportedError);
        } else if (checkOnly) {
          await manager.doInstallAsync();
        } else {
          // The previous installation used another store, so its success marker is kept.
          const flag: string = `${subspace.getSubspaceTempFolderPath()}/last-install.flag`;
          await JsonFile.saveAsync(
            { packageManager: 'pnpm', storePath: `${config.rushJsonFolder}/store` },
            flag
          );
          await expect(manager.doInstallAsync()).rejects.toThrow('store path does not match');
          expect(await FileSystem.existsAsync(flag)).toBe(true);
        }
      }
      expect(await JsonFile.loadAsync(config.currentVariantJsonFilePath)).toEqual({ variant: null });
      expect(await FileSystem.readFileAsync(subspace.getTempShrinkwrapFilename())).toBe('wanted');
      expect(await FileSystem.readFileAsync(installedLockfile)).toBe('installed');
      expect(await FileSystem.readFileAsync(pnpmfileSettings)).toBe('{ "installed": "default" }');
    }
  );

  async function prepareVariantSwitchAsync(pnpmVersion: string = '12.24.0'): Promise<{
    config: RushConfiguration;
    subspace: Subspace;
    installedLockfile: string;
    flag: LastInstallFlag;
  }> {
    const fixture = await prepareInstalledSubspaceAsync(pnpmVersion);
    const { config, subspace } = fixture;
    await subspace.getRepoState().refreshStateAsync(config, subspace, 'canary');
    await FileSystem.writeFileAsync(
      subspace.getCommittedShrinkwrapFilePath('canary'),
      installedInjectedLockfile
    );
    await FileSystem.writeFileAsync(subspace.getTempShrinkwrapPreinstallFilePath(), 'previous');
    const flag: LastInstallFlag = getCommonTempFlag(config, subspace);
    flag.mergeFromObject({ variant: null });
    await flag.createAsync();
    return { ...fixture, flag };
  }

  // PNPM 9 installs without a preflight, so the lockfiles are staged on a different path.
  it.each(
    ['9.15.9', '12.24.0'].flatMap((pnpmVersion) =>
      [
        'fresh install',
        'variant switch',
        'variant switch with cached lockfiles',
        'variant switch with hard-linked cached lockfiles',
        'variant switch with hard-linked current lockfiles'
      ].map((scenario) => [pnpmVersion, scenario])
    )
  )(
    'exposes the requested lockfiles to beforeInstall and PNPM on a PNPM %s %s',
    async (pnpmVersion, scenario) => {
      const { config, subspace } = await prepareVariantSwitchAsync(pnpmVersion);
      const wanted: string = subspace.getTempShrinkwrapFilename();
      const preinstall: string = subspace.getTempShrinkwrapPreinstallFilePath();
      const cacheFolder: string = `${subspace.getSubspaceTempFolderPath()}/lockfile-cache`;
      const linked: boolean = scenario.includes('hard-linked');
      const getCachedContent = (file: string): string =>
        scenario.endsWith('current lockfiles') ? installedInjectedLockfile : `cached ${path.basename(file)}`;
      if (scenario === 'fresh install') {
        await FileSystem.deleteFileAsync(wanted);
        await FileSystem.deleteFileAsync(preinstall);
      } else {
        await JsonFile.saveAsync(
          { nodeLinker: 'isolated', virtualStoreDir: '.pnpm', virtualStoreDirMaxLength: 60 },
          `${subspace.getSubspaceTempFolderPath()}/node_modules/.modules.yaml`
        );
      }
      const beforeInstallAsync = jest.fn(async () => {
        expect(await FileSystem.readFileAsync(wanted)).toBe(installedInjectedLockfile);
        expect(await FileSystem.readFileAsync(preinstall)).toBe(installedInjectedLockfile);
        // Only a preflight keeps the previous variant until validation accepts the requested one.
        expect(await JsonFile.loadAsync(config.currentVariantJsonFilePath)).toEqual({
          variant: pnpmVersion === '9.15.9' ? 'canary' : null
        });
        if (scenario.endsWith('lockfiles')) {
          // A cache restore must not replace the requested variant's lockfile, or be changed through a link.
          for (const file of [wanted, preinstall]) {
            if (linked) {
              const cached: string = `${cacheFolder}/${path.basename(file)}`;
              await FileSystem.writeFileAsync(cached, getCachedContent(file), { ensureFolderExists: true });
              await FileSystem.deleteFileAsync(file);
              await FileSystem.createHardLinkAsync({ linkTargetPath: cached, newLinkPath: file });
            } else {
              await FileSystem.writeFileAsync(file, getCachedContent(file));
            }
          }
        }
      });
      const afterInstallAsync = jest.fn();
      const install = jest.spyOn(Utilities, 'executeCommandWithRetryAsync').mockImplementation(async () => {
        expect(await FileSystem.readFileAsync(wanted)).toBe(installedInjectedLockfile);
        expect(await FileSystem.readFileAsync(preinstall)).toBe(installedInjectedLockfile);
      });
      await createInstallManager(config, subspace, 'canary', {
        allowShrinkwrapUpdates: false,
        beforeInstallAsync,
        afterInstallAsync
      }).doInstallAsync();
      expect(beforeInstallAsync).toHaveBeenCalledTimes(1);
      expect(afterInstallAsync).toHaveBeenCalledTimes(1);
      expect(install).toHaveBeenCalled();
      expect(configQuery).not.toHaveBeenCalledWith(
        expect.objectContaining({ command: config.packageManagerToolFilename })
      );
      expect(await FileSystem.readFileAsync(wanted)).toBe(installedInjectedLockfile);
      expect(await JsonFile.loadAsync(config.currentVariantJsonFilePath)).toEqual({ variant: 'canary' });
      if (linked) {
        for (const file of [wanted, preinstall]) {
          const cached: string = `${cacheFolder}/${path.basename(file)}`;
          expect(await FileSystem.readFileAsync(cached)).toBe(getCachedContent(file));
          expect((await FileSystem.getStatisticsAsync(cached)).nlink).toBe(1);
        }
      }
    }
  );

  it.each(['10.27.0', '12.24.0'])(
    'invalidates cached success flags restored by beforeInstall if PNPM %s fails',
    async (version) => {
      const { config, subspace, flag } = await prepareVariantSwitchAsync(version);
      const linkFlag: string = `${subspace.getSubspaceTempFolderPath()}/last-link.flag`;
      jest.spyOn(Utilities, 'executeCommandWithRetryAsync').mockRejectedValue(new Error('install failed'));
      const manager = createInstallManager(config, subspace, 'canary', {
        allowShrinkwrapUpdates: false,
        beforeInstallAsync: async () => {
          await flag.createAsync();
          await JsonFile.saveAsync({}, linkFlag);
        }
      });
      await expect(manager.doInstallAsync()).rejects.toThrow('install failed');
      expect(await FileSystem.existsAsync(flag.path)).toBe(false);
      expect(await FileSystem.existsAsync(linkFlag)).toBe(false);
    }
  );

  async function prepareBridgeAsync(
    config: RushConfiguration,
    subspace: Subspace
  ): Promise<{
    bridge: string;
    sourceFile: string;
    bridgeFile: string;
  }> {
    const bridge: string = `${subspace.getSubspaceTempFolderPath()}/node_modules/.pnpm/lib@1.0.0/node_modules/lib`;
    const source: string = `${tempFolderPath}/lib`;
    const sourceFile: string = `${source}/index.js`;
    const bridgeFile: string = `${bridge}/index.js`;
    await FileSystem.ensureFolderAsync(`${source}/node_modules`);
    await FileSystem.writeFileAsync(sourceFile, 'developer source');
    // pnpm-sync bridges each file with a hard link to the linked project's file.
    await FileSystem.createHardLinkAsync({ linkTargetPath: sourceFile, newLinkPath: bridgeFile });
    const link = { linkType: 'BridgePackage', linkedPackageName: 'lib', linkedPackagePath: source };
    const links: object[] = [{ ...link, affectedPnpmVirtualStoreFolderPaths: [bridge] }];
    await JsonFile.saveAsync(
      { fileVersion: 0, linksBySubspace: { [subspace.subspaceName]: links } },
      `${config.commonTempFolder}/rush-hotlink-state.json`
    );
    return { bridge, sourceFile, bridgeFile };
  }

  it.each(['staging', 'purge'])('rolls back a %s failure before the cache restore', async (failure) => {
    const { config, subspace, flag } = await prepareVariantSwitchAsync();
    const { bridgeFile, sourceFile } = await prepareBridgeAsync(config, subspace);
    const temp = subspace.getSubspaceTempFolderPath();
    const linkFlag = `${temp}/last-link.flag`;
    const preinstall = subspace.getTempShrinkwrapPreinstallFilePath();
    await JsonFile.saveAsync({}, linkFlag);
    const staging = failure === 'staging';
    if (staging) {
      await FileSystem.ensureFolderAsync(`${preinstall}.rush-backup`);
    } else {
      jest.spyOn(HotlinkManager.prototype, 'purgeLinksAsync').mockImplementation(async () => {
        await FileSystem.deleteFileAsync(bridgeFile);
        throw new Error('partial purge');
      });
    }
    const beforeInstallAsync = jest.fn();
    const install = jest.spyOn(Utilities, 'executeCommandWithRetryAsync').mockResolvedValue(undefined);
    await expect(
      createInstallManager(config, subspace, 'canary', {
        allowShrinkwrapUpdates: false,
        beforeInstallAsync
      }).doInstallAsync()
    ).rejects.toThrow(staging ? '.rush-backup' : 'partial purge');
    expect(beforeInstallAsync).not.toHaveBeenCalled();
    expect(install).not.toHaveBeenCalled();
    expect(await FileSystem.readFileAsync(sourceFile)).toBe('developer source');
    expect(await FileSystem.existsAsync(bridgeFile)).toBe(staging);
    expect(
      HotlinkManager.loadFromRushConfiguration(config).hasAnyHotlinksInSubspace(subspace.subspaceName)
    ).toBe(true);
    expect(await FileSystem.readFileAsync(subspace.getTempShrinkwrapFilename())).toBe('wanted');
    expect(await FileSystem.readFileAsync(preinstall)).toBe('previous');
    expect(await flag.isValidAsync()).toBe(staging);
    expect(await FileSystem.existsAsync(linkFlag)).toBe(staging);
  });

  it.each([false, true])(
    'removes hard-linked bridges before a preflight cache restore (resolutionOnly=%s)',
    async (resolutionOnly) => {
      const { config, subspace, flag } = await prepareVariantSwitchAsync();
      flag.mergeFromObject({ variant: 'canary', pnpmLockfileTrackingVersion: '1' });
      await flag.createAsync();
      const { bridge, sourceFile, bridgeFile } = await prepareBridgeAsync(config, subspace);
      const install = jest.spyOn(Utilities, 'executeCommandWithRetryAsync').mockImplementation(async () => {
        expect(await FileSystem.readFileAsync(bridgeFile)).toBe('restored');
      });
      await createInstallManager(config, subspace, 'canary', {
        allowShrinkwrapUpdates: false,
        resolutionOnly,
        beforeInstallAsync: async () => {
          expect(await FileSystem.existsAsync(bridge)).toBe(false);
          // Restore the cached package at the same path, as Node's file APIs would.
          await FileSystem.writeFileAsync(bridgeFile, 'restored', { ensureFolderExists: true });
        }
      }).doInstallAsync();
      expect(install).toHaveBeenCalledTimes(1);
      expect(await FileSystem.readFileAsync(sourceFile)).toBe('developer source');
      expect(await FileSystem.readFileAsync(bridgeFile)).toBe('restored');
      expect(await FileSystem.existsAsync(flag.path)).toBe(!resolutionOnly);
      expect(
        HotlinkManager.loadFromRushConfiguration(config).hasAnyHotlinksInSubspace(subspace.subspaceName)
      ).toBe(false);
    }
  );

  it('purges hotlinks before beforeInstall when the installation has no preflight', async () => {
    const { config, subspace } = await prepareVariantSwitchAsync('8.15.9');
    const order: string[] = [];
    jest.spyOn(HotlinkManager.prototype, 'hasAnyHotlinksInSubspace').mockReturnValue(true);
    jest.spyOn(HotlinkManager.prototype, 'purgeLinksAsync').mockImplementation(async () => {
      order.push('purge');
      return true;
    });
    jest.spyOn(Utilities, 'executeCommandWithRetryAsync').mockImplementation(async () => {
      order.push('install');
    });
    await createInstallManager(config, subspace, 'canary', {
      allowShrinkwrapUpdates: false,
      beforeInstallAsync: async () => {
        order.push('hook');
      }
    }).doInstallAsync();
    expect(order).toEqual(['purge', 'hook', 'install']);
  });

  it.each(['throwing hook', 'resolution-only', 'resolution-only without cached flags'])(
    'does not restore old success flags over modules restored by a hook: %s',
    async (scenario) => {
      const resolutionOnly: boolean = scenario !== 'throwing hook';
      const { config, subspace, flag } = await prepareVariantSwitchAsync(
        resolutionOnly ? '10.27.0' : '12.24.0'
      );
      const temp: string = subspace.getSubspaceTempFolderPath();
      const linkFlag: string = `${temp}/last-link.flag`;
      await JsonFile.saveAsync({}, linkFlag);
      const install = jest.spyOn(Utilities, 'executeCommandWithRetryAsync').mockResolvedValue(undefined);
      const result: Promise<void> = createInstallManager(config, subspace, 'canary', {
        allowShrinkwrapUpdates: false,
        resolutionOnly,
        beforeInstallAsync: async () => {
          if (scenario === 'resolution-only without cached flags') {
            await FileSystem.moveAsync({
              sourcePath: `${temp}/node_modules`,
              destinationPath: `${temp}/previous-modules`
            });
            await FileSystem.ensureFolderAsync(`${temp}/node_modules`);
          } else {
            await flag.createAsync();
            await JsonFile.saveAsync({}, linkFlag);
          }
          if (!resolutionOnly) {
            throw new Error('hook failed');
          }
        }
      }).doInstallAsync();
      await (resolutionOnly ? result : expect(result).rejects.toThrow('hook failed'));
      expect(install).toHaveBeenCalledTimes(resolutionOnly ? 1 : 0);
      expect(await FileSystem.readFileAsync(subspace.getTempShrinkwrapFilename())).toBe('wanted');
      expect(await FileSystem.existsAsync(flag.path)).toBe(false);
      expect(await FileSystem.existsAsync(linkFlag)).toBe(false);
    }
  );

  it.each([true, false])(
    'invalidates both flags when a hook overwrites a nested package file (throws=%s)',
    async (throws) => {
      const { config, subspace, flag } = await prepareVariantSwitchAsync('10.27.0');
      const temp = subspace.getSubspaceTempFolderPath();
      const linkFlag = `${temp}/last-link.flag`;
      await JsonFile.saveAsync({}, linkFlag);
      const nestedFile = `${temp}/node_modules/.pnpm/foo@1.0.0/node_modules/foo/index.js`;
      await FileSystem.writeFileAsync(nestedFile, 'previous', { ensureFolderExists: true });
      jest.spyOn(Utilities, 'executeCommandWithRetryAsync').mockResolvedValue(undefined);
      const result: Promise<void> = createInstallManager(config, subspace, 'canary', {
        allowShrinkwrapUpdates: false,
        resolutionOnly: true,
        beforeInstallAsync: async () => {
          await FileSystem.writeFileAsync(nestedFile, 'modified');
          if (throws) {
            throw new Error('cache restore failed');
          }
        }
      }).doInstallAsync();
      await (throws ? expect(result).rejects.toThrow('cache restore failed') : result);
      expect(await FileSystem.readFileAsync(subspace.getTempShrinkwrapFilename())).toBe('wanted');
      expect(await FileSystem.existsAsync(flag.path)).toBe(false);
      expect(await FileSystem.existsAsync(linkFlag)).toBe(false);
    }
  );

  it('preserves a non-frozen installation when the build policy rejects a variant switch', async () => {
    const { config, subspace, flag } = await prepareVariantSwitchAsync();
    const linkFlag = `${subspace.getSubspaceTempFolderPath()}/last-link.flag`;
    await JsonFile.saveAsync({}, linkFlag);
    process.env.PNPM_CONFIG_ALLOW_BUILDS = '{}';
    const run = jest.spyOn(Utilities, 'executeCommandWithRetryAsync').mockResolvedValue(undefined);
    await expect(
      createInstallManager(config, subspace, 'canary', { allowShrinkwrapUpdates: false }).doInstallAsync()
    ).rejects.toThrow('PNPM_CONFIG_ALLOW_BUILDS');
    expect(run).not.toHaveBeenCalled();
    expect(await JsonFile.loadAsync(config.currentVariantJsonFilePath)).toEqual({ variant: null });
    expect(await FileSystem.readFileAsync(subspace.getTempShrinkwrapFilename())).toBe('wanted');
    expect(await FileSystem.readFileAsync(subspace.getTempShrinkwrapPreinstallFilePath())).toBe('previous');
    expect(await flag.isValidAsync()).toBe(true);
    expect(await FileSystem.existsAsync(linkFlag)).toBe(true);
  });

  it.each(['rejected', 'changed', 'accepted', 'rejected unfiltered', 'accepted unfiltered'])(
    'validates a frozen lockfile before publishing or cleaning the install: %s',
    async (scenario) => {
      const [outcome, unfiltered] = scenario.split(' ');
      const config = await prepareFixtureRepoAsync({ pnpmVersion: '12.15.0' });
      jest.replaceProperty(config.experimentsConfiguration, 'configuration', {
        ...config.experimentsConfiguration.configuration,
        usePnpmFrozenLockfileForRushInstall: !!unfiltered
      });
      const subspace = config.defaultSubspace;
      const temp = subspace.getSubspaceTempFolderPath();
      const wanted = subspace.getTempShrinkwrapFilename();
      const preinstall = subspace.getTempShrinkwrapPreinstallFilePath();
      const installed = `${temp}/node_modules/.pnpm/lock.yaml`;
      const linkFlag = `${temp}/last-link.flag`;
      const requested = getShrinkwrapText('catalog:');
      const variantFile = config.currentVariantJsonFilePath;
      await subspace.getRepoState().refreshStateAsync(config, subspace);
      await FileSystem.writeFileAsync(subspace.getCommittedShrinkwrapFilePath(), requested);
      await FileSystem.writeFileAsync(wanted, 'wanted');
      await FileSystem.writeFileAsync(preinstall, 'previous');
      await FileSystem.writeFileAsync(installed, 'installed', { ensureFolderExists: true });
      await JsonFile.saveAsync({ variant: 'canary' }, variantFile);
      const flag = getCommonTempFlag(config, subspace);
      flag.mergeFromObject({ variant: 'canary' });
      await flag.createAsync();
      await JsonFile.saveAsync({}, linkFlag);
      jest.spyOn(InstallHelpers, 'ensureLocalPackageManagerAsync').mockResolvedValue(undefined);
      jest.spyOn(HotlinkManager.prototype, 'hasAnyHotlinksInSubspace').mockReturnValue(true);
      const purge = jest.spyOn(HotlinkManager.prototype, 'purgeLinksAsync').mockResolvedValue(true);
      const run = jest
        .spyOn(Utilities, 'executeCommandWithRetryAsync')
        .mockImplementation(async ({ args }) => {
          if (args.includes('--lockfile-only')) {
            expect(args).not.toContain('--filter');
            expect(await FileSystem.readFileAsync(wanted)).toBe(requested);
            expect(await FileSystem.readFileAsync(installed)).toBe('installed');
            expect(await JsonFile.loadAsync(variantFile)).toEqual({ variant: 'canary' });
            expect(purge).not.toHaveBeenCalled();
            if (outcome === 'rejected') {
              throw new Error('stale manifest');
            } else if (outcome === 'changed') {
              await FileSystem.writeFileAsync(wanted, `${requested}\n`);
            }
          } else {
            expect(args.includes('--ignore-manifest-check')).toBe(!unfiltered);
            expect(args.includes('--filter')).toBe(!unfiltered);
            expect(purge).toHaveBeenCalledTimes(1);
            expect(await FileSystem.existsAsync(installed)).toBe(false);
          }
        });
      const result = createInstallManager(config, subspace, undefined, {
        allowShrinkwrapUpdates: false,
        ...(!unfiltered && {
          pnpmFilterArgumentValues: ['c'],
          selectedProjects: new Set([config.getProjectByName('c')!])
        })
      }).doInstallAsync();
      const accepted: boolean = outcome === 'accepted';
      await (accepted
        ? result
        : expect(result).rejects.toThrow(outcome === 'rejected' ? 'stale manifest' : 'lockfile changed'));
      expect(run).toHaveBeenCalledTimes(accepted ? 2 : 1);
      expect(await JsonFile.loadAsync(variantFile)).toEqual({ variant: accepted ? null : 'canary' });
      if (!accepted) {
        expect(purge).not.toHaveBeenCalled();
        expect(await FileSystem.readFileAsync(wanted)).toBe('wanted');
        expect(await FileSystem.readFileAsync(preinstall)).toBe('previous');
        expect(await FileSystem.readFileAsync(installed)).toBe('installed');
        expect(await flag.isValidAsync()).toBe(true);
        expect(await JsonFile.loadAsync(linkFlag)).toEqual({});
      }
    }
  );

  it.each(['frozen install', 'resolution-only', 'settings query'])(
    'invalidates both flags when PNPM can change config dependencies: %s',
    async (scenario) => {
      const resolutionOnly = scenario === 'resolution-only';
      const update = scenario === 'settings query';
      const { config, subspace, flag } = await prepareVariantSwitchAsync('11.29.0');
      const temp = subspace.getSubspaceTempFolderPath();
      const configFolder = `${temp}/node_modules/.pnpm-config`;
      const configFile = `${configFolder}/shared-config/package.json`;
      const wanted = subspace.getTempShrinkwrapFilename();
      const preinstall = subspace.getTempShrinkwrapPreinstallFilePath();
      const linkFlag = `${temp}/last-link.flag`;
      await JsonFile.saveAsync({}, linkFlag);
      if (!resolutionOnly) {
        await JsonFile.saveAsync({ version: '1.0.0' }, configFile, { ensureFolderExists: true });
      }
      jest.replaceProperty(config.experimentsConfiguration, 'configuration', {
        ...config.experimentsConfiguration.configuration,
        usePnpmFrozenLockfileForRushInstall: !resolutionOnly
      });
      configQuery.mockImplementation(async ({ command }) => {
        if (command !== config.packageManagerToolFilename) {
          return configResult({});
        }
        await FileSystem.deleteFolderAsync(configFolder);
        await FileSystem.writeFileAsync(wanted, 'new environment lockfile');
        return configResult({ lockfile: false });
      });
      const run = jest
        .spyOn(Utilities, 'executeCommandWithRetryAsync')
        .mockImplementation(async ({ args }) => {
          expect(args).toContain(resolutionOnly ? '--resolution-only' : '--lockfile-only');
          await JsonFile.saveAsync({ version: '2.0.0' }, configFile, { ensureFolderExists: true });
          if (!resolutionOnly) {
            throw new Error('frozen check failed');
          }
        });
      const result = createInstallManager(config, subspace, 'canary', {
        allowShrinkwrapUpdates: update,
        fullUpgrade: update,
        resolutionOnly
      }).doInstallAsync();
      await (resolutionOnly
        ? result
        : expect(result).rejects.toThrow(
            update ? 'cannot disable the shared PNPM lockfile' : 'frozen check failed'
          ));
      expect(run).toHaveBeenCalledTimes(update ? 0 : 1);
      expect(await FileSystem.readFileAsync(wanted)).toBe('wanted');
      expect(await FileSystem.readFileAsync(preinstall)).toBe('previous');
      expect(await FileSystem.existsAsync(flag.path)).toBe(false);
      expect(await FileSystem.existsAsync(linkFlag)).toBe(false);
    }
  );

  it('waits for the running installation before reporting a project impact graph failure', async () => {
    const { config, subspace, flag } = await prepareVariantSwitchAsync();
    jest.replaceProperty(config.experimentsConfiguration, 'configuration', {
      ...config.experimentsConfiguration.configuration,
      generateProjectImpactGraphDuringRushUpdate: true
    });
    const [installStarted, markStarted] = Async.getSignal();
    let installFinished: boolean = false;
    jest.spyOn(Utilities, 'executeCommandWithRetryAsync').mockImplementation(async () => {
      markStarted();
      await new Promise<void>((resolve) => setImmediate(resolve));
      installFinished = true;
    });
    jest.spyOn(ProjectImpactGraphGenerator.prototype, 'generateAsync').mockImplementation(async () => {
      await installStarted;
      throw new Error('graph write failed');
    });
    await expect(createInstallManager(config, subspace, 'canary').doInstallAsync()).rejects.toThrow(
      'graph write failed'
    );
    expect(installFinished).toBe(true);
    expect(await FileSystem.existsAsync(flag.path)).toBe(false);
  });

  it.each(['8.15.9', '12.24.0'])(
    'does not publish the new variant or replace lockfiles if the success flag cannot be cleared on PNPM %s',
    async (version) => {
      const { config, subspace, installedLockfile, flag } = await prepareVariantSwitchAsync(version);
      const preflight = version === '12.24.0';
      if (preflight) {
        await FileSystem.ensureFolderAsync(`${flag.path}.rush-backup`);
      } else {
        jest.spyOn(LastInstallFlag.prototype, 'clearAsync').mockRejectedValueOnce(new Error('flag locked'));
      }
      const manager = createInstallManager(config, subspace, 'canary', { allowShrinkwrapUpdates: false });
      await expect(manager.doInstallAsync()).rejects.toThrow(preflight ? '.rush-backup' : 'flag locked');
      expect(await flag.isValidAsync()).toBe(true);
      expect(await JsonFile.loadAsync(config.currentVariantJsonFilePath)).toEqual({ variant: null });
      expect(await FileSystem.readFileAsync(subspace.getTempShrinkwrapFilename())).toBe('wanted');
      expect(await FileSystem.readFileAsync(subspace.getTempShrinkwrapPreinstallFilePath())).toBe('previous');
      expect(await FileSystem.readFileAsync(installedLockfile)).toBe('installed');
    }
  );

  it('invalidates the previous installation before a full update can fail saving the variant', async () => {
    const { config, subspace, flag } = await prepareVariantSwitchAsync();
    const saveAsync = JsonFile.saveAsync.bind(JsonFile);
    jest.spyOn(JsonFile, 'saveAsync').mockImplementation(async (data, filename, options) => {
      if (filename === config.currentVariantJsonFilePath) {
        throw new Error('variant locked');
      }
      return saveAsync(data, filename, options);
    });
    const manager: TestWorkspaceInstallManager = createInstallManager(config, subspace, 'canary', {
      fullUpgrade: true
    });

    await expect(manager.doInstallAsync()).rejects.toThrow('variant locked');
    expect(await FileSystem.existsAsync(flag.path)).toBe(false);
  });

  it.each([
    'install',
    'update --full',
    'install with cached modules restored by a hook',
    'PNPM 10 private links',
    'missing marker with PNPM 10 private links',
    'restored PNPM 10 private links',
    'restored PNPM 10 private links with a stale global flag'
  ])(
    'preserves the previous installation when PNPM 12 refuses an external store resize during %s',
    async (command) => {
      const { config, subspace, installedLockfile, flag } = await prepareVariantSwitchAsync();
      const temp: string = subspace.getSubspaceTempFolderPath();
      const privateLinks = command.includes('private links');
      const missingMarker = command.startsWith('missing marker');
      const store: string = privateLinks ? `${temp}/store/links` : `${temp}/external`;
      await FileSystem.ensureFolderAsync(`${store}/old-package`);
      // PNPM 12's read-only layout query does not bootstrap config dependencies.
      await FileSystem.ensureFolderAsync(`${temp}/node_modules/.pnpm-config/shared-config`);
      const restoreModules: boolean = command.includes('restored');
      const writeManifestAsync = async (): Promise<void> => {
        await JsonFile.saveAsync(
          {
            nodeLinker: 'isolated',
            virtualStoreDir: store,
            virtualStoreDirMaxLength: 60,
            ...(privateLinks && { packageManager: 'pnpm@10.27.0', storeDir: `${temp}/store` })
          },
          `${temp}/node_modules/.modules.yaml`
        );
      };
      if (privateLinks) {
        flag.mergeFromObject({ packageManagerVersion: '10.27.0' });
        await flag.createAsync();
      }
      if (!restoreModules) {
        await writeManifestAsync();
      }
      const previousFlag: string = await FileSystem.readFileAsync(flag.path);
      if (missingMarker) {
        await FileSystem.deleteFileAsync(flag.path);
      }
      const install = jest.spyOn(Utilities, 'executeCommandWithRetryAsync').mockResolvedValue(undefined);
      const fullUpgrade: boolean = command === 'update --full' || (privateLinks && !restoreModules);
      const settings: Record<string, unknown> = {
        virtualStoreDir: store,
        virtualStoreDirMaxLength: fullUpgrade ? 120 : 60,
        enableGlobalVirtualStore: false
      };
      configQuery.mockImplementation(async ({ args }) =>
        args[1] === 'get' ? JSON.stringify(settings[args[3]]) : configResult({})
      );
      const manager: TestWorkspaceInstallManager = createInstallManager(config, subspace, 'canary', {
        allowShrinkwrapUpdates: fullUpgrade,
        fullUpgrade,
        beforeInstallAsync: fullUpgrade
          ? undefined
          : async () => {
              if (restoreModules) {
                await writeManifestAsync();
              }
              if (command.endsWith('stale global flag')) {
                // A flag from another PNPM version doesn't describe the restored layout.
                await JsonFile.saveAsync(
                  {
                    packageManager: 'pnpm',
                    packageManagerVersion: '10.26.0',
                    pnpmGlobalVirtualStore: true
                  },
                  flag.path
                );
              }
              expect(await JsonFile.loadAsync(config.currentVariantJsonFilePath)).toEqual({
                variant: null
              });
              expect(await FileSystem.readFileAsync(subspace.getTempShrinkwrapFilename())).toBe(
                installedInjectedLockfile
              );
              settings.virtualStoreDirMaxLength = 120;
            }
      });

      await expect(manager.doInstallAsync()).rejects.toThrow('virtualStoreDirMaxLength from 60 to 120');
      expect(install).not.toHaveBeenCalled();
      expect(await JsonFile.loadAsync(config.currentVariantJsonFilePath)).toEqual({ variant: null });
      if (!fullUpgrade || missingMarker) {
        expect(await FileSystem.existsAsync(flag.path)).toBe(false);
      } else {
        expect(await FileSystem.readFileAsync(flag.path)).toBe(previousFlag);
      }
      expect(await FileSystem.readFileAsync(subspace.getTempShrinkwrapFilename())).toBe('wanted');
      expect(await FileSystem.readFileAsync(subspace.getTempShrinkwrapPreinstallFilePath())).toBe('previous');
      expect(await FileSystem.readFileAsync(installedLockfile)).toBe('installed');
    }
  );

  it.each([
    { replace: true, restoredLength: 120, allowed: true },
    { replace: true, restoredLength: 60, allowed: false },
    { replace: false, restoredLength: 120, allowed: false }
  ])(
    'validates the directory still at the external store path after a hook: %j',
    async ({ replace, restoredLength, allowed }) => {
      const { config, subspace } = await prepareVariantSwitchAsync();
      const temp = subspace.getSubspaceTempFolderPath();
      const store = `${temp}/external`;
      const writeManifestAsync = async (virtualStoreDirMaxLength: number): Promise<void> => {
        await JsonFile.saveAsync(
          { nodeLinker: 'isolated', virtualStoreDir: store, virtualStoreDirMaxLength },
          `${temp}/node_modules/.modules.yaml`
        );
      };
      await FileSystem.ensureFolderAsync(`${store}/old-package`);
      await writeManifestAsync(60);
      const settings: Record<string, unknown> = {
        virtualStoreDir: store,
        virtualStoreDirMaxLength: 120,
        enableGlobalVirtualStore: false
      };
      configQuery.mockImplementation(async ({ args }) => JSON.stringify(settings[args[3]]));
      const install = jest.spyOn(Utilities, 'executeCommandWithRetryAsync').mockResolvedValue(undefined);
      const result = createInstallManager(config, subspace, 'canary', {
        allowShrinkwrapUpdates: false,
        beforeInstallAsync: async () => {
          if (replace) {
            await FileSystem.moveAsync({ sourcePath: store, destinationPath: `${store}.old` });
          }
          await FileSystem.ensureFolderAsync(`${store}/cached-package`);
          await writeManifestAsync(restoredLength);
        }
      }).doInstallAsync();
      await (allowed ? result : expect(result).rejects.toThrow('virtualStoreDirMaxLength from 60 to 120'));
      expect(install).toHaveBeenCalledTimes(allowed ? 1 : 0);
    }
  );

  it('uses the PNPM 10 global store flag restored by a hook without leaving it on disk', async () => {
    const { config, subspace, flag } = await prepareVariantSwitchAsync();
    const temp = subspace.getSubspaceTempFolderPath();
    const store = `${temp}/store/links`;
    await FileSystem.ensureFolderAsync(`${store}/cached-package`);
    const settings: Record<string, unknown> = {
      virtualStoreDir: store,
      virtualStoreDirMaxLength: 120,
      enableGlobalVirtualStore: false
    };
    configQuery.mockImplementation(async ({ args }) => JSON.stringify(settings[args[3]]));
    const install = jest.spyOn(Utilities, 'executeCommandWithRetryAsync').mockImplementation(async () => {
      expect(await FileSystem.existsAsync(flag.path)).toBe(false);
    });
    await createInstallManager(config, subspace, 'canary', {
      allowShrinkwrapUpdates: false,
      beforeInstallAsync: async () => {
        await JsonFile.saveAsync(
          {
            packageManager: 'pnpm@10.27.0',
            nodeLinker: 'isolated',
            storeDir: `${temp}/store`,
            virtualStoreDir: store,
            virtualStoreDirMaxLength: 60
          },
          `${temp}/node_modules/.modules.yaml`
        );
        flag.mergeFromObject({ packageManagerVersion: '10.27.0', pnpmGlobalVirtualStore: true });
        await flag.createAsync();
      }
    }).doInstallAsync();
    expect(install).toHaveBeenCalledTimes(1);
    expect(await flag.tryLoadStateAsync()).toMatchObject({ packageManagerVersion: '12.24.0' });
  });

  it('keeps the installed packages, variant and build inputs after resolving another variant', async () => {
    const { config, subspace, installedLockfile } = await prepareInstalledSubspaceAsync();
    const project = config.getProjectByName('catalog-consumer')!;
    const fingerprint: string = `${project.projectRushTempFolder}/shrinkwrap-deps.json`;
    const syncFile: string = `${project.projectFolder}/node_modules/.pnpm-sync.json`;
    await FileSystem.writeFileAsync(fingerprint, 'default dependencies', { ensureFolderExists: true });
    await JsonFile.saveAsync({ version: 'previous' }, syncFile, { ensureFolderExists: true });
    jest.replaceProperty(config.experimentsConfiguration, 'configuration', {
      ...config.experimentsConfiguration.configuration,
      usePnpmSyncForInjectedDependencies: true
    });
    await subspace.getRepoState().refreshStateAsync(config, subspace, 'canary');
    await FileSystem.writeFileAsync(
      subspace.getCommittedShrinkwrapFilePath('canary'),
      installedInjectedLockfile
    );
    const install = jest.spyOn(Utilities, 'executeCommandWithRetryAsync').mockResolvedValue(undefined);
    const afterInstallAsync = jest.fn();

    // Without a success marker, a real installation would start from a clean node_modules folder.
    await createInstallManager(config, subspace, 'canary', {
      allowShrinkwrapUpdates: false,
      resolutionOnly: true,
      afterInstallAsync
    }).doInstallAsync();

    expect(install).toHaveBeenCalledTimes(1);
    expect(install.mock.calls[0][0].args).toContain('--resolution-only');
    expect(afterInstallAsync).not.toHaveBeenCalled();
    expect(await FileSystem.readFileAsync(subspace.getTempShrinkwrapFilename())).toBe('wanted');
    expect(await FileSystem.existsAsync(subspace.getTempShrinkwrapPreinstallFilePath())).toBe(false);
    expect(await FileSystem.readFileAsync(installedLockfile)).toBe('installed');
    expect(await FileSystem.readFileAsync(fingerprint)).toBe('default dependencies');
    expect(await JsonFile.loadAsync(syncFile)).toEqual({ version: 'previous' });
    const temp: string = subspace.getSubspaceTempFolderPath();
    expect(await FileSystem.existsAsync(`${temp}/last-link.flag`)).toBe(false);
    expect(await JsonFile.loadAsync(config.currentVariantJsonFilePath)).toEqual({ variant: null });
    expect(await FileSystem.existsAsync(`${temp}/last-install.flag`)).toBe(false);
  });

  it.each(['success', 'failure'])(
    'restores the installed lockfiles after resolution-only %s for a different variant',
    async (outcome) => {
      const { config, subspace, flag } = await prepareVariantSwitchAsync('10.27.0');
      const wanted: string = subspace.getTempShrinkwrapFilename();
      const preinstall: string = subspace.getTempShrinkwrapPreinstallFilePath();
      const linkFlag: string = `${subspace.getSubspaceTempFolderPath()}/last-link.flag`;
      const pnpmfileSettings: string = `${subspace.getSubspaceTempFolderPath()}/pnpmfileSettings.json`;
      await JsonFile.saveAsync({}, linkFlag);
      await FileSystem.writeFileAsync(pnpmfileSettings, '{ "installed": "default" }');
      jest.spyOn(Utilities, 'executeCommandWithRetryAsync').mockImplementation(async () => {
        expect(await FileSystem.existsAsync(flag.path)).toBe(false);
        expect(await FileSystem.existsAsync(linkFlag)).toBe(false);
        expect(await FileSystem.readFileAsync(wanted)).toBe(installedInjectedLockfile);
        expect(await FileSystem.readFileAsync(preinstall)).toBe(installedInjectedLockfile);
        expect(await JsonFile.loadAsync(pnpmfileSettings)).not.toHaveProperty('installed');
        await FileSystem.writeFileAsync(wanted, 'diagnostic resolution');
        if (outcome === 'failure') {
          throw new Error('resolution failed');
        }
      });
      const resolution: Promise<void> = createInstallManager(config, subspace, 'canary', {
        allowShrinkwrapUpdates: false,
        resolutionOnly: true
      }).doInstallAsync();
      await (outcome === 'failure' ? expect(resolution).rejects.toThrow('resolution failed') : resolution);
      expect(await FileSystem.readFileAsync(wanted)).toBe('wanted');
      expect(await FileSystem.readFileAsync(preinstall)).toBe('previous');
      expect(await FileSystem.readFileAsync(pnpmfileSettings)).toBe('{ "installed": "default" }');
      expect(await flag.isValidAsync()).toBe(true);
      expect(await JsonFile.loadAsync(linkFlag)).toEqual({});
    }
  );

  it.each(['failed', 'succeeded'])(
    'reports an incomplete rollback without restoring success flags after the hook %s',
    async (outcome) => {
      const { config, subspace, flag } = await prepareVariantSwitchAsync('10.27.0');
      const wanted: string = subspace.getTempShrinkwrapFilename();
      const linkFlag: string = `${subspace.getSubspaceTempFolderPath()}/last-link.flag`;
      await JsonFile.saveAsync({}, linkFlag);
      // A directory at the destination prevents rollback on Windows and POSIX.
      const obstructAsync = async (): Promise<void> => {
        await FileSystem.deleteFileAsync(wanted);
        await FileSystem.ensureFolderAsync(wanted);
      };
      const install = jest.spyOn(Utilities, 'executeCommandWithRetryAsync').mockResolvedValue(undefined);
      if (outcome === 'succeeded') {
        install.mockImplementationOnce(obstructAsync);
      }
      const terminalProvider: StringBufferTerminalProvider = new StringBufferTerminalProvider();
      const resolution: Promise<void> = createInstallManager(config, subspace, 'canary', {
        allowShrinkwrapUpdates: false,
        resolutionOnly: true,
        terminal: new Terminal(terminalProvider),
        beforeInstallAsync: async () => {
          if (outcome === 'failed') {
            await obstructAsync();
            throw new Error('hook failed');
          }
        }
      }).doInstallAsync();
      await expect(resolution).rejects.toThrow(outcome === 'failed' ? 'hook failed' : AlreadyReportedError);
      expect(terminalProvider.getErrorOutput()).toContain(path.resolve(wanted));
      expect(terminalProvider.getErrorOutput()).toContain('Run "rush install --purge"');
      expect(await FileSystem.existsAsync(flag.path)).toBe(false);
      expect(await FileSystem.existsAsync(linkFlag)).toBe(false);
      await FileSystem.deleteFolderAsync(wanted);
      await createInstallManager(config, subspace, 'canary', {
        allowShrinkwrapUpdates: false
      }).doInstallAsync();
      expect(install).toHaveBeenCalledTimes(outcome === 'failed' ? 1 : 2);
      expect(await FileSystem.existsAsync(flag.path)).toBe(true);
      expect(await FileSystem.readFileAsync(wanted)).toBe(installedInjectedLockfile);
    }
  );

  it.each(['before', 'during'])(
    'preserves the installed variant and lockfiles when writes are disabled %s the full update hook',
    async (when) => {
      const { config, subspace, installedLockfile } = await prepareInstalledSubspaceAsync();
      const preinstall: string = subspace.getTempShrinkwrapPreinstallFilePath();
      await FileSystem.writeFileAsync(preinstall, 'previous');
      jest.spyOn(HotlinkManager.prototype, 'hasAnyHotlinksInSubspace').mockReturnValue(true);
      const purge = jest.spyOn(HotlinkManager.prototype, 'purgeLinksAsync').mockResolvedValue(true);
      if (when === 'before') {
        configQuery.mockResolvedValue(configResult({ lockfile: false }));
      }
      const beforeInstallAsync = jest.fn(async () => {
        const wanted: string = subspace.getTempShrinkwrapFilename();
        expect(await FileSystem.existsAsync(wanted)).toBe(false);
        expect(await FileSystem.readFileAsync(preinstall)).toBe('previous');
        // A cache restore can bring back both lockfiles, but the update must still resolve from scratch.
        await FileSystem.writeFileAsync(wanted, 'cached wanted');
        await FileSystem.writeFileAsync(preinstall, 'cached preinstall');
        configQuery.mockImplementation(async () => {
          expect(await FileSystem.existsAsync(wanted)).toBe(false);
          return configResult({ lockfile: false });
        });
      });

      await expect(
        createInstallManager(config, subspace, 'canary', {
          fullUpgrade: true,
          beforeInstallAsync
        }).doInstallAsync()
      ).rejects.toThrow('cannot disable the shared PNPM lockfile');

      expect(beforeInstallAsync).toHaveBeenCalledTimes(when === 'before' ? 0 : 1);
      expect(purge).toHaveBeenCalledTimes(when === 'before' ? 0 : 1);
      expect(await config.getCurrentlyInstalledVariantAsync()).toBeUndefined();
      expect(await JsonFile.loadAsync(config.currentVariantJsonFilePath)).toEqual({ variant: null });
      expect(await FileSystem.readFileAsync(subspace.getTempShrinkwrapFilename())).toBe('wanted');
      expect(await FileSystem.readFileAsync(preinstall)).toBe('previous');
      expect(await FileSystem.readFileAsync(installedLockfile)).toBe('installed');
    }
  );

  it.each([
    ['with', '10.12.1'],
    ['with', '11.29.0'],
    ['without', '8.15.9']
  ])(
    'resolves a full update from scratch after beforeInstall restores cached lockfiles %s a preflight (PNPM %s)',
    async (description, pnpmVersion) => {
      const { config, subspace, installedLockfile } = await prepareInstalledSubspaceAsync(pnpmVersion);
      const wanted: string = subspace.getTempShrinkwrapFilename();
      const preinstall: string = subspace.getTempShrinkwrapPreinstallFilePath();
      await FileSystem.writeFileAsync(preinstall, 'previous');
      // PNPM 11 validates the configuration document of a lockfile visible to the settings query.
      configQuery.mockImplementation(async () => {
        expect(await FileSystem.existsAsync(wanted)).toBe(false);
        return configResult({});
      });
      const install = jest.spyOn(Utilities, 'executeCommandWithRetryAsync').mockImplementation(async () => {
        expect(await FileSystem.existsAsync(wanted)).toBe(false);
        expect(await FileSystem.existsAsync(installedLockfile)).toBe(false);
        expect(await FileSystem.readFileAsync(preinstall)).toBe('cached preinstall');
        await FileSystem.writeFileAsync(wanted, installedInjectedLockfile);
      });
      await createInstallManager(config, subspace, 'canary', {
        fullUpgrade: true,
        beforeInstallAsync: async () => {
          expect(await FileSystem.readFileAsync(preinstall)).toBe('previous');
          await FileSystem.writeFileAsync(wanted, 'cached wanted');
          await FileSystem.writeFileAsync(preinstall, 'cached preinstall');
          await FileSystem.writeFileAsync(installedLockfile, 'cached installed');
          if (pnpmVersion === '11.29.0') {
            configQuery.mockImplementation(async () => {
              expect(await FileSystem.existsAsync(wanted)).toBe(false);
              await FileSystem.writeFileAsync(wanted, 'config dependency lockfile');
              return configResult({});
            });
          }
        }
      }).doInstallAsync();
      expect(install).toHaveBeenCalledTimes(1);
      expect(await FileSystem.existsAsync(`${wanted}.rush-backup`)).toBe(false);
      expect(await FileSystem.existsAsync(`${preinstall}.rush-backup`)).toBe(false);
    }
  );

  const lockedGraph: string = '{ cfg: { specifier: 1.0.0, version: 1.0.0 } }';
  it.each([
    {
      pnpmVersion: '11.29.0',
      change: 'none',
      requested: { cfg: '1.0.0' },
      locked: lockedGraph,
      stale: false
    },
    {
      pnpmVersion: '11.29.0',
      change: 'pinned integrity',
      requested: { cfg: '1.0.0+sha512-YQ==' },
      locked: lockedGraph,
      stale: false
    },
    {
      pnpmVersion: '11.29.0',
      change: 'changed',
      requested: { cfg: '2.0.0' },
      locked: lockedGraph,
      stale: true
    },
    {
      pnpmVersion: '11.29.0',
      change: 'added',
      requested: { cfg: '1.0.0', other: '1.0.0' },
      locked: lockedGraph,
      stale: true
    },
    { pnpmVersion: '11.29.0', change: 'removed', requested: undefined, locked: lockedGraph, stale: true },
    { pnpmVersion: '11.29.0', change: 'removal recorded', requested: undefined, locked: '{}', stale: false },
    {
      pnpmVersion: '11.29.0',
      change: 'added after removal',
      requested: { cfg: '1.0.0' },
      locked: '{}',
      stale: true
    },
    // A lockfile without the configuration document isn't compared.
    {
      pnpmVersion: '11.29.0',
      change: 'no document',
      requested: { cfg: '1.0.0' },
      locked: undefined,
      stale: false
    },
    {
      pnpmVersion: '12.24.0',
      change: 'changed',
      requested: { cfg: '2.0.0' },
      locked: lockedGraph,
      stale: true
    },
    { pnpmVersion: '12.24.0', change: 'included', requested: undefined, locked: lockedGraph, stale: false },
    {
      pnpmVersion: '12.24.0',
      change: 'included, changed',
      included: { cfg: '2.0.0' },
      requested: undefined,
      locked: lockedGraph,
      stale: true
    },
    // PNPM keeps a range's resolution when a pin with the same version and integrity replaces the range.
    {
      pnpmVersion: '11.29.0',
      change: 'pinned resolved range',
      requested: { cfg: '1.0.0+sha512-YQ==' },
      locked: '{ cfg: { specifier: ^1.0.0, version: 1.0.0 } }',
      stale: false
    },
    {
      pnpmVersion: '12.24.0',
      change: 'pinned resolved range',
      requested: { cfg: '1.0.0+sha512-YQ==' },
      locked: '{ cfg: { specifier: ^1.0.0, version: 1.0.0 } }',
      stale: false
    },
    // PNPM rejects a pinned integrity that differs from the locked resolution, even for the same version.
    {
      pnpmVersion: '11.29.0',
      change: 'pinned integrity, changed',
      requested: { cfg: '2.0.0+sha512-Yg==' },
      locked: lockedGraph,
      stale: true,
      retargeted: true
    },
    {
      pnpmVersion: '11.29.0',
      change: 'checksum',
      requested: { cfg: '1.0.0+sha512-Yg==' },
      locked: lockedGraph,
      stale: true,
      retargeted: true
    },
    {
      pnpmVersion: '12.24.0',
      change: 'tarball checksum',
      requested: { cfg: { tarball: 'https://example.test/cfg.tgz', integrity: '1.0.0+sha512-Yg==' } },
      locked: lockedGraph,
      stale: true,
      retargeted: true
    },
    {
      pnpmVersion: '11.29.0',
      change: 'tarball',
      requested: { cfg: { tarball: 'https://example.test/cfg.tgz', integrity: '1.0.0+sha512-YQ==' } },
      locked: lockedGraph,
      stale: false
    },
    {
      pnpmVersion: '11.29.0',
      change: 'retargeted tarball',
      requested: { cfg: { tarball: 'https://example.test/cfg.tgz', integrity: '2.0.0+sha512-YQ==' } },
      locked: lockedGraph,
      stale: true,
      retargeted: true
    },
    {
      pnpmVersion: '12.24.0',
      change: 'retargeted tarball',
      requested: { cfg: { tarball: 'https://example.test/cfg.tgz', integrity: '2.0.0+sha512-YQ==' } },
      locked: lockedGraph,
      stale: true,
      retargeted: true
    }
  ])(
    'compares PNPM $pnpmVersion configuration dependencies with the lockfile ($change)',
    async ({ pnpmVersion, change, included, requested, locked, stale, retargeted }) => {
      const config: RushConfiguration = await prepareFixtureRepoAsync({
        pnpmVersion,
        workspaceSettings: change.startsWith('included')
          ? { include: { './shared.yaml': ['configDependencies'] } }
          : { ...(requested && { configDependencies: requested }) }
      });
      const subspace: Subspace = config.defaultSubspace;
      await JsonFile.saveAsync(
        { configDependencies: included ?? { cfg: '1.0.0' } },
        `${subspace.getSubspaceTempFolderPath()}/shared.yaml`
      );
      const { packageJsonEditor } = config.getProjectByName('a')!;
      packageJsonEditor.addOrUpdateDependency('react', '18.3.1', DependencyType.Regular);
      await packageJsonEditor.saveIfModifiedAsync();
      await subspace.getPnpmOptions()!.updateGlobalCatalogsAsync(undefined);
      await subspace.getRepoState().refreshStateAsync(config, subspace);
      const environment: string =
        locked === undefined
          ? ''
          : `---\nlockfileVersion: '9.0'\nimporters:\n  .:\n    configDependencies: ${locked}\n` +
            'packages:\n  cfg@1.0.0:\n    resolution: {integrity: sha512-YQ==}\n---\n';
      const lockfile: PnpmShrinkwrapFile = await PnpmShrinkwrapFile.loadFromStringAsync(
        environment + getShrinkwrapText('18.3.1'),
        { subspaceHasNoProjects: false }
      );

      await expect(
        createInstallManager(config).prepareCommonTempForTestAsync(subspace, lockfile)
      ).resolves.toEqual(
        stale
          ? {
              shrinkwrapIsUpToDate: false,
              shrinkwrapWarnings: [
                'The configDependencies setting does not match the current shrinkwrap.',
                ...(retargeted
                  ? [
                      'A configDependencies entry pins an integrity that the shrinkwrap does not record. ' +
                        'If PNPM rejects it, run "rush update --full".'
                    ]
                  : [])
              ]
            }
          : { shrinkwrapIsUpToDate: true, shrinkwrapWarnings: [] }
      );
      if (retargeted) {
        // PNPM rejects the new integrity until a full update discards the locked resolution.
        await FileSystem.writeFileAsync(
          subspace.getCommittedShrinkwrapFilePath(),
          environment + getShrinkwrapText('18.3.1')
        );
        jest.spyOn(InstallHelpers, 'ensureLocalPackageManagerAsync').mockResolvedValue(undefined);
        const terminalProvider: StringBufferTerminalProvider = new StringBufferTerminalProvider();
        await expect(
          createInstallManager(config, subspace, undefined, {
            allowShrinkwrapUpdates: false,
            checkOnly: true,
            terminal: new Terminal(terminalProvider)
          }).doInstallAsync()
        ).rejects.toThrow(AlreadyReportedError);
        expect(terminalProvider.getErrorOutput()).toContain('You need to run "rush update --full".');
      }
    }
  );

  it.each([
    { command: 'update', added: true, saved: true },
    { command: 'update', added: false, saved: false },
    { command: 'install', added: true, saved: false }
  ])(
    'saves the configuration document PNPM 11 adds to a lockfile without one ($command, added: $added)',
    async ({ command, added, saved }) => {
      const config: RushConfiguration = await prepareFixtureRepoAsync({
        pnpmVersion: '11.29.0',
        workspaceSettings: { configDependencies: { cfg: '1.0.0' } }
      });
      const subspace: Subspace = config.defaultSubspace;
      const { packageJsonEditor } = config.getProjectByName('a')!;
      packageJsonEditor.addOrUpdateDependency('react', '18.3.1', DependencyType.Regular);
      await packageJsonEditor.saveIfModifiedAsync();
      await subspace.getPnpmOptions()!.updateGlobalCatalogsAsync(undefined);
      await subspace.getRepoState().refreshStateAsync(config, subspace);
      const committed: string = getShrinkwrapText('18.3.1');
      await FileSystem.writeFileAsync(subspace.getCommittedShrinkwrapFilePath(), committed);
      const installed: string = `---\nlockfileVersion: '9.0'\nimporters:\n  .:\n    configDependencies: ${lockedGraph}\n---\n${committed}`;
      jest.spyOn(InstallHelpers, 'ensureLocalPackageManagerAsync').mockResolvedValue(undefined);
      const install = jest.spyOn(Utilities, 'executeCommandWithRetryAsync').mockImplementation(async () => {
        if (added) {
          await FileSystem.writeFileAsync(subspace.getTempShrinkwrapFilename(), installed);
        }
      });

      await createInstallManager(config, subspace, undefined, {
        allowShrinkwrapUpdates: command === 'update'
      }).doInstallAsync();
      expect(install).toHaveBeenCalledTimes(1);
      expect(await FileSystem.readFileAsync(subspace.getCommittedShrinkwrapFilePath())).toBe(
        saved ? installed : committed
      );
    }
  );

  it('saves the configuration document after a warm install, then skips the next update', async () => {
    const config: RushConfiguration = await prepareFixtureRepoAsync({
      pnpmVersion: '11.29.0',
      workspaceSettings: { configDependencies: { cfg: '1.0.0' } }
    });
    const subspace: Subspace = config.defaultSubspace;
    const { packageJsonEditor } = config.getProjectByName('a')!;
    packageJsonEditor.addOrUpdateDependency('react', '18.3.1', DependencyType.Regular);
    await packageJsonEditor.saveIfModifiedAsync();
    await subspace.getPnpmOptions()!.updateGlobalCatalogsAsync(undefined);
    await subspace.getRepoState().refreshStateAsync(config, subspace);
    const committed: string = getShrinkwrapText('18.3.1');
    await FileSystem.writeFileAsync(subspace.getCommittedShrinkwrapFilePath(), committed);
    const installed: string = `---\nlockfileVersion: '9.0'\nimporters:\n  .:\n    configDependencies: ${lockedGraph}\n---\n${committed}`;
    jest.spyOn(InstallHelpers, 'ensureLocalPackageManagerAsync').mockResolvedValue(undefined);
    const install = jest.spyOn(Utilities, 'executeCommandWithRetryAsync').mockImplementation(async () => {
      await FileSystem.writeFileAsync(subspace.getTempShrinkwrapFilename(), installed);
      await JsonFile.saveAsync(
        { name: 'cfg', version: '1.0.0' },
        `${subspace.getSubspaceTempFolderPath()}/node_modules/.pnpm-config/cfg/package.json`,
        { ensureFolderExists: true }
      );
    });
    const runAsync = (allowShrinkwrapUpdates: boolean): Promise<void> =>
      createInstallManager(config, subspace, undefined, { allowShrinkwrapUpdates }).doInstallAsync();
    const readCommittedAsync = (): Promise<string> =>
      FileSystem.readFileAsync(subspace.getCommittedShrinkwrapFilePath());

    await runAsync(false);
    await runAsync(false);
    expect(install).toHaveBeenCalledTimes(1);
    expect(await readCommittedAsync()).toBe(committed);

    // The warm installation is current, but only PNPM can add the document to the lockfile again.
    await runAsync(true);
    expect(install).toHaveBeenCalledTimes(2);
    expect(await readCommittedAsync()).toBe(installed);

    await runAsync(true);
    expect(install).toHaveBeenCalledTimes(2);
    expect(await readCommittedAsync()).toBe(installed);
  });

  describe('with a pnpmfile that loads a configuration dependency', () => {
    const hookSource: string = `exports.readPackage = async (pkg) => {
  if (pkg.name === 'a' && process.env.CONFIG_HOOK === 'link') pkg.dependencies.b = 'link:../b';
  if (pkg.name === 'b' && process.env.CONFIG_HOOK === 'outdated') pkg.dependencies.foo = '~2.0.0';
  return pkg;
};`;

    async function prepareConfigHookAsync(
      pnpmVersion: string,
      installedVersion?: string,
      workspaceSettings: Record<string, unknown> = {
        configDependencies: { 'hook-config': '1.0.0+sha512-YQ==' }
      },
      environmentVariables?: IConfigurationEnvironment
    ): Promise<{
      config: RushConfiguration;
      subspace: Subspace;
      configDependencyFolder: string;
      installConfigDependencyAsync: () => Promise<void>;
    }> {
      const config: RushConfiguration = await prepareFixtureRepoAsync({
        pnpmVersion,
        workspaceSettings,
        environmentVariables
      });
      const subspace: Subspace = config.defaultSubspace;
      const folder: string = `${subspace.getSubspaceTempFolderPath()}/node_modules/.pnpm-config/hook-config`;
      const writeConfigDependencyAsync = async (version: string): Promise<void> => {
        await JsonFile.saveAsync({ name: 'hook-config', version }, `${folder}/package.json`, {
          ensureFolderExists: true
        });
        await FileSystem.writeFileAsync(`${folder}/index.js`, hookSource);
      };
      await FileSystem.writeFileAsync(
        subspace.getPnpmfilePath(undefined),
        `module.exports = { hooks: require(${JSON.stringify(folder)}) };`
      );
      await subspace.getRepoState().refreshStateAsync(config, subspace);
      await FileSystem.writeFileAsync(
        subspace.getCommittedShrinkwrapFilePath(),
        getShrinkwrapText('catalog:')
      );
      if (installedVersion) {
        await writeConfigDependencyAsync(installedVersion);
      }
      jest.spyOn(InstallHelpers, 'ensureLocalPackageManagerAsync').mockResolvedValue(undefined);
      return {
        config,
        subspace,
        configDependencyFolder: folder,
        installConfigDependencyAsync: () => writeConfigDependencyAsync('1.0.0')
      };
    }

    it.each([
      ['install', undefined],
      ['install', 'outdated'],
      ['install', 'link'],
      ['update --full', undefined],
      ['update --full', 'link']
    ] as const)('applies the hook after PNPM installs it: %s (%s)', async (command, hook) => {
      const { config, subspace, installConfigDependencyAsync } = await prepareConfigHookAsync('12.24.0');
      if (hook) {
        process.env.CONFIG_HOOK = hook;
      }
      const update: boolean = command !== 'install';
      const committed: string = getShrinkwrapText('catalog:');
      const install = jest.spyOn(Utilities, 'executeCommandWithRetryAsync').mockImplementation(async () => {
        await installConfigDependencyAsync();
        if (update) {
          await FileSystem.writeFileAsync(subspace.getTempShrinkwrapFilename(), `${committed}\n`);
        }
      });
      const log = jest.spyOn(console, 'log').mockImplementation(() => undefined);
      const terminalProvider: StringBufferTerminalProvider = new StringBufferTerminalProvider();
      const result: Promise<void> = createInstallManager(config, subspace, undefined, {
        allowShrinkwrapUpdates: update,
        fullUpgrade: update,
        terminal: new Terminal(terminalProvider)
      }).doInstallAsync();

      if (hook) {
        await expect(result).rejects.toThrow(AlreadyReportedError);
      } else {
        await result;
      }
      expect(install).toHaveBeenCalledTimes(1);
      if (hook === 'link') {
        expect(log).toHaveBeenCalledWith(expect.stringContaining('"a" links to the Rush project "b"'));
      } else if (hook === 'outdated') {
        expect(terminalProvider.getOutput()).toContain('Dependencies of project "b" do not match');
        expect(terminalProvider.getErrorOutput()).toContain('is out of date. You need to run "rush update"');
      }
      expect(await FileSystem.existsAsync(getCommonTempFlag(config, subspace).path)).toBe(!hook);
      expect(await FileSystem.readFileAsync(subspace.getCommittedShrinkwrapFilePath())).toBe(
        update && !hook ? `${committed}\n` : committed
      );
    });

    it.each([
      ['install', '12.24.0'],
      ['update', '12.24.0'],
      // PNPM added this hook in 10.8.
      ['install', '10.7.0']
    ])(
      'rejects an updateConfig hook found after PNPM installs the configuration dependencies: %s (PNPM %s)',
      async (command, pnpmVersion) => {
        const { config, subspace, installConfigDependencyAsync } = await prepareConfigHookAsync(pnpmVersion);
        const supported: boolean = pnpmVersion !== '10.7.0';
        const update: boolean = command === 'update';
        const committed: string = getShrinkwrapText('catalog:');
        const install = jest.spyOn(Utilities, 'executeCommandWithRetryAsync').mockImplementation(async () => {
          await installConfigDependencyAsync();
          // PNPM may write the lockfile with settings that an "updateConfig" hook changed.
          await FileSystem.writeFileAsync(subspace.getTempShrinkwrapFilename(), `${committed}\n`);
        });
        const transform: typeof PnpmfileConfiguration.prototype.transformInWorkerAsync =
          PnpmfileConfiguration.prototype.transformInWorkerAsync;
        // Only the hooks that load after PNPM installs their dependency reveal the hook.
        jest
          .spyOn(PnpmfileConfiguration.prototype, 'transformInWorkerAsync')
          .mockImplementation(async function (
            this: PnpmfileConfiguration,
            ...args: Parameters<typeof transform>
          ) {
            return { ...(await transform.apply(this, args)), updateConfig: true };
          });
        const result: Promise<void> = createInstallManager(config, subspace, undefined, {
          allowShrinkwrapUpdates: update,
          fullUpgrade: update
        }).doInstallAsync();
        if (supported) {
          await expect(result).rejects.toThrow('defines an "updateConfig" hook');
        } else {
          await result;
        }
        expect(install).toHaveBeenCalledTimes(1);
        expect(await FileSystem.existsAsync(getCommonTempFlag(config, subspace).path)).toBe(!supported);
        expect(await FileSystem.readFileAsync(subspace.getCommittedShrinkwrapFilePath())).toBe(committed);
      }
    );

    it('rechecks project links if a configuration dependency disappears after a successful install', async () => {
      const { config, subspace, configDependencyFolder, installConfigDependencyAsync } =
        await prepareConfigHookAsync('12.24.0');
      const install = jest
        .spyOn(Utilities, 'executeCommandWithRetryAsync')
        .mockImplementation(installConfigDependencyAsync);
      const runInstallAsync = (): Promise<void> =>
        createInstallManager(config, subspace, undefined, { allowShrinkwrapUpdates: false }).doInstallAsync();

      await runInstallAsync();
      await runInstallAsync();
      expect(install).toHaveBeenCalledTimes(1);

      // Removing a package inside .pnpm-config leaves the node_modules timestamp unchanged.
      await FileSystem.deleteFolderAsync(configDependencyFolder);
      process.env.CONFIG_HOOK = 'link';
      const log = jest.spyOn(console, 'log').mockImplementation(() => undefined);
      await expect(runInstallAsync()).rejects.toThrow(AlreadyReportedError);
      expect(install).toHaveBeenCalledTimes(2);
      expect(log).toHaveBeenCalledWith(expect.stringContaining('"a" links to the Rush project "b"'));
      expect(await FileSystem.existsAsync(getCommonTempFlag(config, subspace).path)).toBe(false);
      expect(await FileSystem.existsAsync(`${subspace.getSubspaceTempFolderPath()}/last-link.flag`)).toBe(
        false
      );
    });

    it('checks a pnpmfile that does not use the missing configuration package without running PNPM', async () => {
      const { config, subspace } = await prepareConfigHookAsync('12.24.0');
      await FileSystem.writeFileAsync(
        subspace.getPnpmfilePath(),
        'exports.hooks = { readPackage: pkg => pkg };'
      );
      const install = jest.spyOn(Utilities, 'executeCommandWithRetryAsync').mockResolvedValue(undefined);
      await createInstallManager(config, subspace, undefined, {
        allowShrinkwrapUpdates: false,
        checkOnly: true
      }).doInstallAsync();
      expect(install).not.toHaveBeenCalled();
      expect(configQuery).not.toHaveBeenCalledWith(
        expect.objectContaining({ command: config.packageManagerToolFilename })
      );
    });

    it.each(['a pnpmfile', 'no pnpmfile'])(
      'restores a missing configuration package that is not used by %s',
      async (scenario) => {
        const { config, subspace, configDependencyFolder, installConfigDependencyAsync } =
          await prepareConfigHookAsync('12.24.0');
        if (scenario === 'no pnpmfile') {
          await FileSystem.deleteFileAsync(subspace.getPnpmfilePath());
        } else {
          await FileSystem.writeFileAsync(
            subspace.getPnpmfilePath(),
            'exports.hooks = { readPackage: pkg => pkg };'
          );
        }
        const install = jest
          .spyOn(Utilities, 'executeCommandWithRetryAsync')
          .mockImplementation(installConfigDependencyAsync);
        const runInstallAsync = (checkOnly: boolean = false): Promise<void> =>
          createInstallManager(config, subspace, undefined, {
            allowShrinkwrapUpdates: false,
            checkOnly
          }).doInstallAsync();
        await runInstallAsync();
        await runInstallAsync();
        expect(install).toHaveBeenCalledTimes(1);

        await FileSystem.deleteFolderAsync(configDependencyFolder);
        await runInstallAsync(true);
        expect(install).toHaveBeenCalledTimes(1);
        await runInstallAsync();
        expect(install).toHaveBeenCalledTimes(2);
        expect(await FileSystem.existsAsync(`${configDependencyFolder}/package.json`)).toBe(true);
        await runInstallAsync();
        expect(install).toHaveBeenCalledTimes(2);
      }
    );

    it('removes a project link that a hook added before PNPM failed, after the hook is removed', async () => {
      const { config, subspace, installConfigDependencyAsync } = await prepareConfigHookAsync('12.24.0');
      const a: string = config.getProjectByName('a')!.projectFolder;
      const link: string = `${a}/node_modules/b`;
      process.env.CONFIG_HOOK = 'link';
      const install = jest.spyOn(Utilities, 'executeCommandWithRetryAsync').mockImplementation(async () => {
        await installConfigDependencyAsync();
        await FileSystem.ensureFolderAsync(`${a}/node_modules`);
        FileSystem.createSymbolicLinkJunction({
          linkTargetPath: config.getProjectByName('b')!.projectFolder,
          newLinkPath: link
        });
        // For example, a lifecycle script fails after PNPM creates the links.
        throw new Error('postinstall failed');
      });
      jest.spyOn(console, 'log').mockImplementation(() => undefined);
      const runInstallAsync = (): Promise<void> =>
        createInstallManager(config, subspace, undefined, { allowShrinkwrapUpdates: false }).doInstallAsync();
      await expect(runInstallAsync()).rejects.toThrow('postinstall failed');
      expect(await FileSystem.existsAsync(link)).toBe(true);

      delete process.env.CONFIG_HOOK;
      install.mockImplementation(installConfigDependencyAsync);
      await runInstallAsync();
      expect(install).toHaveBeenCalledTimes(2);
      expect(await FileSystem.existsAsync(link)).toBe(false);
      expect(await FileSystem.existsAsync(getCommonTempFlag(config, subspace).path)).toBe(true);
    });

    it('checks the projects again after PNPM runs when beforeInstall replaces a pnpmfile without configuration dependencies', async () => {
      const { config, subspace } = await prepareConfigHookAsync('12.24.0', undefined, {});
      await FileSystem.writeFileAsync(
        subspace.getPnpmfilePath(),
        'exports.hooks = { readPackage: pkg => pkg };'
      );
      const install = jest.spyOn(Utilities, 'executeCommandWithRetryAsync').mockResolvedValue(undefined);
      const log = jest.spyOn(console, 'log').mockImplementation(() => undefined);
      await expect(
        createInstallManager(config, subspace, undefined, {
          allowShrinkwrapUpdates: false,
          beforeInstallAsync: async () => {
            await FileSystem.writeFileAsync(
              subspace.getPnpmfilePath(),
              `exports.hooks = { readPackage(pkg) {
  if (pkg.name === 'a') pkg.dependencies.b = 'link:../b';
  return pkg;
} };`
            );
          }
        }).doInstallAsync()
      ).rejects.toThrow(AlreadyReportedError);
      expect(install).toHaveBeenCalledTimes(1);
      expect(log).toHaveBeenCalledWith(expect.stringContaining('"a" links to the Rush project "b"'));
      expect(await FileSystem.existsAsync(getCommonTempFlag(config, subspace).path)).toBe(false);
    });

    it('checks the projects after PNPM runs when beforeInstall creates a pnpmfile', async () => {
      const { config, subspace } = await prepareConfigHookAsync('12.24.0', undefined, {});
      await FileSystem.deleteFileAsync(subspace.getPnpmfilePath());
      const install = jest.spyOn(Utilities, 'executeCommandWithRetryAsync').mockResolvedValue(undefined);
      const log = jest.spyOn(console, 'log').mockImplementation(() => undefined);
      await expect(
        createInstallManager(config, subspace, undefined, {
          allowShrinkwrapUpdates: false,
          beforeInstallAsync: async () => {
            await FileSystem.writeFileAsync(
              subspace.getPnpmfilePath(),
              `exports.hooks = { readPackage(pkg) {
  if (pkg.name === 'a') pkg.dependencies.b = 'link:../b';
  return pkg;
} };`
            );
          }
        }).doInstallAsync()
      ).rejects.toThrow(AlreadyReportedError);
      expect(install).toHaveBeenCalledTimes(1);
      expect(log).toHaveBeenCalledWith(expect.stringContaining('"a" links to the Rush project "b"'));
    });

    it('removes a project link left by an interrupted install that recorded no receipt', async () => {
      const { config, subspace, installConfigDependencyAsync } = await prepareConfigHookAsync('12.24.0');
      const a: string = config.getProjectByName('a')!.projectFolder;
      const link: string = `${a}/node_modules/b`;
      const marker: string = `${subspace.getSubspaceTempFolderPath()}/rush-pnpm-link-check.pending`;
      const install = jest.spyOn(Utilities, 'executeCommandWithRetryAsync').mockImplementation(async () => {
        // The marker exists while PNPM runs.
        expect(await FileSystem.existsAsync(marker)).toBe(true);
        await installConfigDependencyAsync();
      });
      jest.spyOn(console, 'log').mockImplementation(() => undefined);
      // For example, Rush was killed after PNPM created a link that a hook added.
      await FileSystem.writeFileAsync(marker, '', { ensureFolderExists: true });
      await FileSystem.ensureFolderAsync(`${a}/node_modules`);
      FileSystem.createSymbolicLinkJunction({
        linkTargetPath: config.getProjectByName('b')!.projectFolder,
        newLinkPath: link
      });
      await createInstallManager(config, subspace, undefined, {
        allowShrinkwrapUpdates: false
      }).doInstallAsync();
      expect(install).toHaveBeenCalledTimes(1);
      expect(await FileSystem.existsAsync(link)).toBe(false);
      expect(await FileSystem.existsAsync(`${a}/node_modules`)).toBe(true);
      expect(await FileSystem.existsAsync(marker)).toBe(false);
    });

    it('defers a hook that needs a newer version of a configuration range for "rush update --full"', async () => {
      const { config, subspace, configDependencyFolder } = await prepareConfigHookAsync('12.24.0', '1.0.0', {
        configDependencies: { 'hook-config': '^1.0.0' }
      });
      await FileSystem.writeFileAsync(
        subspace.getPnpmfilePath(),
        `const { version } = require(${JSON.stringify(`${configDependencyFolder}/package.json`)});
if (version !== '1.1.0') throw new Error('requires hook-config 1.1.0');
module.exports = { hooks: {} };`
      );
      const install = jest.spyOn(Utilities, 'executeCommandWithRetryAsync').mockImplementation(async () => {
        // Without a lockfile, PNPM resolves the range to a newer version.
        await JsonFile.saveAsync(
          { name: 'hook-config', version: '1.1.0' },
          `${configDependencyFolder}/package.json`,
          { ensureFolderExists: true }
        );
        await FileSystem.writeFileAsync(
          subspace.getTempShrinkwrapFilename(),
          `${getShrinkwrapText('catalog:')}\n`
        );
      });
      await createInstallManager(config, subspace, undefined, {
        allowShrinkwrapUpdates: true,
        fullUpgrade: true
      }).doInstallAsync();
      expect(install).toHaveBeenCalledTimes(1);
    });

    it('checks the hook after PNPM installs a configuration dependency from a local include', async () => {
      const { config, subspace, installConfigDependencyAsync } = await prepareConfigHookAsync(
        '12.24.0',
        undefined,
        { include: { './shared.yaml': ['configDependencies'] } }
      );
      await JsonFile.saveAsync(
        { configDependencies: { 'hook-config': '1.0.0+sha512-YQ==' } },
        `${subspace.getSubspaceTempFolderPath()}/shared.yaml`,
        { ensureFolderExists: true }
      );
      process.env.CONFIG_HOOK = 'link';
      const install = jest
        .spyOn(Utilities, 'executeCommandWithRetryAsync')
        .mockImplementation(installConfigDependencyAsync);
      const log = jest.spyOn(console, 'log').mockImplementation(() => undefined);
      await expect(
        createInstallManager(config, subspace, undefined, { allowShrinkwrapUpdates: false }).doInstallAsync()
      ).rejects.toThrow(AlreadyReportedError);
      expect(install).toHaveBeenCalledTimes(1);
      expect(log).toHaveBeenCalledWith(expect.stringContaining('"a" links to the Rush project "b"'));
    });

    it.each([
      ['with', undefined],
      ['without', {}]
    ])(
      'runs the hook with the environment, working directory and platform semantics that PNPM uses, %s configuration dependencies',
      async (kind, workspaceSettings) => {
        const { config, subspace, configDependencyFolder, installConfigDependencyAsync } =
          await prepareConfigHookAsync('12.24.0', undefined, workspaceSettings, {
            HOOK_SETTING: { value: 'from-pnpm-config' }
          });
        const workspaceFolder: string = subspace.getSubspaceTempFolderPath();
        // Windows environment variable names are case-insensitive, also for the hook that PNPM runs.
        const installHookAsync = async (): Promise<void> => {
          await installConfigDependencyAsync();
          await FileSystem.writeFileAsync(
            `${configDependencyFolder}/index.js`,
            `const { realpathSync } = require('fs');
exports.readPackage = pkg => {
  if (process.env.config_hook_case !== (process.platform === 'win32' ? '1' : undefined)) {
    throw new Error('unexpected env case');
  }
  if (process.env.HOOK_SETTING !== 'from-pnpm-config') {
    throw new Error('missing pnpm-config environment');
  }
  if (realpathSync.native(process.cwd()) !== realpathSync.native(${JSON.stringify(workspaceFolder)})) {
    throw new Error('unexpected working directory');
  }
  return pkg;
};`
          );
        };
        await installHookAsync();
        process.env.CONFIG_HOOK_CASE = '1';
        const install = jest
          .spyOn(Utilities, 'executeCommandWithRetryAsync')
          .mockImplementation(installHookAsync);
        await createInstallManager(config, subspace, undefined, {
          allowShrinkwrapUpdates: false
        }).doInstallAsync();
        expect(install).toHaveBeenCalledTimes(1);
        expect(await FileSystem.existsAsync(getCommonTempFlag(config, subspace).path)).toBe(true);
      }
    );

    it.each(['11.29.0', '12.24.0'])(
      'checks the hook with the ignoreScripts setting that Rush passes to PNPM %s',
      async (pnpmVersion) => {
        const { config, subspace } = await prepareConfigHookAsync(pnpmVersion, undefined, {
          ignoreScripts: true
        });
        await FileSystem.writeFileAsync(
          subspace.getPnpmfilePath(),
          `exports.hooks = { readPackage(pkg) {
  if (pkg.name === 'a' && process.env.PNPM_CONFIG_IGNORE_SCRIPTS === 'true') pkg.dependencies.b = 'link:../b';
  return pkg;
} };`
        );
        const install = jest.spyOn(Utilities, 'executeCommandWithRetryAsync').mockResolvedValue(undefined);
        const log = jest.spyOn(console, 'log').mockImplementation(() => undefined);
        await expect(
          createInstallManager(config, subspace, undefined, {
            allowShrinkwrapUpdates: false
          }).doInstallAsync()
        ).rejects.toThrow(AlreadyReportedError);
        expect(install).not.toHaveBeenCalled();
        expect(log).toHaveBeenCalledWith(expect.stringContaining('"a" links to the Rush project "b"'));
      }
    );

    it.each([
      ["require('./missing-helper');", 'missing-helper'],
      ["exports.hooks = { async readPackage() { throw new Error('broken hook'); } };", 'broken hook']
    ])('does not defer an unrelated hook failure: %s', async (source, error) => {
      const { config, subspace } = await prepareConfigHookAsync('12.24.0');
      await FileSystem.writeFileAsync(subspace.getPnpmfilePath(), source);
      const install = jest.spyOn(Utilities, 'executeCommandWithRetryAsync').mockResolvedValue(undefined);
      await expect(createInstallManager(config).doInstallAsync()).rejects.toThrow(error);
      expect(install).not.toHaveBeenCalled();
    });

    it('reports a broken local import inside the installed hook before running PNPM', async () => {
      const { config, configDependencyFolder } = await prepareConfigHookAsync('10.27.0', '1.0.0');
      await FileSystem.writeFileAsync(`${configDependencyFolder}/index.js`, "require('./broken-helper');");
      const install = jest.spyOn(Utilities, 'executeCommandWithRetryAsync').mockResolvedValue(undefined);
      await expect(createInstallManager(config).doInstallAsync()).rejects.toThrow('broken-helper');
      expect(install).not.toHaveBeenCalled();
    });

    it.each(['10.27.0', '11.29.0'])(
      'bootstraps a PNPM %s interpolated configuration key',
      async (pnpmVersion) => {
        process.env.CONFIG_KEY = 'configDependencies';
        const { config, installConfigDependencyAsync } = await prepareConfigHookAsync(
          pnpmVersion,
          undefined,
          {
            '${CONFIG_KEY}': { 'hook-config': '1.0.0+sha512-YQ==' }
          }
        );
        const install = jest
          .spyOn(Utilities, 'executeCommandWithRetryAsync')
          .mockImplementation(installConfigDependencyAsync);
        await createInstallManager(config).doInstallAsync();
        expect(install).toHaveBeenCalledTimes(1);
      }
    );

    it('does not execute a stale hook pinned by a tarball integrity field', async () => {
      const { config, configDependencyFolder, installConfigDependencyAsync } = await prepareConfigHookAsync(
        '12.24.0',
        '0.9.0',
        {
          configDependencies: {
            'hook-config': { tarball: 'https://example.invalid/hook.tgz', integrity: '1.0.0+sha512-YQ==' }
          }
        }
      );
      await FileSystem.writeFileAsync(
        `${configDependencyFolder}/index.js`,
        "throw new Error('obsolete hook');"
      );
      const install = jest
        .spyOn(Utilities, 'executeCommandWithRetryAsync')
        .mockImplementation(installConfigDependencyAsync);
      await createInstallManager(config, config.defaultSubspace, undefined, {
        allowShrinkwrapUpdates: false
      }).doInstallAsync();
      expect(install).toHaveBeenCalledTimes(1);
    });

    it.each(['version', 'integrity'])(
      'checks the locked configuration %s, not just the satisfying range',
      async (change) => {
        const { config, subspace, configDependencyFolder, installConfigDependencyAsync } =
          await prepareConfigHookAsync('12.24.0', undefined, {
            configDependencies: { 'hook-config': '^1.0.0' }
          });
        const lock = (integrity: string): string => `---
lockfileVersion: '9.0'
importers:
  .:
    configDependencies:
      hook-config: {specifier: ^1.0.0, version: 1.1.0}
packages:
  hook-config@1.1.0:
    resolution: {integrity: ${integrity}}
snapshots:
  hook-config@1.1.0: {}
---
${getShrinkwrapText('catalog:')}`;
        const manifest: string = `${configDependencyFolder}/package.json`;
        const install = jest.spyOn(Utilities, 'executeCommandWithRetryAsync').mockImplementation(async () => {
          await installConfigDependencyAsync();
          await JsonFile.saveAsync({ name: 'hook-config', version: '1.1.0' }, manifest);
        });
        const runAsync = (): Promise<void> =>
          createInstallManager(config, subspace, undefined, {
            allowShrinkwrapUpdates: false
          }).doInstallAsync();
        await FileSystem.writeFileAsync(subspace.getCommittedShrinkwrapFilePath(), lock('sha512-old'));
        await runAsync();
        await runAsync();
        expect(install).toHaveBeenCalledTimes(1);
        if (change === 'version') {
          await JsonFile.saveAsync({ name: 'hook-config', version: '1.0.0' }, manifest);
        } else {
          // The staged wanted file alone is not evidence of a successful installation.
          await FileSystem.writeFileAsync(subspace.getCommittedShrinkwrapFilePath(), lock('sha512-new'));
          await FileSystem.writeFileAsync(subspace.getTempShrinkwrapFilename(), lock('sha512-new'));
        }
        await FileSystem.writeFileAsync(
          `${configDependencyFolder}/index.js`,
          "throw new Error('obsolete hook');"
        );
        await runAsync();
        expect(install).toHaveBeenCalledTimes(2);
      }
    );

    it('loads the replacement configuration package after PNPM retargets a link in the same process', async () => {
      const { config, subspace, configDependencyFolder } = await prepareConfigHookAsync('12.24.0');
      const install = jest.spyOn(Utilities, 'executeCommandWithRetryAsync').mockImplementation(async () => {
        const first: boolean = install.mock.calls.length === 1;
        const target: string = `${tempFolderPath}/${first ? 'old' : 'replacement'}`;
        await JsonFile.saveAsync({ name: 'hook-config', version: '1.0.0' }, `${target}/package.json`, {
          ensureFolderExists: true
        });
        await FileSystem.writeFileAsync(
          `${target}/index.js`,
          first
            ? 'exports.readPackage = pkg => pkg;'
            : `exports.readPackage = pkg => { if (pkg.name === 'a') pkg.dependencies.b = 'link:../b'; return pkg; };`
        );
        if (!first) {
          await FileSystem.deleteFileAsync(configDependencyFolder);
        }
        await FileSystem.ensureFolderAsync(path.dirname(configDependencyFolder));
        await FileSystem.createSymbolicLinkJunctionAsync({
          newLinkPath: configDependencyFolder,
          linkTargetPath: target
        });
        await FileSystem.writeFileAsync(subspace.getTempShrinkwrapFilename(), getShrinkwrapText('catalog:'));
      });
      const updateAsync = (): Promise<void> =>
        createInstallManager(config, subspace, undefined, { fullUpgrade: true }).doInstallAsync();
      await updateAsync();
      await expect(updateAsync()).rejects.toThrow(AlreadyReportedError);
      expect(install).toHaveBeenCalledTimes(2);
      expect(await FileSystem.existsAsync(getCommonTempFlag(config, subspace).path)).toBe(false);
    });

    it('repairs a missing optional child required lazily by a matching configuration dependency', async () => {
      const { config, subspace, configDependencyFolder } = await prepareConfigHookAsync('12.24.0');
      const target: string = `${tempFolderPath}/store/hook-config`;
      const child: string = `${target}/node_modules/optional-child`;
      await JsonFile.saveAsync(
        { name: 'hook-config', version: '1.0.0', optionalDependencies: { 'optional-child': '1.0.0' } },
        `${target}/package.json`,
        { ensureFolderExists: true }
      );
      await FileSystem.writeFileAsync(
        `${target}/index.js`,
        "exports.readPackage = pkg => require('optional-child').readPackage(pkg);"
      );
      const install = jest.spyOn(Utilities, 'executeCommandWithRetryAsync').mockImplementation(async () => {
        if (!(await FileSystem.existsAsync(configDependencyFolder))) {
          await FileSystem.ensureFolderAsync(path.dirname(configDependencyFolder));
          await FileSystem.createSymbolicLinkJunctionAsync({
            newLinkPath: configDependencyFolder,
            linkTargetPath: target
          });
        }
        await FileSystem.writeFileAsync(`${child}/index.js`, hookSource, { ensureFolderExists: true });
      });
      const options = { allowShrinkwrapUpdates: false };
      await createInstallManager(config, subspace, undefined, options).doInstallAsync();
      await FileSystem.deleteFolderAsync(child);
      await expect(
        createInstallManager(config, subspace, undefined, { ...options, checkOnly: true }).doInstallAsync()
      ).rejects.toThrow('Run "rush install" first');
      expect(install).toHaveBeenCalledTimes(1);
      await createInstallManager(config, subspace, undefined, options).doInstallAsync();
      expect(install).toHaveBeenCalledTimes(2);
      expect(await FileSystem.existsAsync(`${child}/index.js`)).toBe(true);
    });

    it('propagates imports still missing after PNPM runs', async () => {
      const { config, subspace } = await prepareConfigHookAsync('12.24.0');
      const install = jest.spyOn(Utilities, 'executeCommandWithRetryAsync').mockResolvedValue(undefined);
      await expect(
        createInstallManager(config, subspace, undefined, { allowShrinkwrapUpdates: false }).doInstallAsync()
      ).rejects.toThrow('Cannot find module');
      expect(install).toHaveBeenCalledTimes(1);
      expect(await FileSystem.existsAsync(getCommonTempFlag(config, subspace).path)).toBe(false);
    });

    it('does not require configuration dependencies to check an ignored pnpmfile', async () => {
      const { config, subspace } = await prepareConfigHookAsync('12.24.0');
      process.env.PNPM_CONFIG_IGNORE_PNPMFILE = 'true';
      const initialize = jest.spyOn(PnpmfileConfiguration, 'initializeAsync');
      await createInstallManager(config, subspace, undefined, {
        allowShrinkwrapUpdates: false,
        checkOnly: true
      }).doInstallAsync();
      expect(initialize).not.toHaveBeenCalled();
      expect(configQuery).not.toHaveBeenCalledWith(
        expect.objectContaining({ command: config.packageManagerToolFilename })
      );
    });

    it.each(['10.27.0', '11.29.0', '12.29.0'])(
      'removes a link left by a rejected PNPM %s hook on the next install',
      async (pnpmVersion) => {
        const excluded: boolean = pnpmVersion === '12.29.0';
        const { config, subspace, installConfigDependencyAsync } = await prepareConfigHookAsync(
          pnpmVersion,
          undefined,
          {
            configDependencies: { 'hook-config': '1.0.0+sha512-YQ==' },
            excludeLinksFromLockfile: excluded
          }
        );
        const link = `${config.rushJsonFolder}/a/node_modules/b`;
        const modules = `${subspace.getSubspaceTempFolderPath()}/node_modules`;
        const committed = getShrinkwrapText('catalog:');
        jest.spyOn(Utilities, 'executeCommandWithRetryAsync').mockImplementation(async () => {
          await installConfigDependencyAsync();
          // PNPM 10 omits .modules.yaml when it only installs links.
          if (pnpmVersion !== '10.27.0') {
            await JsonFile.saveAsync(
              { nodeLinker: 'isolated', virtualStoreDir: '.pnpm', virtualStoreDirMaxLength: 60 },
              `${modules}/.modules.yaml`
            );
          }
          if (process.env.CONFIG_HOOK === 'link') {
            await FileSystem.ensureFolderAsync(path.dirname(link));
            await FileSystem.createSymbolicLinkJunctionAsync({
              newLinkPath: link,
              linkTargetPath: `${config.rushJsonFolder}/b`
            });
            await FileSystem.writeFileAsync(
              subspace.getTempShrinkwrapFilename(),
              excluded
                ? committed.replace('importers:', 'settings: { excludeLinksFromLockfile: true }\nimporters:')
                : committed.replace(
                    '      react:',
                    "      b: { specifier: 'link:../b', version: 'link:../b' }\n      react:"
                  )
            );
          }
        });

        process.env.CONFIG_HOOK = 'link';
        await expect(
          createInstallManager(config, subspace, undefined, { fullUpgrade: true }).doInstallAsync()
        ).rejects.toThrow(AlreadyReportedError);
        expect(await FileSystem.existsAsync(link)).toBe(true);
        expect(await FileSystem.readFileAsync(subspace.getCommittedShrinkwrapFilePath())).toBe(committed);

        delete process.env.CONFIG_HOOK;
        await createInstallManager(config, subspace, undefined, {
          allowShrinkwrapUpdates: false
        }).doInstallAsync();
        expect(await FileSystem.existsAsync(link)).toBe(false);
        expect(await FileSystem.existsAsync(`${config.rushJsonFolder}/b/package.json`)).toBe(true);
      }
    );

    it.each([
      ['12.24.0', undefined, true],
      ['12.24.0', '0.9.0', true],
      ['12.24.0', '1.0.0', false],
      ['10.27.0', '1.0.0', false]
    ] as const)(
      'checks a PNPM %s hook with config dependency %s before installing',
      async (pnpmVersion, installed, pending) => {
        const { config, subspace } = await prepareConfigHookAsync(pnpmVersion, installed);
        const install = jest.spyOn(Utilities, 'executeCommandWithRetryAsync').mockResolvedValue(undefined);
        const check: Promise<void> = createInstallManager(config, subspace, undefined, {
          allowShrinkwrapUpdates: false,
          checkOnly: true
        }).doInstallAsync();
        if (pending) {
          await expect(check).rejects.toThrow('Run "rush install" first');
        } else {
          await check;
        }
        expect(install).not.toHaveBeenCalled();
      }
    );
  });
});
