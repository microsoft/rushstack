// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import * as path from 'node:path';

import { AlreadyReportedError, Async, FileSystem, JsonFile } from '@rushstack/node-core-library';
import { StringBufferTerminalProvider, Terminal } from '@rushstack/terminal';

import { getCommonTempFlag, LastInstallFlag } from '../../api/LastInstallFlag';
import { DependencyType } from '../../api/PackageJsonEditor';
import type { RushConfiguration } from '../../api/RushConfiguration';
import type { Subspace } from '../../api/Subspace';
import { InstallHelpers } from '../installManager/InstallHelpers';
import { PnpmShrinkwrapFile } from '../pnpm/PnpmShrinkwrapFile';
import { ProjectImpactGraphGenerator } from '../ProjectImpactGraphGenerator';
import { HotlinkManager } from '../../utilities/HotlinkManager';
import { PnpmSyncUtilities } from '../../utilities/PnpmSyncUtilities';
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

  it.each([
    { initial: 'filtered install', selection: ['b', 'c'] },
    { initial: 'full install', selection: [] },
    { initial: 'full install before variant removal', selection: [], removedVariant: true }
  ])(
    'retains the projects covered by a $initial when a subset is already up-to-date',
    async ({ selection, removedVariant }) => {
      const config = await prepareFixtureRepoAsync({ pnpmVersion: '10.27.0' });
      const subspace = config.defaultSubspace;
      await subspace.getRepoState().refreshStateAsync(config, subspace);
      await FileSystem.writeFileAsync(
        subspace.getCommittedShrinkwrapFilePath(),
        getShrinkwrapText('catalog:')
      );
      jest.spyOn(InstallHelpers, 'ensureLocalPackageManagerAsync').mockResolvedValue(undefined);
      const install = jest.spyOn(Utilities, 'executeCommandWithRetryAsync').mockImplementation(async () => {
        await FileSystem.ensureFolderAsync(`${subspace.getSubspaceTempFolderPath()}/node_modules`);
      });
      const runAsync = (...names: string[]): Promise<void> =>
        createInstallManager(config, subspace, undefined, {
          allowShrinkwrapUpdates: false,
          skipVariantUpdate: removedVariant && names.length > 0,
          pnpmFilterArgumentValues: names,
          selectedProjects: new Set(
            names.length ? names.map((name) => config.getProjectByName(name)!) : subspace.getProjects()
          )
        }).doInstallAsync();
      const flag = getCommonTempFlag(config, subspace);
      // c depends on b. Installing just b must not invalidate a subsequent build of c.
      await runAsync(...selection);
      const previous = await flag.tryLoadStateAsync();
      expect(previous).toBeDefined();
      expect(previous?.selectedProjectNames).toEqual(selection.length ? selection : undefined);
      if (removedVariant) {
        // Another subspace installed the last named variant, which has since been removed.
        await JsonFile.saveAsync({ variant: 'canary' }, config.currentVariantJsonFilePath);
      }
      await runAsync('b');
      expect(install).toHaveBeenCalledTimes(1);
      expect(await flag.tryLoadStateAsync()).toEqual(previous);
      if (removedVariant) {
        // The last subspace in the command publishes the repo-wide variant.
        await JsonFile.saveAsync({ variant: null }, config.currentVariantJsonFilePath);
      }
      await runAsync(...selection);
      expect(install).toHaveBeenCalledTimes(1);
    }
  );

  it.each([
    ['11.29.0', 'postinstall'],
    ['12.24.0', 'postinstall'],
    ['11.29.0', 'shrinkwrap-deps.json'],
    ['11.29.0', 'afterInstall']
  ])(
    'removes a project link left by PNPM %s after a failure in %s without a user hook',
    async (pnpmVersion, failure) => {
      const config = await prepareFixtureRepoAsync({ pnpmVersion });
      const subspace = config.defaultSubspace;
      await subspace.getRepoState().refreshStateAsync(config, subspace);
      await FileSystem.writeFileAsync(
        subspace.getCommittedShrinkwrapFilePath(),
        getShrinkwrapText('catalog:')
      );
      const a = config.getProjectByName('a')!;
      const link = `${a.projectFolder}/node_modules/b`;
      // Recovery only removes links to Rush projects, so a link to an installed package isn't recorded.
      const packageLink = `${a.projectFolder}/node_modules/registry-package`;
      const marker = `${subspace.getSubspaceTempFolderPath()}/rush-pnpm-link-check.pending`;
      const fingerprint = `${a.projectRushTempFolder}/shrinkwrap-deps.json`;
      if (failure === 'shrinkwrap-deps.json') {
        await FileSystem.ensureFolderAsync(fingerprint);
      }
      a.packageJsonEditor.addOrUpdateDependency('b', 'workspace:*', DependencyType.Regular);
      await a.packageJsonEditor.saveIfModifiedAsync();
      jest.spyOn(InstallHelpers, 'ensureLocalPackageManagerAsync').mockResolvedValue(undefined);
      const install = jest
        .spyOn(Utilities, 'executeCommandWithRetryAsync')
        .mockImplementationOnce(async () => {
          await FileSystem.ensureFolderAsync(path.dirname(link));
          FileSystem.createSymbolicLinkJunction({
            newLinkPath: link,
            linkTargetPath: config.getProjectByName('b')!.projectFolder
          });
          const store = `${subspace.getSubspaceTempFolderPath()}/node_modules/.pnpm/registry-package`;
          await FileSystem.ensureFolderAsync(store);
          FileSystem.createSymbolicLinkJunction({ newLinkPath: packageLink, linkTargetPath: store });
          if (failure === 'postinstall') throw new Error('postinstall failed');
        })
        .mockResolvedValueOnce(undefined);
      await expect(
        createInstallManager(config, subspace, undefined, {
          afterInstallAsync: async () => {
            if (failure === 'afterInstall') throw new Error('afterInstall failed');
          }
        }).doInstallAsync()
      ).rejects.toThrow(failure);
      expect(await FileSystem.existsAsync(link)).toBe(true);
      expect(await FileSystem.existsAsync(marker)).toBe(true);
      const { added } = await JsonFile.loadAsync(marker);
      expect(added.map((identity: string) => path.basename(JSON.parse(identity)[0]))).toEqual(['b']);

      if (failure === 'shrinkwrap-deps.json') {
        await FileSystem.deleteFolderAsync(fingerprint);
      }
      a.packageJsonEditor.removeDependency('b', DependencyType.Regular);
      await a.packageJsonEditor.saveIfModifiedAsync();
      await createInstallManager(config, subspace, undefined, {
        allowShrinkwrapUpdates: false
      }).doInstallAsync();
      expect(install).toHaveBeenCalledTimes(2);
      expect(await FileSystem.existsAsync(link)).toBe(false);
      expect((await FileSystem.getLinkStatisticsAsync(packageLink)).isSymbolicLink()).toBe(true);
      expect(await FileSystem.existsAsync(marker)).toBe(false);
    }
  );

  it.each([
    'afterInstall',
    'afterInstall on a skipped install',
    'link finalization',
    'pnpm-sync preparation on a skipped install'
  ])('reruns PNPM with unchanged inputs after a failure in %s', async (failure) => {
    const config = await prepareFixtureRepoAsync({ pnpmVersion: '11.29.0' });
    const subspace = config.defaultSubspace;
    const temp = subspace.getSubspaceTempFolderPath();
    const marker = path.join(temp, 'rush-pnpm-link-check.pending');
    await subspace.getRepoState().refreshStateAsync(config, subspace);
    await FileSystem.writeFileAsync(subspace.getCommittedShrinkwrapFilePath(), getShrinkwrapText('catalog:'));
    jest.spyOn(InstallHelpers, 'ensureLocalPackageManagerAsync').mockResolvedValue(undefined);
    const install = jest.spyOn(Utilities, 'executeCommandWithRetryAsync').mockImplementation(async () => {
      await FileSystem.ensureFolderAsync(`${temp}/node_modules`);
    });
    const runAsync = (afterInstallAsync?: () => Promise<void>): Promise<void> =>
      createInstallManager(config, subspace, undefined, {
        allowShrinkwrapUpdates: false,
        afterInstallAsync
      }).doInstallAsync();
    const skipped = failure.endsWith('on a skipped install');
    if (skipped) await runAsync();
    const error = new Error(failure);
    if (failure.startsWith('pnpm-sync')) {
      // For example, PNPM 12's injected copy was deleted after the last install.
      jest.spyOn(PnpmSyncUtilities, 'prepareAsync').mockRejectedValueOnce(error);
    }
    const deleteFileAsync = FileSystem.deleteFileAsync.bind(FileSystem);
    const finalization =
      failure === 'link finalization'
        ? jest.spyOn(FileSystem, 'deleteFileAsync').mockImplementation(async (file, options) => {
            if (file === marker) throw error;
            await deleteFileAsync(file, options);
          })
        : undefined;
    await expect(
      runAsync(async () => {
        if (failure.startsWith('afterInstall')) throw error;
      })
    ).rejects.toBe(error);
    finalization?.mockRestore();
    expect(install).toHaveBeenCalledTimes(1);
    expect(await FileSystem.existsAsync(`${temp}/last-install.flag`)).toBe(false);
    expect(await FileSystem.existsAsync(`${temp}/last-link.flag`)).toBe(false);
    expect(await FileSystem.existsAsync(marker)).toBe(!skipped);

    await runAsync();
    expect(install).toHaveBeenCalledTimes(2);
    expect(await FileSystem.existsAsync(marker)).toBe(false);
    expect(await FileSystem.existsAsync(`${temp}/last-link.flag`)).toBe(true);
    await runAsync();
    expect(install).toHaveBeenCalledTimes(2);
  });

  it.each(['afterInstall', 'afterInstall on a skipped install', 'link finalization'])(
    'reruns PNPM after Rush stops during %s',
    async (stage) => {
      const config = await prepareFixtureRepoAsync({ pnpmVersion: '11.29.0' });
      const subspace = config.defaultSubspace;
      const temp = subspace.getSubspaceTempFolderPath();
      const marker = path.join(temp, 'rush-pnpm-link-check.pending');
      await subspace.getRepoState().refreshStateAsync(config, subspace);
      await FileSystem.writeFileAsync(
        subspace.getCommittedShrinkwrapFilePath(),
        getShrinkwrapText('catalog:')
      );
      jest.spyOn(InstallHelpers, 'ensureLocalPackageManagerAsync').mockResolvedValue(undefined);
      const install = jest.spyOn(Utilities, 'executeCommandWithRetryAsync').mockImplementation(async () => {
        await FileSystem.ensureFolderAsync(`${temp}/node_modules`);
      });
      const runAsync = (afterInstallAsync?: () => Promise<void>): Promise<void> =>
        createInstallManager(config, subspace, undefined, {
          allowShrinkwrapUpdates: false,
          afterInstallAsync
        }).doInstallAsync();
      if (stage.endsWith('on a skipped install')) await runAsync();
      // Emulate a process that stops at this point by restoring the subspace's state files afterward.
      let files: Map<string, Buffer> | undefined;
      const stopAsync = async (): Promise<void> => {
        files = new Map();
        for (const entry of await FileSystem.readFolderItemsAsync(temp)) {
          if (entry.isFile()) {
            files.set(entry.name, await FileSystem.readFileToBufferAsync(path.join(temp, entry.name)));
          }
        }
      };
      const deleteFileAsync = FileSystem.deleteFileAsync.bind(FileSystem);
      const finalization =
        stage === 'link finalization'
          ? jest.spyOn(FileSystem, 'deleteFileAsync').mockImplementation(async (file, options) => {
              if (file === marker) await stopAsync();
              await deleteFileAsync(file, options);
            })
          : undefined;
      await runAsync(stage.startsWith('afterInstall') ? stopAsync : undefined);
      finalization?.mockRestore();
      for (const entry of await FileSystem.readFolderItemsAsync(temp)) {
        if (entry.isFile() && !files!.has(entry.name)) {
          await FileSystem.deleteFileAsync(path.join(temp, entry.name));
        }
      }
      for (const [name, contents] of files!) {
        const file: string = path.join(temp, name);
        // Keep the timestamps of unchanged files, which decide whether the install can be skipped.
        if (
          !(await FileSystem.existsAsync(file)) ||
          !contents.equals(await FileSystem.readFileToBufferAsync(file))
        ) {
          await FileSystem.writeFileAsync(file, contents);
        }
      }
      expect(await FileSystem.existsAsync(`${temp}/last-install.flag`)).toBe(true);
      const installs: number = install.mock.calls.length;

      await runAsync();
      expect(install).toHaveBeenCalledTimes(installs + 1);
      expect(await FileSystem.existsAsync(marker)).toBe(false);
      await runAsync();
      expect(install).toHaveBeenCalledTimes(installs + 1);
    }
  );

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
      expect(config.subspacesFeatureEnabled).toBe(true);
      const settingsFiles: string[] = ['pnpmfileSettings.json', 'globalPnpmfileSettings.json'].map(
        (name) => `${subspace.getSubspaceTempFolderPath()}/${name}`
      );
      const caches: string[] = [];
      for (const [index, file] of settingsFiles.entries()) {
        await FileSystem.writeFileAsync(file, '{ "installed": "default" }');
        caches.push(`${tempFolderPath}/cached-settings-${index}.json`);
        await FileSystem.createHardLinkAsync({ linkTargetPath: file, newLinkPath: caches[index] });
      }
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
      for (const file of [...settingsFiles, ...caches]) {
        expect(await FileSystem.readFileAsync(file)).toBe('{ "installed": "default" }');
      }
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

  it.each([true, false])(
    "removes the requested variant's PNPM hook settings if the installation had none (checkOnly: %s)",
    async (checkOnly) => {
      // For example, a partial cache restore can keep the flags without the settings.
      const { config, subspace, flag } = await prepareVariantSwitchAsync('11.29.0');
      const settingsFiles = ['pnpmfileSettings.json', 'globalPnpmfileSettings.json'].map(
        (name) => `${subspace.getSubspaceTempFolderPath()}/${name}`
      );
      for (const file of settingsFiles) {
        expect(await FileSystem.existsAsync(file)).toBe(false);
      }
      // A store mismatch stops an ordinary install, but does not affect --check-only.
      flag.mergeFromObject({ storePath: `${config.rushJsonFolder}/other-store` });
      await flag.createAsync();
      const result = createInstallManager(config, subspace, 'canary', {
        allowShrinkwrapUpdates: false,
        checkOnly
      }).doInstallAsync();
      await (checkOnly ? result : expect(result).rejects.toThrow('store path does not match'));
      for (const file of settingsFiles) {
        expect(await FileSystem.existsAsync(file)).toBe(false);
      }
      expect(await FileSystem.existsAsync(flag.path)).toBe(true);
    }
  );

  it('keeps the pending link check when lockfile drift prevents marking an install current', async () => {
    const { config, subspace, flag } = await prepareVariantSwitchAsync();
    const marker = `${subspace.getSubspaceTempFolderPath()}/rush-pnpm-link-check.pending`;
    const install = jest
      .spyOn(Utilities, 'executeCommandWithRetryAsync')
      .mockImplementationOnce(async () => {
        await FileSystem.writeFileAsync(
          subspace.getTempShrinkwrapFilename(),
          `${installedInjectedLockfile}# drift\n`
        );
      })
      .mockResolvedValue(undefined);
    const runAsync = (): Promise<void> =>
      createInstallManager(config, subspace, 'canary', { allowShrinkwrapUpdates: false }).doInstallAsync();
    await runAsync();
    expect(await FileSystem.existsAsync(flag.path)).toBe(false);
    expect(await FileSystem.existsAsync(marker)).toBe(true);
    await runAsync();
    expect(install).toHaveBeenCalledTimes(2);
    expect(await FileSystem.existsAsync(flag.path)).toBe(true);
    expect(await FileSystem.existsAsync(marker)).toBe(false);
  });

  it.each([true, false])(
    'invalidates both flags if settings rollback fails before staging lockfiles (checkOnly: %s)',
    async (checkOnly) => {
      const { config, subspace, flag } = await prepareVariantSwitchAsync('11.29.0');
      const temp = subspace.getSubspaceTempFolderPath();
      const linkFlag = `${temp}/last-link.flag`;
      const settings = path.join(temp, 'pnpmfileSettings.json');
      const previous = '{ "installed": "default" }';
      await JsonFile.saveAsync({}, linkFlag);
      await FileSystem.writeFileAsync(settings, previous);
      // A store mismatch stops an ordinary install, but does not affect --check-only.
      flag.mergeFromObject({ storePath: `${config.rushJsonFolder}/other-store` });
      await flag.createAsync();
      const writeFileAsync = FileSystem.writeFileAsync.bind(FileSystem);
      jest.spyOn(FileSystem, 'writeFileAsync').mockImplementation(async (file, contents, options) => {
        if (file === settings && contents.toString() === previous) throw new Error('settings restore failed');
        await writeFileAsync(file, contents, options);
      });
      const output = new StringBufferTerminalProvider();
      const result = createInstallManager(config, subspace, 'canary', {
        allowShrinkwrapUpdates: false,
        checkOnly,
        terminal: new Terminal(output)
      }).doInstallAsync();
      await expect(result).rejects.toThrow(checkOnly ? AlreadyReportedError : 'store path does not match');
      expect(output.getErrorOutput()).toContain('settings restore failed');
      expect(await FileSystem.existsAsync(settings)).toBe(false);
      expect(await FileSystem.existsAsync(flag.path)).toBe(false);
      expect(await FileSystem.existsAsync(linkFlag)).toBe(false);
    }
  );

  it('invalidates success flags that beforeInstall restores if Rush cannot clear them', async () => {
    const { config, subspace, flag } = await prepareVariantSwitchAsync();
    const linkFlag = `${subspace.getSubspaceTempFolderPath()}/last-link.flag`;
    await JsonFile.saveAsync({}, linkFlag);
    const cachedFlags = await Promise.all(
      [flag.path, linkFlag].map((file) => FileSystem.readFileAsync(file))
    );
    const install = jest.spyOn(Utilities, 'executeCommandWithRetryAsync').mockResolvedValue(undefined);
    jest.spyOn(LastInstallFlag.prototype, 'clearAsync').mockRejectedValueOnce(new Error('flag locked'));
    const manager = createInstallManager(config, subspace, 'canary', {
      allowShrinkwrapUpdates: false,
      beforeInstallAsync: async () => {
        // For example, a cache restore can bring back both flags of another installation.
        await FileSystem.writeFileAsync(flag.path, cachedFlags[0]);
        await FileSystem.writeFileAsync(linkFlag, cachedFlags[1]);
      }
    });
    await expect(manager.doInstallAsync()).rejects.toThrow('flag locked');
    expect(install).not.toHaveBeenCalled();
    expect(await FileSystem.existsAsync(flag.path)).toBe(false);
    expect(await FileSystem.existsAsync(linkFlag)).toBe(false);
  });

  // PNPM 9 has no build policy or lockfile preflight for these installations.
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
        expect(await JsonFile.loadAsync(config.currentVariantJsonFilePath)).toEqual({ variant: null });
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

  it('purges hotlinks before beforeInstall even without a lockfile preflight', async () => {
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

  it.each([
    ['throwing hook', '9.15.9'],
    ['throwing hook', '12.24.0'],
    ['resolution-only', '10.27.0'],
    ['resolution-only without cached flags', '10.27.0']
  ])(
    'preserves the installed variant and lockfiles but invalidates flags after a %s on PNPM %s',
    async (scenario, version) => {
      const resolutionOnly: boolean = scenario !== 'throwing hook';
      const { config, subspace, flag } = await prepareVariantSwitchAsync(version);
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
      expect(await JsonFile.loadAsync(config.currentVariantJsonFilePath)).toEqual({ variant: null });
      expect(await FileSystem.readFileAsync(subspace.getTempShrinkwrapFilename())).toBe('wanted');
      expect(await FileSystem.readFileAsync(subspace.getTempShrinkwrapPreinstallFilePath())).toBe('previous');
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

  it.each(['settings query', 'full update hook'])(
    'isolates the retained lockfile from its hard-linked cache before a %s',
    async (writer) => {
      const { config, subspace } = await prepareVariantSwitchAsync('11.29.0');
      const fullUpgrade = writer === 'full update hook';
      const file = fullUpgrade
        ? subspace.getTempShrinkwrapPreinstallFilePath()
        : subspace.getTempShrinkwrapFilename();
      const cache = `${tempFolderPath}/cached-lockfile`;
      const original = await FileSystem.readFileAsync(file);
      await FileSystem.createHardLinkAsync({ linkTargetPath: file, newLinkPath: cache });
      const overwriteAsync = async (): Promise<never> => {
        expect(await FileSystem.readFileAsync(file)).toBe(original);
        await FileSystem.writeFileAsync(file, 'new content');
        throw new Error('writer failed');
      };
      if (!fullUpgrade) {
        await FileSystem.writeFileAsync(
          subspace.getCommittedShrinkwrapFilePath('canary'),
          getShrinkwrapText('catalog:')
        );
        configQuery.mockImplementation(async ({ command }) =>
          command === config.packageManagerToolFilename ? overwriteAsync() : configResult({})
        );
      }
      await expect(
        createInstallManager(config, subspace, 'canary', {
          fullUpgrade,
          beforeInstallAsync: fullUpgrade ? overwriteAsync : undefined
        }).doInstallAsync()
      ).rejects.toThrow('writer failed');
      expect(await FileSystem.readFileAsync(file)).toBe(original);
      expect(await FileSystem.readFileAsync(cache)).toBe(original);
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

  it.each(['resolution-only run', 'refused install'])(
    'restores the PNPM hook settings without writing through a link that beforeInstall restored after a %s',
    async (scenario) => {
      const { config, subspace } = await prepareVariantSwitchAsync('10.27.0');
      const pnpmfileSettings: string = `${subspace.getSubspaceTempFolderPath()}/pnpmfileSettings.json`;
      const cache: string = `${tempFolderPath}/settings-cache/pnpmfileSettings.json`;
      await FileSystem.writeFileAsync(pnpmfileSettings, '{ "installed": "default" }');
      const install = jest.spyOn(Utilities, 'executeCommandWithRetryAsync').mockResolvedValue(undefined);
      let cached: string | undefined;
      const result: Promise<void> = createInstallManager(config, subspace, 'canary', {
        allowShrinkwrapUpdates: false,
        resolutionOnly: scenario === 'resolution-only run',
        beforeInstallAsync: async () => {
          // For example, a plugin restores common/temp from a cache with hard links. A refused
          // install restores settings that differ from the ones that Rush checked.
          cached =
            scenario === 'refused install'
              ? '{ "cached": "other" }'
              : await FileSystem.readFileAsync(pnpmfileSettings);
          await FileSystem.writeFileAsync(cache, cached, { ensureFolderExists: true });
          await FileSystem.deleteFileAsync(pnpmfileSettings);
          await FileSystem.createHardLinkAsync({ linkTargetPath: cache, newLinkPath: pnpmfileSettings });
        }
      }).doInstallAsync();
      if (scenario === 'refused install') {
        await expect(result).rejects.toThrow('changed after Rush checked the dependencies');
        expect(install).not.toHaveBeenCalled();
      } else {
        await result;
        expect(install).toHaveBeenCalledTimes(1);
      }
      expect(await FileSystem.readFileAsync(pnpmfileSettings)).toBe('{ "installed": "default" }');
      expect(await FileSystem.readFileAsync(cache)).toBe(cached);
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

  it('preserves the previous variant and both temporary lockfiles when a frozen install hook fails validation', async () => {
    const { config, subspace, installedLockfile } = await prepareInstalledSubspaceAsync();
    await subspace.getRepoState().refreshStateAsync(config, subspace, 'canary');
    await FileSystem.writeFileAsync(
      subspace.getCommittedShrinkwrapFilePath('canary'),
      installedInjectedLockfile
    );
    const backup = subspace.getTempShrinkwrapPreinstallFilePath();
    await FileSystem.writeFileAsync(backup, 'previous backup');
    const install = jest.spyOn(Utilities, 'executeCommandWithRetryAsync').mockResolvedValue(undefined);
    const manager = createInstallManager(config, subspace, 'canary', {
      allowShrinkwrapUpdates: false,
      beforeInstallAsync: async () => {
        await FileSystem.writeFileAsync(`${subspace.getSubspaceTempFolderPath()}/.pnpmfile.cjs`, 'changed');
      }
    });

    await expect(manager.doInstallAsync()).rejects.toThrow('PNPM settings or pnpmfiles changed');
    expect(install).not.toHaveBeenCalled();
    expect(await JsonFile.loadAsync(config.currentVariantJsonFilePath)).toEqual({ variant: null });
    expect(await FileSystem.readFileAsync(subspace.getTempShrinkwrapFilename())).toBe('wanted');
    expect(await FileSystem.readFileAsync(backup)).toBe('previous backup');
    expect(await FileSystem.readFileAsync(installedLockfile)).toBe('installed');
  });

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
    {
      pnpmVersion: '11.29.0',
      change: 'no document',
      requested: { cfg: '1.0.0' },
      locked: undefined,
      stale: true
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
      change: 'tarball URL only',
      requested: { cfg: { tarball: 'https://example.test/cfg.tgz', integrity: '1.0.0+sha512-YQ==' } },
      locked: lockedGraph,
      stale: true,
      retargeted: true
    },
    {
      pnpmVersion: '12.24.0',
      change: 'included tarball URL only',
      included: { cfg: { tarball: 'https://example.test/cfg.tgz', integrity: '1.0.0+sha512-YQ==' } },
      requested: undefined,
      locked: lockedGraph,
      stale: true,
      retargeted: true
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
              recommendFullUpdate: retargeted,
              shrinkwrapWarnings: [
                'The configDependencies setting does not match the current shrinkwrap.',
                ...(retargeted
                  ? [
                      'A configDependencies entry pins a version, integrity or tarball URL that differs from the locked resolution. ' +
                        'Run "rush update --full" to replace it.'
                    ]
                  : [])
              ]
            }
          : { shrinkwrapIsUpToDate: true, shrinkwrapWarnings: [] }
      );
      if (retargeted) {
        // PNPM rejects the new integrity or keeps the old URL until a full update discards the resolution.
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
    { command: 'update', added: true, saved: true, included: false },
    { command: 'update', added: false, saved: false, included: false },
    { command: 'install', added: true, saved: false, included: false },
    { command: 'update', added: true, saved: true, included: true },
    { command: 'update', added: false, saved: false, included: true }
  ])(
    'requires a configuration document before accepting the lockfile ($command, added: $added, included: $included)',
    async ({ command, added, saved, included }) => {
      const settings = { configDependencies: { cfg: '1.0.0' } };
      const config: RushConfiguration = await prepareFixtureRepoAsync({
        pnpmVersion: included ? '12.24.0' : '11.29.0',
        workspaceSettings: included ? { include: { './shared.yaml': ['configDependencies'] } } : settings
      });
      const subspace: Subspace = config.defaultSubspace;
      if (included) {
        await JsonFile.saveAsync(settings, `${subspace.getSubspaceTempFolderPath()}/shared.yaml`);
      }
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

      const result = createInstallManager(config, subspace, undefined, {
        allowShrinkwrapUpdates: command === 'update'
      }).doInstallAsync();
      if (command === 'install') {
        await expect(result).rejects.toThrow(AlreadyReportedError);
        expect(install).not.toHaveBeenCalled();
      } else {
        if (added) {
          await result;
        } else {
          await expect(result).rejects.toThrow('outdated configDependencies');
        }
        expect(install).toHaveBeenCalledTimes(1);
      }
      expect(await FileSystem.readFileAsync(subspace.getCommittedShrinkwrapFilePath())).toBe(
        saved ? installed : committed
      );
      expect(await FileSystem.existsAsync(getCommonTempFlag(config, subspace).path)).toBe(saved);
    }
  );

  it('saves the configuration document after an update, then skips unchanged installs and updates', async () => {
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

    await expect(runAsync(false)).rejects.toThrow(AlreadyReportedError);
    expect(install).not.toHaveBeenCalled();
    expect(await readCommittedAsync()).toBe(committed);

    await runAsync(true);
    expect(install).toHaveBeenCalledTimes(1);
    expect(await readCommittedAsync()).toBe(installed);

    await runAsync(false);
    await runAsync(true);
    expect(install).toHaveBeenCalledTimes(1);
    expect(await readCommittedAsync()).toBe(installed);
  });
});
