// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import * as path from 'node:path';
import { pathToFileURL } from 'node:url';

import { AlreadyReportedError, FileSystem, JsonFile } from '@rushstack/node-core-library';
import { StringBufferTerminalProvider, Terminal } from '@rushstack/terminal';

import { getCommonTempFlag } from '../../api/LastInstallFlag';
import { RushConfiguration } from '../../api/RushConfiguration';
import type { Subspace } from '../../api/Subspace';
import type { IConfigurationEnvironment } from '../base/BasePackageManagerOptionsConfiguration';
import { InstallHelpers } from '../installManager/InstallHelpers';
import { captureLinkIdentitiesAsync, PnpmDirectLinks } from '../pnpm/PnpmDirectLinks';
import { PnpmPendingLinkCheck } from '../pnpm/PnpmPendingLinkCheck';
import { PnpmfileConfiguration } from '../pnpm/PnpmfileConfiguration';
import { PnpmShrinkwrapFile } from '../pnpm/PnpmShrinkwrapFile';
import { Utilities } from '../../utilities/Utilities';
import {
  cleanupWorkspaceTestAsync,
  configResult,
  createInstallManager,
  getConfigListArgs,
  getShrinkwrapText,
  createFixtureRepoAsync,
  setupWorkspaceTestAsync
} from './WorkspaceInstallManagerTestUtilities';

