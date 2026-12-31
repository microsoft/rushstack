// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import * as path from 'node:path';

import { AlreadyReportedError, Async, FileSystem, JsonFile } from '@rushstack/node-core-library';
import { StringBufferTerminalProvider, Terminal } from '@rushstack/terminal';

import { getCommonTempFlag, LastInstallFlag } from '../../api/LastInstallFlag';
import { DependencyType } from '../../api/PackageJsonEditor';
import { RushConfiguration } from '../../api/RushConfiguration';
import type { Subspace } from '../../api/Subspace';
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
  prepareWorkspaceRepoAsync,
  setupWorkspaceTestAsync,
  type TestWorkspaceInstallManager
} from './WorkspaceInstallManagerTestUtils';

describe('WorkspaceInstallManager install state', () => {
  const tempFolderPath: string = `${__dirname}/temp/WorkspaceInstallManagerState`;
  const prepareFixtureRepoAsync = prepareWorkspaceRepoAsync.bind(undefined, tempFolderPath);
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

  const patchHash = '44a465bcb3b0dca03df75f910d58d2e86889315cce0946e7454d39b6d61632b0';
  it.each([
    ['9.15.9', '{ hash: 46lhja5dudj25ymuv7xmv4h4by, path: patches/a.patch }'],
    ['10.27.0', `{ hash: ${patchHash}, path: patches/a.patch }`],
    ['11.29.0', patchHash],
    ['12.24.0', patchHash]
  ])(
    'checks the selected PNPM %s lockfile against shared patches, not local flags',
    async (version, record) => {
      const { config, subspace } = await prepareVariantSwitchAsync(version);
      const temp = subspace.getSubspaceTempFolderPath();
      const file = `${subspace.getSubspacePnpmPatchesFolderPath()}/a.patch`;
      subspace.getPnpmOptions()!.updateGlobalPatchedDependencies({ 'a@1.0.0': './patches/a.patch' });
      await FileSystem.writeFileAsync(
        subspace.getCommittedShrinkwrapFilePath('canary'),
        `${installedInjectedLockfile}\npatchedDependencies:\n  a@1.0.0: ${record}\n`
      );
      const check = (): Promise<void> =>
        createInstallManager(config, subspace, 'canary', {
          checkOnly: true,
          allowShrinkwrapUpdates: false
        }).doInstallAsync();
      await FileSystem.writeFileAsync(file, 'V2\n', { ensureFolderExists: true });
      await expect(check()).rejects.toThrow(AlreadyReportedError);
      await FileSystem.writeFileAsync(file, 'V1\r\n');
      await FileSystem.writeFileAsync(`${temp}/.pnpm-patch-refresh-canary.flag`, '{}');
      await check();
      subspace.getPnpmOptions()!.updateGlobalPatchedDependencies(undefined);
      await FileSystem.deleteFileAsync(`${temp}/.pnpm-patch-refresh-canary.flag`);
      await expect(check()).rejects.toThrow(AlreadyReportedError);
    }
  );

  it.each([
    ['9.15.9', '46lhja5dudj25ymuv7xmv4h4by'],
    ['10.27.0', patchHash]
  ])(
    'validates patches from the merged PNPM %s package.json before and after update',
    async (version, hash) => {
      const fixture = await prepareVariantSwitchAsync(version);
      const filename = fixture.subspace.getPnpmConfigFilePath();
      await JsonFile.saveAsync(
        {
          ...(await JsonFile.loadAsync(filename)),
          globalPatchedDependencies: { a: 'patches/a.patch', b: 'patches/overridden.patch' },
          unsupportedPackageJsonSettings: { pnpm: { patchedDependencies: { b: 'patches/b.patch' } } }
        },
        filename
      );
      const config = RushConfiguration.loadFromConfigurationFile(fixture.config.rushJsonFile);
      const subspace = config.getSubspace('consumer-subspace');
      const patches = subspace.getSubspacePnpmPatchesFolderPath();
      const lockfile = `${installedInjectedLockfile}\npatchedDependencies:
  a: { hash: ${hash}, path: patches/a.patch }
  b: { hash: ${hash}, path: patches/b.patch }
`;
      await FileSystem.writeFileAsync(subspace.getCommittedShrinkwrapFilePath('canary'), lockfile);
      for (const name of ['a', 'b']) {
        await FileSystem.writeFileAsync(`${patches}/${name}.patch`, 'V1\n', { ensureFolderExists: true });
      }
      const check = (): Promise<void> =>
        createInstallManager(config, subspace, 'canary', {
          checkOnly: true,
          allowShrinkwrapUpdates: false
        }).doInstallAsync();
      await check();
      const result = await PnpmShrinkwrapFile.loadFromStringAsync(lockfile, { subspaceHasNoProjects: false });
      const terminal = new Terminal(new StringBufferTerminalProvider());
      result.validateShrinkwrapAfterUpdate(config, subspace, terminal);
      expect(subspace.getPnpmOptions()!.globalPatchedDependencies!.b).toBe('patches/overridden.patch');
      await FileSystem.writeFileAsync(`${patches}/b.patch`, 'V2\n');
      await expect(check()).rejects.toThrow(AlreadyReportedError);
      expect(() => result.validateShrinkwrapAfterUpdate(config, subspace, terminal)).toThrow(
        'outdated patches'
      );
    }
  );

  it('runs PNPM instead of skipping an install after recovering an interrupted command', async () => {
    const config: RushConfiguration = await prepareFixtureRepoAsync({ pnpmVersion: '10.27.0' });
    const subspace: Subspace = config.defaultSubspace;
    // Every file that a skip compares is older than the last install.
    jest.spyOn(Utilities, 'isFileTimestampCurrentAsync').mockResolvedValue(true);
    const manager: TestWorkspaceInstallManager = createInstallManager(config);
    await manager.restoreInterruptedCommandStateForTestAsync(subspace);
    expect(await manager.canSkipInstallForTestAsync(subspace)).toBe(true);
    // An interrupted approval can change the installation without changing any of those files.
    await JsonFile.saveAsync(
      { files: { 'pnpm-workspace.yaml': 'packages: []' } },
      `${subspace.getSubspaceTempFolderPath()}/rush-pnpm-rollback.json`
    );
    const recovering: TestWorkspaceInstallManager = createInstallManager(config);
    await recovering.restoreInterruptedCommandStateForTestAsync(subspace);
    expect(await recovering.canSkipInstallForTestAsync(subspace)).toBe(false);
  });

  it.each([false, true])('recovers pending approvals before a real install (update: %s)', async (update) => {
    const { config, subspace } = await prepareVariantSwitchAsync('11.29.0');
    const temp = subspace.getSubspaceTempFolderPath();
    const journal = `${temp}/rush-pnpm-rollback.json`;
    const modules = 'node_modules/.modules.yaml';
    await JsonFile.saveAsync(
      { files: { 'pnpm-workspace.yaml': 'packages: []', [modules]: 'ignoredBuilds: [a]' } },
      journal
    );
    await FileSystem.writeFileAsync(`${temp}/${modules}`, 'ignoredBuilds: []');
    const install = (checkOnly: boolean): Promise<void> =>
      createInstallManager(config, subspace, 'canary', {
        checkOnly,
        allowShrinkwrapUpdates: !checkOnly && update
      }).doInstallAsync();
    await install(true);
    expect(await FileSystem.existsAsync(journal)).toBe(true);
    expect(await FileSystem.readFileAsync(`${temp}/${modules}`)).toBe('ignoredBuilds: []');
    // A later retry must not restore the older inputs over the regenerated ones.
    expect((await JsonFile.loadAsync(journal)).files).toEqual({
      'pnpm-workspace.yaml': await FileSystem.readFileAsync(`${temp}/pnpm-workspace.yaml`),
      [modules]: 'ignoredBuilds: [a]'
    });
    await expect(
      createInstallManager(config, subspace, 'canary', { rushPnpmContext: 'unlocked' }).doInstallAsync()
    ).rejects.toThrow('rush-pnpm command is running or was interrupted');
    expect(await FileSystem.existsAsync(journal)).toBe(true);
    jest.spyOn(Utilities, 'executeCommandWithRetryAsync').mockImplementation(async () => {
      expect(await FileSystem.existsAsync(journal)).toBe(false);
      await FileSystem.writeFileAsync(`${temp}/${modules}`, 'ignoredBuilds: [b]', {
        ensureFolderExists: true
      });
    });
    await install(false);
    expect(await FileSystem.existsAsync(journal)).toBe(false);
    expect(await FileSystem.readFileAsync(`${temp}/${modules}`)).toBe('ignoredBuilds: [b]');
  });

  it.each([
    { name: 'the follow-up of the command', options: { rushPnpmContext: 'follow-up' as const } },
    { name: 'a check-only install', options: {} }
  ])(
    'records the regenerated settings with the previous catalogs of a catalog command for $name',
    async ({ options }) => {
      const { config, subspace } = await prepareVariantSwitchAsync('11.29.0');
      const temp = subspace.getSubspaceTempFolderPath();
      const journal = `${temp}/rush-pnpm-rollback.json`;
      await JsonFile.saveAsync(
        { files: { 'pnpm-workspace.yaml': 'catalog: { react: ^18.0.0 }\n' } },
        journal
      );
      await createInstallManager(config, subspace, 'canary', {
        checkOnly: true,
        ...options
      }).doInstallAsync();
      const yaml: typeof import('js-yaml') = await import('js-yaml');
      const settings = yaml.load(await FileSystem.readFileAsync(`${temp}/pnpm-workspace.yaml`)) as Record<
        string,
        unknown
      >;
      delete settings.catalog;
      delete settings.catalogs;
      // A failed follow-up keeps settings saved meanwhile, and a retry still synchronizes the catalogs.
      expect(yaml.load((await JsonFile.loadAsync(journal)).files['pnpm-workspace.yaml'])).toEqual({
        ...settings,
        catalog: { react: '^18.0.0' }
      });
    }
  );

  it.each([
    ['11.29.0', ['consumer'], false],
    ['12.24.0', [], false],
    ['12.24.0', [], true]
  ])(
    'restores pending approvals before reading the PNPM %s layout of a real install (filter: %j, saved: %s)',
    async (version, filter, saved) => {
      const { config, subspace } = await prepareVariantSwitchAsync(version);
      const temp = subspace.getSubspaceTempFolderPath();
      const journal = `${temp}/rush-pnpm-rollback.json`;
      const modules = `${temp}/node_modules/.modules.yaml`;
      await JsonFile.saveAsync(
        {
          files: {
            'pnpm-workspace.yaml': 'packages: []',
            'node_modules/.modules.yaml': 'ignoredBuilds: [a]'
          },
          ...(saved && { allowBuilds: { other: false } })
        },
        journal
      );
      // Saved decisions are not restored, so the interrupted write itself must not stop the install.
      if (saved) await subspace.getPnpmOptions()!.updateGlobalAllowBuildsAsync({ other: false });
      // An interrupted PNPM write.
      await FileSystem.writeFileAsync(modules, saved ? 'broken: [' : '{"layoutVersion": [', {
        ensureFolderExists: true
      });
      jest.spyOn(Utilities, 'executeCommandWithRetryAsync').mockImplementation(async () => {
        expect(await FileSystem.existsAsync(journal)).toBe(false);
      });
      // Without the restore, reading the installed layout fails to parse the interrupted write.
      await createInstallManager(config, subspace, 'canary', {
        pnpmFilterArgumentValues: filter
      }).doInstallAsync();
      expect(await FileSystem.existsAsync(journal)).toBe(false);
      if (saved) expect(await FileSystem.existsAsync(modules)).toBe(false);
    }
  );

  it('recovers committed patch files before copying them for a real install', async () => {
    const { config, subspace } = await prepareVariantSwitchAsync('10.27.0');
    const temp = subspace.getSubspaceTempFolderPath();
    const journal = `${temp}/rush-pnpm-rollback.json`;
    const committed = subspace.getSubspacePnpmPatchesFolderPath();
    const shared = path.resolve(committed, 'x.patch');
    // One mapping refers to the committed file directly, and another to its generated copy.
    subspace.getPnpmOptions()!.updateGlobalPatchedDependencies({
      'a@1.0.0': path.relative(temp, shared).split(path.sep).join('/'),
      'a@1.0.1': 'patches/x.patch'
    });
    // PNPM deleted the shared file while removing a patch, and Rush was interrupted while publishing another.
    // An older Rush recorded the publication of z.patch without its contents, which changed since.
    await JsonFile.saveAsync(
      {
        files: { 'pnpm-workspace.yaml': 'packages: []' },
        protectedPatchFiles: { [shared]: 'shared' },
        publishingPatchFiles: ['y.patch', 'z.patch']
      },
      journal
    );
    // An interrupted write can leave its temporary file, which Rush keeps because another file can have its name.
    await FileSystem.writeFileAsync(`${committed}/y.patch.0123456789abcdef.tmp`, 'partial', {
      ensureFolderExists: true
    });
    await FileSystem.writeFileAsync(`${committed}/z.patch`, 'edited');
    jest.spyOn(Utilities, 'executeCommandWithRetryAsync').mockImplementation(async () => {
      expect(await FileSystem.readFolderItemNamesAsync(`${temp}/patches`)).toEqual([
        'x.patch',
        'y.patch.0123456789abcdef.tmp',
        'z.patch'
      ]);
      expect(await FileSystem.readFileAsync(`${temp}/patches/x.patch`)).toBe('shared');
      throw new Error('installed');
    });
    await expect(createInstallManager(config, subspace, 'canary').doInstallAsync()).rejects.toThrow(
      'installed'
    );
    expect(await FileSystem.readFolderItemNamesAsync(committed)).toEqual([
      'x.patch',
      'y.patch.0123456789abcdef.tmp',
      'z.patch'
    ]);
    expect(await FileSystem.readFileAsync(`${committed}/y.patch.0123456789abcdef.tmp`)).toBe('partial');
    expect(await FileSystem.existsAsync(journal)).toBe(false);
  });

  it('keeps patch edits through a clean update and clears only a published patch refresh', async () => {
    const { config, subspace, flag } = await prepareVariantSwitchAsync('11.29.0');
    const temp = subspace.getSubspaceTempFolderPath();
    const edits = `${temp}/node_modules/.pnpm_patches`;
    const installed = `${temp}/node_modules/b/index.js`;
    const rollback = `${temp}/rush-pnpm-rollback.json`;
    const marker = `${temp}/.pnpm-patch-refresh-canary.flag`;
    const defaultMarker = `${temp}/.pnpm-patch-refresh.flag`;
    await FileSystem.deleteFileAsync(flag.path);
    await FileSystem.writeFileAsync(marker, '');
    await FileSystem.writeFileAsync(defaultMarker, '');
    await FileSystem.writeFileAsync(`${edits}/state.json`, '{}', { ensureFolderExists: true });
    await FileSystem.writeFileAsync(`${edits}/b/index.js`, 'edit', { ensureFolderExists: true });
    await FileSystem.writeFileAsync(installed, 'installed', { ensureFolderExists: true });
    await JsonFile.saveAsync({ files: { 'pnpm-workspace.yaml': 'packages: []' } }, rollback);
    await FileSystem.writeFileAsync(
      subspace.getCommittedShrinkwrapFilePath('canary'),
      `${installedInjectedLockfile}\npatchedDependencies: { removed: obsolete }\n`
    );
    const command = jest
      .spyOn(Utilities, 'executeCommandWithRetryAsync')
      .mockRejectedValueOnce(new Error('install failed'))
      .mockResolvedValueOnce(undefined)
      .mockImplementation(async () =>
        FileSystem.writeFileAsync(subspace.getTempShrinkwrapFilename(), installedInjectedLockfile)
      );
    const update = (): Promise<void> => createInstallManager(config, subspace, 'canary').doInstallAsync();
    await expect(
      createInstallManager(config, subspace, 'canary', {
        checkOnly: true,
        allowShrinkwrapUpdates: false
      }).doInstallAsync()
    ).rejects.toThrow(AlreadyReportedError);
    // Regeneration doesn't restore pending approvals and can race a live rush-pnpm command.
    expect(await FileSystem.existsAsync(rollback)).toBe(true);
    configQuery.mockResolvedValue(configResult({ lockfile: false }));
    await expect(update()).rejects.toThrow('cannot disable the shared PNPM lockfile');
    configQuery.mockResolvedValue(configResult({}));
    expect(await FileSystem.existsAsync(marker)).toBe(true);
    expect(command).not.toHaveBeenCalled();
    await expect(update()).rejects.toThrow('install failed');
    expect(await FileSystem.existsAsync(marker)).toBe(true);
    expect(await FileSystem.existsAsync(installed)).toBe(false);
    expect(await FileSystem.readFileAsync(`${edits}/b/index.js`)).toBe('edit');
    const sync = jest.spyOn(Utilities, 'syncFile');
    await expect(update()).rejects.toThrow('PNPM left outdated patches');
    expect(await FileSystem.existsAsync(marker)).toBe(true);
    await update();
    expect(sync).toHaveBeenCalledWith(
      subspace.getTempShrinkwrapFilename(),
      subspace.getCommittedShrinkwrapFilePath('canary')
    );
    expect(await FileSystem.existsAsync(marker)).toBe(false);
    expect(await FileSystem.existsAsync(defaultMarker)).toBe(true);
    expect(await FileSystem.existsAsync(rollback)).toBe(false);
    expect(await FileSystem.readFileAsync(`${edits}/state.json`)).toBe('{}');
    expect(await FileSystem.readFileAsync(`${edits}/b/index.js`)).toBe('edit');
  });

  it.each(['clean install', 'retry', 'link without edits'])(
    'does not empty the target of a linked node_modules folder on a %s',
    async (scenario) => {
      const { config, subspace, flag } = await prepareVariantSwitchAsync('11.29.0');
      const modules: string = `${subspace.getSubspaceTempFolderPath()}/node_modules`;
      // For example, the folder is on another drive.
      const target: string = `${tempFolderPath}/linked-node_modules`;
      await FileSystem.moveAsync({ sourcePath: modules, destinationPath: target });
      if (scenario !== 'link without edits') {
        await FileSystem.writeFileAsync(`${target}/.pnpm_patches/b/index.js`, 'edit', {
          ensureFolderExists: true
        });
      }
      const link = (): Promise<void> =>
        FileSystem.createSymbolicLinkJunctionAsync({ linkTargetPath: target, newLinkPath: modules });
      if (scenario !== 'retry') await link();
      await FileSystem.deleteFileAsync(flag.path);
      const execute: jest.SpyInstance = jest
        .spyOn(Utilities, 'executeCommandAsync')
        .mockImplementation(async () => {
          if (scenario === 'retry' && execute.mock.calls.length === 1) {
            // The next attempt starts with a new folder.
            await FileSystem.deleteFolderAsync(modules);
            await link();
          }
          throw new Error('install failed');
        });
      const install: Promise<void> = createInstallManager(config, subspace, 'canary', {
        maxInstallAttempts: 2
      }).doInstallAsync();
      if (scenario === 'link without edits') {
        await expect(install).rejects.toThrow('install failed');
        expect(FileSystem.getLinkStatistics(modules).isSymbolicLink()).toBe(false);
      } else {
        await expect(install).rejects.toThrow(
          'Reinstalling would remove the link to unfinished "pnpm patch" edits'
        );
        expect(execute).toHaveBeenCalledTimes(scenario === 'retry' ? 1 : 0);
        expect(FileSystem.getLinkStatistics(modules).isSymbolicLink()).toBe(true);
        expect(await FileSystem.readFileAsync(`${target}/.pnpm_patches/b/index.js`)).toBe('edit');
      }
      expect(await FileSystem.readFileAsync(`${target}/.pnpm/lock.yaml`)).toBe('installed');
    }
  );

  it.each(['fresh install', 'variant switch'])(
    'exposes the requested lockfiles to beforeInstall on a PNPM 12 %s',
    async (scenario) => {
      const { config, subspace } = await prepareVariantSwitchAsync();
      const wanted: string = subspace.getTempShrinkwrapFilename();
      const preinstall: string = subspace.getTempShrinkwrapPreinstallFilePath();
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
      });
      const afterInstallAsync = jest.fn();
      jest.spyOn(Utilities, 'executeCommandWithRetryAsync').mockResolvedValue(undefined);
      await createInstallManager(config, subspace, 'canary', {
        allowShrinkwrapUpdates: false,
        beforeInstallAsync,
        afterInstallAsync
      }).doInstallAsync();
      expect(beforeInstallAsync).toHaveBeenCalledTimes(1);
      expect(afterInstallAsync).toHaveBeenCalledTimes(1);
      expect(configQuery).not.toHaveBeenCalledWith(
        expect.objectContaining({ command: config.packageManagerToolFilename })
      );
      expect(await FileSystem.readFileAsync(wanted)).toBe(installedInjectedLockfile);
      expect(await JsonFile.loadAsync(config.currentVariantJsonFilePath)).toEqual({ variant: 'canary' });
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
      const install = jest.spyOn(Utilities, 'executeCommandWithRetryAsync').mockResolvedValue(undefined);
      const terminalProvider: StringBufferTerminalProvider = new StringBufferTerminalProvider();
      const resolution: Promise<void> = createInstallManager(config, subspace, 'canary', {
        allowShrinkwrapUpdates: false,
        resolutionOnly: true,
        terminal: new Terminal(terminalProvider),
        beforeInstallAsync: async () => {
          // A directory at the destination prevents rollback on Windows and POSIX.
          await FileSystem.deleteFileAsync(wanted);
          await FileSystem.ensureFolderAsync(wanted);
          if (outcome === 'failed') {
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
    async ({ pnpmVersion, change, requested, locked, stale, retargeted }) => {
      const config: RushConfiguration = await prepareFixtureRepoAsync({
        pnpmVersion,
        workspaceSettings:
          change === 'included'
            ? { include: { './shared.yaml': ['configDependencies'] } }
            : { ...(requested && { configDependencies: requested }) }
      });
      const subspace: Subspace = config.defaultSubspace;
      await JsonFile.saveAsync(
        { configDependencies: { cfg: '1.0.0' } },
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
          : `---\nlockfileVersion: '9.0'\nimporters:\n  .:\n    configDependencies: ${locked}\n---\n`;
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
                      'A tarball in configDependencies pins a different version. If PNPM rejects its ' +
                        'integrity, run "rush update --full".'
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
      }
    ): Promise<{
      config: RushConfiguration;
      subspace: Subspace;
      configDependencyFolder: string;
      installConfigDependencyAsync: () => Promise<void>;
    }> {
      const config: RushConfiguration = await prepareFixtureRepoAsync({ pnpmVersion, workspaceSettings });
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

    it('restores a missing configuration package that the pnpmfile does not use', async () => {
      const { config, subspace, configDependencyFolder, installConfigDependencyAsync } =
        await prepareConfigHookAsync('12.24.0');
      await FileSystem.writeFileAsync(
        subspace.getPnpmfilePath(),
        'exports.hooks = { readPackage: pkg => pkg };'
      );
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
    });

    it('runs the hook with the platform environment semantics that PNPM uses', async () => {
      const { config, subspace, configDependencyFolder, installConfigDependencyAsync } =
        await prepareConfigHookAsync('12.24.0');
      // Windows environment variable names are case-insensitive, also for the hook that PNPM runs.
      const installHookAsync = async (): Promise<void> => {
        await installConfigDependencyAsync();
        await FileSystem.writeFileAsync(
          `${configDependencyFolder}/index.js`,
          `exports.readPackage = pkg => {
  if (process.env.config_hook_case !== (process.platform === 'win32' ? '1' : undefined)) {
    throw new Error('unexpected env case');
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
    });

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
