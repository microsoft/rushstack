// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import * as path from 'node:path';
import { pathToFileURL } from 'node:url';

import { AlreadyReportedError, FileSystem, JsonFile } from '@rushstack/node-core-library';

import { getCommonTempFlag } from '../../api/LastInstallFlag';
import { Utilities } from '../../utilities/Utilities';
import {
  cleanupWorkspaceTestAsync,
  configResult,
  createConfigHookFixtureAsync,
  createFixtureRepoAsync,
  createInstallManager,
  getConfigListArgs,
  hookLockfile,
  setupWorkspaceTestAsync
} from './WorkspaceInstallManagerTestUtilities';

describe('WorkspaceInstallManager configuration dependency hooks', () => {
  const tempFolderPath: string = `${__dirname}/temp/WorkspaceInstallManagerGlobalPnpmfile`;
  const prepareFixtureRepoAsync = createFixtureRepoAsync.bind(undefined, tempFolderPath);
  const prepareConfigHookAsync = createConfigHookFixtureAsync.bind(undefined, tempFolderPath);
  let configQuery: jest.SpyInstance;
  beforeEach(async () => {
    configQuery = await setupWorkspaceTestAsync(tempFolderPath);
  });
  afterEach(async () => {
    await cleanupWorkspaceTestAsync(tempFolderPath);
  });

  describe('with a pnpmfile that loads a configuration dependency', () => {
    it.each(['11.29.1', '12.24.0'])(
      'checks the lockfile on PNPM %s before and after a frozen install bootstraps the global pnpmfile',
      async (pnpmVersion) => {
        const { config, subspace, configDependencyFolder, installConfigDependencyAsync } =
          await prepareConfigHookAsync(pnpmVersion);
        jest.replaceProperty(config.experimentsConfiguration, 'configuration', {
          usePnpmFrozenLockfileForRushInstall: true
        });
        await FileSystem.deleteFileAsync(subspace.getPnpmfilePath());
        const hook = `${configDependencyFolder}/pnpmfile.cjs`;
        process.env.PNPM_CONFIG_GLOBAL_PNPMFILE = hook;
        const install = jest.spyOn(Utilities, 'executeCommandWithRetryAsync').mockImplementation(async () => {
          await installConfigDependencyAsync();
          await FileSystem.writeFileAsync(hook, "module.exports = { hooks: require('./index.js') };");
        });
        const runAsync = (checkOnly: boolean): Promise<void> =>
          createInstallManager(config, subspace, undefined, {
            allowShrinkwrapUpdates: false,
            checkOnly
          }).doInstallAsync();
        const flag = getCommonTempFlag(config, subspace);
        // Before bootstrap the global hook may change the importers and this setting, so the check waits for PNPM.
        process.env.PNPM_CONFIG_EXCLUDE_LINKS_FROM_LOCKFILE = 'true';
        await FileSystem.writeFileAsync(
          subspace.getCommittedShrinkwrapFilePath(),
          hookLockfile().replace('catalogs:', 'settings: { excludeLinksFromLockfile: false }\ncatalogs:')
        );
        await expect(runAsync(true)).rejects.toThrow('Run "rush install" first.');
        expect(install).not.toHaveBeenCalled();
        expect(await flag.tryLoadStateAsync()).toBeUndefined();
        delete process.env.PNPM_CONFIG_EXCLUDE_LINKS_FROM_LOCKFILE;
        await runAsync(false);
        expect(install).toHaveBeenCalledTimes(2);
        const installed = await flag.tryLoadStateAsync();
        expect(installed?.pnpmfileHash).toBeDefined();
        await runAsync(true);
        await runAsync(false);
        expect(install).toHaveBeenCalledTimes(2);
        expect(await flag.tryLoadStateAsync()).toEqual(installed);
      }
    );

    it('skips an unchanged install after bootstrapping the global pnpmfile from a configuration dependency', async () => {
      const { config, subspace, configDependencyFolder, installConfigDependencyAsync } =
        await prepareConfigHookAsync('12.24.0', undefined, {
          configDependencies: { 'hook-config': '1.0.0' }
        });
      await FileSystem.deleteFileAsync(subspace.getPnpmfilePath());
      const hook = `${configDependencyFolder}/pnpmfile.cjs`;
      process.env.PNPM_CONFIG_GLOBAL_PNPMFILE = hook;
      const install = jest.spyOn(Utilities, 'executeCommandWithRetryAsync').mockImplementation(async () => {
        await installConfigDependencyAsync();
        if (!(await FileSystem.existsAsync(hook))) {
          await FileSystem.writeFileAsync(hook, "module.exports = { hooks: require('./index.js') };");
        }
      });
      const runAsync = (): Promise<void> =>
        createInstallManager(config, subspace, undefined, { allowShrinkwrapUpdates: false }).doInstallAsync();
      await runAsync();
      const flag = getCommonTempFlag(config, subspace);
      const hash = (await flag.tryLoadStateAsync())?.pnpmfileHash;
      expect(hash).toBeDefined();
      await runAsync();
      expect(install).toHaveBeenCalledTimes(1);
      await FileSystem.writeFileAsync(hook, 'module.exports = { hooks: {} };');
      await runAsync();
      expect(install).toHaveBeenCalledTimes(2);
      expect((await flag.tryLoadStateAsync())?.pnpmfileHash).toBe(hash);
    });

    it.each([true, false])(
      'requires the global pnpmfile even when its configuration package version matches (check-only: %s)',
      async (checkOnly) => {
        const { config, subspace, configDependencyFolder, installConfigDependencyAsync } =
          await prepareConfigHookAsync('12.24.0', undefined, {
            configDependencies: { 'hook-config': '1.0.0' }
          });
        await FileSystem.deleteFileAsync(subspace.getPnpmfilePath());
        const hook = `${configDependencyFolder}/pnpmfile.cjs`;
        process.env.PNPM_CONFIG_GLOBAL_PNPMFILE = hook;
        const install = jest.spyOn(Utilities, 'executeCommandWithRetryAsync').mockImplementation(async () => {
          await installConfigDependencyAsync();
          await FileSystem.writeFileAsync(hook, "module.exports = { hooks: require('./index.js') };");
        });
        const runAsync = (check: boolean): Promise<void> =>
          createInstallManager(config, subspace, undefined, {
            allowShrinkwrapUpdates: false,
            checkOnly: check
          }).doInstallAsync();
        await runAsync(false);
        await FileSystem.deleteFileAsync(hook);
        // An older install flag has no hook digest that could independently force a rerun.
        const flag = getCommonTempFlag(config, subspace);
        const state = (await flag.tryLoadStateAsync())!;
        delete state.pnpmfileHash;
        await JsonFile.saveAsync(state, flag.path);
        if (checkOnly) {
          await expect(runAsync(true)).rejects.toThrow('Run "rush install" first.');
          expect(install).toHaveBeenCalledTimes(1);
          expect(await FileSystem.existsAsync(hook)).toBe(false);
        } else {
          process.env.CONFIG_HOOK = 'link';
          await expect(runAsync(false)).rejects.toThrow(AlreadyReportedError);
          expect(install).toHaveBeenCalledTimes(2);
          expect(await FileSystem.existsAsync(flag.path)).toBe(false);
        }
      }
    );

    it.each(['missing', 'linked to an older version'] as const)(
      'checks a global pnpmfile inside a configuration dependency after PNPM installs the dependency (%s)',
      async (installed) => {
        const { config, subspace, configDependencyFolder, installConfigDependencyAsync } =
          await prepareConfigHookAsync('12.24.0');
        // A clean checkout has neither the configuration package nor the global pnpmfile inside it.
        await FileSystem.deleteFileAsync(subspace.getPnpmfilePath());
        if (installed !== 'missing') {
          // PNPM 12 links the package to its global virtual store. An older version may lack the pnpmfile.
          const storeFolder: string = `${tempFolderPath}/global-store/hook-config`;
          await JsonFile.saveAsync({ name: 'hook-config', version: '0.9.0' }, `${storeFolder}/package.json`, {
            ensureFolderExists: true
          });
          await FileSystem.ensureFolderAsync(path.dirname(configDependencyFolder));
          await FileSystem.createSymbolicLinkJunctionAsync({
            linkTargetPath: storeFolder,
            newLinkPath: configDependencyFolder
          });
        }
        const globalPnpmfile: string = `${configDependencyFolder}/pnpmfile.cjs`;
        process.env.PNPM_CONFIG_GLOBAL_PNPMFILE = globalPnpmfile;
        process.env.CONFIG_HOOK = 'link';
        const install = jest.spyOn(Utilities, 'executeCommandWithRetryAsync').mockImplementation(async () => {
          await installConfigDependencyAsync();
          await FileSystem.writeFileAsync(
            globalPnpmfile,
            "module.exports = { hooks: require('./index.js') };"
          );
        });
        const log = jest.spyOn(console, 'log').mockImplementation(() => undefined);
        await expect(
          createInstallManager(config, subspace, undefined, {
            allowShrinkwrapUpdates: false
          }).doInstallAsync()
        ).rejects.toThrow(AlreadyReportedError);
        expect(install).toHaveBeenCalledTimes(1);
        expect(log).toHaveBeenCalledWith(expect.stringContaining('"a" links to the Rush project "b"'));
        expect(await FileSystem.existsAsync(getCommonTempFlag(config, subspace).path)).toBe(false);
      }
    );

    it.each([
      ['update', '12.24.0', false, 'cjs'],
      ['update', '11.29.0', false, 'cjs'],
      ['check-only', '12.24.0', true, 'cjs'],
      // An ES module reports a missing import without a require stack.
      ['update', '12.24.0', false, 'mjs'],
      ['update', '11.29.0', false, 'mjs'],
      ['check-only', '12.24.0', true, 'mjs'],
      // PNPM replaces an installed package that the request no longer matches, before it loads the hook.
      ['update', '12.24.0', false, 'outdated'],
      ['update', '11.29.0', false, 'outdated'],
      ['check-only', '12.24.0', true, 'outdated'],
      // PNPM installs the configuration dependencies before it loads a global pnpmfile from one of them.
      ['update', '12.24.0', false, 'inside'],
      ['update', '11.29.0', false, 'inside'],
      // Rush can't check the importers without the hook, even on a fresh checkout or after a partial install.
      ['check-only', '12.24.0', true, 'inside'],
      ['check-only', '12.24.0', true, 'inside-partial'],
      // PNPM 12 links the package to its global virtual store. An older version may lack the pnpmfile.
      ['update', '12.24.0', false, 'inside-linked'],
      ['check-only', '12.24.0', true, 'inside-linked']
    ])(
      'checks a global pnpmfile that loads a missing or outdated configuration dependency after the installation: %s (PNPM %s, check-only=%s, %s)',
      async (command, pnpmVersion, checkOnly, format) => {
        const config = await prepareFixtureRepoAsync({
          pnpmVersion,
          workspaceSettings: { configDependencies: { cfg: '1.0.0' } }
        });
        const configPackage = `${config.defaultSubspace.getSubspaceTempFolderPath()}/node_modules/.pnpm-config/cfg`;
        const hook = format.startsWith('inside')
          ? `${configPackage}/pnpmfile.cjs`
          : `${tempFolderPath}/bootstrap.${format === 'mjs' ? 'mjs' : 'cjs'}`;
        if (format === 'outdated' || format === 'inside-partial') {
          await JsonFile.saveAsync(
            { name: 'cfg', version: format === 'outdated' ? '0.9.0' : '1.0.0' },
            `${configPackage}/package.json`,
            { ensureFolderExists: true }
          );
        }
        if (format === 'inside-linked') {
          const storeFolder = `${tempFolderPath}/global-store/cfg`;
          await JsonFile.saveAsync({ name: 'cfg', version: '0.9.0' }, `${storeFolder}/package.json`, {
            ensureFolderExists: true
          });
          await FileSystem.ensureFolderAsync(path.dirname(configPackage));
          await FileSystem.createSymbolicLinkJunctionAsync({
            linkTargetPath: storeFolder,
            newLinkPath: configPackage
          });
        } else if (!format.startsWith('inside')) {
          await FileSystem.writeFileAsync(
            hook,
            format === 'outdated'
              ? `if (require(${JSON.stringify(`${configPackage}/package.json`)}).version !== '1.0.0') throw new Error('old cfg');\nexports.hooks = {};`
              : format === 'cjs'
                ? `require(${JSON.stringify(configPackage)});\nexports.hooks = {};`
                : `import ${JSON.stringify(pathToFileURL(`${configPackage}/index.js`).href)};\nexport const hooks = {};`
          );
        }
        process.env.PNPM_CONFIG_GLOBAL_PNPMFILE = hook;
        configQuery.mockResolvedValue(configResult({ globalPnpmfile: hook }));
        const result = createInstallManager(config, undefined, undefined, {
          allowShrinkwrapUpdates: !checkOnly,
          checkOnly
        }).prepareCommonTempForTestAsync(config.defaultSubspace);
        if (checkOnly) {
          await expect(result).rejects.toThrow('Run "rush install" first.');
        } else {
          // The check after PNPM installs the configuration dependency loads the hook before saving.
          await expect(result).resolves.toMatchObject({ shrinkwrapIsUpToDate: false });
          // PNPM 11 would load the hook to report its settings.
          const configArgs: string[][] = configQuery.mock.calls.map(([{ args }]) => args);
          expect(configArgs).toContainEqual(getConfigListArgs(pnpmVersion));
        }
      }
    );

    it.each([
      ['10.12.1', false],
      ['10.13.0', true],
      ['12.24.0', true]
    ])(
      'reports a missing global pnpmfile for check-only on PNPM %s (required: %s)',
      async (pnpmVersion, required) => {
        const { config, subspace } = await prepareConfigHookAsync(pnpmVersion, undefined, {});
        await FileSystem.deleteFileAsync(subspace.getPnpmfilePath());
        const missing: string = path.resolve(tempFolderPath, 'missing-global.cjs');
        if (pnpmVersion.startsWith('10.')) {
          await FileSystem.writeFileAsync(
            `${subspace.getSubspaceConfigFolderPath()}/.npmrc`,
            `global-pnpmfile=${missing}`
          );
        } else {
          process.env.PNPM_CONFIG_GLOBAL_PNPMFILE = missing;
        }
        const install = jest.spyOn(Utilities, 'executeCommandWithRetryAsync').mockResolvedValue(undefined);
        const check: Promise<void> = createInstallManager(config, subspace, undefined, {
          allowShrinkwrapUpdates: false,
          checkOnly: true
        }).doInstallAsync();
        if (required) {
          await expect(check).rejects.toThrow(`global pnpmfile "${missing}" because it does not exist`);
        } else {
          await check;
        }
        expect(install).not.toHaveBeenCalled();
      }
    );

    it.each([{}, { PNPM_CONFIG_GLOBAL_PNPMFILE: 'global.cjs' }, { PNPM_CONFIG_IGNORE_PNPMFILE: 'true' }])(
      'rejects a globalPnpmfile delegated to a configuration dependency with environment %j',
      async (env) => {
        Object.assign(process.env, env);
        const config = await prepareFixtureRepoAsync({
          pnpmVersion: '12.24.0',
          workspaceSettings: { configDependencies: { cfg: '1.0.0' }, include: { cfg: ['globalPnpmfile'] } }
        });
        Object.defineProperty(config, 'subspacesFeatureEnabled', { value: false });
        await expect(
          createInstallManager(config).prepareCommonTempForTestAsync(config.defaultSubspace)
        ).rejects.toThrow('"globalPnpmfile" cannot be delegated to the config dependency "cfg".');
      }
    );

    it('checks the global pnpmfile of a current configuration package again after the beforeInstall hook', async () => {
      const { config, subspace, configDependencyFolder } = await prepareConfigHookAsync('12.24.0', '1.0.0', {
        configDependencies: { 'hook-config': '^1.0.0' }
      });
      await FileSystem.writeFileAsync(subspace.getCommittedShrinkwrapFilePath(), hookLockfile('^1.0.0'));
      await FileSystem.deleteFileAsync(subspace.getPnpmfilePath());
      const globalPnpmfile: string = `${configDependencyFolder}/pnpmfile.cjs`;
      const hooks: string = `${configDependencyFolder}/hooks.js`;
      const installConfigPackageAsync = async (): Promise<void> => {
        if (await FileSystem.existsAsync(globalPnpmfile)) {
          return;
        }
        await JsonFile.saveAsync(
          { name: 'hook-config', version: '1.0.0' },
          `${configDependencyFolder}/package.json`,
          { ensureFolderExists: true }
        );
        await FileSystem.writeFileAsync(globalPnpmfile, "module.exports = { hooks: require('./hooks.js') };");
        await FileSystem.writeFileAsync(hooks, 'exports.readPackage = (p) => p;');
      };
      process.env.PNPM_CONFIG_GLOBAL_PNPMFILE = globalPnpmfile;
      configQuery.mockResolvedValue(configResult({ globalPnpmfile }));
      const install = jest
        .spyOn(Utilities, 'executeCommandWithRetryAsync')
        .mockImplementation(installConfigPackageAsync);
      jest.spyOn(console, 'log').mockImplementation(() => undefined);
      // The installation records the configuration graph that it installed.
      await createInstallManager(config, subspace, undefined, {
        allowShrinkwrapUpdates: false
      }).doInstallAsync();
      expect(install).toHaveBeenCalledTimes(1);

      // Rush doesn't digest the modules that a pnpmfile loads, so only loading the pnpmfile reveals the hook.
      const beforeInstallAsync = (): Promise<void> =>
        FileSystem.writeFileAsync(hooks, 'exports.updateConfig = (c) => c;');
      await expect(
        createInstallManager(config, subspace, undefined, {
          recheckShrinkwrap: true,
          beforeInstallAsync
        }).doInstallAsync()
      ).rejects.toThrow('"updateConfig" hooks from the "globalPnpmfile" setting');
      expect(install).toHaveBeenCalledTimes(1);
    });
  });
});