describe('WorkspaceInstallManager configuration dependency hooks', () => {
  const tempFolderPath: string = `${__dirname}/temp/WorkspaceInstallManagerConfigHooks`;
  const prepareFixtureRepoAsync = createFixtureRepoAsync.bind(undefined, tempFolderPath);
  let configQuery: jest.SpyInstance;
  beforeEach(async () => {
    configQuery = await setupWorkspaceTestAsync(tempFolderPath);
  });
  afterEach(async () => {
    await cleanupWorkspaceTestAsync(tempFolderPath);
  });

  describe('with a pnpmfile that loads a configuration dependency', () => {
    const hookSource: string = `exports.readPackage = async (pkg) => {
  if (pkg.name === 'a' && process.env.CONFIG_HOOK === 'link') pkg.dependencies.b = 'link:../b';
  if (pkg.name === 'b' && process.env.CONFIG_HOOK === 'outdated') pkg.dependencies.foo = '~2.0.0';
  return pkg;
};`;

    function hookLockfile(
      specifier: string = '1.0.0',
      version: string = '1.0.0',
      integrity: string = 'sha512-YQ=='
    ): string {
      return `---
lockfileVersion: '9.0'
importers:
  .:
    configDependencies:
      hook-config: {specifier: ${specifier}, version: ${version}}
packages:
  hook-config@${version}:
    resolution: {integrity: ${integrity}}
snapshots:
  hook-config@${version}: {}
---
${getShrinkwrapText('catalog:')}`;
    }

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
      const hasConfigDocument =
        parseInt(pnpmVersion, 10) >= 11 &&
        (workspaceSettings.configDependencies ||
          workspaceSettings.include ||
          workspaceSettings['${CONFIG_KEY}']);
      const committed = hasConfigDocument ? hookLockfile() : getShrinkwrapText('catalog:');
      await FileSystem.writeFileAsync(subspace.getCommittedShrinkwrapFilePath(), committed);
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

    async function recordFailedInstallAsync(subspace: Subspace, interrupted: boolean = false): Promise<void> {
      const added = await captureLinkIdentitiesAsync(
        subspace.getProjects().map(({ projectFolder }) => projectFolder)
      );
      await JsonFile.saveAsync(
        { added: [...added], interrupted, retry: false },
        `${subspace.getSubspaceTempFolderPath()}/rush-pnpm-link-check.pending`,
        { ensureFolderExists: true }
      );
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
      const committed: string = hookLockfile();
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
        const committed: string = await FileSystem.readFileAsync(subspace.getCommittedShrinkwrapFilePath());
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

    it.each(['missing', 'legacy'])(
      'checks the lockfile with just the subspace shim and a %s install flag',
      async (state) => {
        const { config, subspace } = await prepareConfigHookAsync('12.24.0', '1.0.0');
        await FileSystem.deleteFileAsync(subspace.getPnpmfilePath());
        const flag = getCommonTempFlag(config, subspace);
        if (state === 'legacy') {
          await JsonFile.saveAsync({ variant: null }, flag.path);
        }
        const install = jest.spyOn(Utilities, 'executeCommandWithRetryAsync').mockResolvedValue(undefined);
        await createInstallManager(config, subspace, undefined, {
          allowShrinkwrapUpdates: false,
          checkOnly: true
        }).doInstallAsync();
        expect(install).not.toHaveBeenCalled();
        expect(await flag.tryLoadStateAsync()).toEqual(state === 'legacy' ? { variant: null } : undefined);
      }
    );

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

    it.each(['postinstall', 'missing import', 'rejected hook', 'rejected existing link'])(
      'removes only the links added by a failed install after a %s failure',
      async (failure) => {
        const { config, subspace, installConfigDependencyAsync } = await prepareConfigHookAsync('12.24.0');
        const a: string = config.getProjectByName('a')!.projectFolder;
        const link: string = `${a}/node_modules/b`;
        const addLink = async (name: string): Promise<void> => {
          await FileSystem.writeFileAsync(
            `${a}/node_modules/.bin/${name}.cmd`,
            `@SETLOCAL\r\n"%~dp0\\..\\${name}\\bin\\cli.js" %*\r\n`,
            { ensureFolderExists: true }
          );
          FileSystem.createSymbolicLinkJunction({
            linkTargetPath: config.getProjectByName('b')!.projectFolder,
            newLinkPath: `${a}/node_modules/${name}`
          });
        };
        await addLink('before');
        const existing: boolean = failure === 'rejected existing link';
        if (existing) {
          await addLink('b');
        }
        process.env.CONFIG_HOOK = 'link';
        const writeManifestAsync = async (): Promise<void> => {
          await JsonFile.saveAsync(
            { nodeLinker: 'isolated', virtualStoreDir: '.pnpm', virtualStoreDirMaxLength: 60 },
            `${subspace.getSubspaceTempFolderPath()}/node_modules/.modules.yaml`,
            { ensureFolderExists: true }
          );
        };
        const install = jest.spyOn(Utilities, 'executeCommandWithRetryAsync').mockImplementation(async () => {
          await addLink('replaced');
          if (!existing) {
            await addLink('b');
          }
          if (failure === 'postinstall') {
            throw new Error('postinstall failed');
          }
          // A hook can fail before Rush validates any of PNPM's wanted links.
          await writeManifestAsync();
          const entries = ['before', 'replaced', 'b'].map(
            (name) => `      ${name}: { specifier: 'link:../b', version: 'link:../b' }`
          );
          await FileSystem.writeFileAsync(
            subspace.getTempShrinkwrapFilename(),
            hookLockfile().replace('      react:', `${entries.join('\n')}\n      react:`)
          );
          if (failure !== 'missing import') {
            await installConfigDependencyAsync();
          }
        });
        jest.spyOn(console, 'log').mockImplementation(() => undefined);
        const runInstallAsync = (): Promise<void> =>
          createInstallManager(config, subspace, undefined, {
            allowShrinkwrapUpdates: false
          }).doInstallAsync();
        await expect(runInstallAsync()).rejects.toThrow(
          failure === 'postinstall'
            ? 'postinstall failed'
            : failure === 'missing import'
              ? 'Cannot find module'
              : AlreadyReportedError
        );
        expect(await FileSystem.existsAsync(link)).toBe(true);

        await FileSystem.moveAsync({
          sourcePath: `${a}/node_modules/replaced`,
          destinationPath: `${a}/node_modules/renamed`
        });
        await addLink('after');
        await addLink('replaced');
        delete process.env.CONFIG_HOOK;
        install.mockImplementation(async () => {
          await installConfigDependencyAsync();
          await writeManifestAsync();
        });
        await runInstallAsync();
        expect(install).toHaveBeenCalledTimes(2);
        expect(await FileSystem.existsAsync(link)).toBe(existing);
        expect(await FileSystem.existsAsync(`${a}/node_modules/.bin/b.cmd`)).toBe(existing);
        expect(await FileSystem.existsAsync(`${a}/node_modules/renamed`)).toBe(true);
        for (const name of ['before', 'after', 'replaced']) {
          expect(await FileSystem.existsAsync(`${a}/node_modules/${name}`)).toBe(true);
          expect(await FileSystem.existsAsync(`${a}/node_modules/.bin/${name}.cmd`)).toBe(true);
        }
        expect(await FileSystem.existsAsync(getCommonTempFlag(config, subspace).path)).toBe(true);
      }
    );

    it.each([
      ['interrupted', 'failed'],
      ['interrupted', 'filtered'],
      ['interrupted', 'unreadable scope'],
      ['interrupted', 'none'],
      ['legacy errors', 'none'],
      ['truncated', 'none'],
      ['invalid', 'none']
    ])(
      'reports unverified links when the marker is %s and the intervening retry is %s',
      async (kind, retry) => {
        const { config, subspace, installConfigDependencyAsync } = await prepareConfigHookAsync('12.24.0');
        const a: string = config.getProjectByName('a')!.projectFolder;
        const link: string = path.join(
          a,
          'node_modules',
          retry === 'unreadable scope' ? '@scope/manual' : 'manual'
        );
        const marker: string = path.join(
          subspace.getSubspaceTempFolderPath(),
          'rush-pnpm-link-check.pending'
        );
        await FileSystem.ensureFolderAsync(subspace.getSubspaceTempFolderPath());
        const terminalProvider: StringBufferTerminalProvider = new StringBufferTerminalProvider();
        const terminal = new Terminal(terminalProvider);
        if (kind === 'interrupted') {
          // Only the marker written before PNPM ran survives an abrupt exit.
          const check = await PnpmPendingLinkCheck.loadAsync(subspace, terminal);
          await check.runAsync(
            async () => {
              await FileSystem.copyFileAsync({
                sourcePath: marker,
                destinationPath: `${marker}.in-progress`
              });
            },
            [a],
            terminal
          );
          await FileSystem.copyFileAsync({ sourcePath: `${marker}.in-progress`, destinationPath: marker });
        } else if (kind === 'legacy errors') {
          await FileSystem.writeFileAsync(marker, `${link} (EPERM)\n`);
        } else {
          await FileSystem.writeFileAsync(marker, kind === 'truncated' ? '{' : '{"added":true}');
        }
        await FileSystem.ensureFolderAsync(path.dirname(link));
        FileSystem.createSymbolicLinkJunction({
          linkTargetPath: config.getProjectByName('b')!.projectFolder,
          newLinkPath: link
        });
        const install = jest
          .spyOn(Utilities, 'executeCommandWithRetryAsync')
          .mockImplementation(installConfigDependencyAsync);
        const options = { allowShrinkwrapUpdates: false, terminal };
        if (retry === 'failed') {
          install.mockRejectedValueOnce(new Error('retry failed'));
          await expect(
            createInstallManager(config, subspace, undefined, options).doInstallAsync()
          ).rejects.toThrow('retry failed');
        } else if (retry === 'filtered') {
          await createInstallManager(config, subspace, undefined, {
            ...options,
            pnpmFilterArgumentValues: ['c'],
            selectedProjects: new Set([config.getProjectByName('c')!])
          }).doInstallAsync();
        } else if (retry === 'unreadable scope') {
          const scope: string = path.dirname(link);
          const saved: string = `${tempFolderPath}/saved-scope`;
          await FileSystem.moveAsync({ sourcePath: scope, destinationPath: saved });
          // A cycle makes reading the scope fail with ELOOP until the folder is restored.
          const other: string = `${tempFolderPath}/other-scope`;
          await FileSystem.ensureFolderAsync(other);
          FileSystem.createSymbolicLinkJunction({ newLinkPath: scope, linkTargetPath: other });
          FileSystem.deleteFolder(other);
          FileSystem.createSymbolicLinkJunction({ newLinkPath: other, linkTargetPath: scope });
          await createInstallManager(config, subspace, undefined, options).doInstallAsync();
          expect(terminalProvider.getWarningOutput()).toContain('ELOOP');
          FileSystem.deleteFile(scope);
          FileSystem.deleteFile(other);
          await FileSystem.moveAsync({ sourcePath: saved, destinationPath: scope });
        }
        if (retry !== 'none') {
          expect(await JsonFile.loadAsync(marker)).toMatchObject({ interrupted: true, added: [] });
          expect(terminalProvider.getWarningOutput()).not.toContain(link);
        }
        await createInstallManager(config, subspace, undefined, options).doInstallAsync();
        expect(await FileSystem.existsAsync(link)).toBe(true);
        const warnings = terminalProvider.getWarningOutput();
        expect(warnings).toContain(link);
        if (kind === 'truncated' || kind === 'invalid') {
          expect(warnings).toContain(marker);
        } else {
          expect(warnings).not.toContain('could not parse');
        }
        expect(await FileSystem.existsAsync(marker)).toBe(false);
      }
    );

    async function writePnpmfileWithHelperAsync(subspace: Subspace): Promise<string> {
      const helper: string = path.join(path.dirname(subspace.getPnpmfilePath()), 'transform.js');
      await FileSystem.writeFileAsync(helper, 'module.exports = (pkg) => pkg;');
      await FileSystem.writeFileAsync(
        subspace.getPnpmfilePath(),
        `exports.hooks = { readPackage: require(${JSON.stringify(helper)}) };`
      );
      return helper;
    }

    it('checks the projects again after PNPM runs when beforeInstall changes a module that a pnpmfile loads', async () => {
      const { config, subspace } = await prepareConfigHookAsync('12.24.0', undefined, {});
      const helper = await writePnpmfileWithHelperAsync(subspace);
      const install = jest.spyOn(Utilities, 'executeCommandWithRetryAsync').mockResolvedValue(undefined);
      const log = jest.spyOn(console, 'log').mockImplementation(() => undefined);
      await expect(
        createInstallManager(config, subspace, undefined, {
          allowShrinkwrapUpdates: false,
          beforeInstallAsync: async () => {
            // Rush digests the pnpmfiles before the hook, but not the modules that they load.
            await FileSystem.writeFileAsync(
              helper,
              `module.exports = (pkg) => {
  if (pkg.name === 'a') pkg.dependencies.b = 'link:../b';
  return pkg;
};`
            );
          }
        }).doInstallAsync()
      ).rejects.toThrow(AlreadyReportedError);
      expect(install).toHaveBeenCalledTimes(1);
      expect(log).toHaveBeenCalledWith(expect.stringContaining('"a" links to the Rush project "b"'));
      expect(await FileSystem.existsAsync(getCommonTempFlag(config, subspace).path)).toBe(false);
    });

    it.each(['10.27.0', '11.29.0'])(
      'saves the shrinkwrap file from PNPM %s when beforeInstall changes a module that a pnpmfile loads during "rush update"',
      async (pnpmVersion) => {
        const { config, subspace } = await prepareConfigHookAsync(pnpmVersion, undefined, {});
        const helper = await writePnpmfileWithHelperAsync(subspace);
        const committed: string = getShrinkwrapText('catalog:');
        const resolved: string = committed.replace(
          'foo: { specifier: ~1.0.0, version: 1.0.0 }',
          'foo: { specifier: ~2.0.0, version: 2.0.0 }'
        );
        expect(resolved).not.toBe(committed);
        const install = jest.spyOn(Utilities, 'executeCommandWithRetryAsync').mockImplementation(async () => {
          await FileSystem.writeFileAsync(subspace.getTempShrinkwrapFilename(), resolved);
        });
        jest.spyOn(console, 'log').mockImplementation(() => undefined);
        await createInstallManager(config, subspace, undefined, {
          allowShrinkwrapUpdates: true,
          beforeInstallAsync: async () => {
            await FileSystem.writeFileAsync(
              helper,
              `module.exports = (pkg) => {
  if (pkg.name === 'b') pkg.dependencies.foo = '~2.0.0';
  return pkg;
};`
            );
          }
        }).doInstallAsync();
        expect(install).toHaveBeenCalledTimes(1);
        expect(await FileSystem.readFileAsync(subspace.getCommittedShrinkwrapFilePath())).toBe(resolved);
        expect(await FileSystem.existsAsync(getCommonTempFlag(config, subspace).path)).toBe(true);
      }
    );

    it.each(['10.27.0', '11.29.0', '12.24.0'])(
      'rechecks filtered catalog references on PNPM %s when beforeInstall changes a pnpmfile helper',
      async (pnpmVersion) => {
        const { config, subspace } = await prepareConfigHookAsync(pnpmVersion, undefined, {});
        const helper = await writePnpmfileWithHelperAsync(subspace);
        const repoState = await FileSystem.readFileAsync(subspace.getRepoStateFilePath());
        await subspace.getPnpmOptions()!.updateGlobalCatalogsAsync({ default: { react: '^19.0.0' } });
        const committed = getShrinkwrapText('catalog:');
        const updatesAllProjects = pnpmVersion.startsWith('12.');
        const selected = committed.replace('^18.0.0', '^19.0.0').replaceAll('18.3.1', '19.0.0');
        const resolved = updatesAllProjects
          ? selected.replace(
              '  ../../../c:',
              "      react: { specifier: 'catalog:', version: 19.0.0 }\n  ../../../c:"
            )
          : selected;
        const install = jest.spyOn(Utilities, 'executeCommandWithRetryAsync').mockImplementation(async () => {
          await FileSystem.writeFileAsync(subspace.getTempShrinkwrapFilename(), resolved);
        });
        jest.spyOn(console, 'log').mockImplementation(() => undefined);
        const update = createInstallManager(config, subspace, undefined, {
          pnpmFilterArgumentValues: ['a'],
          selectedProjects: new Set([config.getProjectByName('a')!]),
          beforeInstallAsync: async () => {
            // Only project "a" used the changed entry during preflight. Now "b" needs a new resolution too.
            await FileSystem.writeFileAsync(
              helper,
              `module.exports = (pkg) => {
  if (pkg.name === 'b') pkg.dependencies.react = 'catalog:';
  return pkg;
};`
            );
          }
        }).doInstallAsync();
        if (updatesAllProjects) {
          await update;
        } else {
          await expect(update).rejects.toThrow('project "b", which uses it, is not selected');
          await expect(update).rejects.toThrow('Run "rush update --subspace default"');
          expect(await FileSystem.readFileAsync(subspace.getRepoStateFilePath())).toBe(repoState);
        }
        expect(install).toHaveBeenCalledTimes(1);
        expect(await FileSystem.readFileAsync(subspace.getCommittedShrinkwrapFilePath())).toBe(
          updatesAllProjects ? resolved : committed
        );
        expect(await FileSystem.existsAsync(getCommonTempFlag(config, subspace).path)).toBe(
          updatesAllProjects
        );
      }
    );

    it.each([true, false])(
      'reports a direct-link reconciliation error without masking a hook failure (hook fails: %s)',
      async (hookFails) => {
        const { config, subspace } = await prepareConfigHookAsync('12.24.0', undefined, {});
        const helper = await writePnpmfileWithHelperAsync(subspace);
        const terminalProvider = new StringBufferTerminalProvider();
        const cleanupError = new Error('Cannot save link receipt');
        const reconcile = jest
          .spyOn(PnpmDirectLinks.prototype, 'reconcileAsync')
          .mockRejectedValue(cleanupError);
        jest.spyOn(console, 'log').mockImplementation(() => undefined);
        jest.spyOn(Utilities, 'executeCommandWithRetryAsync').mockResolvedValue(undefined);
        const update = createInstallManager(config, subspace, undefined, {
          beforeInstallAsync: async () => {
            if (hookFails) {
              await FileSystem.writeFileAsync(helper, `throw new Error('Cannot load updated hook');`);
            }
          },
          terminal: new Terminal(terminalProvider)
        }).doInstallAsync();
        if (hookFails) {
          await expect(update).rejects.toThrow('Cannot load updated hook');
          expect(terminalProvider.getWarningOutput()).toContain(cleanupError.message);
        } else {
          await expect(update).rejects.toBe(cleanupError);
          expect(terminalProvider.getWarningOutput()).not.toContain(cleanupError.message);
        }
        expect(reconcile).toHaveBeenCalledTimes(1);
        expect(await FileSystem.existsAsync(getCommonTempFlag(config, subspace).path)).toBe(false);
      }
    );

    it('refuses before PNPM runs when beforeInstall creates a pnpmfile', async () => {
      const { config, subspace } = await prepareConfigHookAsync('12.24.0', undefined, {});
      await FileSystem.deleteFileAsync(subspace.getPnpmfilePath());
      const install = jest.spyOn(Utilities, 'executeCommandWithRetryAsync').mockResolvedValue(undefined);
      jest.spyOn(console, 'log').mockImplementation(() => undefined);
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
      ).rejects.toThrow('PNPM settings or pnpmfiles changed');
      expect(install).not.toHaveBeenCalled();
      expect(await FileSystem.existsAsync(getCommonTempFlag(config, subspace).path)).toBe(false);
    });

    it('does not check the projects after PNPM runs when beforeInstall leaves no pnpmfile', async () => {
      const { config, subspace } = await prepareConfigHookAsync('12.24.0', undefined, {});
      await FileSystem.deleteFileAsync(subspace.getPnpmfilePath());
      const marker: string = `${subspace.getSubspaceTempFolderPath()}/rush-pnpm-link-check.pending`;
      expect(config.subspacesFeatureEnabled).toBe(true);
      const install = jest.spyOn(Utilities, 'executeCommandWithRetryAsync').mockImplementation(async () => {
        // Rush's own global pnpmfile doesn't count as a pnpmfile that could change the projects.
        expect(
          await FileSystem.existsAsync(`${subspace.getSubspaceTempFolderPath()}/global-pnpmfile.cjs`)
        ).toBe(true);
        expect(await FileSystem.existsAsync(marker)).toBe(true);
      });
      const transform = jest.spyOn(PnpmfileConfiguration.prototype, 'transformInWorkerAsync');
      await createInstallManager(config, subspace, undefined, {
        allowShrinkwrapUpdates: false,
        beforeInstallAsync: async () => undefined
      }).doInstallAsync();
      expect(install).toHaveBeenCalledTimes(1);
      expect(await FileSystem.existsAsync(marker)).toBe(false);
      // Only the check before PNPM runs.
      expect(transform).toHaveBeenCalledTimes(1);
    });

    it('keeps the marker of an interrupted install without checking the projects again for a resolution-only run', async () => {
      const { config, subspace } = await prepareConfigHookAsync('12.24.0', undefined, {});
      await FileSystem.writeFileAsync(
        subspace.getPnpmfilePath(),
        'exports.hooks = { readPackage: pkg => pkg };'
      );
      const marker: string = `${subspace.getSubspaceTempFolderPath()}/rush-pnpm-link-check.pending`;
      await FileSystem.writeFileAsync(marker, '', { ensureFolderExists: true });
      const install = jest.spyOn(Utilities, 'executeCommandWithRetryAsync').mockResolvedValue(undefined);
      const transform = jest.spyOn(PnpmfileConfiguration.prototype, 'transformInWorkerAsync');
      await createInstallManager(config, subspace, undefined, {
        allowShrinkwrapUpdates: false,
        resolutionOnly: true
      }).doInstallAsync();
      expect(install).toHaveBeenCalledTimes(1);
      // A resolution-only run doesn't track links, so it leaves them for the next installation.
      expect(transform).toHaveBeenCalledTimes(1);
      expect(await FileSystem.existsAsync(marker)).toBe(true);
    });

    it.each([
      'the real folder',
      'a junction',
      'a project outside the repository',
      'a redirected node_modules folder',
      'a redirected @scope folder'
    ])(
      'checks a project link left by a failed install that recorded no receipt, opened through %s',
      async (layout) => {
        const prepared = await prepareConfigHookAsync('12.24.0');
        const { installConfigDependencyAsync } = prepared;
        let { config, subspace } = prepared;
        if (layout === 'a junction') {
          // For example, a substituted drive or a symbolic link to the repository.
          const junction: string = `${tempFolderPath}/junction-repo`;
          FileSystem.createSymbolicLinkJunction({
            linkTargetPath: config.rushJsonFolder,
            newLinkPath: junction
          });
          config = RushConfiguration.loadFromConfigurationFile(`${junction}/rush.json`);
          subspace = config.defaultSubspace;
        } else if (layout === 'a project outside the repository') {
          // rush.json allows a project folder such as "../outside-c".
          await FileSystem.moveAsync({
            sourcePath: `${config.rushJsonFolder}/c`,
            destinationPath: `${tempFolderPath}/outside-c`
          });
          const rushJson: { projects: { packageName: string; projectFolder: string }[] } =
            await JsonFile.loadAsync(config.rushJsonFile);
          rushJson.projects.find(({ packageName }) => packageName === 'c')!.projectFolder = '../outside-c';
          await JsonFile.saveAsync(rushJson, config.rushJsonFile, { updateExistingFile: true });
          config = RushConfiguration.loadFromConfigurationFile(config.rushJsonFile);
          subspace = config.defaultSubspace;
          await FileSystem.writeFileAsync(
            subspace.getCommittedShrinkwrapFilePath(),
            hookLockfile()
              .replace('../../../c:', '../../../../outside-c:')
              .replace("'link:../b'", "'link:../repo/b'")
          );
          await subspace.getRepoState().refreshStateAsync(config, subspace);
        }
        // The project that a hook linked to another Rush project
        const [owner, target] = layout === 'a project outside the repository' ? ['c', 'a'] : ['a', 'b'];
        const ownerFolder: string = config.getProjectByName(owner)!.projectFolder;
        const name: string = layout === 'a redirected @scope folder' ? `@scope/${target}` : target;
        const link: string = `${ownerFolder}/node_modules/${name}`;
        const marker: string = `${subspace.getSubspaceTempFolderPath()}/rush-pnpm-link-check.pending`;
        const install = jest.spyOn(Utilities, 'executeCommandWithRetryAsync').mockImplementation(async () => {
          // The marker exists while PNPM runs.
          expect(await FileSystem.existsAsync(marker)).toBe(true);
          await installConfigDependencyAsync();
        });
        jest.spyOn(console, 'log').mockImplementation(() => undefined);
        const redirect: string | undefined = {
          'a redirected node_modules folder': `${ownerFolder}/node_modules`,
          'a redirected @scope folder': `${ownerFolder}/node_modules/@scope`
        }[layout];
        if (redirect) {
          await FileSystem.ensureFolderAsync(`${tempFolderPath}/other-folder`);
          await FileSystem.ensureFolderAsync(path.dirname(redirect));
          FileSystem.createSymbolicLinkJunction({
            linkTargetPath: `${tempFolderPath}/other-folder`,
            newLinkPath: redirect
          });
        } else {
          await FileSystem.ensureFolderAsync(`${ownerFolder}/node_modules`);
        }
        FileSystem.createSymbolicLinkJunction({
          linkTargetPath: config.getProjectByName(target)!.projectFolder,
          newLinkPath: link
        });
        await recordFailedInstallAsync(subspace, !!redirect);
        const terminalProvider: StringBufferTerminalProvider = new StringBufferTerminalProvider();
        await createInstallManager(config, subspace, undefined, {
          allowShrinkwrapUpdates: false,
          terminal: new Terminal(terminalProvider)
        }).doInstallAsync();
        expect(install).toHaveBeenCalledTimes(1);
        // Rush doesn't follow a redirected folder, so it reports the link and checks again next time.
        expect(await FileSystem.existsAsync(link)).toBe(!!redirect);
        expect(await FileSystem.existsAsync(`${ownerFolder}/node_modules`)).toBe(true);
        expect(await FileSystem.existsAsync(marker)).toBe(!!redirect);
        if (redirect) {
          expect(await JsonFile.loadAsync(marker)).toMatchObject({ interrupted: true, retry: false });
          expect(terminalProvider.getWarningOutput()).toContain(path.join('node_modules', name));
        } else {
          expect(terminalProvider.getWarningOutput()).toBe('');
        }
        // A redirected link doesn't change, so it waits for the next installation that runs PNPM.
        await createInstallManager(config, subspace, undefined, {
          allowShrinkwrapUpdates: false
        }).doInstallAsync();
        expect(install).toHaveBeenCalledTimes(1);
        expect(await FileSystem.existsAsync(marker)).toBe(!!redirect);
      }
    );

    it.each([
      ['without', false],
      ['with', true]
    ] as const)(
      'treats a peer dependency as declared only if PNPM installs it, %s autoInstallPeers',
      async (kind, autoInstallPeers) => {
        const prepared = await prepareConfigHookAsync('12.24.0');
        const { installConfigDependencyAsync } = prepared;
        const commonPnpmConfig: string = `${prepared.config.commonRushConfigFolder}/pnpm-config.json`;
        await JsonFile.saveAsync(
          { ...(await JsonFile.loadAsync(commonPnpmConfig)), autoInstallPeers },
          commonPnpmConfig,
          { updateExistingFile: true }
        );
        const aPackageJson: string = `${prepared.config.getProjectByName('a')!.projectFolder}/package.json`;
        await JsonFile.saveAsync(
          { ...(await JsonFile.loadAsync(aPackageJson)), peerDependencies: { 'peer-only': '^1.0.0' } },
          aPackageJson,
          { updateExistingFile: true }
        );
        const config: RushConfiguration = RushConfiguration.loadFromConfigurationFile(
          prepared.config.rushJsonFile
        );
        const subspace: Subspace = config.defaultSubspace;
        const link: string = `${config.getProjectByName('a')!.projectFolder}/node_modules/peer-only`;
        const marker: string = `${subspace.getSubspaceTempFolderPath()}/rush-pnpm-link-check.pending`;
        const install = jest
          .spyOn(Utilities, 'executeCommandWithRetryAsync')
          .mockImplementation(installConfigDependencyAsync);
        jest.spyOn(console, 'log').mockImplementation(() => undefined);
        await FileSystem.ensureFolderAsync(path.dirname(link));
        FileSystem.createSymbolicLinkJunction({
          linkTargetPath: config.getProjectByName('b')!.projectFolder,
          newLinkPath: link
        });
        await recordFailedInstallAsync(subspace);
        await createInstallManager(config, subspace, undefined, {
          allowShrinkwrapUpdates: false
        }).doInstallAsync();
        expect(install).toHaveBeenCalledTimes(1);
        expect(await FileSystem.existsAsync(link)).toBe(autoInstallPeers);
        expect(await FileSystem.existsAsync(marker)).toBe(false);
      }
    );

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
        // Before bootstrap the global hook may change this setting, so defer it to PNPM.
        process.env.PNPM_CONFIG_EXCLUDE_LINKS_FROM_LOCKFILE = 'true';
        await FileSystem.writeFileAsync(
          subspace.getCommittedShrinkwrapFilePath(),
          hookLockfile().replace('catalogs:', 'settings: { excludeLinksFromLockfile: false }\ncatalogs:')
        );
        await runAsync(true);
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

    it('reports a missing configuration document before asking to install an unavailable hook', async () => {
      const { config, subspace } = await prepareConfigHookAsync('11.29.1');
      await FileSystem.writeFileAsync(
        subspace.getCommittedShrinkwrapFilePath(),
        getShrinkwrapText('catalog:')
      );
      const provider = new StringBufferTerminalProvider();
      await expect(
        createInstallManager(config, subspace, undefined, {
          allowShrinkwrapUpdates: false,
          checkOnly: true,
          terminal: new Terminal(provider)
        }).doInstallAsync()
      ).rejects.toThrow(AlreadyReportedError);
      expect(provider.getErrorOutput()).toContain('You need to run "rush update".');
    });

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
      // Unlike a fresh checkout, a partial install needs repair even without an install flag.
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

    it('treats a dependency that a "-" override removes as undeclared', async () => {
      const prepared = await prepareConfigHookAsync('12.24.0');
      const { installConfigDependencyAsync } = prepared;
      const subspacePnpmConfig: string = `${prepared.subspace.getSubspaceConfigFolderPath()}/pnpm-config.json`;
      await JsonFile.saveAsync(
        { ...(await JsonFile.loadAsync(subspacePnpmConfig)), globalOverrides: { foo: '-' } },
        subspacePnpmConfig,
        { updateExistingFile: true }
      );
      const config: RushConfiguration = RushConfiguration.loadFromConfigurationFile(
        prepared.config.rushJsonFile
      );
      const subspace: Subspace = config.defaultSubspace;
      // PNPM doesn't install "foo" for "b".
      await FileSystem.writeFileAsync(
        subspace.getCommittedShrinkwrapFilePath(),
        hookLockfile()
          .replace('catalogs:', "overrides:\n  foo: '-'\ncatalogs:")
          .replace(
            '../../../b:\n    dependencies:\n      foo: { specifier: ~1.0.0, version: 1.0.0 }',
            '../../../b: {}'
          )
      );
      await subspace.getRepoState().refreshStateAsync(config, subspace);
      const link: string = `${config.getProjectByName('b')!.projectFolder}/node_modules/foo`;
      const marker: string = `${subspace.getSubspaceTempFolderPath()}/rush-pnpm-link-check.pending`;
      const install = jest
        .spyOn(Utilities, 'executeCommandWithRetryAsync')
        .mockImplementation(installConfigDependencyAsync);
      jest.spyOn(console, 'log').mockImplementation(() => undefined);
      await FileSystem.ensureFolderAsync(path.dirname(link));
      FileSystem.createSymbolicLinkJunction({
        linkTargetPath: config.getProjectByName('a')!.projectFolder,
        newLinkPath: link
      });
      await recordFailedInstallAsync(subspace);
      await createInstallManager(config, subspace, undefined, {
        allowShrinkwrapUpdates: false
      }).doInstallAsync();
      expect(install).toHaveBeenCalledTimes(1);
      expect(await FileSystem.existsAsync(link)).toBe(false);
      expect(await FileSystem.existsAsync(marker)).toBe(false);
    });

    it('leaves the projects that a filtered installation does not install for a later installation', async () => {
      const { config, subspace, installConfigDependencyAsync } = await prepareConfigHookAsync('12.24.0');
      const selectedLink: string = `${config.getProjectByName('c')!.projectFolder}/node_modules/a`;
      const otherLink: string = `${config.getProjectByName('a')!.projectFolder}/node_modules/b`;
      const marker: string = `${subspace.getSubspaceTempFolderPath()}/rush-pnpm-link-check.pending`;
      const install = jest
        .spyOn(Utilities, 'executeCommandWithRetryAsync')
        .mockImplementation(installConfigDependencyAsync);
      jest.spyOn(console, 'log').mockImplementation(() => undefined);
      for (const [link, target] of [
        [selectedLink, 'a'],
        [otherLink, 'b']
      ] as const) {
        await FileSystem.ensureFolderAsync(path.dirname(link));
        FileSystem.createSymbolicLinkJunction({
          linkTargetPath: config.getProjectByName(target)!.projectFolder,
          newLinkPath: link
        });
      }
      await recordFailedInstallAsync(subspace);
      await createInstallManager(config, subspace, undefined, {
        allowShrinkwrapUpdates: false,
        pnpmFilterArgumentValues: ['c'],
        selectedProjects: new Set([config.getProjectByName('c')!])
      }).doInstallAsync();
      expect(await FileSystem.existsAsync(selectedLink)).toBe(false);
      // PNPM didn't install "a", so a later installation checks it.
      expect(await FileSystem.existsAsync(otherLink)).toBe(true);
      expect(await JsonFile.loadAsync(marker)).toMatchObject({ interrupted: false });
      const filteredCalls: number = install.mock.calls.length;
      await createInstallManager(config, subspace, undefined, {
        allowShrinkwrapUpdates: false
      }).doInstallAsync();
      expect(install.mock.calls.length).toBeGreaterThan(filteredCalls);
      expect(await FileSystem.existsAsync(otherLink)).toBe(false);
      expect(await FileSystem.existsAsync(marker)).toBe(false);
    });

    it('retries an unreadable project root in another subspace without blocking cleanup', async () => {
      const { config, subspace, installConfigDependencyAsync } = await prepareConfigHookAsync('12.24.0');
      const link = path.join(config.getProjectByName('a')!.projectFolder, 'node_modules', 'b');
      await FileSystem.ensureFolderAsync(path.dirname(link));
      FileSystem.createSymbolicLinkJunction({
        linkTargetPath: config.getProjectByName('b')!.projectFolder,
        newLinkPath: link
      });
      await recordFailedInstallAsync(subspace);
      const other = config.getProjectByName('d')!.projectFolder;
      const saved = `${tempFolderPath}/saved`;
      const loop = `${tempFolderPath}/loop`;
      const install = jest
        .spyOn(Utilities, 'executeCommandWithRetryAsync')
        .mockImplementation(installConfigDependencyAsync);
      install.mockImplementationOnce(async () => {
        await installConfigDependencyAsync();
        await FileSystem.moveAsync({ sourcePath: other, destinationPath: saved });
        FileSystem.ensureFolder(loop);
        FileSystem.createSymbolicLinkJunction({ newLinkPath: other, linkTargetPath: loop });
        FileSystem.deleteFolder(loop);
        FileSystem.createSymbolicLinkJunction({ newLinkPath: loop, linkTargetPath: other });
      });
      const provider = new StringBufferTerminalProvider();
      const runAsync = (): Promise<void> =>
        createInstallManager(config, subspace, undefined, {
          allowShrinkwrapUpdates: false,
          terminal: new Terminal(provider)
        }).doInstallAsync();
      await runAsync();
      expect(provider.getWarningOutput()).toContain(`${other} (ELOOP)`);
      expect(await FileSystem.existsAsync(link)).toBe(false);
      expect(await FileSystem.existsAsync(getCommonTempFlag(config, subspace).path)).toBe(true);
      const marker = `${subspace.getSubspaceTempFolderPath()}/rush-pnpm-link-check.pending`;
      expect(await JsonFile.loadAsync(marker)).toMatchObject({ retry: true });
      FileSystem.deleteFile(other);
      FileSystem.deleteFile(loop);
      await FileSystem.moveAsync({ sourcePath: saved, destinationPath: other });
      await runAsync();
      expect(install).toHaveBeenCalledTimes(2);
      expect(await FileSystem.existsAsync(marker)).toBe(false);
    });

    it('runs PNPM and checks again during the next installation if it could not remove a link left by an interrupted install', async () => {
      const { config, subspace, installConfigDependencyAsync } = await prepareConfigHookAsync('12.24.0');
      const a: string = config.getProjectByName('a')!.projectFolder;
      const link: string = `${a}/node_modules/b`;
      const marker: string = `${subspace.getSubspaceTempFolderPath()}/rush-pnpm-link-check.pending`;
      const install = jest
        .spyOn(Utilities, 'executeCommandWithRetryAsync')
        .mockImplementation(installConfigDependencyAsync);
      jest.spyOn(console, 'log').mockImplementation(() => undefined);
      await FileSystem.ensureFolderAsync(`${a}/node_modules`);
      FileSystem.createSymbolicLinkJunction({
        linkTargetPath: config.getProjectByName('b')!.projectFolder,
        newLinkPath: link
      });
      await recordFailedInstallAsync(subspace);
      const { deleteFileAsync } = FileSystem;
      const deleteFile = jest
        .spyOn(FileSystem, 'deleteFileAsync')
        .mockImplementation(async (file, options) => {
          if (path.basename(file) === 'b' && path.basename(path.dirname(file)) === 'node_modules') {
            // For example, another process has the folder open on Windows.
            throw Object.assign(new Error('not permitted'), {
              code: 'EPERM',
              errno: -4048,
              syscall: 'unlink'
            });
          }
          await deleteFileAsync.call(FileSystem, file, options);
        });
      const terminalProvider: StringBufferTerminalProvider = new StringBufferTerminalProvider();
      const runInstallAsync = (): Promise<void> =>
        createInstallManager(config, subspace, undefined, {
          allowShrinkwrapUpdates: false,
          terminal: new Terminal(terminalProvider)
        }).doInstallAsync();
      await runInstallAsync();
      expect(install).toHaveBeenCalledTimes(1);
      expect(await FileSystem.existsAsync(link)).toBe(true);
      expect(await FileSystem.existsAsync(marker)).toBe(true);
      expect(terminalProvider.getWarningOutput()).toContain(`${path.join('node_modules', 'b')} (EPERM)`);

      deleteFile.mockRestore();
      await runInstallAsync();
      expect(install).toHaveBeenCalledTimes(2);
      expect(await FileSystem.existsAsync(link)).toBe(false);
      expect(await FileSystem.existsAsync(marker)).toBe(false);
      await runInstallAsync();
      expect(install).toHaveBeenCalledTimes(2);
    });

    it.each(['^1.0.0', 'latest'])(
      'defers a hook that needs a newer version of a configuration dependency %s for "rush update --full"',
      async (specifier) => {
        const { config, subspace, configDependencyFolder } = await prepareConfigHookAsync(
          '12.24.0',
          '1.0.0',
          {
            configDependencies: { 'hook-config': specifier }
          }
        );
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
            `${hookLockfile(specifier, '1.1.0')}\n`
          );
        });
        await createInstallManager(config, subspace, undefined, {
          allowShrinkwrapUpdates: true,
          fullUpgrade: true
        }).doInstallAsync();
        expect(install).toHaveBeenCalledTimes(1);
      }
    );

    // Without a locked resolution, a non-frozen PNPM 11+ install replaces a package whose pinned integrity
    // changed at the same version. PNPM 10 keeps it, and a frozen install fails without replacing it.
    it.each([
      ['12.24.0', 'update --full', true],
      ['11.29.0', 'update --full', true],
      ['12.24.0', 'update', true],
      ['10.27.0', 'update --full', false],
      ['12.24.0', 'install', false]
    ] as const)(
      'defers a hook whose configuration dependency pins a new integrity at the installed version on PNPM %s for "rush %s"',
      async (pnpmVersion, command, deferred) => {
        const { config, subspace, configDependencyFolder } = await prepareConfigHookAsync(
          pnpmVersion,
          '1.0.0',
          { configDependencies: { 'hook-config': '1.0.0+sha512-Tkw=' } }
        );
        await FileSystem.writeFileAsync(
          subspace.getCommittedShrinkwrapFilePath(),
          getShrinkwrapText('catalog:')
        );
        const writeHookAsync = async (content: string): Promise<void> => {
          // A clean install deletes the installed packages before PNPM runs.
          await JsonFile.saveAsync(
            { name: 'hook-config', version: '1.0.0' },
            `${configDependencyFolder}/package.json`,
            { ensureFolderExists: true }
          );
          await FileSystem.writeFileAsync(
            `${configDependencyFolder}/index.js`,
            `exports.content = '${content}';\nexports.readPackage = (pkg) => pkg;`
          );
        };
        await writeHookAsync('old');
        await FileSystem.writeFileAsync(
          subspace.getPnpmfilePath(),
          `const hooks = require(${JSON.stringify(configDependencyFolder)});
if (hooks.content !== 'new') throw new Error('requires the new hook-config');
module.exports = { hooks };`
        );
        const update: boolean = command !== 'install';
        const install = jest.spyOn(Utilities, 'executeCommandWithRetryAsync').mockImplementation(async () => {
          await writeHookAsync('new');
          if (update) {
            await FileSystem.writeFileAsync(
              subspace.getTempShrinkwrapFilename(),
              hookLockfile('1.0.0', '1.0.0', 'sha512-Tkw=')
            );
          }
        });
        const result: Promise<void> = createInstallManager(config, subspace, undefined, {
          allowShrinkwrapUpdates: update,
          fullUpgrade: command === 'update --full'
        }).doInstallAsync();
        if (deferred) {
          await result;
          expect(install).toHaveBeenCalledTimes(1);
        } else if (update) {
          // PNPM 10 runs the installed hook too.
          await expect(result).rejects.toThrow('requires the new hook-config');
          expect(install).not.toHaveBeenCalled();
        } else {
          // A frozen install cannot add the missing configuration document.
          await expect(result).rejects.toThrow(AlreadyReportedError);
          expect(install).not.toHaveBeenCalled();
        }
      }
    );

    it('refuses before PNPM runs when beforeInstall changes the configuration dependencies in a local include', async () => {
      const { config, subspace } = await prepareConfigHookAsync('12.24.0', '1.0.0', {
        include: { './shared.yaml': ['configDependencies'] }
      });
      const shared: string = `${subspace.getSubspaceTempFolderPath()}/shared.yaml`;
      await JsonFile.saveAsync({ configDependencies: { 'hook-config': '1.0.0+sha512-YQ==' } }, shared, {
        ensureFolderExists: true
      });
      const install = jest.spyOn(Utilities, 'executeCommandWithRetryAsync').mockResolvedValue(undefined);
      jest.spyOn(console, 'log').mockImplementation(() => undefined);
      await expect(
        createInstallManager(config, subspace, undefined, {
          allowShrinkwrapUpdates: false,
          beforeInstallAsync: async () => {
            // For example, a new plugin or a package that the pnpmfile loads.
            await JsonFile.saveAsync(
              {
                configDependencies: {
                  'hook-config': '1.0.0+sha512-YQ==',
                  'pnpm-plugin-other': '1.0.0+sha512-YQ=='
                }
              },
              shared
            );
          }
        }).doInstallAsync()
      ).rejects.toThrow('the effective "configDependencies" setting');
      expect(install).not.toHaveBeenCalled();
      expect(await FileSystem.existsAsync(getCommonTempFlag(config, subspace).path)).toBe(false);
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
      'checks the post-install hook with the generated ignoreScripts setting passed to PNPM %s',
      async (pnpmVersion) => {
        const { config, subspace } = await prepareConfigHookAsync(pnpmVersion, undefined, {
          excludeLinksFromLockfile: true
        });
        await FileSystem.writeFileAsync(
          subspace.getPnpmfilePath(),
          `exports.hooks = { readPackage(pkg) {
  if (pkg.name === 'a' && process.env.PNPM_CONFIG_IGNORE_SCRIPTS === 'true') pkg.dependencies.b = 'link:../b';
  return pkg;
} };`
        );
        const install = jest
          .spyOn(Utilities, 'executeCommandWithRetryAsync')
          .mockImplementation(async ({ environment }) => {
            expect(environment?.PNPM_CONFIG_IGNORE_SCRIPTS).toBe('true');
            await FileSystem.writeFileAsync(
              subspace.getTempShrinkwrapFilename(),
              getShrinkwrapText('catalog:')
            );
          });
        const log = jest.spyOn(console, 'log').mockImplementation(() => undefined);
        await expect(
          createInstallManager(config, subspace, undefined, {
            fullUpgrade: true,
            beforeInstallAsync: async () => {
              const file = `${subspace.getSubspaceTempFolderPath()}/pnpm-workspace.yaml`;
              await FileSystem.writeFileAsync(
                file,
                `${await FileSystem.readFileAsync(file)}\nignoreScripts: true\n`
              );
            }
          }).doInstallAsync()
        ).rejects.toThrow(AlreadyReportedError);
        expect(install).toHaveBeenCalledTimes(1);
        expect(log).toHaveBeenCalledWith(expect.stringContaining('"a" links to the Rush project "b"'));
        expect(await FileSystem.existsAsync(getCommonTempFlag(config, subspace).path)).toBe(false);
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

    it('does not guess catalog references for a filtered update when the hook is not installed', async () => {
      const { config, subspace } = await prepareConfigHookAsync('10.27.0');
      const install = jest.spyOn(Utilities, 'executeCommandWithRetryAsync').mockResolvedValue(undefined);
      await expect(
        createInstallManager(config, subspace, undefined, {
          pnpmFilterArgumentValues: ['b'],
          selectedProjects: new Set([config.getProjectByName('b')!])
        }).doInstallAsync()
      ).rejects.toThrow('Rush cannot check catalog references for a filtered update');
      expect(install).not.toHaveBeenCalled();
    });

    it.each(['./missing-helper', 'missing-package'])(
      'lets PNPM restore a configuration package missing its manifest and %s',
      async (request) => {
        const { config, configDependencyFolder, installConfigDependencyAsync } = await prepareConfigHookAsync(
          '12.24.0',
          '1.0.0'
        );
        await FileSystem.deleteFileAsync(`${configDependencyFolder}/package.json`);
        await FileSystem.writeFileAsync(`${configDependencyFolder}/index.js`, `require('${request}');`);
        const install = jest
          .spyOn(Utilities, 'executeCommandWithRetryAsync')
          .mockImplementation(installConfigDependencyAsync);
        await createInstallManager(config, config.defaultSubspace, undefined, {
          allowShrinkwrapUpdates: false
        }).doInstallAsync();
        expect(install).toHaveBeenCalledTimes(1);
      }
    );

    it.each(['./broken-helper', 'undeclared-helper'])(
      'reports a broken import of %s inside the installed hook before running PNPM',
      async (request) => {
        const { config, configDependencyFolder } = await prepareConfigHookAsync('10.27.0', '1.0.0');
        await FileSystem.writeFileAsync(`${configDependencyFolder}/index.js`, `require('${request}');`);
        const install = jest.spyOn(Utilities, 'executeCommandWithRetryAsync').mockResolvedValue(undefined);
        await expect(createInstallManager(config).doInstallAsync()).rejects.toThrow(request);
        expect(install).not.toHaveBeenCalled();
      }
    );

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
      process.env.PNPM_CONFIG_REGISTRY = 'https://example.invalid/';
      const { config, configDependencyFolder, installConfigDependencyAsync } = await prepareConfigHookAsync(
        '12.24.0',
        '0.9.0',
        {
          configDependencies: {
            'hook-config': {
              tarball: 'https://example.invalid/hook-config/-/hook-config-1.0.0.tgz',
              integrity: '1.0.0+sha512-YQ=='
            }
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
      // PNPM elides the registry URL. An update must recognize the repaired package as current.
      await createInstallManager(config).doInstallAsync();
      expect(install).toHaveBeenCalledTimes(1);
    });

    it.each(['version', 'integrity', 'specifier'])(
      'checks the locked configuration %s, not just the satisfying range',
      async (change) => {
        const { config, subspace, configDependencyFolder, installConfigDependencyAsync } =
          await prepareConfigHookAsync('12.24.0', undefined, {
            configDependencies: { 'hook-config': '^1.0.0' }
          });
        const lock = (integrity: string, specifier: string = '^1.0.0', version: string = '1.1.0'): string =>
          hookLockfile(specifier, version, integrity);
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
        } else if (change === 'specifier') {
          // The installed package matches the last successful resolution, but not the new tag.
          Object.defineProperty(subspace.getPnpmOptions(), 'pnpmWorkspaceSettings', {
            value: { configDependencies: { 'hook-config': 'next' } }
          });
          install.mockImplementationOnce(async () => {
            await installConfigDependencyAsync();
            await FileSystem.writeFileAsync(
              subspace.getTempShrinkwrapFilename(),
              lock('sha512-new', 'next', '1.0.0')
            );
          });
        } else {
          // The staged wanted file alone is not evidence of a successful installation.
          await FileSystem.writeFileAsync(subspace.getCommittedShrinkwrapFilePath(), lock('sha512-new'));
          await FileSystem.writeFileAsync(subspace.getTempShrinkwrapFilename(), lock('sha512-new'));
        }
        await FileSystem.writeFileAsync(
          `${configDependencyFolder}/index.js`,
          "throw new Error('obsolete hook');"
        );
        if (change === 'specifier') {
          await createInstallManager(config).doInstallAsync();
          expect(await FileSystem.readFileAsync(subspace.getCommittedShrinkwrapFilePath())).toContain(
            'specifier: next'
          );
        } else {
          await runAsync();
        }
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
        await FileSystem.writeFileAsync(subspace.getTempShrinkwrapFilename(), hookLockfile());
      });
      const updateAsync = (): Promise<void> =>
        createInstallManager(config, subspace, undefined, { fullUpgrade: true }).doInstallAsync();
      await updateAsync();
      await expect(updateAsync()).rejects.toThrow(AlreadyReportedError);
      expect(install).toHaveBeenCalledTimes(2);
      expect(await FileSystem.existsAsync(getCommonTempFlag(config, subspace).path)).toBe(false);
    });

    const childDependencies = { 'hook-child': '1.0.0' };
    it.each([
      [{ optionalDependencies: childDependencies }, true],
      [{ dependencies: childDependencies, bundleDependencies: ['hook-child'] }, true],
      [{ dependencies: childDependencies, bundledDependencies: ['hook-child'] }, true],
      [{ dependencies: childDependencies, bundleDependencies: true }, true],
      [{ dependencies: childDependencies }, false],
      [{ dependencies: childDependencies, bundledDependencies: ['other-child'] }, false]
    ] as const)(
      'retries a missing child of a configuration package with %j: %s',
      async (declarations, repairable) => {
        const { config, subspace, configDependencyFolder } = await prepareConfigHookAsync('12.24.0');
        const target: string = `${tempFolderPath}/store/hook-config`;
        const child: string = `${target}/node_modules/hook-child`;
        await JsonFile.saveAsync(
          { name: 'hook-config', version: '1.0.0', ...declarations },
          `${target}/package.json`,
          { ensureFolderExists: true }
        );
        await FileSystem.writeFileAsync(
          `${target}/index.js`,
          "exports.readPackage = pkg => require('hook-child').readPackage(pkg);"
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
        const runAsync = (checkOnly: boolean = false): Promise<void> =>
          createInstallManager(config, subspace, undefined, {
            allowShrinkwrapUpdates: false,
            checkOnly
          }).doInstallAsync();
        await runAsync();
        await FileSystem.deleteFolderAsync(child);
        if (!repairable) {
          const error: string = "Cannot find module 'hook-child'";
          await expect(runAsync(true)).rejects.toThrow(error);
          await expect(runAsync()).rejects.toThrow(error);
          expect(install).toHaveBeenCalledTimes(1);
          return;
        }
        await expect(runAsync(true)).rejects.toThrow('Run "rush install" first');
        expect(install).toHaveBeenCalledTimes(1);
        await runAsync();
        expect(install).toHaveBeenCalledTimes(2);
        expect(await FileSystem.existsAsync(`${child}/index.js`)).toBe(true);
      }
    );

    it('propagates a missing import after PNPM succeeds and recovers links the hook check could not record', async () => {
      const { config, subspace, installConfigDependencyAsync } = await prepareConfigHookAsync('12.24.0');
      const link = `${config.rushJsonFolder}/a/node_modules/b`;
      const install = jest.spyOn(Utilities, 'executeCommandWithRetryAsync').mockImplementation(async () => {
        await FileSystem.ensureFolderAsync(path.dirname(link));
        FileSystem.createSymbolicLinkJunction({
          newLinkPath: link,
          linkTargetPath: `${config.rushJsonFolder}/b`
        });
      });
      await expect(
        createInstallManager(config, subspace, undefined, { allowShrinkwrapUpdates: false }).doInstallAsync()
      ).rejects.toThrow('Cannot find module');
      expect(install).toHaveBeenCalledTimes(1);
      expect(await FileSystem.existsAsync(getCommonTempFlag(config, subspace).path)).toBe(false);
      expect(await FileSystem.existsAsync(link)).toBe(true);
      install.mockImplementation(installConfigDependencyAsync);
      await createInstallManager(config, subspace, undefined, {
        allowShrinkwrapUpdates: false
      }).doInstallAsync();
      expect(await FileSystem.existsAsync(link)).toBe(false);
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
        const committed = await FileSystem.readFileAsync(subspace.getCommittedShrinkwrapFilePath());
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
                ? committed.replace('catalogs:', 'settings: { excludeLinksFromLockfile: true }\ncatalogs:')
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
        if (installed && parseInt(pnpmVersion, 10) >= 11) {
          const lockfile = await PnpmShrinkwrapFile.loadFromStringAsync(hookLockfile(), {
            subspaceHasNoProjects: false
          });
          await JsonFile.saveAsync(
            { pnpmConfigDependenciesHash: lockfile.environmentIntegrity },
            getCommonTempFlag(config, subspace).path
          );
        }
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
