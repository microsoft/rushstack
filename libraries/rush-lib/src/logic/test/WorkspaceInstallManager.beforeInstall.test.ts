// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import * as path from 'node:path';

import yaml from 'js-yaml';

import { FileSystem, JsonFile } from '@rushstack/node-core-library';
import { StringBufferTerminalProvider, Terminal } from '@rushstack/terminal';

import { DependencyType } from '../../api/PackageJsonEditor';
import type { RushConfiguration } from '../../api/RushConfiguration';
import { WorkspaceInstallManager } from '../installManager/WorkspaceInstallManager';
import { InstallHelpers } from '../installManager/InstallHelpers';
import { Utilities } from '../../utilities/Utilities';
import {
  cleanupWorkspaceTestAsync,
  configResult,
  createFixtureRepoAsync,
  createInstallManager,
  setupWorkspaceTestAsync
} from './WorkspaceInstallManagerTestUtilities';

describe(WorkspaceInstallManager.name, () => {
  describe('PNPM settings after beforeInstall hooks', () => {
    // Jest runs test files in parallel, so this must differ from the other WorkspaceInstallManager tests.
    const tempFolderPath: string = `${__dirname}/temp/${WorkspaceInstallManager.name}BeforeInstall`;

    let configQuery: jest.SpyInstance;
    beforeEach(async () => {
      configQuery = await setupWorkspaceTestAsync(tempFolderPath);
    });

    afterEach(async () => {
      await cleanupWorkspaceTestAsync(tempFolderPath);
    });

    const prepareFixtureRepoAsync = createFixtureRepoAsync.bind(undefined, tempFolderPath);

    const linkHook: string =
      "exports.hooks = { readPackage: (p) => p.name === 'a' ? { ...p, dependencies: { x: 'link:../b' } } : p };";

    it('checks the current global pnpmfile again after the beforeInstall hook', async () => {
      const hook = `${tempFolderPath}/changed-hook.cjs`;
      await FileSystem.writeFileAsync(hook, 'exports.hooks = { readPackage: (p) => p };');
      configQuery.mockResolvedValue(configResult({ globalPnpmfile: hook }));
      const config = await prepareFixtureRepoAsync({ pnpmVersion: '12.24.0' });
      const addUpdateConfigAsync = (): Promise<void> =>
        FileSystem.writeFileAsync(hook, 'exports.hooks = { updateConfig: (c) => c };');
      const manager = createInstallManager(config, undefined, undefined, {
        beforeInstallAsync: addUpdateConfigAsync
      });
      await manager.prepareCommonTempForTestAsync(config.defaultSubspace);
      await addUpdateConfigAsync();
      await expect(manager.validation!.validateSettingsAsync!(undefined)).rejects.toThrow(
        '"updateConfig" hooks from the "globalPnpmfile"'
      );
    });

    const inputsChanged: string = 'PNPM settings or pnpmfiles changed';
    /**
     * Runs a stale update whose "beforeInstall" hook calls `change`. When Rush rejects the change, it must keep
     * the temporary lockfile and the installed variant. The hook may have changed the installation, so Rush
     * removes the install and link flags instead of restoring them.
     * The error must name the `changedInputs`.
     * @returns The error message and the warnings that Rush wrote
     */
    async function expectBeforeInstallChangeAsync(
      config: RushConfiguration,
      change: () => Promise<void>,
      rejected: boolean,
      changedInputs: string[] = [],
      expectedError: string = inputsChanged
    ): Promise<{ message: string; warnings: string }> {
      jest.spyOn(console, 'log').mockImplementation(() => undefined);
      jest.spyOn(InstallHelpers, 'ensureLocalPackageManagerAsync').mockResolvedValue(undefined);
      const install = jest
        .spyOn(Utilities, 'executeCommandWithRetryAsync')
        .mockRejectedValue(new Error('PNPM ran'));
      const subspace = config.defaultSubspace;
      const temp = subspace.getSubspaceTempFolderPath();
      const flags = [`${temp}/last-install.flag`, `${temp}/last-link.flag`];
      const tempShrinkwrap = subspace.getTempShrinkwrapFilename();
      for (const file of [...flags, tempShrinkwrap]) {
        await FileSystem.writeFileAsync(file, 'previous');
      }
      const beforeInstallAsync = jest.fn(change);
      const output: StringBufferTerminalProvider = new StringBufferTerminalProvider();

      const error: Error = await createInstallManager(config, undefined, undefined, {
        beforeInstallAsync,
        terminal: new Terminal(output)
      })
        .doInstallAsync()
        .then(
          () => new Error('Expected the installation to fail'),
          (e: Error) => e
        );
      expect(error.message).toContain(rejected ? expectedError : 'PNPM ran');
      for (const input of changedInputs) {
        expect(error.message).toContain(input);
      }
      expect(beforeInstallAsync).toHaveBeenCalledTimes(1);
      expect(install).toHaveBeenCalledTimes(rejected ? 0 : 1);
      if (rejected) {
        for (const flag of flags) {
          await expect(FileSystem.existsAsync(flag)).resolves.toBe(false);
        }
        await expect(FileSystem.readFileAsync(tempShrinkwrap)).resolves.toBe('previous');
        await expect(FileSystem.existsAsync(config.currentVariantJsonFilePath)).resolves.toBe(false);
      }
      return {
        message: error.message,
        warnings: output.getWarningOutput({ normalizeSpecialCharacters: false })
      };
    }

    it.each([
      ['11.29.0', 'link-adding', true],
      ['12.24.0', 'link-adding', true],
      ['12.24.0', 'empty', true],
      ['11.29.0', 'unchanged', false]
    ])(
      'checks the pnpmfiles before PNPM %s runs after a beforeInstall hook writes an %s pnpmfile',
      async (pnpmVersion, kind, rejected) => {
        const noop = 'exports.hooks = { readPackage: (p) => p };';
        const hook = `${tempFolderPath}/swapped-${pnpmVersion}-${kind}.cjs`;
        await FileSystem.writeFileAsync(hook, noop);
        process.env.PNPM_CONFIG_GLOBAL_PNPMFILE = hook;
        const config = await prepareFixtureRepoAsync({ pnpmVersion });
        const replacement: string = kind === 'link-adding' ? linkHook : kind === 'empty' ? '' : noop;
        await expectBeforeInstallChangeAsync(
          config,
          () => FileSystem.writeFileAsync(hook, replacement),
          rejected
        );
      }
    );

    it.each([
      ['9.15.9', '.npmrc', 'global-pnpmfile=HOOK', true],
      ['10.27.0', '.npmrc', 'global-pnpmfile=HOOK', true],
      ['10.27.0', '.npmrc', 'ignore-pnpmfile=true', true],
      ['10.27.0', '.npmrc', 'pnpmfile=HOOK', true],
      ['10.27.0', '.npmrc', '//registry.example/:_authToken=changed', false],
      // PNPM ignores an .npmrc file with an undefined variable, including the global pnpmfile that Rush sets.
      ['10.27.0', '.npmrc', '//registry.example/:_authToken=${RUSH_TEST_UNDEFINED_VARIABLE}', true],
      ['9.15.9', 'pnpm-workspace.yaml', 'overrides: {foo: "link:../../../a"}', false],
      ['10.5.1', 'pnpm-workspace.yaml', 'overrides: {foo: "link:../../../a"}', true],
      ['10.27.0', 'pnpm-workspace.yaml', 'overrides: {foo: "link:../../../a"}', true],
      ['11.29.1', 'pnpm-workspace.yaml', 'overrides: {foo: "link:../../../a"}', true],
      ['12.30.1', 'pnpm-workspace.yaml', 'overrides: {foo: "link:../../../a"}', true],
      // PNPM 11 and newer don't read pnpmfile settings from .npmrc.
      ['11.29.0', '.npmrc', 'global-pnpmfile=HOOK', false],
      ['11.29.0', 'pnpm-workspace.yaml', 'globalPnpmfile: HOOK', true],
      ['12.24.0', 'pnpm-workspace.yaml', 'ignorePnpmfile: true', true],
      ['12.24.0', 'pnpm-workspace.yaml', 'pnpmfile: HOOK', true],
      // PNPM 12 then omits a link that the link guard allowed because PNPM records it.
      ['12.24.0', 'pnpm-workspace.yaml', 'excludeLinksFromLockfile: true', true],
      ['12.24.0', 'pnpm-workspace.yaml', 'fetchRetries: 5', false],
      // PNPM 11 and newer load an ES module pnpmfile instead of Rush's shim.
      ['10.27.0', '.pnpmfile.mjs', 'export const hooks = {};', false],
      ['11.29.0', '.pnpmfile.mjs', 'export const hooks = {};', true],
      ['12.24.0', '.pnpmfile.mjs', 'export const hooks = {};', true]
    ])(
      'checks settings before PNPM %s runs after a beforeInstall hook changes %s: %s',
      async (pnpmVersion, filename, line, rejected) => {
        const hook = `${tempFolderPath}/settings-hook.cjs`;
        await FileSystem.writeFileAsync(hook, linkHook);
        const config = await prepareFixtureRepoAsync({ pnpmVersion });
        const file = `${config.defaultSubspace.getSubspaceTempFolderPath()}/${filename}`;
        const setting = line.replace('HOOK', hook.replace(/\\/g, '/'));
        const key = setting.split(/[:=]/)[0];
        // Rush generates both .npmrc and pnpm-workspace.yaml for this repo, which enables subspaces. It
        // already sets the global pnpmfile there, so replace a setting instead of repeating it.
        const changeSettingAsync = async (): Promise<void> => {
          const text: string = (await FileSystem.existsAsync(file))
            ? await FileSystem.readFileAsync(file)
            : '';
          const lines = text.split('\n').filter((l) => !l.startsWith(`${key}:`) && !l.startsWith(`${key}=`));
          await FileSystem.writeFileAsync(file, [...lines, setting, ''].join('\n'));
        };
        const changedInputs: string[] = !rejected
          ? []
          : filename === '.pnpmfile.mjs'
            ? [file]
            : setting.includes('${')
              ? ['the effective "globalPnpmfile" setting', 'because an environment variable is undefined']
              : [`"${key}" in ${file}`];
        await expectBeforeInstallChangeAsync(config, changeSettingAsync, rejected, changedInputs);
      }
    );

    it.each(['env', 'include', 'unrelated', 'include without hook'])(
      'rechecks link exclusion from %s before PNPM runs',
      async (source) => {
        const config = await prepareFixtureRepoAsync({
          pnpmVersion: '12.24.0',
          workspaceSettings: { include: { './shared.yaml': ['excludeLinksFromLockfile'] } }
        });
        const folder = config.defaultSubspace.getSubspaceTempFolderPath();
        const file = `${folder}/shared.yaml`;
        const hook = `${folder}/global.cjs`;
        if (source !== 'include without hook') {
          await FileSystem.writeFileAsync(hook, 'exports.hooks = { readPackage: (p) => p };');
          process.env.PNPM_CONFIG_GLOBAL_PNPMFILE = hook;
        }
        await FileSystem.writeFileAsync(file, 'excludeLinksFromLockfile: false');
        await expectBeforeInstallChangeAsync(
          config,
          async () => {
            if (source === 'env') {
              process.env.PNPM_CONFIG_EXCLUDE_LINKS_FROM_LOCKFILE = 'true';
            } else {
              await FileSystem.writeFileAsync(
                file,
                source === 'unrelated'
                  ? 'fetchRetries: 1\nexcludeLinksFromLockfile: false'
                  : 'excludeLinksFromLockfile: true'
              );
            }
          },
          source !== 'unrelated',
          source === 'unrelated' ? [] : ['the effective "excludeLinksFromLockfile" setting']
        );
      }
    );

    it.each([
      ['9.15.9', '.npmrc', undefined],
      ['9.15.9', '.npmrc', false],
      ['10.27.0', '.npmrc', undefined],
      ['10.27.0', 'pnpm-workspace.yaml', undefined],
      ['10.27.0', 'pnpm-workspace.yaml', false]
    ] as const)(
      'checks a beforeInstall peer setting change on PNPM %s in %s with autoInstallPeers=%s',
      async (pnpmVersion, filename, configured) => {
        const config = await prepareFixtureRepoAsync({ pnpmVersion });
        const subspace = config.defaultSubspace;
        jest.replaceProperty(config.pnpmOptions, 'autoInstallPeers', configured);
        const peer = pnpmVersion === '9.15.9' ? 'link:../b' : 'workspace:*';
        config.getProjectByName('a')!.packageJsonEditor.addOrUpdateDependency('b', peer, DependencyType.Peer);
        await FileSystem.writeFileAsync(
          `${subspace.getSubspaceConfigFolderPath()}/.npmrc`,
          'auto-install-peers=false'
        );
        const file = `${subspace.getSubspaceTempFolderPath()}/${filename}`;
        const setting = filename === '.npmrc' ? 'auto-install-peers=true' : 'autoInstallPeers: true';
        // An explicit pnpm-config.json setting overrides .npmrc on the command line.
        await expectBeforeInstallChangeAsync(
          config,
          () => FileSystem.appendToFileAsync(file, `\n${setting}\n`),
          configured === undefined,
          configured === undefined ? ['"autoInstallPeers"'] : []
        );
      }
    );

    it.each([
      ['9.15.9', 'overrides', true],
      ['10.27.0', 'resolutions', true],
      ['10.27.0', 'overrides', true],
      ['11.29.1', 'overrides', false]
    ] as const)(
      'checks PNPM %s beforeInstall changes to package.json %s',
      async (pnpmVersion, setting, rejected) => {
        const config = await prepareFixtureRepoAsync({ pnpmVersion });
        const file = `${config.defaultSubspace.getSubspaceTempFolderPath()}/package.json`;
        const overrides = { 'foo@1': 'link:../../../a' };
        await expectBeforeInstallChangeAsync(
          config,
          async () => {
            const json = await JsonFile.loadAsync(file);
            if (setting === 'overrides') {
              json.pnpm = { ...json.pnpm, overrides };
            } else {
              json.resolutions = overrides;
            }
            await JsonFile.saveAsync(json, file);
          },
          rejected,
          rejected ? [`"${setting}"`, file] : []
        );
      }
    );

    it.each(['catalog', 'catalogs', 'catalog-valued override'])(
      'stops a beforeInstall change to %s before PNPM 12 installs a project link',
      async (source) => {
        const override = source === 'catalog-valued override';
        const config = await prepareFixtureRepoAsync({
          pnpmVersion: '12.24.0',
          globalOverrides: override ? { foo: 'catalog:tools' } : undefined
        });
        const subspace = config.defaultSubspace;
        if (override) {
          await subspace.getPnpmOptions()!.updateGlobalCatalogsAsync({
            default: { react: '^18.0.0' },
            tools: { foo: '1.0.1' }
          });
        }
        const file = `${subspace.getSubspaceTempFolderPath()}/pnpm-workspace.yaml`;
        await expectBeforeInstallChangeAsync(
          config,
          async () => {
            const workspace = yaml.load(await FileSystem.readFileAsync(file)) as Record<string, unknown>;
            if (source === 'catalog') {
              delete workspace.catalogs;
              workspace.catalog = { react: 'link:../../../b' };
            } else {
              workspace.catalogs = override
                ? { default: { react: '^18.0.0' }, tools: { foo: 'link:../../../a' } }
                : { default: { react: 'link:../../../b' } };
            }
            await FileSystem.writeFileAsync(file, yaml.dump(workspace));
          },
          true,
          [`"${source === 'catalog' ? 'catalog' : 'catalogs'}" in ${file}`]
        );
      }
    );

    it('ignores PNPM 10 YAML overrides shadowed by package.json', async () => {
      const config = await prepareFixtureRepoAsync({
        pnpmVersion: '10.27.0',
        globalOverrides: { other: '1.0.0' }
      });
      const file = `${config.defaultSubspace.getSubspaceTempFolderPath()}/pnpm-workspace.yaml`;
      await expectBeforeInstallChangeAsync(
        config,
        () => FileSystem.appendToFileAsync(file, '\noverrides: {foo: "link:../../../a"}\n'),
        false
      );
    });

    it.each([false, true])(
      'checks a beforeInstall rewrite of overlapping overrides (reverse=%s)',
      async (reverse) => {
        const config = await prepareFixtureRepoAsync({
          pnpmVersion: '12.30.1',
          globalOverrides: { 'foo@^1': 'link:../../../vendor', 'foo@1': 'link:../../../a' }
        });
        const file = `${config.defaultSubspace.getSubspaceTempFolderPath()}/pnpm-workspace.yaml`;
        await expectBeforeInstallChangeAsync(
          config,
          async () => {
            const workspace = yaml.load(await FileSystem.readFileAsync(file)) as {
              overrides: Record<string, string>;
            };
            const entries = Object.entries(workspace.overrides);
            if (reverse) {
              entries.reverse();
            }
            workspace.overrides = Object.fromEntries(entries);
            await FileSystem.writeFileAsync(file, yaml.dump(workspace, { flowLevel: 1 }));
          },
          reverse,
          reverse ? [`"overrides" in ${file}`] : []
        );
      }
    );

    it.each([
      ['swaps a quoted and an unquoted "pnpmfile" key in', '"pnpmfile" in'],
      ['moves the "pnpmfile" keys into a section of', '"pnpmfile" in the ["section"] section of']
    ])(
      'checks the effective pnpmfile setting before PNPM 10 runs after a beforeInstall hook %s .npmrc',
      async (change, changedInput) => {
        const hooks: string[] = [];
        for (const name of ['first', 'second']) {
          const hook = `${tempFolderPath}/npmrc-${name}-hook.cjs`;
          await FileSystem.writeFileAsync(hook, 'exports.hooks = { readPackage: (p) => p };');
          hooks.push(hook.replace(/\\/g, '/'));
        }
        // ini unquotes keys, so the second line overrides the first.
        const settings: string[] = [`pnpmfile=${hooks[0]}`, `"pnpmfile"=${hooks[1]}`];
        const config = await prepareFixtureRepoAsync({ pnpmVersion: '10.27.0' });
        await FileSystem.writeFileAsync(
          `${config.defaultSubspace.getSubspaceConfigFolderPath()}/.npmrc`,
          settings.join('\n')
        );
        const file = `${config.defaultSubspace.getSubspaceTempFolderPath()}/.npmrc`;
        await expectBeforeInstallChangeAsync(
          config,
          async () => {
            const lines: string[] = (await FileSystem.readFileAsync(file)).split('\n');
            expect(lines).toEqual(expect.arrayContaining(settings));
            const others: string[] = lines.filter((line) => !settings.includes(line));
            const changed: string[] = change.startsWith('swaps')
              ? [...others, settings[1], settings[0]]
              : [...others, '[section]', ...settings];
            await FileSystem.writeFileAsync(file, changed.join('\n'));
          },
          true,
          [`${changedInput} ${file}`]
        );
      }
    );

    it('reports only the warnings that a beforeInstall hook causes when it changes pnpmfile settings', async () => {
      // PNPM 10 ignores a user .npmrc file with an undefined variable, before and after the hook.
      const userNpmrc: string = path.join(tempFolderPath, '.npmrc');
      await FileSystem.writeFileAsync(userNpmrc, '//registry.example/:_authToken=${RUSH_TEST_UNSET_TOKEN}');
      const hook = `${tempFolderPath}/user-npmrc-hook.cjs`;
      await FileSystem.writeFileAsync(hook, linkHook);
      const config = await prepareFixtureRepoAsync({ pnpmVersion: '10.27.0' });
      const file = `${config.defaultSubspace.getSubspaceTempFolderPath()}/.npmrc`;
      const unrelatedWarning: string = `Ignoring "${userNpmrc}" because an environment variable is undefined.`;
      const { message, warnings } = await expectBeforeInstallChangeAsync(
        config,
        async () => {
          const text: string = await FileSystem.readFileAsync(file);
          await FileSystem.writeFileAsync(file, `${text}\npnpmfile=${hook.replace(/\\/g, '/')}\n`);
        },
        true,
        [`"pnpmfile" in ${file}`]
      );
      expect(warnings).toContain(unrelatedWarning);
      expect(message).not.toContain('Ignoring');
    });

    it.each([
      ['reorders', false],
      ['adds an entry to', true]
    ])(
      'checks configDependencies before PNPM runs after a beforeInstall hook %s them',
      async (change, rejected) => {
        const config = await prepareFixtureRepoAsync({
          pnpmVersion: '12.24.0',
          workspaceSettings: { configDependencies: { alpha: '1.0.0', beta: '2.0.0' } }
        });
        const file = `${config.defaultSubspace.getSubspaceTempFolderPath()}/pnpm-workspace.yaml`;
        const reverseKeys = (value: unknown): unknown =>
          value && typeof value === 'object' && !Array.isArray(value)
            ? Object.fromEntries(
                Object.entries(value)
                  .reverse()
                  .map(([k, v]) => [k, reverseKeys(v)])
              )
            : value;
        await expectBeforeInstallChangeAsync(
          config,
          async () => {
            const text: string = await FileSystem.readFileAsync(file);
            const settings = reverseKeys(yaml.load(text)) as { configDependencies: Record<string, string> };
            if (rejected) {
              settings.configDependencies.gamma = '3.0.0';
            }
            const changed: string = yaml.dump(settings);
            expect(changed).not.toBe(text);
            await FileSystem.writeFileAsync(file, changed);
          },
          rejected,
          rejected ? [`"configDependencies" in ${file}`] : []
        );
      }
    );

    it('checks the ignorePnpmfile setting before PNPM runs after a beforeInstall hook stops ignoring pnpmfiles', async () => {
      const config = await prepareFixtureRepoAsync({
        pnpmVersion: '12.24.0',
        workspaceSettings: { ignorePnpmfile: true }
      });
      const file = `${config.defaultSubspace.getSubspaceTempFolderPath()}/pnpm-workspace.yaml`;
      await expectBeforeInstallChangeAsync(
        config,
        async () => {
          const text: string = await FileSystem.readFileAsync(file);
          const changed: string = text.replace(/^ignorePnpmfile: true$/m, 'ignorePnpmfile: false');
          expect(changed).not.toBe(text);
          await FileSystem.writeFileAsync(file, changed);
        },
        true,
        // Rush reads the setting from pnpm-config.json, but PNPM reads the generated file.
        [`"ignorePnpmfile" in ${file}`]
      );
    });

    it('checks the pnpmfile environment variables before PNPM runs after a beforeInstall hook', async () => {
      const hook = `${tempFolderPath}/environment-hook.cjs`;
      await FileSystem.writeFileAsync(hook, linkHook);
      const config = await prepareFixtureRepoAsync({ pnpmVersion: '12.24.0' });
      await expectBeforeInstallChangeAsync(
        config,
        async () => {
          process.env.PNPM_CONFIG_PNPMFILE = hook;
        },
        true,
        ['the PNPM_CONFIG_PNPMFILE environment variable'],
        "would replace Rush's generated shim"
      );
    });

    it.each([
      ['10.27.0', true],
      ['11.29.0', false],
      ['12.24.0', false]
    ])(
      'with PNPM %s, keeps a .pnpmfile.mjs file in the temporary workspace folder: %s',
      async (pnpmVersion, kept) => {
        const config = await prepareFixtureRepoAsync({ pnpmVersion });
        const file = `${config.defaultSubspace.getSubspaceTempFolderPath()}/.pnpmfile.mjs`;
        await FileSystem.writeFileAsync(file, 'export const hooks = {};');
        await createInstallManager(config).prepareCommonTempForTestAsync(config.defaultSubspace);
        await expect(FileSystem.existsAsync(file)).resolves.toBe(kept);
      }
    );

    it.each([
      ['global pnpmfile', true],
      ['workspace pnpmfile', true],
      ['ignored global pnpmfile', false],
      ['PNPM_CONFIG_IGNORE_PNPMFILE', true],
      ['pnpmfile setting in pnpm-workspace.yaml', true],
      ['link override', true],
      ['catalogs', true],
      ['.pnpmfile.mjs', true]
    ])('rechecks %s before a frozen install: %s', async (changed, rejected) => {
      const hook = `${tempFolderPath}/frozen-${changed.replace(/ /g, '-')}.cjs`;
      await FileSystem.writeFileAsync(hook, 'exports.hooks = { readPackage: (p) => p };');
      process.env.PNPM_CONFIG_GLOBAL_PNPMFILE = hook;
      const ignored = changed.startsWith('ignored');
      const config = await prepareFixtureRepoAsync({
        pnpmVersion: '11.29.0',
        workspaceSettings: ignored ? { ignorePnpmfile: true } : undefined
      });
      jest.spyOn(console, 'log').mockImplementation(() => undefined);
      const install = jest
        .spyOn(Utilities, 'executeCommandWithRetryAsync')
        .mockRejectedValue(new Error('PNPM ran'));
      const manager = createInstallManager(config, undefined, undefined, { allowShrinkwrapUpdates: false });
      await manager.prepareCommonTempForTestAsync(config.defaultSubspace);
      const temp = config.defaultSubspace.getSubspaceTempFolderPath();
      let changedInput: string | undefined;
      if (changed === 'workspace pnpmfile') {
        await FileSystem.writeFileAsync(config.defaultSubspace.getPnpmfilePath(), linkHook);
      } else if (changed === 'PNPM_CONFIG_IGNORE_PNPMFILE') {
        process.env.PNPM_CONFIG_IGNORE_PNPMFILE = 'true';
        changedInput = 'the effective "ignorePnpmfile" setting';
      } else if (changed === '.pnpmfile.mjs') {
        changedInput = `${temp}/.pnpmfile.mjs`;
        await FileSystem.writeFileAsync(changedInput, 'export const hooks = {};');
      } else if (changed === 'link override' || changed === 'catalogs') {
        const file = `${temp}/pnpm-workspace.yaml`;
        const workspace = yaml.load(await FileSystem.readFileAsync(file)) as Record<string, unknown>;
        const key = changed === 'catalogs' ? 'catalogs' : 'overrides';
        workspace[key] =
          changed === 'catalogs' ? { default: { react: '^19.0.0' } } : { foo: 'link:../../../a' };
        await FileSystem.writeFileAsync(file, yaml.dump(workspace));
        changedInput = `"${key}" in ${file}`;
      } else if (changed.startsWith('pnpmfile setting')) {
        const file = `${temp}/pnpm-workspace.yaml`;
        const text: string = await FileSystem.readFileAsync(file);
        expect(text).not.toMatch(/^pnpmfile:/m);
        await FileSystem.writeFileAsync(file, `${text}pnpmfile: ${hook.replace(/\\/g, '/')}\n`);
        changedInput = `"pnpmfile" in ${file}`;
      } else {
        await FileSystem.writeFileAsync(hook, linkHook);
      }

      const error: Error = await manager.installForTestAsync(config.defaultSubspace).then(
        () => new Error('Expected the installation to fail'),
        (e: Error) => e
      );
      expect(error.message).toContain(rejected ? inputsChanged : 'PNPM ran');
      expect(error.message).toContain(changedInput ?? '');
      expect(install).toHaveBeenCalledTimes(rejected ? 0 : 1);
    });
  });
});
