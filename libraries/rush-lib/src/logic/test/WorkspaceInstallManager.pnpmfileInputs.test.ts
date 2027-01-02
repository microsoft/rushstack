// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import yaml from 'js-yaml';

import { AlreadyReportedError, FileSystem, Path } from '@rushstack/node-core-library';
import { StringBufferTerminalProvider, Terminal } from '@rushstack/terminal';

import { EnvironmentConfiguration, EnvironmentVariableNames } from '../../api/EnvironmentConfiguration';
import { DependencyType } from '../../api/PackageJsonEditor';
import type { RushConfiguration } from '../../api/RushConfiguration';
import { Utilities } from '../../utilities/Utilities';
import { InstallHelpers } from '../installManager/InstallHelpers';
import { WorkspaceInstallManager } from '../installManager/WorkspaceInstallManager';
import type { IPnpmfile } from '../pnpm/IPnpmfile';
import { RushConstants } from '../RushConstants';
import {
  type IFixtureRepoOptions,
  createFixtureRepoAsync,
  createInstallManager,
  expectBeforeInstallChangeAsync,
  expectProjectLinkGuardAsync,
  isolatePnpmSettings,
  linkImporters,
  loadLockfileAsync
} from './WorkspaceInstallManagerTestUtilities';

describe(`${WorkspaceInstallManager.name} PNPM settings before installation`, () => {
  const tempFolderPath = `${__dirname}/temp/${WorkspaceInstallManager.name}PnpmfileInputs`;
  const prepareFixtureRepoAsync = (options: IFixtureRepoOptions): Promise<RushConfiguration> =>
    createFixtureRepoAsync(tempFolderPath, options);

  beforeEach(async () => {
    jest.replaceProperty(process, 'env', { ...process.env });
    isolatePnpmSettings(tempFolderPath);
    delete process.env[EnvironmentVariableNames.RUSH_PNPM_STORE_PATH];
    delete process.env[EnvironmentVariableNames.RUSH_PNPM_ENABLE_GLOBAL_VIRTUAL_STORE];
    EnvironmentConfiguration.reset();
    EnvironmentConfiguration.validate({ doNotNormalizePaths: true });
    await FileSystem.ensureEmptyFolderAsync(tempFolderPath);
    jest.spyOn(Utilities, 'executeCommandAndCaptureOutputAsync').mockResolvedValue({
      stdout: '{}',
      stderr: '',
      exitCode: 0,
      signal: null
    });
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    EnvironmentConfiguration.reset();
    await FileSystem.deleteFolderAsync(tempFolderPath);
  });

  it.each([
    ['11.29.1', 'cjs', true],
    ['12.24.0', 'cjs', false],
    ['11.29.1', 'mjs', false],
    ['12.24.0', 'mjs', true]
  ] as const)(
    'reloads a shared PNPM %s global .%s replaced between subspaces (now adds link: %s)',
    async (pnpmVersion, extension, addsLink) => {
      const config = await prepareFixtureRepoAsync({ pnpmVersion });
      const other = config.getProjectByName('d')!.subspace;
      await FileSystem.ensureFolderAsync(other.getSubspaceTempFolderPath());
      const hook = `${tempFolderPath}/shared-${pnpmVersion}.${extension}`;
      process.env.PNPM_CONFIG_GLOBAL_PNPMFILE = hook;
      const writeHookAsync = (link: boolean): Promise<void> => {
        const version = link ? 'link:../b' : '2.1.2';
        const hooks = `{ async readPackage(p) {
          return p.name === 'a' ? { ...p, dependencies: { ms: '${version}' } } : p;
        } }`;
        return FileSystem.writeFileAsync(
          hook,
          extension === 'cjs'
            ? `exports.hooks = ${hooks};`
            : pnpmVersion === '11.29.1'
              ? `export const hooks = ${hooks};`
              : `await Promise.resolve(); export default { hooks: ${hooks} };`
        );
      };
      await writeHookAsync(!addsLink);
      await createInstallManager(config, other).prepareCommonTempForTestAsync(other);
      await writeHookAsync(addsLink);
      await expectProjectLinkGuardAsync(config, addsLink);
    }
  );

  it('reports a rejected global readPackage hook instead of validating the original manifest', async () => {
    const config = await prepareFixtureRepoAsync({ pnpmVersion: '12.24.0' });
    const hook = `${tempFolderPath}/failing.cjs`;
    process.env.PNPM_CONFIG_GLOBAL_PNPMFILE = hook;
    await FileSystem.writeFileAsync(
      hook,
      "exports.hooks = { async readPackage() { throw new Error('Cannot transform project'); } };"
    );
    await expect(
      createInstallManager(config).prepareCommonTempForTestAsync(config.defaultSubspace)
    ).rejects.toThrow('Cannot transform project');
  });

  // Each preparation starts a fresh Node process for the hook. Together they can exceed 5s on Windows CI.
  it('resolves transitive dependencies again when a declared global pnpmfile input changes', async () => {
    const config = await prepareFixtureRepoAsync({
      pnpmVersion: '12.24.0',
      environmentVariables: { HOOK_VERSION: { value: '1.0.0' }, FIXED: { value: 'fixed', override: true } }
    });
    jest.replaceProperty(config.experimentsConfiguration, 'configuration', {
      usePnpmFrozenLockfileForRushInstall: true,
      usePnpmPreferFrozenLockfileForRushUpdate: true
    });
    const subspace = config.defaultSubspace;
    await subspace.getRepoState().refreshStateAsync(config, subspace);
    await FileSystem.writeFileAsync(
      subspace.getCommittedShrinkwrapFilePath(),
      yaml.dump({
        lockfileVersion: '9.0',
        catalogs: { default: { react: { specifier: '^18.0.0', version: '18.0.0' } } },
        importers: linkImporters
      })
    );
    const hook = `${tempFolderPath}/global.cjs`;
    await FileSystem.writeFileAsync(
      hook,
      `exports.hooks = { readPackage(p) {
        if (p.name === 'transitive') p.dependencies.foo = process.env.HOOK_VERSION;
        return p;
      } };`
    );
    process.env.PNPM_CONFIG_GLOBAL_PNPMFILE = hook;
    process.env.HOOK_VERSION = '1.0.1';
    jest.spyOn(InstallHelpers, 'ensureLocalPackageManagerAsync').mockResolvedValue(undefined);
    jest.spyOn(Utilities, 'isFileTimestampCurrentAsync').mockResolvedValue(true);
    const install = jest.spyOn(Utilities, 'executeCommandWithRetryAsync').mockResolvedValue(undefined);
    const checkAsync = (): Promise<void> =>
      createInstallManager(config, subspace, undefined, {
        allowShrinkwrapUpdates: false,
        checkOnly: true
      }).doInstallAsync();
    await createInstallManager(config).doInstallAsync();
    process.env.FIXED = 'overridden';
    process.env.UNRELATED = 'new';
    await checkAsync();
    await createInstallManager(config).doInstallAsync();
    expect(install).toHaveBeenCalledTimes(1);

    process.env.HOOK_VERSION = '1.0.2';
    await expect(checkAsync()).rejects.toThrow(AlreadyReportedError);
    await createInstallManager(config, subspace, undefined, {
      allowShrinkwrapUpdates: false
    }).doInstallAsync();
    expect(install.mock.lastCall![0].args).toContain('--frozen-lockfile');
    await expect(checkAsync()).rejects.toThrow(AlreadyReportedError);
    await createInstallManager(config).doInstallAsync();
    expect(install.mock.lastCall![0].args).toEqual(
      expect.arrayContaining(['--no-prefer-frozen-lockfile', '--config.optimistic-repeat-install=false'])
    );
    await checkAsync();
    await createInstallManager(config).doInstallAsync();
    expect(install).toHaveBeenCalledTimes(3);
  }, 30_000);

  it.each(['user', 'ignored', 'generated'])(
    'checks declared environment aliases after beforeInstall for a %s global pnpmfile',
    async (kind) => {
      const config = await prepareFixtureRepoAsync({
        pnpmVersion: '11.29.1',
        environmentVariables: { NPM_CONFIG_HOOK_INPUT: { value: 'original-value' } }
      });
      if (kind !== 'generated') {
        const hook = `${tempFolderPath}/global.cjs`;
        await FileSystem.writeFileAsync(hook, 'exports.hooks = { readPackage: (p) => p };');
        process.env.PNPM_CONFIG_GLOBAL_PNPMFILE = hook;
      }
      if (kind === 'ignored') {
        process.env.PNPM_CONFIG_IGNORE_PNPMFILE = 'true';
      }
      const { message } = await expectBeforeInstallChangeAsync(
        config,
        async () => {
          process.env.PNPM_CONFIG_HOOK_INPUT = 'changed-value';
        },
        kind === 'user',
        kind === 'user' ? ['environmentVariables'] : []
      );
      expect(message).not.toMatch(/original-value|changed-value/);
    }
  );

  it('keeps cross-subspace rewrites and refines preferred versions in the generated shims', async () => {
    const config = await prepareFixtureRepoAsync({ pnpmVersion: '12.24.0' });
    const subspace = config.defaultSubspace;
    const folder = subspace.getSubspaceTempFolderPath();
    const { preferredVersions } = subspace.getCommonVersions();
    preferredVersions.set('ms', '2.1.2');
    preferredVersions.set('tool', '1.0.0');
    await FileSystem.writeFileAsync(
      subspace.getPnpmfilePath(),
      `exports.hooks = { async readPackage(p) {
        return { ...p, dependencies: { ...p.dependencies, ms: '^2.1.0' } };
      } };`
    );
    jest.spyOn(InstallHelpers, 'ensureLocalPackageManagerAsync').mockResolvedValue(undefined);
    await createInstallManager(config).prepareForTestAsync(subspace);

    const globalShim: IPnpmfile = require(`${folder}/${RushConstants.pnpmfileGlobalFilename}`);
    const workspaceShim: IPnpmfile = require(`${folder}/${RushConstants.pnpmfileV6Filename}`);
    const context = { log: jest.fn() };
    const rewritten = await globalShim.hooks!.readPackage!(
      { name: 'a', version: '1.0.0', dependencies: { d: 'workspace:*' }, devDependencies: { tool: '^1' } },
      context
    );
    const refined = await workspaceShim.hooks!.readPackage!(rewritten, context);
    expect(refined.dependencies).toEqual({ d: 'link:../d', ms: '2.1.2' });
    expect(refined.devDependencies).toEqual({ tool: '1.0.0' });
  });

  it.each(['pnpmfileSettings.json', 'globalPnpmfileSettings.json'])(
    'rejects a beforeInstall edit to the generated %s',
    async (name) => {
      const config = await prepareFixtureRepoAsync({ pnpmVersion: '12.24.0' });
      const file = `${config.defaultSubspace.getSubspaceTempFolderPath()}/${name}`;
      await expectBeforeInstallChangeAsync(config, () => FileSystem.writeFileAsync(file, '{}'), true, [file]);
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
    ['auto-install-peers', undefined],
    ['${PEER_KEY}', undefined],
    ['auto-install-peers', false]
  ] as const)(
    'checks .npmrc %s with a user global pnpmfile and autoInstallPeers=%s',
    async (key, configured) => {
      process.env.PEER_KEY = 'auto-install-peers';
      const config = await prepareFixtureRepoAsync({ pnpmVersion: '10.27.0' });
      const subspace = config.defaultSubspace;
      jest.replaceProperty(config.pnpmOptions, 'autoInstallPeers', configured);
      const hook = `${tempFolderPath}/global.cjs`;
      await FileSystem.writeFileAsync(hook, 'exports.hooks = { readPackage: (p) => p };');
      await FileSystem.writeFileAsync(
        `${subspace.getSubspaceConfigFolderPath()}/.npmrc`,
        `global-pnpmfile=${Path.convertToSlashes(hook)}\nauto-install-peers=false`
      );
      const file = `${subspace.getSubspaceTempFolderPath()}/.npmrc`;
      await expectBeforeInstallChangeAsync(
        config,
        () => FileSystem.appendToFileAsync(file, `\n${key}=true\n`),
        configured === undefined,
        configured === undefined ? ['"auto-install-peers"', file] : []
      );
    }
  );

  it.each([
    ['10.6.0', 'excludeLinksFromLockfile', false],
    ['10.7.0', 'excludeLinksFromLockfile', true],
    ['10.27.0', 'autoInstallPeers', true],
    ['11.29.1', 'autoInstallPeers', false],
    ['11.29.1', 'excludeLinksFromLockfile', true],
    ['11.29.1', 'preferOffline', false],
    ['12.24.0', 'excludeLinksFromLockfile', false]
  ] as const)(
    'checks beforeInstall edits to an interpolated workspace key on PNPM %s (%s)',
    async (pnpmVersion, setting, rejected) => {
      const config = await prepareFixtureRepoAsync({
        pnpmVersion,
        workspaceSettings: { '${WORKSPACE_KEY}': false },
        environmentVariables: { WORKSPACE_KEY: { value: setting, override: true } }
      });
      const subspace = config.defaultSubspace;
      jest.replaceProperty(config.pnpmOptions, 'autoInstallPeers', undefined);
      await FileSystem.writeFileAsync(
        `${subspace.getSubspaceConfigFolderPath()}/.npmrc`,
        'auto-install-peers=false'
      );
      const file = `${subspace.getSubspaceTempFolderPath()}/pnpm-workspace.yaml`;
      await expectBeforeInstallChangeAsync(
        config,
        async () => {
          const workspace = yaml.load(await FileSystem.readFileAsync(file)) as Record<string, unknown>;
          workspace['${WORKSPACE_KEY}'] = true;
          await FileSystem.writeFileAsync(file, yaml.dump(workspace));
        },
        rejected,
        rejected ? [`"${setting}" in ${file}`] : []
      );
    }
  );

  it('uses the last spelling of a PNPM 11 setting in the edited YAML', async () => {
    process.env.LINK_SETTING = 'excludeLinksFromLockfile';
    const config = await prepareFixtureRepoAsync({
      pnpmVersion: '11.29.1',
      workspaceSettings: { '${LINK_SETTING}': true, excludeLinksFromLockfile: false }
    });
    const file = `${config.defaultSubspace.getSubspaceTempFolderPath()}/pnpm-workspace.yaml`;
    await expectBeforeInstallChangeAsync(
      config,
      async () => {
        const workspace = yaml.load(await FileSystem.readFileAsync(file)) as Record<string, unknown>;
        await FileSystem.writeFileAsync(
          file,
          yaml.dump(Object.fromEntries(Object.entries(workspace).reverse()))
        );
      },
      true,
      [`"excludeLinksFromLockfile" in ${file}`]
    );
  });

  it.each([
    ['11.29.1', false, '1.0.0'],
    ['11.29.1', true, '1.0.1'],
    ['12.24.0', false, undefined]
  ] as const)(
    'checks an interpolated configDependencies key before and after updating on PNPM %s (literal: %s)',
    async (pnpmVersion, literal, expected) => {
      const config = await prepareFixtureRepoAsync({
        pnpmVersion,
        workspaceSettings: {
          // Rush sorts the literal key after the alias in the generated YAML.
          ...(literal && { configDependencies: { shared: '1.0.1' } }),
          '${CONFIG_KEY}': { shared: '1.0.0' }
        },
        environmentVariables: { CONFIG_KEY: { value: 'configDependencies', override: true } }
      });
      const subspace = config.defaultSubspace;
      await subspace.getRepoState().refreshStateAsync(config, subspace);
      const terminal = new Terminal(new StringBufferTerminalProvider());
      for (const recorded of ['1.0.0', '1.0.1', undefined]) {
        const prefix = recorded
          ? `---\nlockfileVersion: '9.0'\nimporters:\n  .:\n    configDependencies:\n` +
            `      shared: {specifier: ${recorded}, version: ${recorded}}\n---\n`
          : '';
        const lockfile = await loadLockfileAsync({ importers: linkImporters }, prefix);
        const manager = createInstallManager(config, subspace, undefined, { allowShrinkwrapUpdates: false });
        const { shrinkwrapWarnings } = await manager.prepareCommonTempForTestAsync(subspace, lockfile);
        const validate = (): void => lockfile.validateShrinkwrapAfterUpdate(config, subspace, terminal);
        if (recorded === expected) {
          expect(shrinkwrapWarnings).toEqual([]);
          expect(validate).not.toThrow();
        } else {
          expect(shrinkwrapWarnings).toEqual([expect.stringContaining('configDependencies')]);
          expect(validate).toThrow('outdated configDependencies');
        }
      }
    }
  );

  it.each([
    ['reorders', false, false],
    ['adds an entry to', false, true],
    ['reorders', true, false],
    ['adds an entry to', true, true]
  ] as const)(
    'checks configDependencies after a beforeInstall hook %s them (included: %s)',
    async (change, included, rejected) => {
      const settings = { configDependencies: { alpha: '1.0.0', beta: '2.0.0' } };
      const config = await prepareFixtureRepoAsync({
        pnpmVersion: '12.24.0',
        workspaceSettings: included ? { include: { './shared.yaml': ['configDependencies'] } } : settings
      });
      const folder = config.defaultSubspace.getSubspaceTempFolderPath();
      const file = `${folder}/${included ? 'shared.yaml' : 'pnpm-workspace.yaml'}`;
      if (included) {
        await FileSystem.writeFileAsync(file, yaml.dump(settings));
      }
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
          const edited = reverseKeys(yaml.load(text)) as { configDependencies: Record<string, string> };
          if (rejected) {
            edited.configDependencies.gamma = '3.0.0';
          }
          const changed: string = yaml.dump(edited);
          expect(changed).not.toBe(text);
          await FileSystem.writeFileAsync(file, changed);
        },
        rejected,
        rejected ? ['"configDependencies"', folder] : []
      );
    }
  );

  it.each([
    ['shared-config', undefined],
    ['pnpm-plugin-a', '"updateConfig" hooks from the "pnpm-plugin-a" config dependency']
  ] as const)('checks local declarations before loading the config dependency %s', async (name, error) => {
    const config = await prepareFixtureRepoAsync({
      pnpmVersion: '12.24.0',
      workspaceSettings: {
        include: { './shared.yaml': ['configDependencies'], [name]: ['excludeLinksFromLockfile'] }
      }
    });
    const subspace = config.defaultSubspace;
    await FileSystem.writeFileAsync(
      `${subspace.getSubspaceTempFolderPath()}/shared.yaml`,
      `configDependencies:\n  ${name}: 1.0.0`
    );
    const result = createInstallManager(config).prepareCommonTempForTestAsync(subspace);
    if (error) {
      await expect(result).rejects.toThrow(error);
    } else {
      await expect(result).resolves.toBeDefined();
    }
  });

  it.each([
    [['configDependencies'], '{}', true],
    ['*', '{}', false],
    ['*', 'configDependencies: { other: 1.0.0 }', true]
  ] as const)('checks ownership of configDependencies for include %j of %s', async (keys, text, rejected) => {
    const config = await prepareFixtureRepoAsync({
      pnpmVersion: '12.15.0',
      workspaceSettings: { configDependencies: { shared: '1.0.0' }, include: { './shared.yml': keys } }
    });
    const subspace = config.defaultSubspace;
    await FileSystem.writeFileAsync(`${subspace.getSubspaceTempFolderPath()}/shared.yml`, text);
    const result = createInstallManager(config).prepareCommonTempForTestAsync(subspace);
    if (rejected) {
      await expect(result).rejects.toThrow('Multiple sources own "configDependencies"');
    } else {
      await expect(result).resolves.toBeDefined();
    }
  });
});
