// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import * as path from 'node:path';

import { AlreadyReportedError, FileSystem, JsonFile } from '@rushstack/node-core-library';
import { StringBufferTerminalProvider, Terminal } from '@rushstack/terminal';

import { RushConfiguration } from '../../api/RushConfiguration';
import type { Subspace } from '../../api/Subspace';
import { InstallHelpers } from '../installManager/InstallHelpers';
import { checkIncludedPatchesAsync } from '../pnpm/PnpmLinkExclusion';
import { PnpmShrinkwrapFile } from '../pnpm/PnpmShrinkwrapFile';
import {
  getPatchFileHash,
  RUSH_PNPM_INSTALLED_VARIANT_FILENAME,
  tryGetRecordedInstalledVariant
} from '../pnpm/RushPnpmSyncState';
import { Utilities } from '../../utilities/Utilities';
import {
  cleanupWorkspaceTestAsync,
  configResult,
  createFixtureRepoAsync,
  createInstallManager,
  createVariantSwitchAsync,
  getConfigDependencyDocument,
  getShrinkwrapText,
  installedInjectedLockfile,
  setupWorkspaceTestAsync,
  type TestWorkspaceInstallManager
} from './WorkspaceInstallManagerTestUtilities';

describe('WorkspaceInstallManager patches and command recovery', () => {
  const tempFolderPath: string = `${__dirname}/temp/WorkspaceInstallManagerRecovery`;
  const prepareFixtureRepoAsync = createFixtureRepoAsync.bind(undefined, tempFolderPath);
  const prepareVariantSwitchAsync = createVariantSwitchAsync.bind(undefined, tempFolderPath);
  let configQuery: jest.SpyInstance;
  beforeEach(async () => {
    configQuery = await setupWorkspaceTestAsync(tempFolderPath);
  });
  afterEach(async () => {
    await cleanupWorkspaceTestAsync(tempFolderPath);
  });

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

  it.each([
    { name: 'a locked install', options: {}, kept: false },
    { name: 'a locked install whose preparation fails', options: {}, failure: 'preparation', kept: true },
    { name: 'a locked install whose PNPM run fails', options: {}, failure: 'install', kept: true },
    { name: 'the follow-up of a command', options: { rushPnpmContext: 'follow-up' as const }, kept: true },
    { name: 'a check-only install', options: { checkOnly: true }, kept: true }
  ])('keeps the variant that a command recorded, unless $name replaces it', async (row) => {
    const { config, subspace } = await prepareVariantSwitchAsync('11.29.0');
    const temp: string = subspace.getSubspaceTempFolderPath();
    await JsonFile.saveAsync({ variant: 'canary' }, `${temp}/${RUSH_PNPM_INSTALLED_VARIANT_FILENAME}`);
    const install = jest.spyOn(Utilities, 'executeCommandWithRetryAsync');
    if (row.failure === 'install') install.mockRejectedValue(new Error('install failed'));
    else install.mockResolvedValue(undefined);
    const manager: TestWorkspaceInstallManager = createInstallManager(config, subspace, 'canary', {
      allowShrinkwrapUpdates: false,
      ...row.options
    });
    if (row.failure === 'preparation') {
      jest
        .spyOn(
          manager as unknown as { prepareCommonTempAsync: () => Promise<unknown> },
          'prepareCommonTempAsync'
        )
        .mockRejectedValue(new Error('preparation failed'));
    }
    const result: Promise<void> = manager.doInstallAsync();
    if (row.failure) await expect(result).rejects.toThrow(`${row.failure} failed`);
    else await result;
    expect(tryGetRecordedInstalledVariant(temp)).toBe(row.kept ? 'canary' : undefined);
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
    ).rejects.toThrow(
      'A rush-pnpm command is running or was interrupted. Wait for it to finish, then run ' +
        '"rush install --subspace consumer-subspace --variant canary".'
    );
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

  it.each([
    { env: { 'a@1.0.0': 'patches/y.patch' }, kept: true },
    // PNPM applies the mapping, but Rush cannot tell which file it refers to.
    { env: { 'a@1.0.0': { path: 'patches/y.patch' } }, kept: true },
    { env: { 'a@1.0.0': 'patches/z.patch' }, kept: false }
  ])(
    'keeps the committed patch files that PNPM 12 takes from the environment when it recovers ($env)',
    async ({ env, kept }) => {
      // Rush does not save these mappings, so no saved mapping refers to the file that an interrupted command
      // published, but the install reads them.
      process.env.PNPM_CONFIG_PATCHED_DEPENDENCIES = JSON.stringify(env);
      const { config, subspace } = await prepareVariantSwitchAsync('12.30.1');
      const temp = subspace.getSubspaceTempFolderPath();
      const journal = `${temp}/rush-pnpm-rollback.json`;
      const committed = subspace.getSubspacePnpmPatchesFolderPath();
      await JsonFile.saveAsync(
        {
          files: { 'pnpm-workspace.yaml': 'packages: []' },
          publishingPatchFiles: ['y.patch'],
          publishingPatchFileHashes: { 'y.patch': getPatchFileHash('Y') }
        },
        journal
      );
      await FileSystem.writeFileAsync(`${committed}/y.patch`, 'Y', { ensureFolderExists: true });
      await FileSystem.writeFileAsync(`${committed}/z.patch`, 'Z');
      jest.spyOn(Utilities, 'executeCommandWithRetryAsync').mockImplementation(async () => {
        expect(await FileSystem.readFolderItemNamesAsync(`${temp}/patches`)).toEqual(
          kept ? ['y.patch', 'z.patch'] : ['z.patch']
        );
        throw new Error('installed');
      });
      await expect(createInstallManager(config, subspace, 'canary').doInstallAsync()).rejects.toThrow(
        'installed'
      );
      expect(await FileSystem.readFolderItemNamesAsync(committed)).toEqual(
        kept ? ['y.patch', 'z.patch'] : ['z.patch']
      );
      expect(await FileSystem.existsAsync(journal)).toBe(false);
    }
  );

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
    await expect(update()).rejects.toThrow(
      'PNPM left outdated patches in "' +
        subspace.getTempShrinkwrapFilename() +
        '". Make sure lockfile ' +
        'generation is enabled and run "rush update --subspace consumer-subspace --variant canary" again.'
    );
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

  it.each([
    {
      where: 'inside',
      target: 'node_modules/saved-edits',
      alias: false,
      message: 'would delete the unfinished "pnpm patch" edits'
    },
    {
      where: 'behind a link inside',
      target: 'node_modules/saved-edits',
      alias: true,
      message: 'would delete the unfinished "pnpm patch" edits'
    },
    {
      where: 'outside, through a link inside',
      target: 'saved-edits',
      alias: true,
      message: 'would delete the link'
    }
  ])(
    'refuses a clean install that would delete what a link to patch edits points to, or a link on the way, $where node_modules',
    async ({ target, alias, message }) => {
      const { config, subspace, flag } = await prepareVariantSwitchAsync('11.29.0');
      const temp: string = subspace.getSubspaceTempFolderPath();
      const modules: string = `${temp}/node_modules`;
      const saved: string = `${temp}/${target}`;
      await FileSystem.writeFileAsync(`${saved}/b/index.js`, 'edit', { ensureFolderExists: true });
      let linkTarget: string = saved;
      if (alias) {
        linkTarget = `${modules}/alias`;
        await FileSystem.createSymbolicLinkJunctionAsync({ linkTargetPath: saved, newLinkPath: linkTarget });
      }
      await FileSystem.createSymbolicLinkJunctionAsync({
        linkTargetPath: linkTarget,
        newLinkPath: `${modules}/.pnpm_patches`
      });
      await FileSystem.deleteFileAsync(flag.path);
      const execute: jest.SpyInstance = jest
        .spyOn(Utilities, 'executeCommandAsync')
        .mockRejectedValue(new Error('install failed'));

      await expect(createInstallManager(config, subspace, 'canary').doInstallAsync()).rejects.toThrow(
        message
      );

      expect(execute).not.toHaveBeenCalled();
      expect(await FileSystem.readFileAsync(`${modules}/.pnpm_patches/b/index.js`)).toBe('edit');
      expect(await FileSystem.readFileAsync(`${saved}/b/index.js`)).toBe('edit');
    }
  );

  it('keeps a link to patch edits beside node_modules through a clean install', async () => {
    const { config, subspace, flag } = await prepareVariantSwitchAsync('11.29.0');
    const temp: string = subspace.getSubspaceTempFolderPath();
    const modules: string = `${temp}/node_modules`;
    const saved: string = `${temp}/saved-edits`;
    const installed: string = `${modules}/installed.txt`;
    await FileSystem.writeFileAsync(`${saved}/b/index.js`, 'edit', { ensureFolderExists: true });
    await FileSystem.writeFileAsync(installed, 'installed');
    await FileSystem.createSymbolicLinkJunctionAsync({
      linkTargetPath: saved,
      newLinkPath: `${modules}/.pnpm_patches`
    });
    await FileSystem.deleteFileAsync(flag.path);
    jest.spyOn(Utilities, 'executeCommandAsync').mockRejectedValue(new Error('install failed'));

    await expect(createInstallManager(config, subspace, 'canary').doInstallAsync()).rejects.toThrow(
      'install failed'
    );

    expect(await FileSystem.readFileAsync(`${modules}/.pnpm_patches/b/index.js`)).toBe('edit');
    expect(await FileSystem.readFileAsync(`${saved}/b/index.js`)).toBe('edit');
    expect(await FileSystem.existsAsync(installed)).toBe(false);
  });

  it.each([
    { source: 'none', pnpmVersion: '12.24.0', deferred: false },
    { source: 'an updateConfig hook', pnpmVersion: '12.24.0', deferred: true },
    // Only PNPM 12 takes patches from the environment.
    { source: 'the environment', pnpmVersion: '11.29.0', deferred: false }
  ])(
    'leaves patches that PNPM $pnpmVersion may take from $source',
    async ({ source, pnpmVersion, deferred }) => {
      if (source === 'an updateConfig hook') {
        process.env.PNPM_CONFIG_GLOBAL_PNPMFILE = `${tempFolderPath}/settings.cjs`;
      } else if (source === 'the environment') {
        // Rush passes this spelling to PNPM 11 and later as PNPM_CONFIG_PATCHED_DEPENDENCIES.
        process.env.pnpm_config_patched_dependencies = '{"foo@1.0.1":"patches/foo@1.0.1.patch"}';
      }
      const configuration = await prepareFixtureRepoAsync({ pnpmVersion });
      const subspace = configuration.defaultSubspace;
      await subspace.getRepoState().refreshStateAsync(configuration, subspace);
      const lockfile = await PnpmShrinkwrapFile.loadFromStringAsync(
        JSON.stringify({
          lockfileVersion: '9.0',
          importers: {
            '.': {},
            '../../../a': { dependencies: { react: { specifier: 'catalog:', version: '18.0.0' } } },
            '../../../b': { dependencies: { foo: { specifier: '~1.0.0', version: '1.0.1' } } },
            '../../../c': { dependencies: { b: { specifier: 'workspace:*', version: 'link:../b' } } }
          },
          // No Rush setting has this patch.
          patchedDependencies: { 'foo@1.0.1': 'abc' }
        }),
        { subspaceHasNoProjects: false }
      );
      const { shrinkwrapIsUpToDate, shrinkwrapWarnings } = await createInstallManager(
        configuration,
        subspace,
        undefined,
        { allowShrinkwrapUpdates: false }
      ).prepareCommonTempForTestAsync(subspace, lockfile, '');
      expect(shrinkwrapWarnings).toEqual(
        deferred ? [] : ['The lockfile still needs to be refreshed after a PNPM patch change.']
      );
      expect(shrinkwrapIsUpToDate).toBe(deferred);
    }
  );

  it.each<{ source: string; override?: string; patch?: string; file: string }>([
    { source: 'environment', override: '{"foo@1.0.1":"env.patch"}', file: 'env.patch' },
    { source: 'local include', override: undefined, file: 'shared/included.patch' },
    { source: 'environment over include', override: '{"foo@1.0.1":"env.patch"}', file: 'env.patch' },
    // PNPM moves a relative path with the included file and reads a backslash in it as a separator on any platform.
    // It leaves a path that starts with "~" or "$" for the workspace root to resolve.
    ...[
      ['a backslash separator', 'patches\\included.patch', 'shared/patches/included.patch'],
      ['a leading tilde', '~/included.patch', '~/included.patch'],
      ['a leading variable', '$DIR/included.patch', '$DIR/included.patch']
    ].map(([name, patch, file]) => ({
      source: `local include with ${name}`,
      override: undefined,
      patch,
      file
    })),
    ...['', ' ', 'garbage', '[]', 'null', 'true', '"path"', '{"foo":42}', '{"foo":"x","bar":false}'].map(
      (override) => ({ source: `ignored ${override}`, override, file: 'shared/included.patch' })
    )
  ])(
    'checks external patch hashes from $source without a refresh marker',
    async ({ source, override, patch = 'included.patch', file }) => {
      if (override !== undefined) process.env.pnpm_config_patched_dependencies = override;
      const config = await prepareFixtureRepoAsync({
        pnpmVersion: '12.24.0',
        workspaceSettings:
          source === 'environment' ? {} : { include: { './shared/settings.yaml': ['patchedDependencies'] } }
      });
      const subspace = config.defaultSubspace;
      const folder = subspace.getSubspaceTempFolderPath();
      await FileSystem.writeFileAsync(
        `${folder}/shared/settings.yaml`,
        `patchedDependencies:\n  foo@1.0.1: '${patch}'\n`,
        { ensureFolderExists: true }
      );
      await subspace.getRepoState().refreshStateAsync(config, subspace);
      const lockfile = await PnpmShrinkwrapFile.loadFromStringAsync(
        `${getShrinkwrapText('catalog:')}\npatchedDependencies:\n  foo@1.0.1: ${getPatchFileHash('initial')}\n`,
        { subspaceHasNoProjects: false }
      );
      for (const [contents, allowShrinkwrapUpdates] of [
        ['initial', false],
        ['changed', false],
        ['changed', true]
      ] as const) {
        await FileSystem.writeFileAsync(`${folder}/${file}`, contents, { ensureFolderExists: true });
        const manager = createInstallManager(config, subspace, undefined, {
          allowShrinkwrapUpdates,
          checkOnly: !allowShrinkwrapUpdates
        });
        const { shrinkwrapIsUpToDate, shrinkwrapWarnings } = await manager.prepareCommonTempForTestAsync(
          subspace,
          lockfile,
          ''
        );
        expect(shrinkwrapWarnings).toEqual(
          contents === 'initial'
            ? []
            : ['The lockfile still needs to be refreshed after a PNPM patch change.']
        );
        expect(shrinkwrapIsUpToDate).toBe(contents === 'initial');
      }
    }
  );

  it.each([
    {
      form: 'a detailed entry',
      yaml: 'patchedDependencies:\n  foo@1.0.1:\n    path: included.patch\n    unused: ignore\n'
    },
    { form: 'a rules section', yaml: 'patchedDependencies:\n  rules:\n    foo@1.0.1: included.patch\n' },
    {
      form: 'detailed rules',
      yaml: 'patchedDependencies:\n  rules:\n    foo@1.0.1:\n      path: included.patch\n      unused: warn\n'
    },
    { form: 'an environment entry', env: '{"foo@1.0.1":{"path":"env.patch","unused":"ignore"}}' }
  ])('leaves $form that PNPM 12.30 reads to PNPM', async ({ yaml, env }) => {
    if (env) process.env.pnpm_config_patched_dependencies = env;
    const config = await prepareFixtureRepoAsync({
      pnpmVersion: '12.30.1',
      workspaceSettings: env ? {} : { include: { './shared/settings.yaml': ['patchedDependencies'] } }
    });
    const subspace = config.defaultSubspace;
    if (yaml) {
      await FileSystem.writeFileAsync(`${subspace.getSubspaceTempFolderPath()}/shared/settings.yaml`, yaml, {
        ensureFolderExists: true
      });
    }
    await subspace.getRepoState().refreshStateAsync(config, subspace);
    const lockfile = await PnpmShrinkwrapFile.loadFromStringAsync(
      `${getShrinkwrapText('catalog:')}\npatchedDependencies:\n  foo@1.0.1: ${getPatchFileHash('initial')}\n`,
      { subspaceHasNoProjects: false }
    );

    // Rush can't tell which patches PNPM applies, so it checks the lockfile PNPM writes instead.
    await expect(
      createInstallManager(config, subspace, undefined, {
        allowShrinkwrapUpdates: false,
        checkOnly: true
      }).prepareCommonTempForTestAsync(subspace, lockfile, '')
    ).rejects.toThrow(
      'Rush cannot check the patches supplied by the PNPM configuration. ' +
        'Run "rush install --subspace default" instead.'
    );
    const update = await createInstallManager(config, subspace).prepareCommonTempForTestAsync(
      subspace,
      lockfile,
      ''
    );
    expect(update.shrinkwrapIsUpToDate).toBe(false);
  });

  it('does not skip validation when a patch override disappears but a hook still controls settings', async () => {
    process.env.PNPM_CONFIG_GLOBAL_PNPMFILE = `${tempFolderPath}/settings.cjs`;
    const config = await prepareFixtureRepoAsync({ pnpmVersion: '12.30.1' });
    const subspace = config.defaultSubspace;
    await subspace.getRepoState().refreshStateAsync(config, subspace);
    jest.spyOn(Utilities, 'isFileTimestampCurrentAsync').mockResolvedValue(true);
    for (const patches of ['', 'patchedDependencies: { foo: old }\n']) {
      const lockfile = await PnpmShrinkwrapFile.loadFromStringAsync(getShrinkwrapText('catalog:') + patches, {
        subspaceHasNoProjects: false
      });
      const manager = createInstallManager(config, subspace, undefined, { allowShrinkwrapUpdates: false });
      await manager.prepareCommonTempForTestAsync(subspace, lockfile, '');
      expect(await manager.canSkipInstallForTestAsync(subspace)).toBe(!patches);
    }
  });

  it('refuses to save PNPM output missing the environment patch', async () => {
    process.env.PNPM_CONFIG_PATCHED_DEPENDENCIES = '{"foo@1.0.0":"env.patch"}';
    const config = await prepareFixtureRepoAsync({ pnpmVersion: '12.30.1' });
    const subspace = config.defaultSubspace;
    const committed = subspace.getCommittedShrinkwrapFilePath();
    const stale = getShrinkwrapText('catalog:');
    await subspace.getRepoState().refreshStateAsync(config, subspace);
    await FileSystem.writeFileAsync(committed, stale);
    await FileSystem.writeFileAsync(`${subspace.getSubspaceTempFolderPath()}/env.patch`, 'new');
    jest.spyOn(InstallHelpers, 'ensureLocalPackageManagerAsync').mockResolvedValue(undefined);
    const install = jest.spyOn(Utilities, 'executeCommandWithRetryAsync').mockImplementation(async () => {
      await FileSystem.writeFileAsync(subspace.getTempShrinkwrapFilename(), `${stale}\n# PNPM output\n`);
    });
    await expect(createInstallManager(config).doInstallAsync()).rejects.toThrow('PNPM left outdated patches');
    expect(install).toHaveBeenCalled();
    expect(await FileSystem.readFileAsync(committed)).toBe(stale);
  });

  // PNPM 12.31 prunes the patches that the environment marks, and deletes the file that the environment maps
  // for "patch-remove", both without a journal entry for the file.
  it.each([
    {
      env: '{"rules":{"foo@1.0.1":"a.patch"},"unused":"prune"}',
      command: undefined,
      error: 'prunes unused patches'
    },
    {
      env: '{"foo@1.0.1":{"path":"a.patch","unused":"prune"}}',
      command: 'patch-commit',
      error: 'prunes unused patches'
    },
    {
      env: '{"foo@1.0.1":"alt/a.patch"}',
      command: 'patch-remove',
      error: 'replaces the patches of the workspace'
    },
    { env: '{}', command: 'patch-commit', error: 'replaces the patches of the workspace' }
  ])(
    'refuses "$command" with PNPM_CONFIG_PATCHED_DEPENDENCIES=$env before PNPM runs',
    async ({ env, command, error }) => {
      process.env.pnpm_config_patched_dependencies = env;
      const config = await prepareFixtureRepoAsync({ pnpmVersion: '12.31.0' });
      await expect(checkIncludedPatchesAsync(config, config.defaultSubspace, command)).rejects.toThrow(error);
    }
  );

  it.each([
    { env: '{"foo@1.0.1":"alt/a.patch"}', command: undefined },
    { env: '{"rules":{"foo@1.0.1":"a.patch"},"unused":"warn"}', command: undefined },
    { env: 'garbage', command: 'patch-remove' },
    { env: undefined, command: 'patch-remove' }
  ])(
    'accepts "$command" with PNPM_CONFIG_PATCHED_DEPENDENCIES=$env that cannot prune or redirect a save',
    async ({ env, command }) => {
      if (env) process.env.pnpm_config_patched_dependencies = env;
      const config = await prepareFixtureRepoAsync({ pnpmVersion: '12.31.0' });
      await expect(
        checkIncludedPatchesAsync(config, config.defaultSubspace, command)
      ).resolves.toBeUndefined();
    }
  );

  it.each([
    ['9.15.9', 'global'],
    ['10.34.10', 'global'],
    ['10.34.10', 'local'],
    ['11.29.1', 'global'],
    ['11.29.1', 'local'],
    ['12.30.1', 'global'],
    ['12.30.1', 'included global'],
    ['12.30.1', 'local'],
    ['12.30.1', 'link-only include']
  ])('compares PNPM %s patch contents with a %s setting', async (pnpmVersion, source) => {
    const legacy = parseInt(pnpmVersion, 10) <= 10;
    const file = 'foo.patch';
    const mapping = { 'foo@1.0.0': file };
    const config = await prepareFixtureRepoAsync({
      pnpmVersion,
      buildSettings: legacy
        ? { unsupportedPackageJsonSettings: { pnpm: { patchedDependencies: mapping } } }
        : {},
      workspaceSettings:
        source === 'link-only include'
          ? { configDependencies: { cfg: '1.0.0' }, include: { cfg: ['excludeLinksFromLockfile'] } }
          : source === 'included global'
            ? { include: { './hooks.yaml': ['globalPnpmfile'] } }
            : {}
    });
    const subspace = config.defaultSubspace;
    const folder = subspace.getSubspaceTempFolderPath();
    if (!legacy) subspace.getPnpmOptions()!.updateGlobalPatchedDependencies(mapping);
    let npmrc = '';
    if (source !== 'link-only include') {
      const hook = source === 'local' ? subspace.getPnpmfilePath() : `${tempFolderPath}/global.cjs`;
      await FileSystem.writeFileAsync(hook, 'exports.hooks = { readPackage: (p) => p };');
      if (source === 'included global') {
        Object.defineProperty(config, 'subspacesFeatureEnabled', { value: false });
        await FileSystem.writeFileAsync(`${folder}/hooks.yaml`, `globalPnpmfile: '${hook}'`);
      } else if (source === 'global') {
        if (legacy) npmrc = `global-pnpmfile=${hook}`;
        else process.env.PNPM_CONFIG_GLOBAL_PNPMFILE = hook;
      }
    }
    await subspace.getRepoState().refreshStateAsync(config, subspace);
    const hash = pnpmVersion.startsWith('9.') ? '46lhja5dudj25ymuv7xmv4h4by' : patchHash;
    const record = legacy ? `{ hash: ${hash}, path: ${file} }` : hash;
    const lockfile = await PnpmShrinkwrapFile.loadFromStringAsync(
      (source === 'link-only include' ? getConfigDependencyDocument('cfg') : '') +
        `${getShrinkwrapText('catalog:')}\npatchedDependencies:\n  foo@1.0.0: ${record}\n`,
      { subspaceHasNoProjects: false }
    );
    for (const [contents, checkOnly, allowShrinkwrapUpdates] of [
      ['V1\n', true, false],
      ['V2\n', true, false],
      ['V2\n', false, false],
      ['V2\n', false, true]
    ] as const) {
      await FileSystem.writeFileAsync(`${folder}/${file}`, contents);
      const manager = createInstallManager(config, subspace, undefined, {
        checkOnly,
        allowShrinkwrapUpdates
      });
      const result = await manager.prepareCommonTempForTestAsync(subspace, lockfile, npmrc);
      expect(result.shrinkwrapIsUpToDate).toBe(contents === 'V1\n');
      if (contents === 'V2\n') {
        expect(result.shrinkwrapWarnings).toContainEqual(expect.stringContaining('patch change'));
      }
    }
  });

  it.each(['node_modules/.pnpm-config/cfg-other/bar.patch', 'pnpm-patches/bar.patch'])(
    'still checks %s when a declared configuration package needs to be restored',
    async (local) => {
      const config = await prepareFixtureRepoAsync({
        pnpmVersion: '12.30.1',
        workspaceSettings: { configDependencies: { cfg: '1.0.0' } }
      });
      const subspace = config.defaultSubspace;
      const folder = subspace.getSubspaceTempFolderPath();
      subspace.getPnpmOptions()!.updateGlobalPatchedDependencies({
        foo: 'node_modules/.pnpm-config/cfg/foo.patch',
        bar: local
      });
      await subspace.getRepoState().refreshStateAsync(config, subspace);
      const lockfile = await PnpmShrinkwrapFile.loadFromStringAsync(
        `${getShrinkwrapText('catalog:')}\npatchedDependencies: { foo: ${patchHash}, bar: ${patchHash} }\n`,
        { subspaceHasNoProjects: false }
      );
      const prepare = (): ReturnType<TestWorkspaceInstallManager['prepareCommonTempForTestAsync']> =>
        createInstallManager(config, subspace, undefined, {
          allowShrinkwrapUpdates: false
        }).prepareCommonTempForTestAsync(subspace, lockfile, '');
      await expect(prepare()).rejects.toThrow('bar.patch');
      await FileSystem.writeFileAsync(`${folder}/${local}`, 'V2\n', { ensureFolderExists: true });
      expect((await prepare()).shrinkwrapWarnings).toContainEqual(expect.stringContaining('patch change'));
    }
  );

  it.each(['install', 'update', 'stale install', 'stale update', 'missing install', 'missing update'])(
    'defers a missing configuration package patch until after %s',
    async (command) => {
      const config = await prepareFixtureRepoAsync({
        pnpmVersion: '12.30.1',
        workspaceSettings: { configDependencies: { '@scope/cfg': '1.0.0' } }
      });
      const subspace = config.defaultSubspace;
      const folder = subspace.getSubspaceTempFolderPath();
      const file = 'node_modules/.pnpm-config/@scope/cfg/patches/foo.patch';
      subspace.getPnpmOptions()!.updateGlobalPatchedDependencies({ 'foo@1.0.0': file });
      await subspace.getRepoState().refreshStateAsync(config, subspace);
      const committed = subspace.getCommittedShrinkwrapFilePath();
      const lockfile =
        getConfigDependencyDocument('@scope/cfg') +
        `${getShrinkwrapText('catalog:')}\npatchedDependencies:\n  foo@1.0.0: ${patchHash}\n`;
      await FileSystem.writeFileAsync(committed, lockfile);
      jest.spyOn(InstallHelpers, 'ensureLocalPackageManagerAsync').mockResolvedValue(undefined);
      const install = jest.spyOn(Utilities, 'executeCommandWithRetryAsync').mockImplementation(async () => {
        if (!command.startsWith('missing')) {
          await FileSystem.writeFileAsync(
            `${folder}/${file}`,
            command.startsWith('stale') ? 'V2\n' : 'V1\n',
            {
              ensureFolderExists: true
            }
          );
        }
        await FileSystem.writeFileAsync(subspace.getTempShrinkwrapFilename(), lockfile);
      });
      const run = (checkOnly: boolean): Promise<void> =>
        createInstallManager(config, subspace, undefined, {
          checkOnly,
          allowShrinkwrapUpdates: !checkOnly && command.endsWith('update')
        }).doInstallAsync();
      await expect(run(true)).rejects.toThrow(/patch.*rush install/);
      expect(install).not.toHaveBeenCalled();
      if (command.startsWith('missing')) {
        await expect(run(false)).rejects.toThrow(
          /configuration dependency "@scope\/cfg@1\.0\.0" did not provide .*foo\.patch.*patch path/i
        );
      } else if (command.startsWith('stale')) {
        await expect(run(false)).rejects.toThrow(
          command.endsWith('update')
            ? 'run "rush update --subspace default" again'
            : 'outdated patches. Run "rush update --subspace default".'
        );
      } else {
        await run(false);
      }
      expect(install).toHaveBeenCalledTimes(1);
      expect(await FileSystem.readFileAsync(committed)).toBe(lockfile);
    }
  );

  it('requires PNPM validation of patches from a configuration dependency even on a warm install', async () => {
    const config = await prepareFixtureRepoAsync({
      pnpmVersion: '12.30.1',
      workspaceSettings: {
        configDependencies: { cfg: '1.0.0' },
        include: { cfg: ['patchedDependencies'] }
      }
    });
    const subspace = config.defaultSubspace;
    await subspace.getRepoState().refreshStateAsync(config, subspace);
    const lockfile = await PnpmShrinkwrapFile.loadFromStringAsync(getShrinkwrapText('catalog:'), {
      subspaceHasNoProjects: false
    });
    const manager = createInstallManager(config, subspace, undefined, { allowShrinkwrapUpdates: false });
    const check = createInstallManager(config, subspace, undefined, {
      allowShrinkwrapUpdates: false,
      checkOnly: true
    });
    await expect(check.prepareCommonTempForTestAsync(subspace, lockfile, '')).rejects.toThrow(
      'cannot check the patches'
    );
    expect(configQuery).not.toHaveBeenCalled();
    jest.spyOn(Utilities, 'isFileTimestampCurrentAsync').mockResolvedValue(true);
    await manager.prepareCommonTempForTestAsync(subspace, lockfile, '');
    expect(await manager.canSkipInstallForTestAsync(subspace)).toBe(false);
    const update = await createInstallManager(config).prepareCommonTempForTestAsync(subspace, lockfile, '');
    expect(update.shrinkwrapIsUpToDate).toBe(false);
    expect(update.shrinkwrapWarnings).toContain(
      'The lockfile still needs to be refreshed after a PNPM patch change.'
    );
  });

  it('respects a valid empty environment map that clears included patches', async () => {
    process.env.PNPM_CONFIG_PATCHED_DEPENDENCIES = '{}';
    const config = await prepareFixtureRepoAsync({
      pnpmVersion: '12.30.1',
      workspaceSettings: { include: { './shared.yaml': ['patchedDependencies'] } }
    });
    const subspace = config.defaultSubspace;
    await FileSystem.writeFileAsync(
      `${subspace.getSubspaceTempFolderPath()}/shared.yaml`,
      'patchedDependencies: {foo: other.patch}\n'
    );
    await subspace.getRepoState().refreshStateAsync(config, subspace);
    const lockfile = await PnpmShrinkwrapFile.loadFromStringAsync(getShrinkwrapText('catalog:'), {
      subspaceHasNoProjects: false
    });
    const result = await createInstallManager(config).prepareCommonTempForTestAsync(subspace, lockfile, '');
    expect(result.shrinkwrapIsUpToDate).toBe(true);
  });

  it.each(['warn', 'prune'])(
    'does not read a patchedDependencies section with only "unused: %s" as a patch mapping',
    async (policy) => {
      const config = await prepareFixtureRepoAsync({
        pnpmVersion: '12.31.0',
        workspaceSettings: { include: { './shared/settings.yaml': ['patchedDependencies'] } }
      });
      const subspace = config.defaultSubspace;
      await FileSystem.writeFileAsync(
        `${subspace.getSubspaceTempFolderPath()}/shared/settings.yaml`,
        `patchedDependencies:\n  unused: ${policy}\n`,
        { ensureFolderExists: true }
      );
      await subspace.getRepoState().refreshStateAsync(config, subspace);
      const lockfile = await PnpmShrinkwrapFile.loadFromStringAsync(getShrinkwrapText('catalog:'), {
        subspaceHasNoProjects: false
      });

      for (const checkOnly of [true, false]) {
        const result = await createInstallManager(config, subspace, undefined, {
          allowShrinkwrapUpdates: !checkOnly,
          checkOnly
        }).prepareCommonTempForTestAsync(subspace, lockfile, '');
        expect(result.shrinkwrapIsUpToDate).toBe(true);
        expect(result.shrinkwrapWarnings).toEqual([]);
      }
    }
  );

  it.each([
    {
      form: 'two configuration dependencies',
      workspaceSettings: {
        configDependencies: { cfg: '1.0.0', cfg2: '1.0.0' },
        include: { cfg: ['patchedDependencies'], cfg2: ['patchedDependencies'] }
      }
    },
    {
      form: 'a configuration dependency and a local include',
      workspaceSettings: {
        configDependencies: { cfg: '1.0.0' },
        include: { cfg: ['patchedDependencies'], './shared/settings.yaml': ['patchedDependencies'] }
      }
    },
    {
      form: 'a local include and a configuration dependency',
      workspaceSettings: {
        configDependencies: { cfg: '1.0.0' },
        include: { './shared/settings.yaml': ['patchedDependencies'], cfg: ['patchedDependencies'] }
      }
    }
  ])(
    'leaves the patches of $form, which PNPM merges, to PNPM instead of reporting two owners',
    async ({ workspaceSettings }) => {
      const config = await prepareFixtureRepoAsync({ pnpmVersion: '12.30.1', workspaceSettings });
      const subspace = config.defaultSubspace;
      await FileSystem.writeFileAsync(
        `${subspace.getSubspaceTempFolderPath()}/shared/settings.yaml`,
        'patchedDependencies:\n  foo@1.0.1: included.patch\n',
        { ensureFolderExists: true }
      );
      await subspace.getRepoState().refreshStateAsync(config, subspace);
      const lockfile = await PnpmShrinkwrapFile.loadFromStringAsync(getShrinkwrapText('catalog:'), {
        subspaceHasNoProjects: false
      });

      await expect(
        createInstallManager(config, subspace, undefined, {
          allowShrinkwrapUpdates: false,
          checkOnly: true
        }).prepareCommonTempForTestAsync(subspace, lockfile, '')
      ).rejects.toThrow('cannot check the patches');
    }
  );

  it('still rejects two local owners of the patch mappings', async () => {
    const config = await prepareFixtureRepoAsync({
      pnpmVersion: '12.30.1',
      workspaceSettings: {
        include: {
          './shared/settings.yaml': ['patchedDependencies'],
          './shared/other.yaml': ['patchedDependencies']
        }
      }
    });
    const subspace = config.defaultSubspace;
    for (const file of ['settings', 'other']) {
      await FileSystem.writeFileAsync(
        `${subspace.getSubspaceTempFolderPath()}/shared/${file}.yaml`,
        'patchedDependencies:\n  foo@1.0.1: included.patch\n',
        { ensureFolderExists: true }
      );
    }
    await subspace.getRepoState().refreshStateAsync(config, subspace);
    const lockfile = await PnpmShrinkwrapFile.loadFromStringAsync(getShrinkwrapText('catalog:'), {
      subspaceHasNoProjects: false
    });

    await expect(
      createInstallManager(config, subspace, undefined, {
        allowShrinkwrapUpdates: false,
        checkOnly: true
      }).prepareCommonTempForTestAsync(subspace, lockfile, '')
    ).rejects.toThrow('Multiple sources own "patchedDependencies"');
  });
});
