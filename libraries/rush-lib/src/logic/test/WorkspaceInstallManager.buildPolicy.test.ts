// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import { FileSystem, JsonFile } from '@rushstack/node-core-library';
import yaml from 'js-yaml';

import { EnvironmentConfiguration, EnvironmentVariableNames } from '../../api/EnvironmentConfiguration';
import type { RushConfiguration } from '../../api/RushConfiguration';
import { InstallHelpers } from '../installManager/InstallHelpers';
import { WorkspaceInstallManager } from '../installManager/WorkspaceInstallManager';
import { PnpmShrinkwrapFile } from '../pnpm/PnpmShrinkwrapFile';
import { RushConstants } from '../RushConstants';
import { Utilities } from '../../utilities/Utilities';
import {
  type IFixtureRepoOptions,
  createFixtureRepoAsync,
  createInstallManager,
  isolatePnpmSettings
} from './WorkspaceInstallManagerTestUtilities';

describe(WorkspaceInstallManager.name, () => {
  describe('prepareCommonTempAsync with PNPM build policies', () => {
    const tempFolderPath: string = `${__dirname}/temp/${WorkspaceInstallManager.name}BuildPolicy`;

    let configQuery: jest.SpyInstance;
    // PNPM 9 to 11 would otherwise load the pnpmfiles, and PNPM 10 and 11 would install config dependencies,
    // while Rush reads the settings.
    const getConfigListArgs = (pnpmVersion: string, ...args: string[]): string[] => [
      'config',
      'list',
      '--json',
      ...args,
      '--config.ignore-pnpmfile=true',
      ...(/^1[01]\./.test(pnpmVersion) ? ['--config.config-dependencies='] : [])
    ];

    beforeEach(async () => {
      jest.replaceProperty(process, 'env', { ...process.env });
      isolatePnpmSettings(tempFolderPath);
      delete process.env[EnvironmentVariableNames.RUSH_PNPM_STORE_PATH];
      delete process.env[EnvironmentVariableNames.RUSH_PNPM_ENABLE_GLOBAL_VIRTUAL_STORE];
      EnvironmentConfiguration.reset();
      EnvironmentConfiguration.validate({ doNotNormalizePaths: true });
      await FileSystem.ensureEmptyFolderAsync(tempFolderPath);
      PnpmShrinkwrapFile.clearCache();
      configQuery = jest
        .spyOn(Utilities, 'executeCommandAndCaptureOutputAsync')
        .mockResolvedValue({ stdout: '{}', stderr: '', exitCode: 0, signal: null });
    });

    afterEach(async () => {
      jest.restoreAllMocks();
      EnvironmentConfiguration.reset();
      await FileSystem.deleteFolderAsync(tempFolderPath);
    });

    const prepareFixtureRepoAsync = (options: IFixtureRepoOptions): Promise<RushConfiguration> =>
      createFixtureRepoAsync(tempFolderPath, options);

    async function prepareWithBuildPolicyAsync(config: RushConfiguration, npmrc?: string): Promise<void> {
      const subspace = config.defaultSubspace;
      const manager = createInstallManager(config, subspace, undefined, { recheckShrinkwrap: true });
      await manager.prepareCommonTempForTestAsync(subspace, undefined, npmrc);
    }

    it('rejects a PNPM 12 environment grant overriding a subspace denial before querying PNPM', async () => {
      const config = await prepareFixtureRepoAsync({
        pnpmVersion: '12.24.0',
        environmentVariables: { PNPM_CONFIG_ALLOW_BUILDS: { value: '{"probe":true}', override: true } }
      });
      await config.defaultSubspace.getPnpmOptions()!.updateGlobalAllowBuildsAsync({ probe: false });
      await expect(prepareWithBuildPolicyAsync(config)).rejects.toThrow('PNPM_CONFIG_ALLOW_BUILDS');
      expect(configQuery).not.toHaveBeenCalled();
    });

    it('rejects PNPM 10 .npmrc grants that override subspace ignoredBuiltDependencies', async () => {
      const config = await prepareFixtureRepoAsync({
        pnpmVersion: '10.34.9',
        workspaceSettings: { ignoredBuiltDependencies: ['probe'] }
      });
      const npmrc = 'only-built-dependencies[]=probe@file:../../probe.tgz\n';
      FileSystem.writeFile(`${config.defaultSubspace.getSubspaceTempFolderPath()}/.npmrc`, npmrc);
      await expect(prepareWithBuildPolicyAsync(config, npmrc)).rejects.toThrow(
        /only-built-dependencies.*ignoredBuiltDependencies/
      );
      expect(configQuery).not.toHaveBeenCalled();
    });

    it.each([
      { globalNeverBuiltDependencies: ['probe'] },
      { unsupportedPackageJsonSettings: { pnpm: { onlyBuiltDependencies: ['other'] } } }
    ])('ignores shadowed PNPM 10 .npmrc grants with %j', async (buildSettings) => {
      const config = await prepareFixtureRepoAsync({
        pnpmVersion: '10.27.0',
        workspaceSettings: { ignoredBuiltDependencies: ['probe'] },
        buildSettings
      });
      FileSystem.writeFile(`${tempFolderPath}/.npmrc`, 'only-built-dependencies[]=probe\n');
      await prepareWithBuildPolicyAsync(config);
      expect(configQuery.mock.calls.map(([{ args }]) => args)).toEqual([
        getConfigListArgs(config.packageManagerToolVersion),
        getConfigListArgs(config.packageManagerToolVersion, '--ignore-workspace')
      ]);
    });

    it.each(['10.12.1', '10.13.0'])(
      'checks if an explicit false supersedes .npmrc grants in PNPM %s',
      async (pnpmVersion) => {
        const config = await prepareFixtureRepoAsync({
          pnpmVersion,
          workspaceSettings: { ignoredBuiltDependencies: ['probe'], dangerouslyAllowAllBuilds: false }
        });
        FileSystem.writeFile(`${tempFolderPath}/.npmrc`, 'only-built-dependencies[]=probe\n');
        const prepared = prepareWithBuildPolicyAsync(config);
        if (pnpmVersion === '10.12.1') {
          await expect(prepared).rejects.toThrow(/only-built-dependencies.*ignoredBuiltDependencies/);
          expect(configQuery).not.toHaveBeenCalled();
        } else {
          await prepared;
          expect(configQuery).toHaveBeenCalledTimes(2);
        }
      }
    );

    it.each([
      ['11.0.6', { probe: false }, true],
      ['11.29.1', { probe: true }, false],
      ['12.8.0', { probe: false }, true],
      ['12.17.0', { probe: false }, false],
      ['12.17.0', { 'probe@1.0.0': false }, true],
      ['12.29.0', { 'probe@1.0.0': false }, false]
    ])(
      'rejects an ambient blanket override on PNPM %s only when it can bypass a decision in %j',
      async (pnpmVersion, allowBuilds, rejected) => {
        const config = await prepareFixtureRepoAsync({ pnpmVersion });
        process.env.PNPM_CONFIG_DANGEROUSLY_ALLOW_ALL_BUILDS = 'true';
        await prepareWithBuildPolicyAsync(config);
        await config.defaultSubspace.getPnpmOptions()!.updateGlobalAllowBuildsAsync(allowBuilds);
        const prepared = prepareWithBuildPolicyAsync(config);
        if (rejected) {
          await expect(prepared).rejects.toThrow('PNPM_CONFIG_DANGEROUSLY_ALLOW_ALL_BUILDS');
          expect(configQuery).toHaveBeenCalledTimes(1);
        } else {
          await prepared;
        }
      }
    );

    it('rejects an ambient blanket override of an explicit opt-out even on PNPM 12.29', async () => {
      const config = await prepareFixtureRepoAsync({
        pnpmVersion: '12.29.0',
        workspaceSettings: { dangerouslyAllowAllBuilds: false }
      });
      process.env.PNPM_CONFIG_DANGEROUSLY_ALLOW_ALL_BUILDS = 'true';
      await expect(prepareWithBuildPolicyAsync(config)).rejects.toThrow(
        /DANGEROUSLY_ALLOW_ALL_BUILDS.*false/
      );
      expect(configQuery).not.toHaveBeenCalled();
    });

    it.each([
      ['10.27.0', 'workspace'],
      ['11.0.5', 'workspace'],
      ['11.29.1', 'workspace'],
      ['11.29.1', 'interpolated'],
      ['11.29.1', 'global'],
      ['12.8.0', 'global'],
      ['12.11.2', 'workspace']
    ])('protects denials from the PNPM %s blanket switch in %s settings', async (pnpmVersion, source) => {
      // JS PNPM treats even the interpolated string "false" as truthy. Before 11.0.6 it ignores uppercase options.
      process.env.ALLOW_ALL = 'false';
      if (pnpmVersion === '11.0.5') process.env.PNPM_CONFIG_DANGEROUSLY_ALLOW_ALL_BUILDS = 'false';
      if (source === 'global') {
        JsonFile.save({ dangerouslyAllowAllBuilds: true }, `${tempFolderPath}/config/pnpm/config.yaml`, {
          ensureFolderExists: true
        });
      }
      const config = await prepareFixtureRepoAsync({
        pnpmVersion,
        workspaceSettings:
          source === 'global'
            ? {}
            : { dangerouslyAllowAllBuilds: source === 'interpolated' ? '${ALLOW_ALL}' : true }
      });
      await config.defaultSubspace.getPnpmOptions()!.updateGlobalAllowBuildsAsync({ probe: false });
      await expect(prepareWithBuildPolicyAsync(config)).rejects.toThrow(
        /dangerouslyAllowAllBuilds.*pnpm-config\.json/
      );
      expect(configQuery).not.toHaveBeenCalled();
    });

    it.each([
      ['10.27.0', 'never'],
      ['10.34.10', 'ignored'],
      ['10.12.1', 'npmrc'],
      ['10.27.0', 'npmrc']
    ])('protects PNPM %s legacy denials against a blanket grant (%s)', async (pnpmVersion, source) => {
      const config = await prepareFixtureRepoAsync({
        pnpmVersion,
        buildSettings: source === 'never' ? { globalNeverBuiltDependencies: ['probe'] } : undefined,
        workspaceSettings: {
          ...(source !== 'never' && { ignoredBuiltDependencies: ['probe'] }),
          ...(source !== 'npmrc' && { dangerouslyAllowAllBuilds: true })
        }
      });
      if (source === 'npmrc') {
        FileSystem.writeFile(`${tempFolderPath}/.npmrc`, 'dangerously-allow-all-builds=true\n');
      }
      await expect(prepareWithBuildPolicyAsync(config)).rejects.toThrow(/dangerouslyAllowAllBuilds/);
      expect(configQuery).not.toHaveBeenCalled();
    });

    it.each([
      ['10.27.0', 'npmrc'],
      ['11.0.6', 'environment'],
      ['11.29.1', 'workspace'],
      ['12.8.0', 'environment'],
      ['12.12.0', 'exceptions'],
      ['12.30.1', 'exceptions']
    ])('allows PNPM %s to enforce denials with %s precedence', async (pnpmVersion, source) => {
      if (source === 'npmrc') {
        FileSystem.writeFile(`${tempFolderPath}/.npmrc`, 'dangerously-allow-all-builds=true\n');
      }
      if (source === 'environment') process.env.npm_config_dangerously_allow_all_builds = 'false';
      if (source === 'workspace') {
        JsonFile.save({ dangerouslyAllowAllBuilds: true }, `${tempFolderPath}/config/pnpm/config.yaml`, {
          ensureFolderExists: true
        });
      }
      const config = await prepareFixtureRepoAsync({
        pnpmVersion,
        workspaceSettings: source === 'npmrc' ? {} : { dangerouslyAllowAllBuilds: source !== 'workspace' }
      });
      await config.defaultSubspace.getPnpmOptions()!.updateGlobalAllowBuildsAsync({ probe: false });
      await prepareWithBuildPolicyAsync(config);
      expect(configQuery).toHaveBeenCalled();
    });

    it.each([
      ['12.11.0', undefined],
      ['12.23.0', undefined],
      ['12.15.0', ['permissions']],
      ['12.24.0', ['allowBuilds']],
      ['12.30.1', '*']
    ] as const)(
      'rejects PNPM %s permissions overriding a denial (include: %j)',
      async (pnpmVersion, keys) => {
        const permissions = { probe: { build: true } };
        const allowBuilds = { probe: false };
        const config = await prepareFixtureRepoAsync({
          pnpmVersion,
          workspaceSettings: keys ? { include: { './shared.yaml': keys } } : { permissions }
        });
        const subspace = config.defaultSubspace;
        if (keys) {
          JsonFile.save({ permissions, allowBuilds }, `${subspace.getSubspaceTempFolderPath()}/shared.yaml`);
        } else {
          await subspace.getPnpmOptions()!.updateGlobalAllowBuildsAsync(allowBuilds);
        }
        await expect(prepareWithBuildPolicyAsync(config)).rejects.toThrow(/permissions.*probe.*allowBuilds/);
        expect(configQuery).not.toHaveBeenCalled();
      }
    );

    it.each([
      ['12.24.0', 'probe', { rules: { probe: { build: true } } }],
      ['12.31.0', 'build', { unused: 'ignore', rules: { build: { build: true } } }],
      ['12.31.0', 'rules', { rules: { build: true } }],
      ['12.31.0', 'probe', { rules: {}, probe: { build: true } }]
    ] as const)(
      'checks grouped and flat PNPM %s permissions for "%s" (%j)',
      async (pnpmVersion, selector, permissions) => {
        const config = await prepareFixtureRepoAsync({ pnpmVersion, workspaceSettings: { permissions } });
        await config.defaultSubspace.getPnpmOptions()!.updateGlobalAllowBuildsAsync({ [selector]: false });
        await expect(prepareWithBuildPolicyAsync(config)).rejects.toThrow(/permissions.*allowBuilds/);
        expect(configQuery).not.toHaveBeenCalled();
      }
    );

    it('does not interpret permissions.rules as a selector map before PNPM 12.24', async () => {
      const config = await prepareFixtureRepoAsync({
        pnpmVersion: '12.23.0',
        workspaceSettings: { permissions: { rules: { probe: { build: true } } } }
      });
      await config.defaultSubspace.getPnpmOptions()!.updateGlobalAllowBuildsAsync({ probe: false });
      await prepareWithBuildPolicyAsync(config);
      expect(configQuery).toHaveBeenCalledTimes(1);
    });

    it.each(['12.17.0', '12.24.0'])(
      'keeps a more specific denial with a distinct PNPM %s permissions grant',
      async (pnpmVersion) => {
        const config = await prepareFixtureRepoAsync({
          pnpmVersion,
          workspaceSettings: { permissions: { probe: { build: true } } }
        });
        await config.defaultSubspace.getPnpmOptions()!.updateGlobalAllowBuildsAsync({ 'probe@1.0.0': false });
        await prepareWithBuildPolicyAsync(config);
        expect(configQuery).toHaveBeenCalled();
      }
    );

    it.each([
      ['12.11.2', 'probe', 'permissions', true],
      ['12.12.0', 'probe', 'permissions', false],
      ['12.12.0', 'probe@1.0.0', 'allowBuilds', true],
      ['12.17.0', '@scope/probe@1.0.0 || 2.0.0', 'permissions', true],
      ['12.22.0', 'probe@1.0.0-beta.1', 'allowBuilds', true],
      ['12.22.0', 'probe@lab:1.0.0', 'permissions', false],
      ['12.22.0', 'probe@file:../../probe.tgz', 'allowBuilds', false],
      ['12.23.0', 'probe@1.0.0', 'allowBuilds', false],
      ['12.23.0', '@scope/probe@1.0.0', 'permissions', false]
    ] as const)(
      'checks PNPM %s blanket exceptions for %s via %s',
      async (pnpmVersion, selector, setting, reject) => {
        const config = await prepareFixtureRepoAsync({
          pnpmVersion,
          workspaceSettings: {
            dangerouslyAllowAllBuilds: true,
            ...(setting === 'permissions' && { permissions: { [selector]: { build: false } } })
          }
        });
        if (setting === 'allowBuilds') {
          await config.defaultSubspace.getPnpmOptions()!.updateGlobalAllowBuildsAsync({ [selector]: false });
        }
        const preparing = prepareWithBuildPolicyAsync(config);
        if (reject) {
          await expect(preparing).rejects.toThrow(/dangerouslyAllowAllBuilds/);
          expect(configQuery).not.toHaveBeenCalled();
        } else {
          await preparing;
          expect(configQuery).toHaveBeenCalled();
        }
      }
    );

    it.each([
      ['12.8.0', 'probe@lab:1.0.0', true],
      ['12.12.0', 'probe@tool:1.0.0', true],
      ['12.12.1', 'probe@tool:1.0.0', false],
      ['12.17.0', 'probe@lab:1.0.0', true],
      ['12.17.0', 'probe@aqua:1.0.0', true],
      ['12.17.0', 'probe@FILE:1.0.0', true],
      ['12.17.0', 'probe@PKG:1.0.0', false],
      ['12.17.0', 'probe@lab:3.0.0', false],
      ['12.17.0', 'probe@file:1.0.0', false],
      ['12.23.0', 'probe@lab:1.0.0', false]
    ] as const)(
      'checks whether PNPM %s can grant %s despite a version denial',
      async (pnpmVersion, grant, reject) => {
        const config = await prepareFixtureRepoAsync({ pnpmVersion });
        await config.defaultSubspace.getPnpmOptions()!.updateGlobalAllowBuildsAsync({
          'probe@1.0.0 || 2.0.0': false,
          [grant]: true
        });
        const preparing = prepareWithBuildPolicyAsync(config);
        if (reject) {
          await expect(preparing).rejects.toThrow(/despite the build denial for "probe@1\.0\.0.*12\.23/);
          expect(configQuery).not.toHaveBeenCalled();
        } else {
          await preparing;
        }
      }
    );

    it.each([
      [{ dangerouslyAllowAllBuilds: true }, ['dangerouslyAllowAllBuilds']],
      [{ allowBuilds: { 'probe@1.0.0': false } }, '*'],
      [{ permissions: { 'probe@1.0.0': { build: false } } }, ['permissions']]
    ] as const)('checks named registry decisions delegated via include: %j', async (included, selection) => {
      const grant = 'dangerouslyAllowAllBuilds' in included;
      const config = await prepareFixtureRepoAsync({
        pnpmVersion: '12.17.0',
        workspaceSettings: {
          include: { './shared.yaml': selection },
          ...(!grant && { dangerouslyAllowAllBuilds: true })
        }
      });
      const subspace = config.defaultSubspace;
      if (grant) await subspace.getPnpmOptions()!.updateGlobalAllowBuildsAsync({ 'probe@1.0.0': false });
      JsonFile.save(included, `${subspace.getSubspaceTempFolderPath()}/shared.yaml`);
      await expect(prepareWithBuildPolicyAsync(config)).rejects.toThrow(/dangerouslyAllowAllBuilds/);
      expect(configQuery).not.toHaveBeenCalled();
    });

    it.each([
      ['12.17.0', '*', undefined],
      ['12.17.0', ['allowBuilds'], undefined],
      ['12.17.0', ['permissions'], undefined],
      ['12.17.0', ['dangerouslyAllowAllBuilds'], 'probe'],
      ['12.24.0', ['allowBuilds'], undefined],
      ['12.30.1', ['permissions'], undefined],
      ['12.30.1', ['dangerouslyAllowAllBuilds'], 'probe']
    ] as const)(
      'checks PNPM %s config dependency selection %j without a vulnerable denial',
      async (pnpmVersion, selection, denied) => {
        const config = await prepareFixtureRepoAsync({
          pnpmVersion,
          workspaceSettings: {
            configDependencies: { 'shared-config': '1.0.0+sha512-YQ==' },
            include: { 'shared-config': selection }
          }
        });
        if (denied)
          await config.defaultSubspace.getPnpmOptions()!.updateGlobalAllowBuildsAsync({ [denied]: false });
        if (selection === '*') {
          await expect(prepareWithBuildPolicyAsync(config)).rejects.toThrow(
            'must be delegated a list of settings'
          );
          expect(configQuery).not.toHaveBeenCalled();
          return;
        }
        await prepareWithBuildPolicyAsync(config);
        expect(configQuery).toHaveBeenCalledTimes(1);
      }
    );

    it.each(['globalAllowBuilds', 'local include'])(
      'checks an unknown config dependency grant against a version denial from %s',
      async (source) => {
        const config = await prepareFixtureRepoAsync({
          pnpmVersion: '12.17.0',
          workspaceSettings: {
            configDependencies: { 'shared-config': '1.0.0+sha512-YQ==' },
            include: {
              'shared-config': ['dangerouslyAllowAllBuilds'],
              ...(source === 'local include' && { './settings.yaml': '*' })
            }
          }
        });
        const subspace = config.defaultSubspace;
        if (source === 'local include') {
          JsonFile.save(
            { permissions: { 'probe@1.0.0': { build: false } } },
            `${subspace.getSubspaceTempFolderPath()}/settings.yaml`
          );
        } else {
          await subspace.getPnpmOptions()!.updateGlobalAllowBuildsAsync({ 'probe@1.0.0': false });
        }
        await expect(prepareWithBuildPolicyAsync(config)).rejects.toThrow(
          /dangerouslyAllowAllBuilds.*include/
        );
        expect(configQuery).not.toHaveBeenCalled();

        process.env.PNPM_CONFIG_DANGEROUSLY_ALLOW_ALL_BUILDS = 'false';
        await prepareWithBuildPolicyAsync(config);
        expect(configQuery).toHaveBeenCalledTimes(1);
      }
    );

    it('preserves PNPM 10.12 denials already enforced by neverBuiltDependencies', async () => {
      const config = await prepareFixtureRepoAsync({
        pnpmVersion: '10.12.1',
        buildSettings: { globalNeverBuiltDependencies: ['probe'] },
        workspaceSettings: { ignoredBuiltDependencies: ['probe'], dangerouslyAllowAllBuilds: true }
      });
      await prepareWithBuildPolicyAsync(config);
      expect(configQuery).toHaveBeenCalledTimes(2);
    });

    // PNPM 11 and newer let an inherited environment variable override the workspace file, which a
    // "beforeInstall" hook can change after Rush loaded the settings.
    it.each([
      ['12.24.0', {}, true, 'false', 'true'],
      ['11.29.0', { ignoreScripts: true }, false, undefined, undefined]
    ] as const)(
      'applies the PNPM %s script suppression of the workspace after a beforeInstall hook (configured %j, hook %s)',
      async (pnpmVersion, workspaceSettings, ignoreScripts, override, expected) => {
        if (override !== undefined) process.env.PNPM_CONFIG_IGNORE_SCRIPTS = override;
        const config = await prepareFixtureRepoAsync({ pnpmVersion, workspaceSettings });
        const file = `${config.defaultSubspace.getSubspaceTempFolderPath()}/pnpm-workspace.yaml`;
        jest.spyOn(InstallHelpers, 'ensureLocalPackageManagerAsync').mockResolvedValue(undefined);
        const install = jest
          .spyOn(Utilities, 'executeCommandWithRetryAsync')
          .mockRejectedValue(new Error('PNPM ran'));
        const beforeInstallAsync = jest.fn(async () => {
          const settings = yaml.load(await FileSystem.readFileAsync(file)) as Record<string, unknown>;
          await FileSystem.writeFileAsync(file, yaml.dump({ ...settings, ignoreScripts }));
        });
        const manager = createInstallManager(config, config.defaultSubspace, undefined, {
          beforeInstallAsync
        });
        await expect(manager.doInstallAsync()).rejects.toThrow('PNPM ran');
        expect(beforeInstallAsync).toHaveBeenCalledTimes(1);
        expect(install).toHaveBeenCalledTimes(1);
        expect(install.mock.calls[0][0].environment?.PNPM_CONFIG_IGNORE_SCRIPTS).toBe(expected);
      }
    );

    // PNPM reads the escaped key "\${UNSET_KEY}" as the literal "${UNSET_KEY}", so Rush must expand it only once.
    it.each([
      ['10.27.0', 'update'],
      ['11.29.0', 'update'],
      ['11.29.0', 'install']
    ] as const)('expands the escaped PNPM %s workspace keys once for %s', async (pnpmVersion, command) => {
      delete process.env.UNSET_KEY;
      const config = await prepareFixtureRepoAsync({
        pnpmVersion,
        workspaceSettings: { '\\${UNSET_KEY}': 1 }
      });
      await config.defaultSubspace.getPnpmOptions()!.updateGlobalAllowBuildsAsync({ probe: false });
      if (command === 'update') {
        await prepareWithBuildPolicyAsync(config);
        expect(configQuery).toHaveBeenCalled();
        return;
      }
      jest.spyOn(InstallHelpers, 'ensureLocalPackageManagerAsync').mockResolvedValue(undefined);
      const install = jest
        .spyOn(Utilities, 'executeCommandWithRetryAsync')
        .mockRejectedValue(new Error('PNPM ran'));
      const manager = createInstallManager(config, config.defaultSubspace, undefined, {
        beforeInstallAsync: async () => {}
      });
      await expect(manager.doInstallAsync()).rejects.toThrow('PNPM ran');
      expect(install).toHaveBeenCalledTimes(1);
    });

    async function validateAfterBuildHookAsync(
      config: RushConfiguration,
      beforeInstallAsync: () => Promise<void>
    ): Promise<void> {
      const subspace = config.defaultSubspace;
      const manager = createInstallManager(config, subspace, undefined, {
        recheckShrinkwrap: true,
        beforeInstallAsync
      });
      // Like BaseInstallManager, prepend the subspace shim to the generated .npmrc that the recheck reads.
      const folder = subspace.getSubspaceTempFolderPath();
      const npmrcFile = `${folder}/.npmrc`;
      const npmrcText =
        `global-pnpmfile=${folder}/${RushConstants.pnpmfileGlobalFilename}\n` +
        (FileSystem.exists(npmrcFile) ? FileSystem.readFile(npmrcFile) : '');
      FileSystem.writeFile(npmrcFile, npmrcText);
      const { validateAfterHookAsync } = (await manager.prepareCommonTempForTestAsync(
        subspace,
        undefined,
        npmrcText
      )) as {
        validateAfterHookAsync?: () => Promise<void>;
      };
      await beforeInstallAsync();
      await validateAfterHookAsync!();
    }

    it.each([
      ['workspace', { allowBuilds: { probe: false, 'probe@1.0.0': true } }],
      ['workspace', { allowBuilds: { 'probe@1.0.0': true } }],
      ['workspace', { onlyBuiltDependencies: ['probe@1.0.0'] }],
      ['manifest', { allowBuilds: { 'probe@1.0.0': true } }],
      ['manifest', { onlyBuiltDependencies: ['probe@1.0.0'] }],
      ['workspace', { onlyBuiltDependenciesFile: './approved.json' }],
      ['configured file', { allowBuilds: { probe: false } }],
      ['legacy denial', { onlyBuiltDependencies: ['probe'] }],
      ['generated denial', { allowBuilds: { probe: false }, onlyBuiltDependencies: ['probe@1.0.0'] }],
      ['generated denial', { ignoredBuiltDependencies: ['probe'], onlyBuiltDependencies: ['probe@1.0.0'] }]
    ] as const)('rechecks PNPM 10 approvals after a beforeInstall hook (%s, %j)', async (source, changes) => {
      const config = await prepareFixtureRepoAsync({
        pnpmVersion: '10.27.0',
        workspaceSettings:
          source === 'configured file' ? { onlyBuiltDependenciesFile: './approved.json' } : undefined,
        buildSettings: source === 'legacy denial' ? { globalNeverBuiltDependencies: ['probe'] } : undefined
      });
      const subspace = config.defaultSubspace;
      if (source === 'workspace' || source === 'manifest') {
        await subspace.getPnpmOptions()!.updateGlobalAllowBuildsAsync({ probe: false });
      }
      const beforeInstallAsync = async (): Promise<void> => {
        const folder = subspace.getSubspaceTempFolderPath();
        if (source === 'manifest' || source === 'legacy denial') {
          const file = `${folder}/package.json`;
          const manifest = await JsonFile.loadAsync(file);
          if (source === 'legacy denial') delete manifest.pnpm.neverBuiltDependencies;
          await JsonFile.saveAsync({ ...manifest, pnpm: { ...manifest.pnpm, ...changes } }, file);
        } else {
          if ('onlyBuiltDependenciesFile' in changes || source === 'configured file') {
            await JsonFile.saveAsync(['probe'], `${folder}/approved.json`);
          }
          const file = `${folder}/pnpm-workspace.yaml`;
          const settings = yaml.load(await FileSystem.readFileAsync(file)) as Record<string, unknown>;
          await FileSystem.writeFileAsync(file, yaml.dump({ ...settings, ...changes }));
        }
      };
      await expect(validateAfterBuildHookAsync(config, beforeInstallAsync)).rejects.toThrow(
        'onlyBuiltDependenciesFile' in changes || source === 'configured file'
          ? /onlyBuiltDependenciesFile/
          : /probe(@1\.0\.0)?.*conflicts with "probe"/
      );
      expect(configQuery).toHaveBeenCalledTimes(2);
    });

    it.each([
      ['dangerously-allow-all-builds=true', /dangerouslyAllowAllBuilds/],
      ['only-built-dependencies[]=probe', /only-built-dependencies.*probe/]
    ] as const)(
      'checks PNPM 10 fallback %s after a hook removes the configured map',
      async (setting, error) => {
        const config = await prepareFixtureRepoAsync({ pnpmVersion: '10.27.0' });
        const subspace = config.defaultSubspace;
        await subspace.getPnpmOptions()!.updateGlobalAllowBuildsAsync({ probe: false });
        const file = `${subspace.getSubspaceTempFolderPath()}/pnpm-workspace.yaml`;
        FileSystem.writeFile(`${tempFolderPath}/.npmrc`, `${setting}\n`);
        await expect(
          validateAfterBuildHookAsync(config, async () => {
            const settings = yaml.load(await FileSystem.readFileAsync(file)) as Record<string, unknown>;
            delete settings.allowBuilds;
            await FileSystem.writeFileAsync(file, yaml.dump(settings));
          })
        ).rejects.toThrow(error);
        expect(configQuery).toHaveBeenCalledTimes(2);
      }
    );

    it.each([
      ['workspace', []],
      ['manifest', ['other']],
      ['generated denial', []],
      ['generated denial', ['other']]
    ] as const)(
      'checks PNPM 10 denylist mode in the %s after a hook (%j)',
      async (source, neverBuiltDependencies) => {
        const config = await prepareFixtureRepoAsync({ pnpmVersion: '10.27.0' });
        const subspace = config.defaultSubspace;
        if (source !== 'generated denial') {
          await subspace.getPnpmOptions()!.updateGlobalAllowBuildsAsync({ 'probe@1.0.0': false });
        }
        const folder = subspace.getSubspaceTempFolderPath();
        await expect(
          validateAfterBuildHookAsync(config, async () => {
            const file = `${folder}/pnpm-workspace.yaml`;
            const settings = yaml.load(await FileSystem.readFileAsync(file)) as Record<string, unknown>;
            delete settings.allowBuilds;
            if (source === 'manifest') {
              const pkg = `${folder}/package.json`;
              await JsonFile.saveAsync({ ...JsonFile.load(pkg), pnpm: { neverBuiltDependencies } }, pkg);
            } else {
              settings.neverBuiltDependencies = neverBuiltDependencies;
              if (source === 'generated denial') settings.ignoredBuiltDependencies = ['probe'];
            }
            await FileSystem.writeFileAsync(file, yaml.dump(settings));
          })
        ).rejects.toThrow(/neverBuiltDependencies.*probe/);
      }
    );

    it.each([
      ['10.12.1', 'workspace'],
      ['10.19.0', 'workspace'],
      ['10.12.1', '.npmrc'],
      ['10.19.0', '.npmrc']
    ])(
      'checks versioned legacy approvals only when PNPM %s supports them (%s)',
      async (pnpmVersion, source) => {
        const config = await prepareFixtureRepoAsync({
          pnpmVersion,
          workspaceSettings: { ignoredBuiltDependencies: ['probe'] }
        });
        const file = `${config.defaultSubspace.getSubspaceTempFolderPath()}/pnpm-workspace.yaml`;
        if (source === '.npmrc') {
          FileSystem.writeFile(`${tempFolderPath}/.npmrc`, 'only-built-dependencies[]=probe@1.0.0\n');
        }
        const validated = validateAfterBuildHookAsync(config, async () => {
          if (source === 'workspace') {
            await FileSystem.appendToFileAsync(file, 'onlyBuiltDependencies: [probe@1.0.0]\n');
          }
        });
        if (pnpmVersion === '10.12.1') {
          await validated;
        } else {
          await expect(validated).rejects.toThrow(
            /probe@1\.0\.0.*conflicts with "probe"|only-built-dependencies.*overrides the denial for "probe"/
          );
        }
      }
    );

    it.each(['10.27.0', '11.29.1'])(
      'rechecks the generated PNPM %s blanket setting after a beforeInstall hook',
      async (pnpmVersion) => {
        const legacy = pnpmVersion.startsWith('10.');
        const config = await prepareFixtureRepoAsync({
          pnpmVersion,
          workspaceSettings: legacy
            ? { ignoredBuiltDependencies: ['probe'], dangerouslyAllowAllBuilds: false }
            : {}
        });
        const subspace = config.defaultSubspace;
        if (legacy) {
          FileSystem.writeFile(`${tempFolderPath}/.npmrc`, 'dangerously-allow-all-builds=true\n');
        } else {
          await subspace.getPnpmOptions()!.updateGlobalAllowBuildsAsync({ probe: false });
        }
        const filename = `${subspace.getSubspaceTempFolderPath()}/pnpm-workspace.yaml`;
        const beforeInstallAsync = async (): Promise<void> => {
          if (legacy) {
            // Remove just the explicit false so the .npmrc grant applies without changing catalogs.
            const text = await FileSystem.readFileAsync(filename);
            await FileSystem.writeFileAsync(
              filename,
              text.replace(/^dangerouslyAllowAllBuilds: false$/m, '')
            );
          } else {
            await FileSystem.appendToFileAsync(filename, 'dangerouslyAllowAllBuilds: true\n');
          }
        };
        await expect(validateAfterBuildHookAsync(config, beforeInstallAsync)).rejects.toThrow(
          /dangerouslyAllowAllBuilds/
        );
        expect(configQuery).toHaveBeenCalledTimes(legacy ? 2 : 1);
      }
    );
  });
});
