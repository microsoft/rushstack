// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import { realpathSync } from 'node:fs';
import * as path from 'node:path';

import yaml from 'js-yaml';

import { AlreadyReportedError, FileSystem, JsonFile, Path } from '@rushstack/node-core-library';
import { StringBufferTerminalProvider, Terminal } from '@rushstack/terminal';

import { DependencyType } from '../../api/PackageJsonEditor';
import { RushConfiguration } from '../../api/RushConfiguration';
import { WorkspaceInstallManager } from '../installManager/WorkspaceInstallManager';
import { InstallHelpers } from '../installManager/InstallHelpers';
import { PnpmfileConfiguration } from '../pnpm/PnpmfileConfiguration';
import { getPnpmInstallSettingsAsync, resolvePnpmfilePath } from '../pnpm/PnpmLinkExclusion';
import { PnpmShrinkwrapFile } from '../pnpm/PnpmShrinkwrapFile';
import { Utilities } from '../../utilities/Utilities';
import {
  cleanupWorkspaceTestAsync,
  configResult,
  createFixtureRepoAsync,
  createInstallManager,
  setupWorkspaceTestAsync
} from './WorkspaceInstallManagerTestUtilities';

describe(WorkspaceInstallManager.name, () => {
  describe('prepareCommonTempAsync with PNPM settings, overrides and pnpmfiles', () => {
    // Jest runs test files in parallel, so this must differ from the other WorkspaceInstallManager tests.
    const tempFolderPath: string = `${__dirname}/temp/${WorkspaceInstallManager.name}PnpmSettings`;

    let configQuery: jest.SpyInstance;
    beforeEach(async () => {
      configQuery = await setupWorkspaceTestAsync(tempFolderPath);
    });

    afterEach(async () => {
      await cleanupWorkspaceTestAsync(tempFolderPath);
    });

    const prepareFixtureRepoAsync = createFixtureRepoAsync.bind(undefined, tempFolderPath);

    const loadLockfileAsync = (lockfile: object): Promise<PnpmShrinkwrapFile> =>
      PnpmShrinkwrapFile.loadFromStringAsync(JSON.stringify({ lockfileVersion: '9.0', ...lockfile }), {
        subspaceHasNoProjects: false
      });
    const linkImporters = {
      '.': {},
      '../../../a': { dependencies: { react: { specifier: 'catalog:', version: '18.0.0' } } },
      '../../../b': { dependencies: { foo: { specifier: '~1.0.0', version: '1.0.1' } } },
      '../../../c': { dependencies: { b: { specifier: 'workspace:*', version: 'link:../b' } } }
    };

    it.each([
      ['10.27.0', 1, {}, 1],
      ['10.34.9', 0, {}, 0],
      ['11.29.0', 1, {}, 1],
      ['11.29.0', 0, {}, 0],
      ['10.27.0', null, {}, null],
      ['10.34.9', null, {}, null],
      ['11.29.0', null, {}, null],
      ['12.24.0', null, {}, false],
      ['10.27.0', '${CHECK_EXCLUDE:-false}', {}, 'true'],
      ['10.27.0', '${CHECK_EXCLUDE:-false}', { CHECK_EXCLUDE: 'false' }, 'false'],
      ['10.27.0', '${CHECK_EXCLUDE:-false}', { NPM_CONFIG_EXCLUDE_LINKS_FROM_LOCKFILE: 'false' }, 'true'],
      ['11.0.5', false, { ['npm_config_exclude_links_from_lockfile']: 'true' }, false],
      ['11.0.6', false, { ['npm_config_exclude_links_from_lockfile']: 'true' }, true],
      ['11.29.0', '${CHECK_EXCLUDE}', { CHECK_EXCLUDE: 'false' }, 'false'],
      ['11.29.0', true, { PNPM_CONFIG_EXCLUDE_LINKS_FROM_LOCKFILE: 'false' }, false],
      ['11.29.0', false, { ['npm_config_exclude_links_from_lockfile']: 'true' }, true],
      ['11.29.0', true, { PNPM_CONFIG_EXCLUDE_LINKS_FROM_LOCKFILE: '0' }, true],
      ['12.8.0', 'false', {}, false],
      ['12.8.0', '${CHECK_EXCLUDE?}', { CHECK_EXCLUDE: 'false' }, false],
      ['12.8.0', '${CHECK_EXCLUDE-}', { CHECK_EXCLUDE: 'false' }, false],
      ['12.24.0', '${CHECK_EXCLUDE:-}', { CHECK_EXCLUDE: 'true' }, true],
      ['12.24.0', '${CHECK_EXCLUDE?}', { CHECK_EXCLUDE: 'true' }, true],
      ['12.24.0', '${CHECK_EXCLUDE}', { CHECK_EXCLUDE: 'false' }, false],
      ['12.24.0', false, { PNPM_CONFIG_EXCLUDE_LINKS_FROM_LOCKFILE: 'true' }, true]
    ] as const)(
      'checks PNPM %s link exclusion %s with environment %j and recorded setting %s',
      async (pnpmVersion, workspaceSetting, environment, expected) => {
        delete process.env.CHECK_EXCLUDE;
        Object.assign(process.env, environment);
        const configuration = await prepareFixtureRepoAsync({
          pnpmVersion,
          excludeLinksFromLockfile: workspaceSetting,
          environmentVariables: { CHECK_EXCLUDE: { value: 'true' } }
        });
        const subspace = configuration.defaultSubspace;
        const project = configuration.projectsByName.get('a')!;
        const link = 'link:../new';
        jest.spyOn(project.packageJsonEditor, 'saveToObject').mockReturnValue({
          name: 'a',
          version: '1.0.0',
          dependencies: { ms: link }
        });
        const manager = createInstallManager(configuration);
        const alternate = typeof expected === 'boolean' ? !expected : !!expected;
        for (const recorded of [expected, alternate]) {
          const importer = expected ? {} : { dependencies: { ms: { specifier: link, version: link } } };
          const lockfile = await loadLockfileAsync({
            settings: { excludeLinksFromLockfile: recorded },
            importers: { '.': {}, '../../../a': importer }
          });
          const { shrinkwrapWarnings } = await manager.prepareCommonTempForTestAsync(subspace, lockfile);
          expect(shrinkwrapWarnings.some((warning) => warning.includes('excludeLinksFromLockfile'))).toBe(
            recorded !== expected
          );
          if (recorded === expected) {
            expect(shrinkwrapWarnings).not.toContain(
              'Dependencies of project "a" do not match the current shrinkwrap.'
            );
          }
        }
      }
    );

    it.each([
      ['9.15.9', 'profile', true],
      ['10.27.0', 'default', false],
      ['11.29.0', 'default', false],
      ['12.24.0', 'default', false],
      ['9.15.9', 'global', true],
      ['10.27.0', 'global', true],
      ['10.34.9', 'global', true],
      ['11.29.0', 'global', true],
      ['12.15.0', 'global', false],
      ['12.24.0', 'global', true],
      ['10.27.0', 'redirect', false],
      ['10.34.9', 'redirect', true],
      ['9.15.9', 'project', 'false'],
      ['10.27.0', 'project', 'true'],
      ['9.15.9', 'key', false],
      ['10.27.0', 'array', true],
      ['9.15.9', 'workspace-prefix', true],
      ['10.27.0', 'workspace-prefix', true],
      ['10.34.9', 'environment-prefix', true],
      ['10.27.0', 'interpolated', true],
      ['10.34.9', 'interpolated', true],
      ['11.29.0', 'interpolated', true],
      ['12.24.0', 'interpolated', false],
      ['10.27.0', 'kebab', false],
      ['10.27.0', 'plugin', undefined],
      ['10.27.0', 'ignored-plugin', undefined],
      ['10.34.9', 'object-plugin', undefined],
      ['10.27.0', 'pnpmfile-array', undefined],
      ['10.27.0', 'global-pnpmfile', undefined],
      ['10.27.0', 'rush-pnpmfile', false],
      ['11.29.0', 'environment-pnpmfile', undefined],
      ['12.24.0', 'environment-pnpmfile', undefined],
      ['10.27.0', 'bootstrap', false],
      ['9.15.9', 'quoted-false', false],
      ['10.27.0', 'quoted-false', false],
      ['10.27.0', 'quoted-true', true],
      ['11.29.0', 'padded', false],
      ['12.8.0', 'padded', true],
      ['12.24.0', 'padded', true],
      ['12.14.0', 'include', false],
      ['12.15.0', 'include', true],
      ['12.24.0', 'wildcard', true],
      ['12.24.0', 'include-env', false],
      ['12.24.0', 'config-include', undefined],
      ['12.24.0', 'config-include-env', false],
      ['12.24.0', 'local-config-include', undefined],
      ['12.24.0', 'included-plugin', undefined],
      ['12.14.0', 'included-plugin', false]
    ] as const)('checks PNPM %s %s exclusion even without links', async (pnpmVersion, source, expected) => {
      process.env.NPM_CONFIG_CHECK_EXCLUDE = 'true';
      process.env.CHECK_EXCLUDE = 'false';
      const legacy = parseInt(pnpmVersion, 10) < 11;
      const ini = 'exclude-links-from-lockfile=true';
      let npmrcText = '';
      const workspaceSettings: Record<string, unknown> = {};
      const plugin = 'pnpm-plugin-settings';
      if (source === 'global') {
        await FileSystem.writeFileAsync(
          `${tempFolderPath}/config/pnpm/${legacy ? 'rc' : 'config.yaml'}`,
          legacy ? ini : 'excludeLinksFromLockfile: true',
          { ensureFolderExists: true }
        );
      } else if (source === 'project') {
        process.env.CHECK_EXCLUDE = String(expected);
        npmrcText = 'exclude-links-from-lockfile=${CHECK_EXCLUDE}';
      } else if (source === 'workspace-prefix' || source === 'environment-prefix') {
        await FileSystem.writeFileAsync(`${tempFolderPath}/shared/.npmrc`, ini, { ensureFolderExists: true });
        const prefix = Path.convertToSlashes(`${tempFolderPath}/shared`);
        if (source === 'environment-prefix') {
          process.env.npm_config_workspace_prefix = prefix;
        } else {
          npmrcText = `workspace-prefix=${prefix}`;
        }
      } else if (source === 'interpolated') {
        process.env.FLAG = 'excludeLinksFromLockfile';
        workspaceSettings['${FLAG}'] = true;
      } else if (source === 'kebab') {
        await FileSystem.writeFileAsync(`${tempFolderPath}/.npmrc`, 'fetch-retries=0');
        workspaceSettings['exclude-links-from-lockfile'] = true;
      } else if (source === 'bootstrap') {
        npmrcText = 'exclude-links-from-lockfile=false\nuse-node-version=20.19.0';
        workspaceSettings.configDependencies = { 'other-config': '1.0.0+sha512-YQ==' };
      } else if (source === 'plugin' || source === 'ignored-plugin' || source === 'object-plugin') {
        // The plugin is not installed. Validation must not install it or assume its setting.
        npmrcText = 'exclude-links-from-lockfile=false';
        workspaceSettings.configDependencies = {
          [plugin]:
            source === 'object-plugin'
              ? { tarball: 'https://example.invalid/plugin.tgz', integrity: '1.0.0+sha512-YQ==' }
              : '1.0.0+sha512-YQ=='
        };
        workspaceSettings.ignorePnpmfile = source === 'ignored-plugin';
      } else if (source === 'pnpmfile-array' || source === 'global-pnpmfile' || source === 'rush-pnpmfile') {
        npmrcText = {
          'pnpmfile-array': 'exclude-links-from-lockfile=false\npnpmfile[]=../../settings.cjs',
          'global-pnpmfile': 'exclude-links-from-lockfile=false\nglobal-pnpmfile=../../settings.cjs',
          'rush-pnpmfile': 'pnpmfile=.pnpmfile.cjs\nglobal-pnpmfile=./global-pnpmfile.cjs'
        }[source];
      } else if (source === 'environment-pnpmfile') {
        process.env.PNPM_CONFIG_GLOBAL_PNPMFILE = `${tempFolderPath}/settings.cjs`;
      } else if (source === 'quoted-false' || source === 'quoted-true') {
        npmrcText = `exclude-links-from-lockfile="${expected}" ${source === 'quoted-false' ? '#' : ';'} keep`;
      } else if (source === 'padded') {
        process.env.PNPM_CONFIG_EXCLUDE_LINKS_FROM_LOCKFILE = ' true\r\n';
      } else if (source === 'config-include' || source === 'config-include-env') {
        workspaceSettings.configDependencies = { 'shared-config': '1.0.0+sha512-YQ==' };
        workspaceSettings.include = { 'shared-config': ['excludeLinksFromLockfile'] };
        if (source === 'config-include-env') {
          process.env.PNPM_CONFIG_EXCLUDE_LINKS_FROM_LOCKFILE = 'false';
        }
      } else if (source === 'local-config-include') {
        // PNPM accepts a package source that a local file declares, even if the package source comes first.
        workspaceSettings.include = {
          'shared-config': ['excludeLinksFromLockfile'],
          './settings.yaml': ['configDependencies']
        };
      } else if (source === 'include' || source === 'wildcard' || source === 'include-env') {
        workspaceSettings.include = {
          './settings.yaml': source === 'wildcard' ? '*' : ['excludeLinksFromLockfile']
        };
        if (source === 'include-env') {
          process.env.PNPM_CONFIG_EXCLUDE_LINKS_FROM_LOCKFILE = 'false';
        }
      } else if (source === 'included-plugin') {
        // PNPM 12.15 and later load the plugin, which is not installed, from the local file.
        workspaceSettings.include = { './settings.yaml': ['configDependencies'] };
      } else if (source !== 'default') {
        const extra =
          source === 'key'
            ? '\n@${MISSING_SCOPE}:registry=https://example.invalid/'
            : source === 'array'
              ? '\npublic-hoist-pattern[]=${UNSET_GLOB}'
              : '';
        await FileSystem.writeFileAsync(`${tempFolderPath}/.npmrc`, ini + extra);
        if (source === 'redirect') {
          npmrcText = `userconfig=${Path.convertToSlashes(tempFolderPath)}/alt.ini`;
          await FileSystem.writeFileAsync(`${tempFolderPath}/alt.ini`, 'exclude-links-from-lockfile=false');
        } else if (source === 'profile') {
          npmrcText = 'exclude-links-from-lockfile=${NPM_CONFIG_CHECK_EXCLUDE}';
        }
      }
      const configuration = await prepareFixtureRepoAsync({
        pnpmVersion,
        workspaceSettings,
        environmentVariables: {
          HOME: { value: tempFolderPath, override: true },
          USERPROFILE: { value: tempFolderPath, override: true },
          XDG_CONFIG_HOME: { value: `${tempFolderPath}/config`, override: true }
        }
      });
      const subspace = configuration.defaultSubspace;
      const workingDirectory = subspace.getSubspaceTempFolderPath();
      if (source === 'environment-prefix') {
        jest.replaceProperty(configuration.experimentsConfiguration, 'configuration', {
          provideNpmrcCredentialsViaEnvironment: true
        });
      }
      if (workspaceSettings.include) {
        await FileSystem.writeFileAsync(
          `${workingDirectory}/settings.yaml`,
          source === 'included-plugin'
            ? `configDependencies: { ${plugin}: '1.0.0+sha512-YQ==' }`
            : source === 'local-config-include'
              ? "configDependencies: { shared-config: '1.0.0+sha512-YQ==' }"
              : 'excludeLinksFromLockfile: true'
        );
      }
      if (npmrcText) {
        await FileSystem.writeFileAsync(`${workingDirectory}/.npmrc`, npmrcText);
      }
      await subspace.getRepoState().refreshStateAsync(configuration, subspace);
      const manager = createInstallManager(configuration, subspace, undefined, {
        allowShrinkwrapUpdates: false
      });
      for (const recorded of new Set([expected, false, true, undefined])) {
        const lockfile = await loadLockfileAsync({
          settings: { excludeLinksFromLockfile: recorded },
          importers: linkImporters
        });
        // Rush leaves settings that hooks or config dependencies may change to PNPM's own check.
        const stale = expected !== undefined && recorded !== undefined && recorded !== expected;
        await expect(manager.prepareCommonTempForTestAsync(subspace, lockfile, npmrcText)).resolves.toEqual({
          shrinkwrapIsUpToDate: !stale,
          shrinkwrapWarnings: stale ? [expect.stringContaining('excludeLinksFromLockfile')] : []
        });
      }
      // Checking link exclusion must not bootstrap PNPM.
      expect(configQuery).not.toHaveBeenCalled();
    });

    (process.platform === 'win32' ? it.each : it.skip.each)([
      ['11.0.6', '%ROOT%', false],
      ['11.29.0', '%ROOT%', true],
      ['11.29.0', '%ROOTDIR%', true],
      ['12.24.0', '%ROOTDIR%', true],
      [
        '11.29.0',
        '%MISSING_ROOT%',
        'XDG_CONFIG_HOME contains an unexpanded environment variable: %MISSING_ROOT%'
      ],
      ['12.24.0', '%ROOTDIR%-%MISSING_ROOT%', 'unexpanded environment variable: %MISSING_ROOT%']
    ] as const)(
      'expands PNPM %s Windows config directory %s as PNPM does',
      async (pnpmVersion, configHome, expected) => {
        await FileSystem.writeFileAsync(
          `${tempFolderPath}/config/pnpm/config.yaml`,
          'excludeLinksFromLockfile: true',
          { ensureFolderExists: true }
        );
        const configuration = await prepareFixtureRepoAsync({
          pnpmVersion,
          environmentVariables: {
            XDG_CONFIG_HOME: { value: configHome, override: true },
            ROOTDIR: { value: '%ROOT%', override: true },
            ROOT: { value: `${tempFolderPath}/config`, override: true }
          }
        });
        const result = expectLinkExclusionAsync(configuration, expected === true);
        await (typeof expected === 'string' ? expect(result).rejects.toThrow(expected) : result);
      }
    );

    it('checks links using the recorded setting when an updateConfig hook may change it', async () => {
      process.env.PNPM_CONFIG_GLOBAL_PNPMFILE = `${tempFolderPath}/settings.cjs`;
      const configuration = await prepareFixtureRepoAsync({ pnpmVersion: '12.24.0' });
      const subspace = configuration.defaultSubspace;
      await subspace.getRepoState().refreshStateAsync(configuration, subspace);
      const project = configuration.projectsByName.get('a')!;
      const link = 'link:../new';
      jest.spyOn(project.packageJsonEditor, 'saveToObject').mockReturnValue({
        name: 'a',
        version: '1.0.0',
        dependencies: { ms: link }
      });
      const manager = createInstallManager(configuration, subspace, undefined, {
        allowShrinkwrapUpdates: false
      });
      const retained = { dependencies: { ms: { specifier: link, version: link } } };
      for (const [recorded, importer, upToDate] of [
        [true, {}, true],
        [false, retained, true],
        [false, {}, false]
      ] as const) {
        const lockfile = await loadLockfileAsync({
          settings: { excludeLinksFromLockfile: recorded },
          importers: { ...linkImporters, '../../../a': importer }
        });
        await expect(manager.prepareCommonTempForTestAsync(subspace, lockfile, '')).resolves.toEqual({
          shrinkwrapIsUpToDate: upToDate,
          shrinkwrapWarnings: upToDate
            ? []
            : ['Dependencies of project "a" do not match the current shrinkwrap.']
        });
      }
    });

    it.each([
      [{ foo: '1.0.1', ' foo ': '1.0.2' }, 'selectors "foo" and " foo " are both recorded as "foo"'],
      [{ ' foo ': '1.0.2', foo: '1.0.1' }, 'selectors " foo " and "foo" are both recorded as "foo"'],
      [{ ' foo ': '1.0.1', foo: '1.0.1' }, undefined]
    ])('checks PNPM 11.29.0 overrides %j that trim to one lockfile key', async (globalOverrides, error) => {
      const configuration = await prepareFixtureRepoAsync({ pnpmVersion: '11.29.0', globalOverrides });
      const subspace = configuration.defaultSubspace;
      await subspace.getRepoState().refreshStateAsync(configuration, subspace);
      const manager = createInstallManager(configuration, subspace, undefined, {
        allowShrinkwrapUpdates: false
      });
      // PNPM applies the first rule, but records only the last value under the trimmed key.
      const lockfile = await loadLockfileAsync({
        overrides: { foo: '1.0.1' },
        importers: {
          ...linkImporters,
          '../../../b': { dependencies: { foo: { specifier: '1.0.1', version: '1.0.1' } } }
        }
      });
      const result = manager.prepareCommonTempForTestAsync(subspace, lockfile, '');
      if (error) {
        await expect(result).rejects.toThrow(error);
      } else {
        await expect(result).resolves.toMatchObject({ shrinkwrapWarnings: [] });
      }
    });

    it.each(['9.15.9', '10.27.0', '11.29.1', '12.24.0'])(
      'checks the recorded order of competing transitive overrides on PNPM %s',
      async (pnpmVersion) => {
        const globalOverrides = { 'bar@^1': '1.0.1', 'bar@1': '1.0.2', other: '2.0.0' };
        const config = await prepareFixtureRepoAsync({ pnpmVersion, globalOverrides });
        const subspace = config.defaultSubspace;
        await subspace.getRepoState().refreshStateAsync(config, subspace);
        const manager = createInstallManager(config, subspace, undefined, { allowShrinkwrapUpdates: false });
        const current = await loadLockfileAsync({
          overrides: { other: '2.0.0', 'bar@^1': '1.0.1', 'bar@1': '1.0.2' },
          importers: linkImporters
        });
        await expect(manager.prepareCommonTempForTestAsync(subspace, current, '')).resolves.toMatchObject({
          shrinkwrapIsUpToDate: true
        });
        const stale = await loadLockfileAsync({
          overrides: { 'bar@1': '1.0.2', 'bar@^1': '1.0.1', other: '2.0.0' },
          importers: linkImporters
        });
        await expect(manager.prepareCommonTempForTestAsync(subspace, stale, '')).resolves.toMatchObject({
          shrinkwrapIsUpToDate: false,
          recommendFullUpdate: true
        });
        await expect(
          createInstallManager(config).prepareCommonTempForTestAsync(subspace, stale, '')
        ).rejects.toThrow('rush update --full');
      }
    );

    it('allows reordering selectors with different precedence, tags or disjoint parents', async () => {
      const globalOverrides = {
        'bar@1': '1.0.1',
        'bar@1.0': '1.0.2',
        'bar@1:optional': '1.0.3',
        'bar@latest': '1.0.6',
        'bar@next': '1.0.7',
        'parent@1>bar': '1.0.4',
        'parent@2>bar': '1.0.5'
      };
      const config = await prepareFixtureRepoAsync({ pnpmVersion: '12.24.0', globalOverrides });
      const subspace = config.defaultSubspace;
      await subspace.getRepoState().refreshStateAsync(config, subspace);
      const current = await loadLockfileAsync({
        overrides: Object.fromEntries(Object.entries(globalOverrides).reverse()),
        importers: linkImporters
      });
      await expect(
        createInstallManager(config).prepareCommonTempForTestAsync(subspace, current, '')
      ).resolves.toMatchObject({
        shrinkwrapIsUpToDate: true
      });
    });

    async function expectLinkExclusionAsync(
      configuration: RushConfiguration,
      expected: boolean
    ): Promise<void> {
      const subspace = configuration.defaultSubspace;
      await subspace.getRepoState().refreshStateAsync(configuration, subspace);
      const manager = createInstallManager(configuration, subspace, undefined, {
        allowShrinkwrapUpdates: false
      });
      for (const recorded of [true, false]) {
        const lockfile = await loadLockfileAsync({
          settings: { excludeLinksFromLockfile: recorded },
          catalogs: { default: { react: { specifier: '^18.0.0', version: '18.0.0' } } },
          importers: linkImporters
        });
        const { shrinkwrapWarnings } = await manager.prepareCommonTempForTestAsync(subspace, lockfile, '');
        expect(shrinkwrapWarnings).toEqual(
          recorded === expected ? [] : [expect.stringContaining('excludeLinksFromLockfile')]
        );
      }
    }

    (process.platform === 'win32' ? it.each : it.skip.each)([
      ['UserProfile', '.npmrc'],
      ['Xdg_Config_Home', 'pnpm/rc']
    ])('reads PNPM 10.34.9 settings through a mixed-case %s variable', async (variable, file) => {
      const folder: string = `${tempFolderPath}/mixed-case`;
      await FileSystem.writeFileAsync(`${folder}/${file}`, 'exclude-links-from-lockfile=true', {
        ensureFolderExists: true
      });
      const configuration = await prepareFixtureRepoAsync({
        pnpmVersion: '10.34.9',
        environmentVariables: { [variable]: { value: folder, override: true } }
      });
      // PNPM 10.34 then receives Rush's environment with its original variable names.
      jest.replaceProperty(configuration.experimentsConfiguration, 'configuration', {
        provideNpmrcCredentialsViaEnvironment: true
      });
      await expectLinkExclusionAsync(configuration, true);
    });

    it.each(['include', 'PNPM_CONFIG_HOME', 'XDG_CONFIG_HOME'])(
      'resolves PNPM 12 %s relative to a symlinked workspace',
      async (source) => {
        const include = source === 'include';
        const configuration = await prepareFixtureRepoAsync({
          pnpmVersion: '12.24.0',
          workspaceSettings: include ? { include: { '../settings.yaml': ['excludeLinksFromLockfile'] } } : {},
          environmentVariables: include ? undefined : { [source]: { value: '../settings', override: true } }
        });
        const workingDirectory = configuration.defaultSubspace.getSubspaceTempFolderPath();
        const physicalFolder = `${tempFolderPath}/physical`;
        await FileSystem.ensureFolderAsync(`${physicalFolder}/workspace`);
        await FileSystem.deleteFolderAsync(workingDirectory);
        await FileSystem.createSymbolicLinkJunctionAsync({
          linkTargetPath: `${physicalFolder}/workspace`,
          newLinkPath: workingDirectory
        });
        const file = include
          ? 'settings.yaml'
          : source === 'PNPM_CONFIG_HOME'
            ? 'settings/config.yaml'
            : 'settings/pnpm/config.yaml';
        const physical = include || process.platform !== 'win32';
        for (const folder of [physicalFolder, path.dirname(workingDirectory)]) {
          await FileSystem.writeFileAsync(
            `${folder}/${file}`,
            `excludeLinksFromLockfile: ${(folder === physicalFolder) === physical}`,
            { ensureFolderExists: true }
          );
        }
        await expectLinkExclusionAsync(configuration, true);
      }
    );

    it('preserves the older PNPM interpolation rules for empty defaults', async () => {
      process.env.CHECK_EXCLUDE = 'true';
      const configuration = await prepareFixtureRepoAsync({
        pnpmVersion: '11.29.0',
        excludeLinksFromLockfile: '${CHECK_EXCLUDE:-}'
      });
      await expect(expectLinkExclusionAsync(configuration, true)).rejects.toThrow(
        /Unable to resolve an environment variable/
      );
    });

    async function expectProjectLinkGuardAsync(
      config: RushConfiguration,
      rejected: boolean,
      npmrcText?: string,
      lockfile?: PnpmShrinkwrapFile
    ): Promise<void> {
      const log = jest.spyOn(console, 'log').mockImplementation(() => undefined);
      const result = createInstallManager(config).prepareCommonTempForTestAsync(
        config.defaultSubspace,
        lockfile,
        npmrcText
      );
      if (rejected) {
        await expect(result).rejects.toThrow(AlreadyReportedError);
        expect(log).toHaveBeenCalledWith(expect.stringContaining('links to the Rush project "b"'));
        expect(log).toHaveBeenCalledWith(expect.stringContaining('Use the "workspace:" protocol'));
      } else {
        await expect(result).resolves.toBeDefined();
      }
    }

    it.each([
      ['9.15.9', 'overrides', true],
      ['10.27.0', 'resolutions', true],
      ['10.27.0', 'overrides', true],
      ['11.29.1', 'overrides', false],
      ['12.24.0', 'resolutions', false]
    ] as const)('checks links in PNPM %s generated package.json %s', async (pnpmVersion, field, rejected) => {
      const config = await prepareFixtureRepoAsync({ pnpmVersion, globalOverrides: { other: '1.0.0' } });
      const overrides = { 'a>alias': 'link:../../../b' };
      jest.replaceProperty(
        config.defaultSubspace.getPnpmOptions()!,
        'unsupportedPackageJsonSettings',
        field === 'overrides' ? { pnpm: { overrides } } : { resolutions: overrides }
      );
      config
        .getProjectByName('a')!
        .packageJsonEditor.addOrUpdateDependency('alias', '1.0.0', DependencyType.Regular);
      await expectProjectLinkGuardAsync(config, rejected);
    });

    it('checks both the overrides and the importer against the merged PNPM 10 manifest', async () => {
      const config = await prepareFixtureRepoAsync({
        pnpmVersion: '10.27.0',
        globalOverrides: { foo: '1.0.3', other: '2.0.0' }
      });
      const subspace = config.defaultSubspace;
      jest.replaceProperty(subspace.getPnpmOptions()!, 'unsupportedPackageJsonSettings', {
        resolutions: { foo: 'link:../../../b', fallback: '3.0.0' },
        pnpm: { overrides: { foo: '1.0.2' } }
      });
      await subspace.getRepoState().refreshStateAsync(config, subspace);
      const manager = createInstallManager(config, subspace, undefined, { allowShrinkwrapUpdates: false });
      for (const [foo, specifier, warnings] of [
        ['1.0.2', '1.0.2', []],
        ['1.0.3', '1.0.2', [expect.stringContaining('overrides settings')]],
        ['1.0.2', '1.0.3', ['Dependencies of project "b" do not match the current shrinkwrap.']]
      ] as const) {
        const lockfile = await loadLockfileAsync({
          overrides: { foo, fallback: '3.0.0', other: '2.0.0' },
          importers: {
            ...linkImporters,
            '../../../b': { dependencies: { foo: { specifier, version: specifier } } }
          }
        });
        const { shrinkwrapWarnings } = await manager.prepareCommonTempForTestAsync(subspace, lockfile, '');
        expect(shrinkwrapWarnings).toEqual(warnings);
      }
      expect(subspace.getPnpmOptions()!.globalOverrides?.foo).toBe('1.0.3');
    });

    it('resolves a catalog link against the physical workspace before following ".."', async () => {
      const config = await prepareFixtureRepoAsync({ pnpmVersion: '12.24.0' });
      const subspace = config.defaultSubspace;
      const workspace = subspace.getSubspaceTempFolderPath();
      const physical = `${config.rushJsonFolder}/workspace`;
      await FileSystem.ensureFolderAsync(physical);
      await FileSystem.deleteFolderAsync(workspace);
      await FileSystem.createSymbolicLinkJunctionAsync({ linkTargetPath: physical, newLinkPath: workspace });
      await subspace.getPnpmOptions()!.updateGlobalCatalogsAsync({ default: { react: 'link:../b' } });
      await expectProjectLinkGuardAsync(config, true);
    });

    it('keeps the workspace path when it cannot be resolved for a reason other than a missing folder', () => {
      const workspace = path.resolve(tempFolderPath, 'unresolvable');
      // PNPM's findWorkspaceDir also falls back to the original path, for example on some network shares.
      jest.spyOn(realpathSync, 'native').mockImplementation(() => {
        throw Object.assign(new Error('EPERM: operation not permitted'), { code: 'EPERM' });
      });
      expect(resolvePnpmfilePath('../hook.cjs', workspace, process.env)).toBe(
        path.resolve(workspace, '../hook.cjs')
      );
    });

    it.each(['b', 'vendor'])(
      'checks logical links to %s when a project realpath fails with EPERM',
      async (name) => {
        const config = await prepareFixtureRepoAsync({ pnpmVersion: '12.24.0' });
        const project = config.getProjectByName('b')!;
        config
          .getProjectByName('a')!
          .packageJsonEditor.addOrUpdateDependency('x', `link:../${name}`, DependencyType.Regular);
        const native = realpathSync.native;
        jest.spyOn(realpathSync, 'native').mockImplementation((folder) => {
          if (Path.isEqual(String(folder), project.projectFolder)) {
            throw Object.assign(new Error('EPERM'), { code: 'EPERM' });
          }
          return native(folder);
        });
        await expectProjectLinkGuardAsync(config, name === 'b');
      }
    );

    it.each(['readPackage', 'updateConfig'])(
      'loads a relative global pnpmfile from the physical workspace to check %s hooks',
      async (hookName) => {
        const config = await prepareFixtureRepoAsync({ pnpmVersion: '12.24.0' });
        const workspace = config.defaultSubspace.getSubspaceTempFolderPath();
        // Keep the depth of common/temp/default so that the importer paths still find the projects.
        // Node caches required pnpmfiles by path.
        const physical = `${config.rushJsonFolder}/physical-${hookName}/temp/default`;
        await FileSystem.ensureFolderAsync(physical);
        await FileSystem.deleteFolderAsync(workspace);
        await FileSystem.createSymbolicLinkJunctionAsync({
          linkTargetPath: physical,
          newLinkPath: workspace
        });
        // PNPM follows the junction before applying "..", so it never loads this file.
        await FileSystem.writeFileAsync(
          `${path.dirname(workspace)}/hook.cjs`,
          'exports.hooks = { readPackage: (p) => p };'
        );
        await FileSystem.writeFileAsync(
          `${path.dirname(physical)}/hook.cjs`,
          hookName === 'readPackage'
            ? "exports.hooks = { readPackage: (p) => p.name === 'a' ? { ...p, dependencies: { x: 'link:../b' } } : p };"
            : 'exports.hooks = { updateConfig: (c) => c };'
        );
        process.env.PNPM_CONFIG_GLOBAL_PNPMFILE = '../hook.cjs';
        if (hookName === 'readPackage') {
          await expectProjectLinkGuardAsync(config, true);
        } else {
          configQuery.mockResolvedValue(configResult({ globalPnpmfile: '../hook.cjs' }));
          // The hooks run before the settings check, which then never loads the pnpmfile.
          await expect(
            createInstallManager(config).prepareCommonTempForTestAsync(config.defaultSubspace)
          ).rejects.toThrow(
            `The global pnpmfile "${path.resolve(physical, '../hook.cjs')}" defines an "updateConfig" hook`
          );
        }
      }
    );

    it.each([
      ['a>react@18:prod', true],
      ['a>react@19:prod', false],
      ['a>react@18:optional', false]
    ] as const)('checks only the selected link override for %s', async (selector, rejected) => {
      const config = await prepareFixtureRepoAsync({
        pnpmVersion: '12.24.0',
        globalOverrides: { [selector]: 'link:/../../../b', react: 'link:../vendor/react' },
        workspaceSettings: { excludeLinksFromLockfile: true }
      });
      await expectProjectLinkGuardAsync(config, rejected);
    });

    it.each([
      ['2.1.1', '2.1.2', true],
      ['file:../vendor', 'link:../b', true],
      ['link:../b', 'file:../vendor', false]
    ] as const)(
      'checks the transformed dependency %s -> %s without a lockfile',
      async (before, after, rejected) => {
        const config = await prepareFixtureRepoAsync({
          pnpmVersion: '12.24.0',
          globalOverrides: { 'a>alias@2.1.2': 'link:../../../b' }
        });
        const { packageJsonEditor } = config.getProjectByName('a')!;
        packageJsonEditor.addOrUpdateDependency('alias', before, DependencyType.Regular);
        jest.spyOn(PnpmfileConfiguration.prototype, 'transform').mockImplementation((pkg) => {
          if (pkg.name === 'a') {
            pkg.dependencies!.alias = after;
          }
          return pkg;
        });
        await expectProjectLinkGuardAsync(config, rejected);
        expect(packageJsonEditor.tryGetDependency('alias')!.version).toBe(before);
      }
    );

    it('uses the same narrowed range for link selection and importer comparison', async () => {
      const globalOverrides = { 'b>foo@1.0.2': 'link:../../../b' };
      const config = await prepareFixtureRepoAsync({ pnpmVersion: '12.24.0', globalOverrides });
      const subspace = config.defaultSubspace;
      subspace.getCommonVersions().preferredVersions.set('foo', '1.0.1');
      await subspace.getRepoState().refreshStateAsync(config, subspace);
      const transform = jest.spyOn(PnpmfileConfiguration.prototype, 'transform');
      const lockfile = await loadLockfileAsync({
        overrides: globalOverrides,
        importers: {
          ...linkImporters,
          '../../../b': { dependencies: { foo: { specifier: '1.0.1', version: '1.0.1' } } }
        }
      });
      const { shrinkwrapWarnings } = await createInstallManager(config).prepareCommonTempForTestAsync(
        subspace,
        lockfile
      );
      expect(shrinkwrapWarnings).toEqual([]);
      expect(transform).toHaveBeenCalledTimes(subspace.getProjects().length);
    });

    it('skips an ignored pnpmfile for both link selection and importer comparison', async () => {
      const config = await prepareFixtureRepoAsync({
        pnpmVersion: '12.24.0',
        workspaceSettings: { ignorePnpmfile: true }
      });
      jest.spyOn(PnpmfileConfiguration.prototype, 'transform').mockImplementation((pkg) => ({
        ...pkg,
        dependencies: { alias: 'link:../b' }
      }));
      await expectLinkExclusionAsync(config, false);
    });

    async function expectIgnoredPnpmfileAsync(
      config: RushConfiguration,
      ignored: boolean,
      npmrcText?: string
    ): Promise<void> {
      const initialize = jest.spyOn(PnpmfileConfiguration, 'initializeAsync');
      jest.spyOn(PnpmfileConfiguration.prototype, 'transform').mockImplementation((pkg) => ({
        ...pkg,
        dependencies: { ...pkg.dependencies, ...(pkg.name === 'a' && { alias: 'link:../b' }) }
      }));
      await expectProjectLinkGuardAsync(config, !ignored, npmrcText);
      // An ignored pnpmfile might require a config dependency that is not installed yet.
      expect(initialize).toHaveBeenCalledTimes(ignored ? 0 : 1);
    }

    it.each([
      ['9.15.9', 'ignore-pnpmfile=true', undefined, true],
      ['10.27.0', 'ignore-pnpmfile=', undefined, true],
      ['11.29.0', '', 'true', true],
      ['12.24.0', '', ' true ', true],
      ['9.15.9', '', undefined, false],
      ['9.15.9', '', 'true', false],
      ['11.29.0', 'ignore-pnpmfile=true', undefined, false],
      ['12.24.0', 'ignore-pnpmfile=true', 'false', false]
    ] as const)(
      'honors PNPM %s ignore-pnpmfile from .npmrc "%s" or PNPM_CONFIG_IGNORE_PNPMFILE=%s',
      async (pnpmVersion, npmrcText, environment, ignored) => {
        const config = await prepareFixtureRepoAsync({ pnpmVersion });
        if (environment !== undefined) {
          process.env.PNPM_CONFIG_IGNORE_PNPMFILE = environment;
        }
        await expectIgnoredPnpmfileAsync(config, ignored, npmrcText);
      }
    );

    it('lets a null PNPM 10 workspace ignorePnpmfile override .npmrc', async () => {
      const config = await prepareFixtureRepoAsync({
        pnpmVersion: '10.27.0',
        workspaceSettings: { ignorePnpmfile: null }
      });
      await expectIgnoredPnpmfileAsync(config, false, 'ignore-pnpmfile=true');
    });

    it.each([
      ['12.14.0', ['ignorePnpmfile'], true, undefined, false],
      ['12.15.0', ['ignorePnpmfile'], true, undefined, true],
      ['12.24.0', '*', true, undefined, true],
      ['12.24.0', '*', false, undefined, false],
      ['12.24.0', ['ignorePnpmfile'], false, 'true', true],
      ['12.24.0', '*', true, 'false', false]
    ] as const)(
      'honors PNPM %s include %j with ignorePnpmfile=%s and pnpm_config_ignore_pnpmfile=%s',
      async (pnpmVersion, keys, included, environment, ignored) => {
        const config = await prepareFixtureRepoAsync({
          pnpmVersion,
          workspaceSettings: { include: { './shared.yaml': keys } }
        });
        await FileSystem.writeFileAsync(
          `${config.defaultSubspace.getSubspaceTempFolderPath()}/shared.yaml`,
          `ignorePnpmfile: ${included}`
        );
        if (environment !== undefined) {
          process.env.pnpm_config_ignore_pnpmfile = environment;
        }
        await expectIgnoredPnpmfileAsync(config, ignored);
      }
    );

    it.each([
      ['12.24.0', { './shared.yaml': ['catalog'] }, '', 'catalog'],
      ['12.24.0', { './shared.yaml': ['catalogs.tools'] }, '', 'catalogs.tools'],
      ['12.30.1', { 'shared-config': ['overrides'] }, '', 'overrides'],
      ['12.15.0', { './shared.yaml': '*' }, 'catalogs: {default: {alias: "link:../../../b"}}', 'catalogs'],
      ['12.24.0', { './shared.yaml': '*' }, 'excludeLinksFromLockfile: false', undefined],
      ['12.14.0', { './shared.yaml': ['catalog'] }, '', undefined]
    ] as const)(
      'checks whether PNPM %s includes %j with a setting that Rush provides',
      async (pnpmVersion, include, text, rejected) => {
        const config = await prepareFixtureRepoAsync({
          pnpmVersion,
          workspaceSettings: {
            include,
            ...('shared-config' in include && {
              configDependencies: { 'shared-config': '1.0.0+sha512-YQ==' }
            })
          }
        });
        await FileSystem.writeFileAsync(
          `${config.defaultSubspace.getSubspaceTempFolderPath()}/shared.yaml`,
          text
        );
        const result = createInstallManager(config).prepareCommonTempForTestAsync(config.defaultSubspace);
        if (rejected) {
          await expect(result).rejects.toThrow(`The "${rejected}" setting cannot be included`);
        } else {
          await expect(result).resolves.toBeDefined();
        }
      }
    );

    it.each([undefined, 'true'])(
      'checks a PNPM 12 ignorePnpmfile setting from a config dependency with pnpm_config_ignore_pnpmfile=%s',
      async (environment) => {
        const config = await prepareFixtureRepoAsync({
          pnpmVersion: '12.24.0',
          workspaceSettings: {
            configDependencies: { 'shared-config': '1.0.0+sha512-YQ==' },
            include: { 'shared-config': ['ignorePnpmfile'] }
          }
        });
        if (environment === undefined) {
          await expect(
            createInstallManager(config).prepareCommonTempForTestAsync(config.defaultSubspace)
          ).rejects.toThrow('Rush cannot determine the "ignorePnpmfile" setting');
        } else {
          process.env.pnpm_config_ignore_pnpmfile = environment;
          await expectIgnoredPnpmfileAsync(config, true);
        }
      }
    );

    it.each([
      ['*', undefined, 'must be delegated a list of settings, not "*"'],
      ['*', 'true', 'must be delegated a list of settings, not "*"'],
      // PNPM 12.15 and newer report ERR_PNPM_INVALID_WORKSPACE_INCLUDE.
      ['globalPnpmfile', undefined, '"globalPnpmfile" cannot be delegated to the config dependency'],
      ['pnpmfile', 'true', '"pnpmfile" cannot be delegated to the config dependency']
    ])('rejects config dependency include %s, ignore_pnpmfile=%s', async (settings, environment, message) => {
      const config = await prepareFixtureRepoAsync({
        pnpmVersion: '12.15.0',
        workspaceSettings: {
          configDependencies: { '@org/pnpm-config': '1.0.0+sha512-YQ==' },
          include: { '@org/pnpm-config': settings === '*' ? settings : [settings] }
        }
      });
      if (environment !== undefined) {
        process.env.pnpm_config_ignore_pnpmfile = environment;
      }
      await expect(getPnpmInstallSettingsAsync(config, config.defaultSubspace, '')).rejects.toThrow(message);
    });

    it.each(['${HOOK_FOLDER}/hook.cjs', '~/hook.cjs', '~hooks.cjs'])(
      'keeps the included PNPM 12 globalPnpmfile path %s literal under the workspace',
      async (value) => {
        const config = await prepareFixtureRepoAsync({
          pnpmVersion: '12.24.0',
          workspaceSettings: { include: { './config/shared.yaml': ['globalPnpmfile'] } }
        });
        Object.defineProperty(config, 'subspacesFeatureEnabled', { value: false });
        const folder = config.defaultSubspace.getSubspaceTempFolderPath();
        process.env.HOOK_FOLDER = Path.convertToSlashes(`${folder}/config`);
        await FileSystem.writeFileAsync(`${folder}/config/shared.yaml`, `globalPnpmfile: '${value}'`, {
          ensureFolderExists: true
        });
        await expect(getPnpmInstallSettingsAsync(config, config.defaultSubspace, '')).resolves.toMatchObject({
          globalPnpmfile: path.resolve(realpathSync.native(folder), value)
        });
      }
    );

    it.each(['./hook-dot.cjs', 'hook-bare.cjs'])(
      'resolves the PNPM 12 globalPnpmfile %s from the folder of its included file',
      async (value) => {
        const config = await prepareFixtureRepoAsync({
          pnpmVersion: '12.24.0',
          workspaceSettings: { include: { './config/shared.yaml': ['globalPnpmfile'] } }
        });
        Object.defineProperty(config, 'subspacesFeatureEnabled', { value: false });
        const folder = config.defaultSubspace.getSubspaceTempFolderPath();
        const hook = path.basename(value);
        await FileSystem.writeFileAsync(`${folder}/config/shared.yaml`, `globalPnpmfile: '${value}'`, {
          ensureFolderExists: true
        });
        // PNPM doesn't load the file with the same name in the workspace folder.
        await FileSystem.writeFileAsync(`${folder}/${hook}`, 'exports.hooks = {};');
        await FileSystem.writeFileAsync(
          `${folder}/config/${hook}`,
          "exports.hooks = { readPackage: (p) => p.name === 'a' ? { ...p, dependencies: { x: 'link:../b' } } : p };"
        );
        await expectProjectLinkGuardAsync(config, true);
      }
    );

    it.each([
      ['10.27.0', 'false', true],
      ['11.29.0', 'false', true],
      ['12.29.0', 'false', false],
      ['12.29.0', 'true', true]
    ] as const)(
      'expands PNPM %s workspace ignorePnpmfile with IGNORE_FILE=%s',
      async (pnpmVersion, value, ignored) => {
        process.env.IGNORE_FILE = value;
        const config = await prepareFixtureRepoAsync({
          pnpmVersion,
          workspaceSettings: { ignorePnpmfile: '${IGNORE_FILE}' }
        });
        await expectIgnoredPnpmfileAsync(config, ignored);
      }
    );

    const globalSettings: Record<string, Record<string, unknown>> = {
      include: { include: { './global.yaml': ['globalPnpmfile'] } },
      ignored: { ignorePnpmfile: true }
    };
    it.each([
      ['9.15.9', 'npmrc', true],
      ['10.27.0', 'npmrc', true],
      ['11.29.0', 'npmrc', false],
      ['11.29.0', 'env', true],
      ['12.24.0', 'env', true],
      ['12.24.0', 'ignored', false],
      ['12.14.0', 'include', false],
      ['12.24.0', 'include', true],
      ['11.29.0', 'config', true],
      ['12.30.1', 'config', true],
      // With subspaces, Rush sets globalPnpmfile in pnpm-workspace.yaml.
      ['12.24.0', 'rush-env', true],
      ['12.30.1', 'rush-config', false],
      ['12.24.0', 'rush-include', 'Multiple sources own "globalPnpmfile"']
    ] as const)('applies the PNPM %s global pnpmfile from %s: %s', async (pnpmVersion, source, expected) => {
      const kind = source.replace('rush-', '');
      const hook = `${tempFolderPath}/hook-${pnpmVersion}-${source}.cjs`;
      await FileSystem.writeFileAsync(
        hook,
        "exports.hooks = { readPackage: async (p) => p.name === 'a' ? { ...p, dependencies: { x: 'link:../b' } } : p };"
      );
      if (kind === 'env' || kind === 'ignored') {
        process.env.PNPM_CONFIG_GLOBAL_PNPMFILE = hook;
      }
      const config = await prepareFixtureRepoAsync({ pnpmVersion, workspaceSettings: globalSettings[kind] });
      Object.defineProperty(config, 'subspacesFeatureEnabled', { value: kind !== source });
      const file = kind === 'config' ? `${tempFolderPath}/config/pnpm/config.yaml` : 'global.yaml';
      await FileSystem.writeFileAsync(
        path.resolve(config.defaultSubspace.getSubspaceTempFolderPath(), file),
        `globalPnpmfile: '${hook}'`,
        { ensureFolderExists: true }
      );
      const npmrcText = kind === 'npmrc' ? `global-pnpmfile=${hook}` : '';
      if (typeof expected === 'string') {
        const manager = createInstallManager(config);
        await expect(manager.prepareCommonTempForTestAsync(config.defaultSubspace)).rejects.toThrow(expected);
      } else {
        await expectProjectLinkGuardAsync(config, expected, npmrcText);
      }
    });

    // Jest can't import ES modules, so this hook has the shape of the namespace that require() returns for one.
    it.each([
      ['11.29.0', false],
      ['12.24.0', true]
    ])('applies a global ES module default export on PNPM %s: %s', async (pnpmVersion, rejected) => {
      const hook = `${tempFolderPath}/hook-esm-${pnpmVersion}.cjs`;
      await FileSystem.writeFileAsync(
        hook,
        "module.exports = { [Symbol.toStringTag]: 'Module', default: { hooks: { readPackage: (p) => p.name === 'a' ? { ...p, dependencies: { x: 'link:../b' } } : p } } };"
      );
      process.env.PNPM_CONFIG_GLOBAL_PNPMFILE = hook;
      const config = await prepareFixtureRepoAsync({ pnpmVersion });
      await expectProjectLinkGuardAsync(config, rejected);
    });

    const linkHook: string =
      "exports.hooks = { readPackage: (p) => p.name === 'a' ? { ...p, dependencies: { x: 'link:../b' } } : p };";

    it.each([
      ['11.0.5', 'env', false],
      ['11.0.6', 'env', true],
      ['11.29.1', 'env', true],
      ['12.24.0', 'env', true],
      ['12.24.0', 'default', false],
      ['12.24.0', 'included default', false],
      ['12.24.0', 'ignored', false],
      ['12.14.0', 'include', false],
      ['12.15.0', 'include', true],
      ['12.24.0', 'wildcard', true],
      ['12.30.1', 'array', true]
    ] as const)(
      'checks PNPM %s project pnpmfile selection from %s',
      async (pnpmVersion, source, rejected) => {
        const included = ['include', 'included default', 'wildcard', 'array'].includes(source);
        const config = await prepareFixtureRepoAsync({
          pnpmVersion,
          workspaceSettings: included
            ? { include: { './shared.yaml': source === 'wildcard' ? '*' : ['pnpmfile'] } }
            : {}
        });
        const subspace = config.defaultSubspace;
        const temp = subspace.getSubspaceTempFolderPath();
        await FileSystem.writeFileAsync(`${temp}/custom.cjs`, linkHook);
        if (included) {
          await FileSystem.writeFileAsync(
            `${temp}/shared.yaml`,
            yaml.dump({
              pnpmfile:
                source === 'array'
                  ? ['.pnpmfile.cjs', 'custom.cjs']
                  : source === 'included default'
                    ? '.pnpmfile.cjs'
                    : 'custom.cjs'
            })
          );
        } else {
          process.env.PNPM_CONFIG_PNPMFILE = source === 'default' ? './.pnpmfile.cjs' : 'custom.cjs';
          if (source === 'ignored') {
            process.env.PNPM_CONFIG_IGNORE_PNPMFILE = 'true';
          }
        }
        const check = createInstallManager(config, subspace, undefined, {
          allowShrinkwrapUpdates: false,
          checkOnly: true
        }).prepareCommonTempForTestAsync(subspace, undefined, '');
        if (rejected) {
          await expect(check).rejects.toThrow(/pnpmfile.*Rush/);
        } else {
          await expect(check).resolves.toBeDefined();
        }
      }
    );

    it('compares importers after the global pnpmfile', async () => {
      const hook = `${tempFolderPath}/hook-foo.cjs`;
      await FileSystem.writeFileAsync(
        hook,
        "exports.hooks = { readPackage: (p) => p.name === 'b' ? { ...p, dependencies: { foo: '2.0.0' } } : p };"
      );
      process.env.PNPM_CONFIG_GLOBAL_PNPMFILE = hook;
      const config = await prepareFixtureRepoAsync({ pnpmVersion: '12.24.0' });
      const project = config.getProjectByName('b')!;
      for (const specifier of ['2.0.0', '~1.0.0']) {
        const lockfile = await loadLockfileAsync({
          importers: { '../../../b': { dependencies: { foo: { specifier, version: '2.0.0' } } } }
        });
        await expect(
          lockfile.isWorkspaceProjectModifiedAsync(project, config.defaultSubspace, undefined)
        ).resolves.toBe(specifier !== '2.0.0');
      }
    });

    it.each([
      ['10.27.0', 'readPackage', 'cjs', 'exports.hooks = { readPackage: (p) => p };', false],
      ['11.29.0', 'readPackage', 'cjs', 'exports.hooks = { readPackage: (p) => p };', false],
      ['12.24.0', 'readPackage', 'cjs', 'exports.hooks = { readPackage: (p) => p };', false],
      ['12.24.0', 'ignored readPackage', 'cjs', 'exports.hooks = { readPackage: (p) => p };', true],
      ['12.24.0', 'updateConfig', 'cjs', 'exports.hooks = { updateConfig: (c) => c };', true],
      ['10.12.1', 'failing', 'cjs', "require('missing-config-dependency');", true],
      ['10.27.0', 'updateConfig', 'cjs', 'exports.hooks = { updateConfig: (c) => c };', true],
      [
        '12.24.0',
        'default updateConfig',
        'mjs',
        'export default { hooks: { updateConfig: (c) => c } };',
        true
      ],
      ['12.24.0', 'failing', 'cjs', "require('missing-config-dependency');", true]
    ] as const)(
      'checks a PNPM %s %s global pnpmfile before updating the lockfile',
      async (pnpmVersion, kind, extension, hooks, rejected) => {
        const hook = `${tempFolderPath}/${kind.replace(' ', '-')}-${pnpmVersion}.${extension}`;
        const marker = JSON.stringify(`${hook}.loaded`);
        await FileSystem.writeFileAsync(
          hook,
          extension === 'mjs'
            ? `import { writeFileSync } from 'node:fs';\nwriteFileSync(${marker}, '');\n${hooks}`
            : `require('node:fs').writeFileSync(${marker}, '');\n${hooks}`
        );
        const ignored = kind.startsWith('ignored');
        if (ignored) {
          process.env.PNPM_CONFIG_IGNORE_PNPMFILE = 'true';
        }
        configQuery.mockResolvedValue(configResult({ globalPnpmfile: hook }));
        const config = await prepareFixtureRepoAsync({ pnpmVersion });
        const result = createInstallManager(config).prepareCommonTempForTestAsync(config.defaultSubspace);
        if (rejected) {
          await expect(result).rejects.toThrow('"updateConfig" hooks from the "globalPnpmfile" setting');
        } else {
          await expect(result).resolves.toMatchObject({ shrinkwrapIsUpToDate: false });
        }
        expect(configQuery).toHaveBeenCalled();
        // Rush must not load a pnpmfile that PNPM ignores, since it might require a missing config dependency.
        await expect(FileSystem.existsAsync(`${hook}.loaded`)).resolves.toBe(!ignored);
      }
    );

    it.each([
      ['10.8.0', false],
      ['10.12.1', false],
      ['10.13.0', true],
      ['11.29.1', true],
      ['12.24.0', true]
    ] as const)('checks a missing global pnpmfile on PNPM %s', async (pnpmVersion, required) => {
      const config = await prepareFixtureRepoAsync({ pnpmVersion });
      configQuery.mockResolvedValue(configResult({ globalPnpmfile: 'missing-hook.cjs' }));
      const result = createInstallManager(config).prepareCommonTempForTestAsync(config.defaultSubspace);
      if (required) {
        await expect(result).rejects.toThrow('globalPnpmfile');
      } else {
        await expect(result).resolves.toMatchObject({ shrinkwrapIsUpToDate: false });
      }
    });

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

    it('does not cache ignorePnpmfile across standalone comparisons of the same lockfile', async () => {
      const config = await prepareFixtureRepoAsync({
        pnpmVersion: '12.24.0',
        workspaceSettings: { include: { './shared.yaml': ['ignorePnpmfile'] } }
      });
      const project = config.getProjectByName('b')!;
      const file = `${config.defaultSubspace.getSubspaceTempFolderPath()}/shared.yaml`;
      const lockfile = await loadLockfileAsync({
        importers: { '../../../b': { dependencies: { foo: { specifier: '~1.0.0', version: '1.0.1' } } } }
      });
      jest.spyOn(PnpmfileConfiguration.prototype, 'transform').mockImplementation((pkg) => ({
        ...pkg,
        dependencies: { foo: '2.0.0' }
      }));
      for (const ignored of [true, false, true]) {
        await FileSystem.writeFileAsync(file, `ignorePnpmfile: ${ignored}`);
        await expect(
          lockfile.isWorkspaceProjectModifiedAsync(project, config.defaultSubspace, undefined)
        ).resolves.toBe(!ignored);
      }
      expect(configQuery).not.toHaveBeenCalled();
    });

    it.each([false, true])('awaits an async pnpmfile that adds a link=%s', async (addsLink) => {
      const config = await prepareFixtureRepoAsync({ pnpmVersion: '12.24.0' });
      jest.spyOn(PnpmfileConfiguration.prototype, 'transform').mockImplementation(async (pkg) => ({
        ...pkg,
        dependencies: { ...pkg.dependencies, ...(addsLink && pkg.name === 'a' && { alias: 'link:../b' }) }
      }));
      if (addsLink) {
        await expectProjectLinkGuardAsync(config, true);
      } else {
        await expectLinkExclusionAsync(config, false);
      }
    });

    it.each(['catalog:', 'npm:d@*'])('allows the subspace shim to rewrite %s to a link', async (version) => {
      const config = await prepareFixtureRepoAsync({ pnpmVersion: '12.24.0' });
      await config.defaultSubspace.getPnpmOptions()!.updateGlobalCatalogsAsync({
        default: { react: 'workspace:d@*' }
      });
      config
        .getProjectByName('a')!
        .packageJsonEditor.addOrUpdateDependency('react', version, DependencyType.Regular);
      jest.spyOn(PnpmfileConfiguration.prototype, 'transform').mockImplementation((pkg) => {
        if (pkg.name === 'a') {
          pkg.dependencies!.react = 'link:../d';
        }
        return pkg;
      });
      await expectProjectLinkGuardAsync(config, false);
    });

    it.each([
      ['12.24.0', DependencyType.Regular, 'file:../vendor', 'link:../b', false, false],
      ['12.24.0', DependencyType.Optional, 'file:../vendor', 'catalog:', false, false],
      ['12.24.0', DependencyType.Regular, 'link:../vendor', 'link:../b', false, false],
      ['12.24.0', DependencyType.Regular, 'link:../vendor', 'link:../b', true, true],
      ['12.24.0', DependencyType.Optional, 'link:../vendor', 'link:../b', true, false],
      ['11.29.0', DependencyType.Regular, 'link:../vendor', 'link:../b', true, false],
      ['12.24.0', DependencyType.Regular, '^3', 'catalog:', false, true],
      ['12.24.0', DependencyType.Optional, '^3', 'link:../b', false, true]
    ] as const)(
      'checks the active PNPM %s %s %s versus dev %s with exclusion=%s',
      async (pnpmVersion, type, primary, dev, excludeLinksFromLockfile, rejected) => {
        const config = await prepareFixtureRepoAsync({
          pnpmVersion,
          excludeLinksFromLockfile,
          globalOverrides: { 'alias@3': '-' }
        });
        if (dev === 'catalog:') {
          await config.defaultSubspace.getPnpmOptions()!.updateGlobalCatalogsAsync({
            default: { react: '^18.0.0', alias: 'link:../../../b' }
          });
        }
        const { packageJsonEditor } = config.getProjectByName('a')!;
        packageJsonEditor.addOrUpdateDependency('alias', primary, type);
        packageJsonEditor.addOrUpdateDependency('alias', dev, DependencyType.Dev);
        await expectProjectLinkGuardAsync(config, rejected);
      }
    );

    it.each([
      [DependencyType.Regular, 'file:../../../vendor', false],
      [DependencyType.Regular, '-', true],
      [DependencyType.Peer, '-', false]
    ] as const)(
      'checks the remaining PNPM 12 %s link after a %s override',
      async (type, replacement, rejected) => {
        const config = await prepareFixtureRepoAsync({
          pnpmVersion: '12.24.0',
          globalOverrides: { alias: replacement }
        });
        jest.replaceProperty(config.pnpmOptions, 'autoInstallPeers', true);
        config.getProjectByName('a')!.packageJsonEditor.addOrUpdateDependency('alias', 'link:../b', type);
        await expectProjectLinkGuardAsync(config, rejected);
      }
    );

    it.each([
      ['9.15.9', false],
      ['10.27.0', true],
      ['11.29.0', true],
      ['12.15.0', true],
      ['12.24.0', false]
    ] as const)(
      'checks a promoted PNPM %s peer link even with a dev provider',
      async (pnpmVersion, rejected) => {
        const config = await prepareFixtureRepoAsync({
          pnpmVersion,
          globalOverrides: { 'alias@2': 'link:../../../b' }
        });
        const { packageJsonEditor } = config.getProjectByName('a')!;
        packageJsonEditor.addOrUpdateDependency('alias', '^2', DependencyType.Peer);
        packageJsonEditor.addOrUpdateDependency('alias', 'link:../vendor', DependencyType.Dev);
        await expectProjectLinkGuardAsync(config, rejected);
      }
    );

    it.each([
      ['file:../vendor', false],
      ['^3', true]
    ] as const)('checks a dev link override unless %s takes precedence', async (primary, rejected) => {
      const config = await prepareFixtureRepoAsync({
        pnpmVersion: '12.24.0',
        globalOverrides: { 'alias@2': 'link:../../../b', 'alias@3': '-' }
      });
      const { packageJsonEditor } = config.getProjectByName('a')!;
      packageJsonEditor.addOrUpdateDependency('alias', primary, DependencyType.Regular);
      packageJsonEditor.addOrUpdateDependency('alias', '^2', DependencyType.Dev);
      await expectProjectLinkGuardAsync(config, rejected);
    });

    it.each([
      [false, undefined, false],
      [true, undefined, true],
      [true, 'link:../vendor', false],
      [true, '^3', true]
    ] as const)(
      'checks a peer link with autoInstallPeers=%s and dev provider %s',
      async (auto, dev, rejected) => {
        const config = await prepareFixtureRepoAsync({
          pnpmVersion: '12.24.0',
          globalOverrides: { 'alias@3': '-' }
        });
        jest.replaceProperty(config.pnpmOptions, 'autoInstallPeers', auto);
        const { packageJsonEditor } = config.getProjectByName('a')!;
        packageJsonEditor.addOrUpdateDependency('alias', 'link:../b', DependencyType.Peer);
        if (dev) {
          packageJsonEditor.addOrUpdateDependency('alias', dev, DependencyType.Dev);
        }
        await expectProjectLinkGuardAsync(config, rejected);
      }
    );

    it.each([
      ['9.15.9', 'auto-install-peers=true', undefined, true, undefined],
      ['9.15.9', 'auto-install-peers=false', undefined, false, undefined],
      ['9.15.9', 'auto-install-peers=true', false, false, undefined],
      ['9.15.9', 'auto-install-peers=${ENABLE_PEERS}', undefined, true, 'true'],
      ['9.15.9', 'auto-install-peers=${ENABLE_PEERS}', undefined, true, 'false'],
      ['9.15.9', 'auto-install-peers=${ENABLE_PEERS}', undefined, false, ''],
      ['11.29.0', 'auto-install-peers=true', undefined, false, undefined]
    ] as const)(
      'checks a PNPM %s peer link with .npmrc "%s", autoInstallPeers=%s, rejected=%s, ENABLE_PEERS=%s',
      async (pnpmVersion, npmrcText, configured, rejected, value) => {
        if (value !== undefined) {
          process.env.ENABLE_PEERS = value;
        }
        const config = await prepareFixtureRepoAsync({ pnpmVersion });
        jest.replaceProperty(config.pnpmOptions, 'autoInstallPeers', configured);
        await FileSystem.writeFileAsync(
          `${config.defaultSubspace.getSubspaceConfigFolderPath()}/.npmrc`,
          npmrcText
        );
        config
          .getProjectByName('a')!
          .packageJsonEditor.addOrUpdateDependency('alias', 'link:../b', DependencyType.Peer);
        // A stale recorded setting must not take precedence over the current configuration.
        const lockfile = await loadLockfileAsync({
          settings: { autoInstallPeers: !rejected },
          catalogs: { default: { react: { specifier: '^18.0.0', version: '18.3.1' } } },
          importers: {
            ...linkImporters,
            '../../../a': { dependencies: { react: { specifier: 'catalog:', version: '18.3.1' } } },
            '../../../b': { dependencies: { foo: { specifier: '~1.0.0', version: '1.0.0' } } }
          }
        });
        await expectProjectLinkGuardAsync(config, rejected, npmrcText, lockfile);
      }
    );

    it('uses an interpolated PNPM 10 autoInstallPeers workspace key instead of .npmrc', async () => {
      // Rush reserves "autoInstallPeers", but PNPM 10.7 and newer also expand variables in setting names.
      process.env.PEERS_SETTING = 'autoInstallPeers';
      const config = await prepareFixtureRepoAsync({
        pnpmVersion: '10.27.0',
        workspaceSettings: { '${PEERS_SETTING}': true }
      });
      jest.replaceProperty(config.pnpmOptions, 'autoInstallPeers', undefined);
      const npmrcText = 'auto-install-peers=false';
      await FileSystem.writeFileAsync(
        `${config.defaultSubspace.getSubspaceConfigFolderPath()}/.npmrc`,
        npmrcText
      );
      await expect(
        getPnpmInstallSettingsAsync(config, config.defaultSubspace, npmrcText)
      ).resolves.toMatchObject({ autoInstallPeers: true });
    });

    it('preserves a workspace reference when the override links to the same project', async () => {
      const config = await prepareFixtureRepoAsync({
        pnpmVersion: '12.24.0',
        globalOverrides: { 'c>b': 'link:../../../b' }
      });
      await expectProjectLinkGuardAsync(config, false);
    });

    it.each([
      ['link:../b', undefined, true],
      ['link:../alias', undefined, true],
      ['link:~/b', undefined, true],
      ['link:../vendor/b', undefined, false],
      // PNPM resolves a catalog link from its workspace root, here common/temp/default.
      ['catalog:', 'link:../../../b', true],
      ['catalog:', 'link:///../../../b', true],
      ['catalog:', 'link:~/b', true],
      ['catalog:', 'link:../b', false]
    ])(
      'requires a workspace reference instead of %s (%s) to a Rush project',
      async (version, catalogEntry, rejected) => {
        const repoPath: string = `${tempFolderPath}/repo`;
        const homeVariable: string = process.platform === 'win32' ? 'USERPROFILE' : 'HOME';
        // PNPM expands "~/" from the home folder in the environment that Rush passes to it.
        const fixture = await prepareFixtureRepoAsync({
          pnpmVersion: '12.24.0',
          environmentVariables: { [homeVariable]: { value: repoPath, override: true } }
        });
        await FileSystem.createSymbolicLinkJunctionAsync({
          linkTargetPath: `${repoPath}/b`,
          newLinkPath: `${repoPath}/alias`
        });
        if (catalogEntry) {
          await fixture.defaultSubspace.getPnpmOptions()!.updateGlobalCatalogsAsync({
            default: { react: '^18.0.0', b: catalogEntry }
          });
        }
        await JsonFile.saveAsync(
          { name: 'a', version: '1.0.0', dependencies: { b: version } },
          `${fixture.projectsByName.get('a')!.projectFolder}/package.json`,
          { updateExistingFile: true }
        );
        const configuration = RushConfiguration.loadFromConfigurationFile(fixture.rushJsonFile);
        await expectProjectLinkGuardAsync(configuration, rejected);
      }
    );

    it.each(['npm_config_userconfig', 'npm_config_exclude_links_from_lockfile'])(
      'rejects unresolved %s before reading project settings without exposing the value',
      async (key) => {
        const configuration = await prepareFixtureRepoAsync({ pnpmVersion: '10.34.9' });
        process.env[key] = 'private-${NOT_SET}';
        jest.replaceProperty(configuration.experimentsConfiguration, 'configuration', {
          provideNpmrcCredentialsViaEnvironment: true
        });
        const subspace = configuration.defaultSubspace;
        const lockfile = await loadLockfileAsync({
          settings: { excludeLinksFromLockfile: true },
          importers: { '.': {}, '../../../b': {} }
        });
        const result = createInstallManager(configuration, subspace, undefined, {
          allowShrinkwrapUpdates: false
        }).prepareCommonTempForTestAsync(subspace, lockfile, 'exclude-links-from-lockfile=true');
        await expect(result).rejects.toThrow(/Unable to resolve an environment variable/);
        await expect(result).rejects.not.toThrow(/private/);
        expect(configQuery).not.toHaveBeenCalled();
      }
    );

    it.each([
      ['12.24.0', 1, /requires a boolean/],
      ['11.29.0', '${MISSING_LINK_SETTING}', /Unable to resolve an environment variable/],
      ['12.24.0', '${MISSING_LINK_SETTING:-}', /requires a boolean/],
      ['12.24.0', '${MISSING_LINK_SETTING?}', /requires a boolean/]
    ] as const)(
      'rejects invalid PNPM %s workspace interpolation even without links',
      async (pnpmVersion, setting, error) => {
        delete process.env.MISSING_LINK_SETTING;
        const configuration = await prepareFixtureRepoAsync({
          pnpmVersion,
          excludeLinksFromLockfile: setting
        });
        const lockfile = await loadLockfileAsync({ importers: { '.': {}, '../../../b': {} } });
        await expect(
          createInstallManager(configuration).prepareCommonTempForTestAsync(
            configuration.defaultSubspace,
            lockfile
          )
        ).rejects.toThrow(error);
      }
    );
  });
});
