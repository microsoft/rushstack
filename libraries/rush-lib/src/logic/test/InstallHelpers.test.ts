// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import { execFileSync } from 'node:child_process';
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import { FileSystem, type IPackageJson, JsonFile, LockFile } from '@rushstack/node-core-library';
import { StringBufferTerminalProvider, Terminal } from '@rushstack/terminal';
import { TestUtilities } from '@rushstack/heft-config-file';

import { InstallHelpers, type IResolvedPnpmSettings } from '../installManager/InstallHelpers';
import { RushConfiguration } from '../../api/RushConfiguration';
import type { RushGlobalFolder } from '../../api/RushGlobalFolder';
import { Utilities } from '../../utilities/Utilities';
import { copyTemplateFileAsync } from '../../utilities/templateUtilities';
import { getPnpmWorkspaceInstallEnvironmentAsync } from '../pnpm/PnpmBuildPolicy';
import { type IPnpmOptionsJson, PnpmOptionsConfiguration } from '../pnpm/PnpmOptionsConfiguration';
import type { PnpmWorkspaceFile } from '../pnpm/PnpmWorkspaceFile';
import { getEffectivePnpmOptions } from '../pnpm/EffectivePnpmOptions';
import type { Subspace } from '../../api/Subspace';
import * as npmrcUtilities from '../../utilities/npmrcUtilities';

describe(InstallHelpers.name, () => {
  describe(InstallHelpers.shouldProvideNpmrcCredentialsViaEnvironment.name, () => {
    let rushConfiguration: RushConfiguration;
    let experimentsConfigurationMock: ReturnType<typeof jest.replaceProperty>;

    beforeAll(() => {
      rushConfiguration = RushConfiguration.loadFromConfigurationFile(`${__dirname}/pnpmConfig/rush.json`);
      experimentsConfigurationMock = jest.replaceProperty(
        rushConfiguration.experimentsConfiguration,
        'configuration',
        { provideNpmrcCredentialsViaEnvironment: true }
      );
    });

    afterAll(() => {
      experimentsConfigurationMock.restore();
    });

    it.each([
      ['10.34.1', false],
      ['10.34.2', true],
      ['10.35.0-rc.1', true],
      ['10.99.0', true],
      ['11.5.2', false],
      ['11.6.0', false],
      ['12.0.0', false]
    ])('for PNPM version %s returns %s', (pnpmVersion: string, expectedResult: boolean) => {
      const packageManagerToolVersionMock = jest.replaceProperty(
        rushConfiguration,
        'packageManagerToolVersion',
        pnpmVersion
      );

      try {
        expect(InstallHelpers.shouldProvideNpmrcCredentialsViaEnvironment(rushConfiguration)).toBe(
          expectedResult
        );
      } finally {
        packageManagerToolVersionMock.restore();
      }
    });

    it.each(['11.5.3', '11.5.9', '11.6.0-rc.1'])(
      'rejects the unsupported experiment with PNPM %s',
      (pnpmVersion: string) => {
        const versionMock = jest.replaceProperty(rushConfiguration, 'packageManagerToolVersion', pnpmVersion);
        try {
          expect(() => InstallHelpers.shouldProvideNpmrcCredentialsViaEnvironment(rushConfiguration)).toThrow(
            /not supported.*Disable the experiment.*upgrade to PNPM 11\.6\.0/
          );
        } finally {
          versionMock.restore();
        }
      }
    );

    it('allows the affected versions when the experiment is disabled', () => {
      const configuration: RushConfiguration = RushConfiguration.loadFromConfigurationFile(
        `${__dirname}/pnpmConfig/rush.json`
      );
      const versionMock = jest.replaceProperty(configuration, 'packageManagerToolVersion', '11.5.3');
      const experimentMock = jest.replaceProperty(configuration.experimentsConfiguration, 'configuration', {
        provideNpmrcCredentialsViaEnvironment: false
      });
      try {
        expect(InstallHelpers.shouldProvideNpmrcCredentialsViaEnvironment(configuration)).toBe(false);
      } finally {
        experimentMock.restore();
        versionMock.restore();
      }
    });
  });

  describe(InstallHelpers.getPackageManagerEnvironment.name, () => {
    it.each(['11.29.0', '12.24.0'])(
      'passes inherited userconfig and URL-scoped settings to PNPM %s but not INIT_CWD or the parent workspace',
      async (version) => {
        const configuration: RushConfiguration = RushConfiguration.loadFromConfigurationFile(
          `${__dirname}/pnpmWorkspaceSettings/rush.json`
        );
        const tempFolder: string = fs.mkdtempSync(path.join(os.tmpdir(), 'rush-pnpm-settings-'));
        const versionMock = jest.replaceProperty(configuration, 'packageManagerToolVersion', version);
        const script: string = path.join(tempFolder, 'read-pnpm-settings.cjs');
        const key: string = 'PNPM_CONFIG_//registry.example/Team/:always-auth';
        const environmentMock = jest.replaceProperty(process, 'env', {
          ...process.env,
          ['npm_config_userconfig']: '/custom/my settings.npmrc',
          [key]: 'true',
          INIT_CWD: '/parent',
          ['npm_config_workspace_dir']: '/parent/workspace',
          ['pnpm_config_workspace_dir']: '/another/workspace'
        });
        try {
          await FileSystem.writeFileAsync(
            script,
            `const env = process.env;
             process.stdout.write(JSON.stringify({
               userconfig: env.NPM_CONFIG_USERCONFIG,
               scoped: env[${JSON.stringify(key)}],
               initCwd: env.INIT_CWD,
               workspace: env.NPM_CONFIG_WORKSPACE_DIR ?? env.npm_config_workspace_dir,
               pnpmWorkspace: env.PNPM_CONFIG_WORKSPACE_DIR ?? env.pnpm_config_workspace_dir
             }));`
          );
          const output: string = await Utilities.executeCommandAndCaptureOutputAsync({
            command: process.execPath,
            args: [script],
            workingDirectory: tempFolder,
            environment: InstallHelpers.getPackageManagerEnvironment(configuration),
            ...InstallHelpers.getPackageManagerExecutionOptions(configuration)
          });
          expect(JSON.parse(output)).toEqual({ userconfig: '/custom/my settings.npmrc', scoped: 'true' });
        } finally {
          environmentMock.restore();
          versionMock.restore();
          await FileSystem.deleteFolderAsync(tempFolder);
        }
      }
    );

    it.each([false, true])('merges userconfig aliases with override %s', (override) => {
      const configuration: RushConfiguration = RushConfiguration.loadFromConfigurationFile(
        `${__dirname}/pnpmWorkspaceSettings/rush.json`
      );
      const environmentMock = jest.replaceProperty(process, 'env', {
        ['npm_config_userconfig']: '/inherited.npmrc'
      });
      Object.defineProperty(configuration.pnpmOptions, 'environmentVariables', {
        value: { NPM_CONFIG_USERCONFIG: { value: '/configured.npmrc', override } }
      });
      try {
        const environment = InstallHelpers.getPackageManagerEnvironment(configuration);
        expect(environment.NPM_CONFIG_USERCONFIG).toBe(override ? '/configured.npmrc' : '/inherited.npmrc');
        expect(environment.npm_config_userconfig).toBeUndefined();
      } finally {
        environmentMock.restore();
      }
    });

    it('migrates inherited and configured pnpm configuration names', () => {
      const rushConfiguration: RushConfiguration = RushConfiguration.loadFromConfigurationFile(
        `${__dirname}/pnpmWorkspaceSettings/rush.json`
      );
      const environmentSpy = jest.replaceProperty(process, 'env', {
        ['npm_config_registry']: 'https://legacy.example/',
        PNPM_CONFIG_CACHE_DIR: '/native/cache',
        NPM_CONFIG_CACHE_DIR: '/legacy/cache',
        ['pnpm_config_//registry.example/CaseSensitivePath/:_authToken']: 'test-token',
        NPM_CONFIG_USERCONFIG: '/custom/npmrc'
      });
      Object.defineProperty(rushConfiguration.pnpmOptions, 'environmentVariables', {
        value: { NPM_CONFIG_REGISTRY: { value: 'https://configured.example/', override: true } }
      });
      const logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
      try {
        const environment = InstallHelpers.getPackageManagerEnvironment(rushConfiguration);
        expect(environment.PNPM_CONFIG_REGISTRY).toBe('https://configured.example/');
        expect(environment.PNPM_CONFIG_CACHE_DIR).toBe('/native/cache');
        expect(environment.NPM_CONFIG_USERCONFIG).toBe('/custom/npmrc');
        expect(environment['PNPM_CONFIG_//registry.example/CaseSensitivePath/:_authToken']).toBe(
          'test-token'
        );
      } finally {
        environmentSpy.restore();
        logSpy.mockRestore();
      }
    });

    it.each([false, true])('redacts credential values when debug is %s', (debug: boolean) => {
      const rushConfiguration: RushConfiguration = RushConfiguration.loadFromConfigurationFile(
        `${__dirname}/pnpmWorkspaceSettings/rush.json`
      );
      const inherited: NodeJS.ProcessEnv = {};
      const configured: Record<string, { value: string; override: boolean }> = {};
      const settings: string[] = [
        '_authToken',
        '_password',
        '_auth',
        'username',
        'tokenHelper',
        'urlTokenHelper',
        'cert',
        'key'
      ];
      for (const setting of settings) {
        inherited[`npm_config_//registry.example/Team/:${setting}`] = `inherited-${setting}-placeholder`;
        configured[`pnpm_config_//registry.example/Team/:${setting}`] = {
          value: `configured-${setting}-placeholder`,
          override: true
        };
      }
      configured.PNPM_CONFIG_REGISTRY = { value: 'https://configured.example/', override: true };
      inherited.NPM_CONFIG_REGISTRY = 'https://inherited.example/';
      configured.PLAIN_SETTING = { value: 'configured-plain-value', override: true };
      inherited.PLAIN_SETTING = 'inherited-plain-value';
      configured.PNPM_CONFIG__PASSWORD = { value: 'standalone-password-placeholder', override: true };
      const environmentSpy = jest.replaceProperty(process, 'env', inherited);
      Object.defineProperty(rushConfiguration.pnpmOptions, 'environmentVariables', { value: configured });
      const logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
      try {
        const environment: NodeJS.ProcessEnv = InstallHelpers.getPackageManagerEnvironment(
          rushConfiguration,
          {
            debug
          }
        );
        const logs: string = logSpy.mock.calls.flat().join('\n');
        for (const setting of settings) {
          expect(environment[`PNPM_CONFIG_//registry.example/Team/:${setting}`]).toBe(
            `configured-${setting}-placeholder`
          );
          expect(logs).not.toContain(`inherited-${setting}-placeholder`);
          expect(logs).not.toContain(`configured-${setting}-placeholder`);
        }
        expect(logs).not.toContain('standalone-password-placeholder');
        expect(logs).not.toContain('https://configured.example/');
        expect(logs).not.toContain('https://inherited.example/');
        expect(logs).toContain('configured-plain-value');
        expect(logs).toContain('inherited-plain-value');
      } finally {
        environmentSpy.restore();
        logSpy.mockRestore();
      }
    });

    it.each([false, true])(
      'redacts generic secrets and authenticated URLs with debug %s',
      (debug: boolean) => {
        const rushConfiguration: RushConfiguration = RushConfiguration.loadFromConfigurationFile(
          `${__dirname}/pnpmWorkspaceSettings/rush.json`
        );
        const inherited: NodeJS.ProcessEnv = {
          HTTPS_PROXY: 'https://old-user:old-password@proxy.example/',
          NPM_CONFIG_REGISTRY: 'https://old-registry-user:old-registry-password@registry.example/',
          NPM_TOKEN: 'old-token-placeholder',
          SERVICE_SECRET: 'old-secret-placeholder',
          AUTHORIZATION: 'old-auth-placeholder',
          API_KEY: 'old-key-placeholder',
          SERVICE_URL: 'https://service.example/path/old-path-placeholder'
        };
        const configured: Record<string, { value: string; override: boolean }> = {
          HTTPS_PROXY: { value: 'https://new-user:new-password@proxy.example/', override: true },
          PNPM_CONFIG_REGISTRY: {
            value: 'https://new-registry-user:new-registry-password@registry.example/',
            override: true
          },
          NPM_TOKEN: { value: 'new-token-placeholder', override: true },
          SERVICE_SECRET: { value: 'new-secret-placeholder', override: true },
          AUTHORIZATION: { value: 'new-auth-placeholder', override: true },
          API_KEY: { value: 'new-key-placeholder', override: true },
          SERVICE_URL: { value: 'https://service.example/?token=new-query-placeholder', override: true },
          PNPM_CONFIG_HTTPS_PROXY: {
            value: 'https://single-user:single-password@proxy.example/',
            override: true
          },
          PLAIN_VALUE: { value: 'useful-diagnostic', override: true }
        };
        const environmentSpy = jest.replaceProperty(process, 'env', inherited);
        Object.defineProperty(rushConfiguration.pnpmOptions, 'environmentVariables', { value: configured });
        const logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
        try {
          const environment: NodeJS.ProcessEnv = InstallHelpers.getPackageManagerEnvironment(
            rushConfiguration,
            {
              debug
            }
          );
          const logs: string = logSpy.mock.calls.flat().join('\n');
          const values: (string | undefined)[] = [
            ...Object.values(inherited),
            ...Object.values(configured).map((item) => item.value)
          ];
          for (const value of values) {
            if (value !== 'useful-diagnostic') {
              expect(logs).not.toContain(value);
            }
          }
          expect(environment.NPM_TOKEN).toBe('new-token-placeholder');
          expect(environment.PNPM_CONFIG_REGISTRY).toBe(configured.PNPM_CONFIG_REGISTRY.value);
          if (debug) {
            expect(logs).toContain('useful-diagnostic');
          }
        } finally {
          environmentSpy.restore();
          logSpy.mockRestore();
        }
      }
    );

    (process.platform === 'win32' ? it : it.skip).each([false, true])(
      'honors Windows credential aliases with override %s',
      (override: boolean) => {
        const rushConfiguration: RushConfiguration = RushConfiguration.loadFromConfigurationFile(
          `${__dirname}/pnpmWorkspaceSettings/rush.json`
        );
        const inheritedKey: string = 'npm_config_//registry.example/Team/:_AUTHTOKEN';
        const normalizedInheritedKey: string = 'PNPM_CONFIG_//registry.example/Team/:_AUTHTOKEN';
        const configuredKey: string = 'pnpm_config_//registry.example/Team/:_authToken';
        const normalizedConfiguredKey: string = 'PNPM_CONFIG_//registry.example/Team/:_authToken';
        const environmentSpy = jest.replaceProperty(process, 'env', {
          [inheritedKey]: 'inherited-placeholder'
        });
        Object.defineProperty(rushConfiguration.pnpmOptions, 'environmentVariables', {
          value: { [configuredKey]: { value: 'configured-placeholder', override } }
        });
        const logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
        try {
          const environment: NodeJS.ProcessEnv = InstallHelpers.getPackageManagerEnvironment(
            rushConfiguration,
            {
              debug: true
            }
          );
          const matchingKeys: string[] = Object.keys(environment).filter(
            (key) => key.toUpperCase() === normalizedInheritedKey.toUpperCase()
          );
          expect(matchingKeys).toEqual([override ? normalizedConfiguredKey : normalizedInheritedKey]);
          expect(environment[matchingKeys[0]]).toBe(
            override ? 'configured-placeholder' : 'inherited-placeholder'
          );
          const logs: string = logSpy.mock.calls.flat().join('\n');
          expect(logs).not.toContain('inherited-placeholder');
          expect(logs).not.toContain('configured-placeholder');
        } finally {
          environmentSpy.restore();
          logSpy.mockRestore();
        }
      }
    );

    (process.platform === 'win32' ? it : it.skip)(
      'prefers the native pnpm credential alias when inherited aliases differ only in casing',
      () => {
        const rushConfiguration: RushConfiguration = RushConfiguration.loadFromConfigurationFile(
          `${__dirname}/pnpmWorkspaceSettings/rush.json`
        );
        const nativeKey: string = 'PNPM_CONFIG_//registry.example/Team/:_authToken';
        const environmentSpy = jest.replaceProperty(process, 'env', {
          ['npm_config_//registry.example/Team/:_AUTHTOKEN']: 'legacy-placeholder',
          ['pnpm_config_//registry.example/Team/:_authToken']: 'native-placeholder'
        });
        try {
          const environment: NodeJS.ProcessEnv =
            InstallHelpers.getPackageManagerEnvironment(rushConfiguration);
          const matchingKeys: string[] = Object.keys(environment).filter(
            (key) => key.toUpperCase() === nativeKey.toUpperCase()
          );
          expect(matchingKeys).toEqual([nativeKey]);
          expect(environment[nativeKey]).toBe('native-placeholder');
        } finally {
          environmentSpy.restore();
        }
      }
    );

    it('does not modify process.env', () => {
      const RUSH_JSON_FILENAME: string = `${__dirname}/pnpmConfig/rush.json`;
      const rushConfiguration: RushConfiguration =
        RushConfiguration.loadFromConfigurationFile(RUSH_JSON_FILENAME);
      const environmentVariableName: string = 'RUSH_TEST_PACKAGE_MANAGER_ENVIRONMENT';
      const originalValue: string | undefined = process.env[environmentVariableName];

      const packageManagerEnvironment: NodeJS.ProcessEnv =
        InstallHelpers.getPackageManagerEnvironment(rushConfiguration);
      packageManagerEnvironment[environmentVariableName] = 'test value';

      expect(process.env[environmentVariableName]).toBe(originalValue);
    });
  });

  describe(getPnpmWorkspaceInstallEnvironmentAsync.name, () => {
    let folder: string;

    beforeEach(() => {
      folder = fs.mkdtempSync(path.join(os.tmpdir(), 'rush-pnpm-build-policy-'));
      jest.replaceProperty(
        process,
        'env',
        Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^p?npm_config_/i.test(key)))
      );
    });

    afterEach(async () => {
      jest.restoreAllMocks();
      await FileSystem.deleteFolderAsync(folder);
    });

    async function getChildEnvironmentAsync(
      pnpmVersion: string,
      options: IPnpmOptionsJson = {},
      generated?: Record<string, unknown>
    ): Promise<NodeJS.ProcessEnv> {
      const rushJson = `${folder}/rush.json`;
      JsonFile.save(
        { ...JsonFile.load(`${__dirname}/pnpmWorkspaceSettings/rush.json`), pnpmVersion },
        rushJson
      );
      JsonFile.save({ useWorkspaces: true, ...options }, `${folder}/common/config/rush/pnpm-config.json`, {
        ensureFolderExists: true
      });
      const config = RushConfiguration.loadFromConfigurationFile(rushJson);
      const environment = await getPnpmWorkspaceInstallEnvironmentAsync(
        config,
        config.defaultSubspace,
        {
          terminal: new Terminal(new StringBufferTerminalProvider()),
          suppressOutput: true
        },
        generated
      );
      return Utilities.createEnvironmentForRushCommand({
        initialEnvironment: environment,
        preserveNpmUserConfig: InstallHelpers.getPackageManagerExecutionOptions(config).preserveNpmUserConfig
      });
    }

    it.each([
      ['12.29.0', true, 'true', 'true'],
      ['12.8.0', '${BLOCK_BUILDS}', 'true', 'true'],
      ['12.29.0', '${BLOCK_BUILDS}', 'false', 'false'],
      ['11.29.0', '${BLOCK_BUILDS}', 'true', 'true']
    ] as const)(
      'preserves PNPM %s ignoreScripts=%s with BLOCK_BUILDS=%s',
      async (pnpmVersion, ignoreScripts, value, expected) => {
        const environment = await getChildEnvironmentAsync(pnpmVersion, {
          pnpmWorkspaceSettings: { ignoreScripts },
          environmentVariables: {
            BLOCK_BUILDS: { value, override: true },
            PNPM_CONFIG_IGNORE_SCRIPTS: { value: 'false', override: true }
          }
        });
        expect(environment.PNPM_CONFIG_IGNORE_SCRIPTS).toBe(expected);
      }
    );

    it.each([
      [{ ignoreScripts: false, '${SCRIPT_FLAG}': true }, 'true'],
      [{ '${SCRIPT_FLAG}': true, ignoreScripts: false }, 'false']
    ])('reads a generated PNPM 11 workspace %j in file order', async (generated, expected) => {
      const environment = await getChildEnvironmentAsync(
        '11.29.1',
        {
          environmentVariables: {
            SCRIPT_FLAG: { value: 'ignoreScripts', override: true },
            PNPM_CONFIG_IGNORE_SCRIPTS: { value: 'false', override: true }
          }
        },
        generated
      );
      expect(environment.PNPM_CONFIG_IGNORE_SCRIPTS).toBe(expected);
    });
    it.each([
      ['10.27.0', '${SETTING}', 'onlyBuiltDependencies', ['probe']],
      ['11.29.1', 'allowBuilds${SETTING-unused}', '', { probe: true }]
    ] as const)('prevents PNPM %s from overriding a denial via %s', async (version, key, value, grants) => {
      process.env.SETTING = value;
      await expect(
        getChildEnvironmentAsync(version, {
          globalAllowBuilds: { probe: false },
          pnpmWorkspaceSettings: { [key]: grants }
        })
      ).rejects.toThrow(/interpolated build.*pnpm-config\.json/i);
    });

    it.each([
      ['11.29.1', 'probe', { allowBuilds: { probe: true } }],
      ['11.29.1', 'probe', { allowBuilds: { 'probe@1.0.0': true } }],
      ['12.8.0', 'probe@1.0.0', { allowBuilds: { probe: true } }],
      ['12.17.0', 'probe', { permissions: { probe: { build: true } } }],
      ['12.24.0', 'probe', { permissions: { rules: { probe: { build: true } } } }]
    ] as const)(
      'rejects a generated PNPM %s grant replacing a denial for %s (%j)',
      async (version, key, generated) => {
        await expect(
          getChildEnvironmentAsync(version, { globalAllowBuilds: { [key]: false } }, generated)
        ).rejects.toThrow(/probe.*denial.*rush update/);
      }
    );

    it('rechecks a configured permission denial when the generated policy uses only allowBuilds', async () => {
      await expect(
        getChildEnvironmentAsync(
          '12.24.0',
          { pnpmWorkspaceSettings: { permissions: { rules: { probe: { build: false } } } } },
          { allowBuilds: { probe: true } }
        )
      ).rejects.toThrow(/probe.*denial.*rush update/);
    });

    it.each([
      { allowBuilds: { 'probe@2.0.0': true } },
      { allowBuilds: { probe: true, 'probe@1.0.0': false } },
      { allowBuilds: { probe: false, 'probe@1.0.0': true } },
      { allowBuilds: { probe: true }, permissions: { probe: { build: false } } }
    ])('preserves disjoint or still-denied generated PNPM 12 grants: %j', async (generated) => {
      await getChildEnvironmentAsync('12.24.0', { globalAllowBuilds: { 'probe@1.0.0': false } }, generated);
    });

    it.each(['12.24.0', '12.30.1'])(
      'checks a locally included blanket grant when the generated PNPM %s policy drops a denial',
      async (version) => {
        const include = { './shared.yaml': ['dangerouslyAllowAllBuilds'] };
        FileSystem.writeFile(`${folder}/common/temp/shared.yaml`, 'dangerouslyAllowAllBuilds: true\n', {
          ensureFolderExists: true
        });
        const options = { globalAllowBuilds: { probe: false }, pnpmWorkspaceSettings: { include } };
        await getChildEnvironmentAsync(version, options, { include, allowBuilds: { probe: false } });
        await expect(getChildEnvironmentAsync(version, options, { include })).rejects.toThrow(
          /cannot enforce individual build denials with "dangerouslyAllowAllBuilds"/
        );
      }
    );

    it.each(['11.0.5', '11.0.6'])(
      'passes the ignoreScripts spelling that PNPM %s reads through child environment filtering',
      async (pnpmVersion) => {
        process.env.pnpm_config_ignore_scripts = 'true';
        const child = await getChildEnvironmentAsync(pnpmVersion);
        expect(
          child[pnpmVersion === '11.0.5' ? 'pnpm_config_ignore_scripts' : 'PNPM_CONFIG_IGNORE_SCRIPTS']
        ).toBe('true');
      }
    );

    it.each([
      ['12.14.0', ['ignoreScripts'], true, 'false', 'false'],
      ['12.15.0', ['ignoreScripts'], '${BLOCK_BUILDS}', 'false', 'true'],
      ['12.24.0', '*', true, 'false', 'true'],
      ['12.29.0', '*', false, 'true', 'true'],
      ['12.29.0', ['hoist'], true, 'false', 'false']
    ] as const)(
      'checks PNPM %s include %j for ignoreScripts=%s against environment %s',
      async (pnpmVersion, keys, ignoreScripts, override, expected) => {
        JsonFile.save(keys[0] === 'hoist' ? { hoist: false } : { ignoreScripts }, `${folder}/shared.yaml`);
        process.env.BLOCK_BUILDS = 'true';
        process.env.npm_config_ignore_scripts = override;
        const environment = await getChildEnvironmentAsync(pnpmVersion, {
          pnpmWorkspaceSettings: { include: { '../../shared.yaml': keys } }
        });
        expect(environment.PNPM_CONFIG_IGNORE_SCRIPTS).toBe(expected);
      }
    );

    // PNPM 11 and newer let an environment variable override the workspace file, so Rush reinforces
    // the suppression in the file that PNPM will read, including after a "beforeInstall" hook.
    it.each([
      ['12.30.1', {}, { ignoreScripts: true }, 'false', 'true'],
      ['11.29.1', { ignoreScripts: true }, { ignoreScripts: false }, undefined, undefined],
      ['12.30.1', {}, { include: { '../../shared.yaml': ['ignoreScripts'] } }, 'false', 'true']
    ] as const)(
      'resolves PNPM %s ignoreScripts from the generated workspace instead of %j: %j',
      async (pnpmVersion, pnpmWorkspaceSettings, generated, override, expected) => {
        JsonFile.save({ ignoreScripts: true }, `${folder}/shared.yaml`);
        if (override !== undefined) process.env.PNPM_CONFIG_IGNORE_SCRIPTS = override;
        const environment = await getChildEnvironmentAsync(pnpmVersion, { pnpmWorkspaceSettings }, generated);
        expect(environment.PNPM_CONFIG_IGNORE_SCRIPTS).toBe(expected);
      }
    );

    it('does not let an environment override disable unresolved script suppression from a config dependency', async () => {
      const pnpmWorkspaceSettings = {
        configDependencies: { policy: '1.0.0+sha512-YQ==' },
        include: { policy: ['ignoreScripts'] }
      };
      process.env.PNPM_CONFIG_IGNORE_SCRIPTS = 'false';
      await expect(getChildEnvironmentAsync('12.29.0', { pnpmWorkspaceSettings })).rejects.toThrow(
        /PNPM_CONFIG_IGNORE_SCRIPTS.*include/
      );
      process.env.PNPM_CONFIG_IGNORE_SCRIPTS = 'true';
      const environment = await getChildEnvironmentAsync('12.29.0', { pnpmWorkspaceSettings });
      expect(environment.PNPM_CONFIG_IGNORE_SCRIPTS).toBe('true');
    });
  });

  describe(InstallHelpers.ensureLocalPackageManagerAsync.name, () => {
    const packageManagerVersion: string = '8.14.0';
    const lockResourceName: string = `pnpm-${packageManagerVersion}`;
    let tempFolder: string;
    let rushConfiguration: RushConfiguration;
    let rushGlobalFolder: RushGlobalFolder;
    let toolFolder: string;
    let flagPath: string;
    let installPackageMock: jest.SpyInstance;
    let acquireLockSpy: jest.SpyInstance<Promise<LockFile>>;

    beforeEach(() => {
      tempFolder = fs.mkdtempSync(path.join(os.tmpdir(), 'rush-ensure-local-package-manager-'));
      rushConfiguration = {
        packageManager: 'pnpm',
        packageManagerToolVersion: packageManagerVersion,
        commonRushConfigFolder: `${tempFolder}/repo/common/config/rush`,
        commonTempFolder: `${tempFolder}/repo/common/temp`
      } as unknown as RushConfiguration;
      rushGlobalFolder = { nodeSpecificPath: `${tempFolder}/rush-home` } as unknown as RushGlobalFolder;
      toolFolder = `${rushGlobalFolder.nodeSpecificPath}/${lockResourceName}`;
      flagPath = `${toolFolder}/last-install.flag`;
      installPackageMock = jest
        .spyOn(Utilities, 'installPackageInDirectoryAsync')
        .mockRejectedValue(new Error('Unexpected package manager install'));
      acquireLockSpy = jest.spyOn(LockFile, 'acquireAsync');
    });

    afterEach(() => {
      installPackageMock.mockRestore();
      acquireLockSpy.mockRestore();
      fs.rmSync(tempFolder, { recursive: true, force: true });
    });

    function getLockFileNames(): string[] {
      return fs
        .readdirSync(rushGlobalFolder.nodeSpecificPath)
        .filter((name: string) => name.startsWith(lockResourceName) && name.endsWith('.lock'));
    }

    // Like a Rush process that is killed while it holds the lock: a child process takes the lock
    // and exits without releasing it.
    function leaveStaleLock(): void {
      fs.mkdirSync(rushGlobalFolder.nodeSpecificPath, { recursive: true });
      const script: string =
        `require(${JSON.stringify(require.resolve('@rushstack/node-core-library'))})` +
        `.LockFile.tryAcquire(${JSON.stringify(rushGlobalFolder.nodeSpecificPath)}, ` +
        `${JSON.stringify(lockResourceName)}) || process.exit(1);`;
      execFileSync(process.execPath, ['-e', script]);
      expect(getLockFileNames()).toHaveLength(1);
    }

    async function wasAcquiredLockDirtyAsync(): Promise<boolean> {
      expect(acquireLockSpy).toHaveBeenCalledTimes(1);
      const lock: LockFile = await acquireLockSpy.mock.results[0].value;
      return lock.dirtyWhenAcquired;
    }

    it('does not reinstall when it removes a stale lock and the last-install flag is valid', async () => {
      // Not the format that LastInstallFlag writes, so that a rewrite would show.
      const flagContents: string = JSON.stringify({ node: process.versions.node });
      await FileSystem.writeFileAsync(flagPath, flagContents, { ensureFolderExists: true });
      await FileSystem.writeFileAsync(`${toolFolder}/node_modules/.bin/pnpm`, 'the installed tool', {
        ensureFolderExists: true
      });
      leaveStaleLock();

      await InstallHelpers.ensureLocalPackageManagerAsync(rushConfiguration, rushGlobalFolder, 1, true);

      await expect(wasAcquiredLockDirtyAsync()).resolves.toBe(true);
      expect(installPackageMock).not.toHaveBeenCalled();
      await expect(FileSystem.readFileAsync(`${toolFolder}/node_modules/.bin/pnpm`)).resolves.toBe(
        'the installed tool'
      );
      await expect(FileSystem.readFileAsync(flagPath)).resolves.toBe(flagContents);
      await expect(
        FileSystem.getLinkStatisticsAsync(`${rushConfiguration.commonTempFolder}/pnpm-local`)
      ).resolves.toBeDefined();
      expect(getLockFileNames()).toEqual([]);
    });

    it.each([
      ['missing, as after an interrupted install', undefined],
      ['empty, as after an interrupted write', ''],
      ['for another Node.js version', JSON.stringify({ node: '0.0.1' })]
    ])(
      'reinstalls when the last-install flag is %s, deleting the flag before the install',
      async (description: string, flagContents: string | undefined) => {
        // What an interrupted install leaves: a partly installed folder and a stale lock.
        await FileSystem.writeFileAsync(`${toolFolder}/package.json`, '{}', { ensureFolderExists: true });
        if (flagContents !== undefined) {
          await FileSystem.writeFileAsync(flagPath, flagContents);
        }
        leaveStaleLock();
        let flagExistedDuringInstall: boolean | undefined;
        installPackageMock.mockImplementationOnce(async () => {
          flagExistedDuringInstall = await FileSystem.existsAsync(flagPath);
        });

        await InstallHelpers.ensureLocalPackageManagerAsync(rushConfiguration, rushGlobalFolder, 1, true);

        await expect(wasAcquiredLockDirtyAsync()).resolves.toBe(true);
        expect(installPackageMock).toHaveBeenCalledTimes(1);
        expect(installPackageMock.mock.calls[0][0]).toMatchObject({
          directory: toolFolder,
          packageName: 'pnpm',
          version: packageManagerVersion
        });
        expect(flagExistedDuringInstall).toBe(false);
        await expect(JsonFile.loadAsync(flagPath)).resolves.toEqual({ node: process.versions.node });
        await expect(
          FileSystem.getLinkStatisticsAsync(`${rushConfiguration.commonTempFolder}/pnpm-local`)
        ).resolves.toBeDefined();
        expect(getLockFileNames()).toEqual([]);
      }
    );

    it('leaves no last-install flag when the install fails', async () => {
      await FileSystem.writeFileAsync(flagPath, JSON.stringify({ node: '0.0.1' }), {
        ensureFolderExists: true
      });
      installPackageMock.mockRejectedValueOnce(new Error('npm error code E401'));

      await expect(
        InstallHelpers.ensureLocalPackageManagerAsync(rushConfiguration, rushGlobalFolder, 1, true)
      ).rejects.toThrow('npm error code E401');

      await expect(FileSystem.existsAsync(flagPath)).resolves.toBe(false);
    });

    it('releases the package manager lock when the install fails, so the same process can retry', async () => {
      installPackageMock
        .mockRejectedValueOnce(new Error('npm error code E401'))
        .mockResolvedValueOnce(undefined);

      await expect(
        InstallHelpers.ensureLocalPackageManagerAsync(rushConfiguration, rushGlobalFolder, 1, true)
      ).rejects.toThrow('npm error code E401');

      // A Rush daemon calls this again in the same process. If the failed call still held the lock,
      // tryAcquire would return undefined here and the retry below would wait forever.
      const lockAfterFailure: LockFile | undefined = LockFile.tryAcquire(
        rushGlobalFolder.nodeSpecificPath,
        lockResourceName
      );
      expect(lockAfterFailure).toBeDefined();
      lockAfterFailure?.release();

      await InstallHelpers.ensureLocalPackageManagerAsync(rushConfiguration, rushGlobalFolder, 1, true);

      expect(installPackageMock).toHaveBeenCalledTimes(2);
      await expect(
        FileSystem.getLinkStatisticsAsync(`${rushConfiguration.commonTempFolder}/pnpm-local`)
      ).resolves.toBeDefined();
      const lockAfterSuccess: LockFile | undefined = LockFile.tryAcquire(
        rushGlobalFolder.nodeSpecificPath,
        lockResourceName
      );
      expect(lockAfterSuccess).toBeDefined();
      lockAfterSuccess?.release();
    });
  });

  describe(InstallHelpers.generateCommonPackageJsonAsync.name, () => {
    let mockJsonFileSaveAsync: jest.SpyInstance;
    let terminal: Terminal;
    let terminalProvider: StringBufferTerminalProvider;

    beforeAll(() => {
      mockJsonFileSaveAsync = jest.spyOn(JsonFile, 'saveAsync').mockImplementation(async () => true);
    });

    beforeEach(() => {
      terminalProvider = new StringBufferTerminalProvider();
      terminal = new Terminal(terminalProvider);
    });

    afterEach(() => {
      expect(
        terminalProvider.getAllOutputAsChunks({
          normalizeSpecialCharacters: true,
          asLines: true
        })
      ).toMatchSnapshot('Terminal Output');
      mockJsonFileSaveAsync.mockClear();
    });

    it('generates correct package json with pnpm configurations', async () => {
      const RUSH_JSON_FILENAME: string = `${__dirname}/pnpmConfig/rush.json`;
      const rushConfiguration: RushConfiguration =
        RushConfiguration.loadFromConfigurationFile(RUSH_JSON_FILENAME);
      const pnpmSettings = InstallHelpers.resolvePnpmSettings(
        rushConfiguration,
        rushConfiguration.defaultSubspace,
        terminal
      );
      await InstallHelpers.generateCommonPackageJsonAsync(
        rushConfiguration.defaultSubspace,
        undefined,
        pnpmSettings
      );
      const packageJson: IPackageJson = JSON.parse(
        JsonFile.stringify(mockJsonFileSaveAsync.mock.calls[0][0], { ignoreUndefinedValues: true })
      );
      expect(packageJson).toEqual(
        expect.objectContaining({
          pnpm: {
            overrides: {
              foo: '^2.0.0', // <-- unsupportedPackageJsonSettings.pnpm.override.foo
              quux: 'npm:@myorg/quux@^1.0.0',
              'bar@^2.1.0': '3.0.0',
              'qar@1>zoo': '2'
            },
            // For pnpm < 11 all of these settings are still written into the package.json "pnpm" field.
            packageExtensions: {
              'react-redux': {
                peerDependencies: {
                  'react-dom': '*'
                }
              }
            },
            peerDependencyRules: {
              allowedVersions: {
                react: '18'
              },
              ignoreMissing: ['@babel/core']
            },
            allowedDeprecatedVersions: {
              request: '*'
            },
            patchedDependencies: {
              'lodash@4.17.21': 'patches/lodash@4.17.21.patch'
            },
            neverBuiltDependencies: ['fsevents', 'level'],
            onlyBuiltDependencies: ['esbuild', 'playwright'],
            pnpmFutureFeature: true
          }
        })
      );
      expect(packageJson).toMatchSnapshot();
    });

    it('does not generate a "pnpm" field for pnpm 11 (all settings belong in pnpm-workspace.yaml)', async () => {
      const RUSH_JSON_FILENAME: string = `${__dirname}/pnpmConfigPnpm11/rush.json`;
      const rushConfiguration: RushConfiguration =
        RushConfiguration.loadFromConfigurationFile(RUSH_JSON_FILENAME);
      const pnpmSettings = InstallHelpers.resolvePnpmSettings(
        rushConfiguration,
        rushConfiguration.defaultSubspace,
        terminal
      );
      await InstallHelpers.generateCommonPackageJsonAsync(
        rushConfiguration.defaultSubspace,
        undefined,
        pnpmSettings
      );
      const packageJson: IPackageJson = JSON.parse(
        JsonFile.stringify(mockJsonFileSaveAsync.mock.calls[0][0], { ignoreUndefinedValues: true })
      );
      // For pnpm >= 11 the "pnpm" field is not generated at all; every setting is written to
      // common/temp/pnpm-workspace.yaml instead.
      expect(packageJson).not.toHaveProperty('pnpm');

      // ...and the relocated settings are instead placed on the generated pnpm-workspace.yaml file.
      const workspaceFile: PnpmWorkspaceFile | undefined =
        TestUtilities.stripAnnotations(pnpmSettings)?.workspaceFile;
      expect(workspaceFile?.ignoredOptionalDependencies).toEqual(['fsevents']);
      expect(workspaceFile?.trustPolicy).toEqual('no-downgrade');
      expect(workspaceFile?.trustPolicyExclude).toEqual(['chokidar@4.0.3']);
      expect(workspaceFile?.trustPolicyIgnoreAfter).toEqual(1440);

      // The subspaces feature is not enabled in this repo, so no global pnpmfile is emitted.
      expect(workspaceFile?.globalPnpmfile).toBeUndefined();
    });

    it('emits the subspace global pnpmfile path via pnpm-workspace.yaml for pnpm 11', async () => {
      const RUSH_JSON_FILENAME: string = `${__dirname}/pnpmConfigPnpm11Subspaces/rush.json`;
      const rushConfiguration: RushConfiguration =
        RushConfiguration.loadFromConfigurationFile(RUSH_JSON_FILENAME);
      const pnpmSettings = InstallHelpers.resolvePnpmSettings(
        rushConfiguration,
        rushConfiguration.defaultSubspace,
        terminal
      );

      // pnpm 11+ only reads auth/registry settings from .npmrc, so the "global-pnpmfile=" line in
      // the generated .npmrc is ignored; the path must be emitted via pnpm-workspace.yaml instead,
      // otherwise cross-subspace "workspace:*" dependencies fail with
      // ERR_PNPM_WORKSPACE_PKG_NOT_FOUND.
      const workspaceFile: PnpmWorkspaceFile | undefined =
        TestUtilities.stripAnnotations(pnpmSettings)?.workspaceFile;
      expect(workspaceFile?.globalPnpmfile).toEqual(
        `${rushConfiguration.defaultSubspace.getSubspaceTempFolderPath()}/global-pnpmfile.cjs`
      );
    });

    it('does not emit the global pnpmfile via pnpm-workspace.yaml for pnpm < 11', async () => {
      const RUSH_JSON_FILENAME: string = `${__dirname}/repoWithSubspaces/rush.json`;
      const rushConfiguration: RushConfiguration =
        RushConfiguration.loadFromConfigurationFile(RUSH_JSON_FILENAME);
      const pnpmSettings = InstallHelpers.resolvePnpmSettings(
        rushConfiguration,
        rushConfiguration.defaultSubspace,
        terminal
      );

      // For pnpm 10 and earlier the global pnpmfile stays wired up via the generated .npmrc
      // (see BaseInstallManager); the workspace file must not carry it.
      const workspaceFile: PnpmWorkspaceFile | undefined =
        TestUtilities.stripAnnotations(pnpmSettings)?.workspaceFile;
      expect(workspaceFile?.globalPnpmfile).toBeUndefined();
    });
  });

  describe(InstallHelpers.resolvePnpmSettings.name, () => {
    it('does not activate workspace or build settings in the generated pnpm-config template', async () => {
      const tempFolder: string = fs.mkdtempSync(path.join(os.tmpdir(), 'rush-pnpm-config-template-'));
      try {
        const sourcePath: string = path.resolve(
          __dirname,
          '../../../assets/rush-init/common/config/rush/pnpm-config.json'
        );
        const destinationPath: string = path.join(tempFolder, 'pnpm-config.json');
        await copyTemplateFileAsync(sourcePath, destinationPath, true);
        const generatedConfig: Record<string, unknown> = JsonFile.load(destinationPath);
        expect(generatedConfig.pnpmWorkspaceSettings).toBeUndefined();
        // Even an empty legacy list is a setting: PNPM 10 then runs every build script and rejects any approvals
        expect(generatedConfig.globalNeverBuiltDependencies).toBeUndefined();
        expect(generatedConfig.globalOnlyBuiltDependencies).toBeUndefined();
        expect(generatedConfig.globalAllowBuilds).toBeUndefined();
      } finally {
        fs.rmSync(tempFolder, { recursive: true, force: true });
      }
    });

    it.each(['9.15.9', '10.5.0', '10.34.9'])(
      'accepts empty workspace settings in legacy PNPM %s installs',
      (version: string) => {
        const rushConfiguration: RushConfiguration = RushConfiguration.loadFromConfigurationFile(
          `${__dirname}/pnpmWorkspaceSettings/rush.json`
        );
        Object.defineProperty(rushConfiguration, 'packageManagerToolVersion', { value: version });
        Object.defineProperty(rushConfiguration.pnpmOptions, 'useWorkspaces', { value: false });
        const { pnpmOptions } = getEffectivePnpmOptions(rushConfiguration.defaultSubspace, rushConfiguration);
        Object.defineProperty(pnpmOptions, 'pnpmWorkspaceSettings', { value: {} });
        const provider: StringBufferTerminalProvider = new StringBufferTerminalProvider();
        const resolved = InstallHelpers.resolvePnpmSettings(
          rushConfiguration,
          rushConfiguration.defaultSubspace,
          new Terminal(provider)
        );
        expect(resolved?.workspaceFile.additionalSettings).toBeUndefined();
        expect(provider.getWarningOutput()).not.toContain('pnpmWorkspaceSettings');
      }
    );

    it.each(['11.29.0', '12.24.0'])(
      'warns about ignored safety settings with PNPM %s unless migrated',
      (version: string) => {
        const rushConfiguration: RushConfiguration = RushConfiguration.loadFromConfigurationFile(
          `${__dirname}/pnpmWorkspaceSettings/rush.json`
        );
        Object.defineProperty(rushConfiguration, 'packageManagerToolVersion', { value: version });
        const settingNamesSpy = jest
          .spyOn(npmrcUtilities, 'getNpmrcSettingNames')
          .mockReturnValue(new Set(['ignore-scripts', 'verify-store-integrity', 'block-exotic-subdeps']));
        try {
          const provider: StringBufferTerminalProvider = new StringBufferTerminalProvider();
          InstallHelpers.resolvePnpmSettings(
            rushConfiguration,
            rushConfiguration.defaultSubspace,
            new Terminal(provider)
          );
          expect(provider.getWarningOutput()).toContain(
            '"block-exotic-subdeps", "ignore-scripts", "verify-store-integrity"'
          );

          const { pnpmOptions } = getEffectivePnpmOptions(
            rushConfiguration.defaultSubspace,
            rushConfiguration
          );
          Object.defineProperty(pnpmOptions, 'pnpmWorkspaceSettings', {
            value: { ignoreScripts: true, verifyStoreIntegrity: true, blockExoticSubdeps: true }
          });
          const migratedProvider: StringBufferTerminalProvider = new StringBufferTerminalProvider();
          InstallHelpers.resolvePnpmSettings(
            rushConfiguration,
            rushConfiguration.defaultSubspace,
            new Terminal(migratedProvider)
          );
          expect(migratedProvider.getWarningOutput()).not.toContain('ignores these .npmrc settings');
        } finally {
          settingNamesSpy.mockRestore();
        }
      }
    );

    it('preserves ignored builds alongside explicit approvals for PNPM 10', () => {
      const rushConfiguration: RushConfiguration = RushConfiguration.loadFromConfigurationFile(
        `${__dirname}/pnpmWorkspaceSettings/rush.json`
      );
      Object.defineProperty(rushConfiguration, 'packageManagerToolVersion', { value: '10.27.0' });
      const pnpmOptions: PnpmOptionsConfiguration = PnpmOptionsConfiguration.loadFromJsonObject(
        {
          globalOnlyBuiltDependencies: ['esbuild'],
          pnpmWorkspaceSettings: { ignoredBuiltDependencies: ['fsevents'] }
        },
        rushConfiguration.commonTempFolder
      );
      const subspace: Subspace = rushConfiguration.defaultSubspace;
      jest.spyOn(subspace, 'getPnpmOptions').mockReturnValueOnce(pnpmOptions);
      const resolved = InstallHelpers.resolvePnpmSettings(
        rushConfiguration,
        subspace,
        new Terminal(new StringBufferTerminalProvider())
      );
      expect(resolved?.packageJsonPnpmSection?.onlyBuiltDependencies).toEqual(['esbuild']);
      expect(resolved?.workspaceFile.additionalSettings?.ignoredBuiltDependencies).toEqual(['fsevents']);
    });

    function resolveWithBuildSettings(
      version: string,
      pnpmConfigJson: Record<string, unknown>,
      useWorkspaces: boolean = true
    ): { resolved: IResolvedPnpmSettings; warnings: string } {
      const rushConfiguration: RushConfiguration = RushConfiguration.loadFromConfigurationFile(
        `${__dirname}/pnpmWorkspaceSettings/rush.json`
      );
      Object.defineProperty(rushConfiguration, 'packageManagerToolVersion', { value: version });
      Object.defineProperty(rushConfiguration.pnpmOptions, 'useWorkspaces', { value: useWorkspaces });
      const pnpmOptions: PnpmOptionsConfiguration = PnpmOptionsConfiguration.loadFromJsonObject(
        pnpmConfigJson,
        rushConfiguration.commonTempFolder
      );
      const subspace: Subspace = rushConfiguration.defaultSubspace;
      jest.spyOn(subspace, 'getPnpmOptions').mockReturnValue(pnpmOptions);
      const provider: StringBufferTerminalProvider = new StringBufferTerminalProvider();
      const resolved: IResolvedPnpmSettings | undefined = InstallHelpers.resolvePnpmSettings(
        rushConfiguration,
        subspace,
        new Terminal(provider)
      );
      if (!resolved) {
        throw new Error('Expected the PNPM settings to be resolved');
      }
      return { resolved, warnings: provider.getWarningOutput() };
    }

    it.each(['10.26.0', '10.27.0', '11.29.0', '12.24.0'])(
      'writes globalAllowBuilds to pnpm-workspace.yaml for PNPM %s',
      (version: string) => {
        const { resolved, warnings } = resolveWithBuildSettings(version, {
          globalAllowBuilds: { esbuild: true, fsevents: false }
        });

        expect(resolved.workspaceFile.allowBuilds).toEqual({ esbuild: true, fsevents: false });
        expect(resolved.packageJsonPnpmSection?.onlyBuiltDependencies).toBeUndefined();
        expect(resolved.packageJsonPnpmSection?.neverBuiltDependencies).toBeUndefined();
        expect(warnings).not.toContain('globalAllowBuilds');
      }
    );

    it.each(['11.29.1', '12.24.0'])('loads old rush init approvals on PNPM %s', (version) => {
      const { resolved, warnings } = resolveWithBuildSettings(version, {
        globalNeverBuiltDependencies: [],
        globalAllowBuilds: { probe: true, other: false }
      });
      expect(resolved.workspaceFile.allowBuilds).toEqual({ probe: true, other: false });
      expect(warnings).not.toContain('globalNeverBuiltDependencies');
    });

    it.each(['10.26.0', '10.27.0'])(
      'does not emit an empty PNPM %s denylist alongside globalAllowBuilds',
      (version) => {
        expect(() =>
          resolveWithBuildSettings(version, {
            globalNeverBuiltDependencies: [],
            globalAllowBuilds: { probe: false }
          })
        ).toThrow(/globalNeverBuiltDependencies.*globalAllowBuilds/);
      }
    );

    it.each(['10.1.0', '10.25.0'])(
      'keeps an empty denylist on PNPM %s, which ignores globalAllowBuilds with a warning',
      (version) => {
        const { resolved, warnings } = resolveWithBuildSettings(version, {
          globalNeverBuiltDependencies: [],
          globalAllowBuilds: { probe: true }
        });
        expect(resolved.packageJsonPnpmSection?.neverBuiltDependencies).toEqual([]);
        expect(resolved.workspaceFile.allowBuilds).toBeUndefined();
        expect(warnings).toContain('upgrade to pnpm 10.26.0 or newer');
      }
    );

    it('rejects globalAllowBuilds without useWorkspaces, where Rush does not generate pnpm-workspace.yaml', () => {
      expect(() =>
        resolveWithBuildSettings('10.27.0', { globalAllowBuilds: { esbuild: true } }, false)
      ).toThrow(
        /"globalAllowBuilds".*requires "useWorkspaces": true.*"globalOnlyBuiltDependencies".*only listed packages/
      );
    });

    it('still accepts the legacy build lists without useWorkspaces', () => {
      const { resolved } = resolveWithBuildSettings(
        '10.27.0',
        { globalOnlyBuiltDependencies: ['esbuild'] },
        false
      );

      expect(resolved.packageJsonPnpmSection?.onlyBuiltDependencies).toEqual(['esbuild']);
    });

    it('only warns about globalAllowBuilds before PNPM 10.26, whether or not useWorkspaces is enabled', () => {
      const { warnings } = resolveWithBuildSettings(
        '10.25.0',
        { globalAllowBuilds: { esbuild: true } },
        false
      );

      expect(warnings).toContain('upgrade to pnpm 10.26.0 or newer');
    });

    it('ignores globalAllowBuilds with a warning before PNPM 10.26', () => {
      const { resolved, warnings } = resolveWithBuildSettings('10.25.0', {
        globalAllowBuilds: { esbuild: true }
      });

      expect(resolved.workspaceFile.allowBuilds).toBeUndefined();
      expect(warnings).toContain('"globalAllowBuilds"');
      expect(warnings).toContain('upgrade to pnpm 10.26.0 or newer');
    });

    it.each(['10.1.0', '10.27.0'])(
      'keeps the legacy build lists in package.json for PNPM %s',
      (version: string) => {
        const { resolved } = resolveWithBuildSettings(version, {
          globalOnlyBuiltDependencies: ['esbuild'],
          globalNeverBuiltDependencies: ['fsevents']
        });

        expect(resolved.packageJsonPnpmSection?.onlyBuiltDependencies).toEqual(['esbuild']);
        expect(resolved.packageJsonPnpmSection?.neverBuiltDependencies).toEqual(['fsevents']);
        expect(resolved.workspaceFile.allowBuilds).toBeUndefined();
      }
    );

    it.each(['11.29.0', '12.24.0'])(
      'maps the legacy build lists to allowBuilds for PNPM %s',
      (version: string) => {
        const { resolved } = resolveWithBuildSettings(version, {
          globalOnlyBuiltDependencies: ['esbuild'],
          globalNeverBuiltDependencies: ['fsevents']
        });

        expect(resolved.workspaceFile.allowBuilds).toEqual({ esbuild: true, fsevents: false });
        expect(resolved.packageJsonPnpmSection).toBeUndefined();
      }
    );

    it.each([
      ['10.26.0', 'probe@1.2.3', 'probe'],
      ['10.27.0', '@scope/probe', '@scope/probe@1.2.3 || 2.0.0'],
      ['10.34.9', 'probe@file:../../probe.tgz', 'probe'],
      ['10.34.10', 'probe@file:../../pkg(team@work)', 'probe@file:../../pkg'],
      ['10.34.10', 'probe@file:../../pkg(other)', 'probe@file:../../pkg(test)'],
      ['10.34.10', 'probe@file:../../probe.tgz(test)', 'probe@file:../../probe.tgz'],
      ['10.34.10', 'probe@file:pkg(test).tgz(patch_hash=abc)(react@18.2.0)', 'probe@file:pkg(test).tgz'],
      ['10.34.10', 'probe@file:pkg(test)(@scope/peer@1.0.0(react@18.2.0))', 'probe@file:pkg(test)']
    ])('rejects overlapping globalAllowBuilds on PNPM %s: %s and %s', (version, approved, denied) => {
      expect(() =>
        resolveWithBuildSettings(version, { globalAllowBuilds: { [denied]: false, [approved]: true } })
      ).toThrow(`"${approved}" conflicts with "${denied}"`);
    });

    it.each(['pkg(test).tgz', 'pkg(test)/dir', 'pkg(team@work)(test)/'])(
      'preserves disjoint PNPM 10 paths containing non-terminal parentheses: %s',
      (file) => {
        const globalAllowBuilds = {
          [`probe@file:../../${file}`]: false,
          [`probe@file:../../${file.replace('test', 'other')}`]: true
        };
        const { resolved } = resolveWithBuildSettings('10.34.10', { globalAllowBuilds });
        expect(resolved.workspaceFile.allowBuilds).toEqual(globalAllowBuilds);
      }
    );

    it.each(['pkg', 'pKg'])('treats "%s" as a named registry only before PNPM 12.5', (alias) => {
      const approval = `probe@${alias}:1.2.3`;
      expect(InstallHelpers.doBuildSelectorsOverlap(approval, 'probe@1.2.3', '12.4.0')).toBe(true);
      expect(InstallHelpers.doBuildSelectorsOverlap(approval, 'probe@1.2.3', '12.5.0')).toBe(false);
    });

    it.each(['10.27.0', '11.29.0', '12.24.0'])('preserves compatible version rules on PNPM %s', (version) => {
      const globalAllowBuilds = {
        [version === '10.27.0' ? 'probe@2.0.0' : 'probe']: true,
        'probe@1.2.3': false
      };
      const { resolved } = resolveWithBuildSettings(version, { globalAllowBuilds });
      expect(resolved.workspaceFile.allowBuilds).toEqual(globalAllowBuilds);
    });

    it('rejects allowing a package that ignoredBuiltDependencies ignores for PNPM 10.26 and newer', () => {
      // PNPM 10 does not report the conflict itself: it lists the package in both onlyBuiltDependencies
      // and ignoredBuiltDependencies
      expect(() =>
        resolveWithBuildSettings('10.27.0', {
          globalAllowBuilds: { esbuild: true, fsevents: false },
          pnpmWorkspaceSettings: { ignoredBuiltDependencies: ['esbuild', 'fsevents'] }
        })
      ).toThrow(/allows build scripts for "esbuild".*ignoredBuiltDependencies/);
    });

    it.each([
      ['10.12.1', 'esbuild', 'esbuild'],
      ['10.19.0', 'probe@1.0.0', 'probe'],
      ['10.27.0', '@scope/probe@1.0.0 || 2.0.0', '@scope/probe@2.0.0'],
      ['10.34.9', 'probe@file:../../probe.tgz', 'probe']
    ])('rejects overlapping legacy build lists on PNPM %s: %s and %s', (version, approved, denied) => {
      expect(() =>
        resolveWithBuildSettings(version, {
          globalOnlyBuiltDependencies: [approved],
          pnpmWorkspaceSettings: { ignoredBuiltDependencies: [denied] }
        })
      ).toThrow(/globalOnlyBuiltDependencies.*ignoredBuiltDependencies/);
    });

    it('ignores versioned legacy approvals that PNPM 10.12 does not apply', () => {
      const { resolved } = resolveWithBuildSettings('10.12.1', {
        globalOnlyBuiltDependencies: ['probe@1.0.0'],
        pnpmWorkspaceSettings: { ignoredBuiltDependencies: ['probe'] }
      });
      expect(resolved.packageJsonPnpmSection?.onlyBuiltDependencies).toEqual(['probe@1.0.0']);
    });

    it('keeps disjoint versions in the legacy PNPM 10 build lists', () => {
      const { resolved } = resolveWithBuildSettings('10.27.0', {
        globalOnlyBuiltDependencies: ['probe@2.0.0'],
        pnpmWorkspaceSettings: { ignoredBuiltDependencies: ['probe@1.0.0'] }
      });
      expect(resolved.packageJsonPnpmSection?.onlyBuiltDependencies).toEqual(['probe@2.0.0']);
      expect(resolved.workspaceFile.additionalSettings?.ignoredBuiltDependencies).toEqual(['probe@1.0.0']);
    });

    it.each([{ onlyBuiltDependencies: ['probe@file:../../probe.tgz'] }, { allowBuilds: { probe: true } }])(
      'checks PNPM 10 package.json grants against workspace denials (%j)',
      (pnpm) => {
        const extra = { unsupportedPackageJsonSettings: { pnpm } };
        expect(() =>
          resolveWithBuildSettings('10.34.9', {
            ...extra,
            pnpmWorkspaceSettings: { ignoredBuiltDependencies: ['probe'] }
          })
        ).toThrow(/unsupportedPackageJsonSettings.*ignoredBuiltDependencies/);
        expect(() =>
          resolveWithBuildSettings('10.34.9', {
            ...extra,
            pnpmWorkspaceSettings: { ignoredBuiltDependencies: ['other'] }
          })
        ).not.toThrow();
      }
    );

    it.each([{ globalAllowBuilds: { probe: false } }, { globalOnlyBuiltDependencies: ['other'] }])(
      'does not let the package.json override replace a PNPM 10 policy (%j)',
      (policy) => {
        const settings = {
          ...policy,
          unsupportedPackageJsonSettings: { pnpm: { onlyBuiltDependencies: ['probe'] } }
        };
        expect(() => resolveWithBuildSettings('10.27.0', settings)).toThrow(/unsupportedPackageJsonSettings/);
        expect(() => resolveWithBuildSettings('11.29.0', settings)).not.toThrow();
      }
    );

    it('does not treat a PNPM 10 denylist as an allowlist for ignored packages', () => {
      expect(() =>
        resolveWithBuildSettings('10.27.0', {
          globalNeverBuiltDependencies: ['other'],
          pnpmWorkspaceSettings: { ignoredBuiltDependencies: ['probe'] }
        })
      ).toThrow(/globalNeverBuiltDependencies.*probe/);
    });

    it('also checks manifest denials without blocking a disjoint PNPM 10 list', () => {
      const extra = { unsupportedPackageJsonSettings: { pnpm: { ignoredBuiltDependencies: ['probe'] } } };
      expect(() =>
        resolveWithBuildSettings('10.27.0', { ...extra, globalOnlyBuiltDependencies: ['other'] })
      ).not.toThrow();
      expect(() =>
        resolveWithBuildSettings('10.27.0', { ...extra, globalOnlyBuiltDependencies: ['probe'] })
      ).toThrow(/globalOnlyBuiltDependencies.*unsupportedPackageJsonSettings.pnpm.ignoredBuiltDependencies/);
    });

    it.each([
      ['a version union', 'nx@21.6.4 || 21.6.5', 'nx'],
      ['a scoped package version', '@nx/nx-win32-x64-msvc@21.6.4', '@nx/nx-win32-x64-msvc'],
      ['a dependency path', 'rush-probe-build@file:../../probe.tgz', 'rush-probe-build'],
      ['a name whose version is ignored', 'nx', 'nx@21.6.5']
    ])(
      'rejects allowing a package by %s that ignoredBuiltDependencies ignores',
      (description: string, allowedKey: string, ignoredEntry: string) => {
        // PNPM 10 builds a package that a selector allows, even when ignoredBuiltDependencies lists it
        expect(() =>
          resolveWithBuildSettings('10.27.0', {
            globalAllowBuilds: { [allowedKey]: true },
            pnpmWorkspaceSettings: { ignoredBuiltDependencies: [ignoredEntry] }
          })
        ).toThrow(`allows build scripts for "${allowedKey}"`);
      }
    );

    it('accepts allowing a version that ignoredBuiltDependencies does not ignore', () => {
      const globalAllowBuilds: Record<string, boolean> = {
        'nx@21.6.4': true,
        '@nx/nx-win32-x64-msvc@21.6.4 || 21.6.6': true
      };
      const { resolved } = resolveWithBuildSettings('10.27.0', {
        globalAllowBuilds,
        pnpmWorkspaceSettings: { ignoredBuiltDependencies: ['nx@21.6.5', '@nx/nx-win32-x64-msvc@21.6.5'] }
      });

      expect(resolved.workspaceFile.allowBuilds).toEqual(globalAllowBuilds);
    });

    it('accepts ignoredBuiltDependencies that agrees with globalAllowBuilds for PNPM 10.26 and newer', () => {
      const { resolved } = resolveWithBuildSettings('10.27.0', {
        globalAllowBuilds: { esbuild: true, fsevents: false },
        pnpmWorkspaceSettings: { ignoredBuiltDependencies: ['fsevents'] }
      });

      expect(resolved.workspaceFile.allowBuilds).toEqual({ esbuild: true, fsevents: false });
      expect(resolved.workspaceFile.additionalSettings?.ignoredBuiltDependencies).toEqual(['fsevents']);
    });

    it.each(['11.19.0', '12.24.0'])(
      'directs ignoredBuiltDependencies to globalAllowBuilds for PNPM %s',
      (version: string) => {
        const rushConfiguration: RushConfiguration = RushConfiguration.loadFromConfigurationFile(
          `${__dirname}/pnpmWorkspaceSettings/rush.json`
        );
        Object.defineProperty(rushConfiguration, 'packageManagerToolVersion', { value: version });
        const { pnpmOptions } = getEffectivePnpmOptions(rushConfiguration.defaultSubspace, rushConfiguration);
        Object.defineProperty(pnpmOptions, 'pnpmWorkspaceSettings', {
          value: { ignoredBuiltDependencies: ['fsevents'] }
        });
        expect(() =>
          InstallHelpers.resolvePnpmSettings(
            rushConfiguration,
            rushConfiguration.defaultSubspace,
            new Terminal(new StringBufferTerminalProvider())
          )
        ).toThrow(/"ignoredBuiltDependencies".*false in "globalAllowBuilds"/);
      }
    );

    it.each([
      // PNPM 12.15 and 12.24 coerce "TRUE"/"on" and "false"/"off" where 10.27 and 11.19
      // leave a shared lockfile. The packageLock alias also accepts "false" in PNPM 11.19.
      [{ gitBranchLockfile: 'true' }, 'must be a JSON boolean'],
      [{ gitBranchLockfile: 'TRUE' }, 'must be a JSON boolean'],
      [{ gitBranchLockfile: 'on' }, 'must be a JSON boolean'],
      [{ gitBranchLockfile: 'false' }, 'must be a JSON boolean'],
      [{ sharedWorkspaceLockfile: 'false' }, 'must be a JSON boolean'],
      [{ sharedWorkspaceLockfile: 'off' }, 'must be a JSON boolean'],
      [{ sharedWorkspaceLockfile: 1 }, 'must be a JSON boolean'],
      [{ lockfile: 'false' }, 'must be a JSON boolean or a lockfile options object'],
      [{ lockfile: 'off' }, 'must be a JSON boolean or a lockfile options object'],
      [{ lockfile: null }, 'must be a JSON boolean or a lockfile options object'],
      [{ lockfile: [] }, 'must be a JSON boolean or a lockfile options object'],
      [{ packageLock: 'false' }, 'must be a JSON boolean'],
      [{ mergeGitBranchLockfiles: 'TRUE' }, 'must be a JSON boolean'],
      [{ lockfile: false }, 'cannot disable the shared PNPM lockfile'],
      [{ packageLock: false }, 'cannot disable the shared PNPM lockfile'],
      [{ sharedWorkspaceLockfile: false }, 'cannot disable the shared PNPM lockfile'],
      [{ gitBranchLockfile: true }, 'Rush only synchronizes pnpm-lock.yaml'],
      [{ mergeGitBranchLockfiles: true }, 'Rush only synchronizes pnpm-lock.yaml'],
      [{ mergeGitBranchLockfilesBranchPattern: 'feature' }, 'Rush only synchronizes pnpm-lock.yaml'],
      [{ mergeGitBranchLockfilesBranchPattern: ['main'] }, 'Rush only synchronizes pnpm-lock.yaml'],
      [{ lockfile: { format: 'v13' } }, 'Rush cannot read the PNPM v13 lockfile format'],
      [{ lockfileDir: 'other' }, 'must point to the PNPM workspace root']
    ])('rejects workspace settings that violate the shared lockfile invariant: %j', (settings, message) => {
      const rushConfiguration: RushConfiguration = RushConfiguration.loadFromConfigurationFile(
        `${__dirname}/pnpmWorkspaceSettings/rush.json`
      );
      const { pnpmOptions } = getEffectivePnpmOptions(rushConfiguration.defaultSubspace, rushConfiguration);
      Object.defineProperty(pnpmOptions, 'pnpmWorkspaceSettings', { value: settings });
      expect(() =>
        InstallHelpers.resolvePnpmSettings(
          rushConfiguration,
          rushConfiguration.defaultSubspace,
          new Terminal(new StringBufferTerminalProvider())
        )
      ).toThrow(message);
    });

    it.each([
      { lockfile: true, packageLock: true, sharedWorkspaceLockfile: true, lockfileDir: '.' },
      { lockfile: true, packageLock: false },
      { gitBranchLockfile: false, mergeGitBranchLockfiles: false, mergeGitBranchLockfilesBranchPattern: [] },
      { lockfile: { format: 'v9' } },
      { lockfile: { includeResolutionSettings: true } }
    ])('allows workspace settings that preserve the shared lockfile', (settings) => {
      const rushConfiguration: RushConfiguration = RushConfiguration.loadFromConfigurationFile(
        `${__dirname}/pnpmWorkspaceSettings/rush.json`
      );
      const { pnpmOptions } = getEffectivePnpmOptions(rushConfiguration.defaultSubspace, rushConfiguration);
      Object.defineProperty(pnpmOptions, 'pnpmWorkspaceSettings', { value: settings });
      const resolved = InstallHelpers.resolvePnpmSettings(
        rushConfiguration,
        rushConfiguration.defaultSubspace,
        new Terminal(new StringBufferTerminalProvider())
      );
      expect(resolved?.workspaceFile.additionalSettings).toEqual(settings);
    });

    it.each([
      // PNPM 12.10 added a lockfile settings section, which turns the lockfile on.
      { pnpmVersion: '12.10.0', lockfile: {}, accepted: true },
      { pnpmVersion: '12.24.0', lockfile: { format: 'v9' }, accepted: true },
      // PNPM 11 ignores the section, and earlier PNPM 12 versions cannot read it.
      { pnpmVersion: '11.29.0', lockfile: { format: 'v9' }, accepted: false },
      { pnpmVersion: '12.9.1', lockfile: {}, accepted: false }
    ])(
      'checks whether a lockfile section overrides packageLock=false on PNPM $pnpmVersion',
      ({ pnpmVersion, lockfile, accepted }) => {
        const rushConfiguration: RushConfiguration = RushConfiguration.loadFromConfigurationFile(
          `${__dirname}/pnpmWorkspaceSettings/rush.json`
        );
        Object.defineProperty(rushConfiguration, 'packageManagerToolVersion', { value: pnpmVersion });
        const { pnpmOptions } = getEffectivePnpmOptions(rushConfiguration.defaultSubspace, rushConfiguration);
        Object.defineProperty(pnpmOptions, 'pnpmWorkspaceSettings', {
          value: { lockfile, packageLock: false }
        });
        const resolve = (): unknown =>
          InstallHelpers.resolvePnpmSettings(
            rushConfiguration,
            rushConfiguration.defaultSubspace,
            new Terminal(new StringBufferTerminalProvider())
          );
        if (accepted) {
          expect(resolve).not.toThrow();
        } else {
          expect(resolve).toThrow('The "packageLock" setting');
        }
      }
    );

    it('leaves lockfile.format to PNPM versions before the v13 opt-in was introduced', () => {
      const rushConfiguration: RushConfiguration = RushConfiguration.loadFromConfigurationFile(
        `${__dirname}/pnpmWorkspaceSettings/rush.json`
      );
      Object.defineProperty(rushConfiguration, 'packageManagerToolVersion', { value: '11.19.0' });
      const { pnpmOptions } = getEffectivePnpmOptions(rushConfiguration.defaultSubspace, rushConfiguration);
      Object.defineProperty(pnpmOptions, 'pnpmWorkspaceSettings', { value: { lockfile: { format: 'v13' } } });
      const resolved = InstallHelpers.resolvePnpmSettings(
        rushConfiguration,
        rushConfiguration.defaultSubspace,
        new Terminal(new StringBufferTerminalProvider())
      );
      expect(resolved?.workspaceFile.additionalSettings?.lockfile).toEqual({ format: 'v13' });
    });

    it('checks the effective subspace settings against that subspace workspace root', () => {
      const rushConfiguration: RushConfiguration = RushConfiguration.loadFromConfigurationFile(
        `${__dirname}/repoWithSubspacesCommonCatalogs/rush.json`
      );
      Object.defineProperty(rushConfiguration, 'packageManagerToolVersion', { value: '12.24.0' });
      const subspace: Subspace = rushConfiguration.getSubspace('own-config-subspace');
      Object.defineProperty(subspace.getPnpmOptions(), 'pnpmWorkspaceSettings', {
        value: { lockfileDir: rushConfiguration.commonTempFolder }
      });
      expect(() =>
        InstallHelpers.resolvePnpmSettings(
          rushConfiguration,
          subspace,
          new Terminal(new StringBufferTerminalProvider())
        )
      ).toThrow('must point to the PNPM workspace root');
    });

    it('rejects PNPM 11 policy settings that the legacy install manager cannot emit', () => {
      const rushConfiguration: RushConfiguration = RushConfiguration.loadFromConfigurationFile(
        `${__dirname}/pnpmConfigPnpm11/rush.json`
      );
      Object.defineProperty(rushConfiguration.pnpmOptions, 'useWorkspaces', { value: false });
      expect(() =>
        InstallHelpers.resolvePnpmSettings(
          rushConfiguration,
          rushConfiguration.defaultSubspace,
          new Terminal(new StringBufferTerminalProvider())
        )
      ).toThrow('requires "useWorkspaces": true');
    });

    it('warns about ignored policy settings and identifies their supported Rush fields', () => {
      const rushConfiguration: RushConfiguration = RushConfiguration.loadFromConfigurationFile(
        `${__dirname}/pnpmWorkspaceSettings/rush.json`
      );
      const settingNamesSpy = jest
        .spyOn(npmrcUtilities, 'getNpmrcSettingNames')
        .mockReturnValue(
          new Set([
            'trust-policy',
            'trust-policy-exclude',
            'trust-policy-ignore-after',
            'minimum-release-age',
            'minimum-release-age-exclude'
          ])
        );
      const provider: StringBufferTerminalProvider = new StringBufferTerminalProvider();
      try {
        InstallHelpers.resolvePnpmSettings(
          rushConfiguration,
          rushConfiguration.defaultSubspace,
          new Terminal(provider)
        );
        expect(provider.getWarningOutput()).toContain('Set "trustPolicy" in pnpm-config.json');
        expect(provider.getWarningOutput()).toContain('Set "minimumReleaseAgeMinutes" in pnpm-config.json');
        expect(provider.getWarningOutput()).not.toContain('"pnpmWorkspaceSettings"');
      } finally {
        settingNamesSpy.mockRestore();
      }
    });

    it.each(['9.15.0', '12.24.0'])(
      'resolves PNPM %s catalog-valued overrides for lockfile comparison only',
      (version) => {
        const rushConfiguration = RushConfiguration.loadFromConfigurationFile(
          `${__dirname}/repoWithSubspacesCommonCatalogs/rush.json`
        );
        Object.defineProperty(rushConfiguration, 'packageManagerToolVersion', { value: version });
        const subspace = rushConfiguration.defaultSubspace;
        const { pnpmOptions } = getEffectivePnpmOptions(subspace, rushConfiguration);
        const selector = version === '12.24.0' ? 'app@1>typescript:prod' : 'app@1>typescript@>=5';
        const overrides = { [selector]: 'catalog:tools', 'react@18': 'catalog:' };
        Object.defineProperty(pnpmOptions, 'globalOverrides', { value: overrides });
        const settings = InstallHelpers.resolvePnpmSettings(
          rushConfiguration,
          subspace,
          new Terminal(new StringBufferTerminalProvider())
        );
        expect(settings?.configuredOverrides).toEqual({
          [selector]: '~5.3.0',
          'react@18': '^18.0.0'
        });
        expect(settings?.workspaceFile.overrides ?? settings?.packageJsonPnpmSection?.overrides).toEqual(
          overrides
        );
      }
    );

    it.each([
      ['9.5.0', '2.1.3', 'catalog:tools'],
      ['9.6.0', '2.1.3', '2.1.3'],
      ['10.27.0', 'link:./local', undefined],
      ['10.27.0', 'file:./local', undefined],
      ['11.25.0', 'workspace:*', undefined],
      ['11.26.0', 'workspace:*', 'workspace:*'],
      ['11.29.0', 'link:./local', undefined],
      ['12.1.0', 'workspace:*', undefined],
      ['12.2.0', 'workspace:*', 'workspace:*'],
      ['12.5.0', 'file:./local', undefined],
      ['12.6.0', 'file:./local', 'file:./local'],
      ['12.24.0', 'link:./local', 'link:./local'],
      ['12.24.0', 'catalog:tools', undefined],
      ['12.24.0', undefined, undefined]
    ] as const)('checks PNPM %s catalog override resolving to %s', (version, entry, expected) => {
      const rushConfiguration = RushConfiguration.loadFromConfigurationFile(
        `${__dirname}/repoWithSubspacesCommonCatalogs/rush.json`
      );
      Object.defineProperty(rushConfiguration, 'packageManagerToolVersion', { value: version });
      const subspace = rushConfiguration.defaultSubspace;
      const { pnpmOptions } = getEffectivePnpmOptions(subspace, rushConfiguration);
      Object.defineProperty(pnpmOptions, 'globalOverrides', { value: { 'ms@2': 'catalog:tools' } });
      Object.defineProperty(pnpmOptions, 'globalCatalogs', { value: { tools: entry ? { ms: entry } : {} } });
      const resolve = (): Record<string, string> | undefined =>
        InstallHelpers.resolvePnpmSettings(
          rushConfiguration,
          subspace,
          new Terminal(new StringBufferTerminalProvider())
        )?.configuredOverrides;
      if (expected === undefined) {
        expect(resolve).toThrow('cannot resolve "catalog:tools" for the override "ms@2"');
      } else {
        expect(resolve()).toEqual({ 'ms@2': expected });
      }
    });

    it.each([
      ['12.30.0', { '*s': 'catalog:' }, { '@types/ms': '^2.1.0', ms: '2.1.2' }],
      [
        '12.30.0',
        { 'p>m*@^2:prod': 'catalog:', 'p>r*': '18.0.0' },
        { 'p>ms@^2:prod': '2.1.2', 'p>r*': '18.0.0' }
      ],
      ['12.30.0', { 'm*': 'catalog:', 'p>ms': '2.1.1' }, { ms: '2.1.2', 'p>ms': '2.1.1' }],
      ['12.30.0', { 'p@1>m*@^2 ': 'catalog:' }, { 'p@1>ms@^2': '2.1.2' }],
      ...['m*@', ' @types/*@', 'p>m*@', 'm*@:prod', 'm*@^2:dev'].map(
        (key) => ['12.30.0', { [key]: 'catalog:' }, `cannot parse the override selector "${key}"`] as const
      ),
      ['12.30.0', { 'x*': 'catalog:' }, 'cannot resolve "catalog:" for the override "x*": no catalog entry'],
      ['12.30.0', { 'm*': 'catalog:', ms: '2.1.1' }, 'selectors "ms" and "ms" overlap'],
      ['12.30.0', { '*s': '2.1.1', 'm*': 'catalog:' }, 'selectors "ms" and "*s" overlap'],
      ['12.29.0', { 'm*': 'catalog:' }, 'cannot resolve "catalog:" for the override "m*"'],
      // PNPM applies the first of these selectors, but records only the last one in the lockfile.
      ['12.30.1', { 'ms ': 'catalog:', ms: '2.1.1' }, 'selectors "ms " and "ms" are both recorded as "ms"'],
      ['11.27.0', { ' ms ': '2.1.2', ms: '2.1.1' }, { ' ms ': '2.1.2', ms: '2.1.1' }]
    ] as const)('expands PNPM %s wildcard catalog overrides %o', (version, overrides, expected) => {
      const rushConfiguration = RushConfiguration.loadFromConfigurationFile(
        `${__dirname}/repoWithSubspacesCommonCatalogs/rush.json`
      );
      Object.defineProperty(rushConfiguration, 'packageManagerToolVersion', { value: version });
      const subspace = rushConfiguration.defaultSubspace;
      const { pnpmOptions } = getEffectivePnpmOptions(subspace, rushConfiguration);
      Object.defineProperty(pnpmOptions, 'globalOverrides', { value: overrides });
      Object.defineProperty(pnpmOptions, 'globalCatalogs', {
        value: { default: { '@types/ms': '^2.1.0', ms: '2.1.2', react: '^18.0.0' } }
      });
      const resolve = (): Record<string, string> | undefined =>
        InstallHelpers.resolvePnpmSettings(
          rushConfiguration,
          subspace,
          new Terminal(new StringBufferTerminalProvider())
        )?.configuredOverrides;
      if (typeof expected === 'string') {
        expect(resolve).toThrow(expected);
      } else {
        expect(resolve()).toEqual(expected);
      }
    });

    it('writes the same catalogs that the repo-state.json catalog hash is computed from', () => {
      const RUSH_JSON_FILENAME: string = `${__dirname}/repoWithSubspacesCommonCatalogs/rush.json`;
      const rushConfiguration: RushConfiguration =
        RushConfiguration.loadFromConfigurationFile(RUSH_JSON_FILENAME);
      const terminal: Terminal = new Terminal(new StringBufferTerminalProvider());
      const commonCatalogs: unknown = TestUtilities.stripAnnotations(
        rushConfiguration.pnpmOptions.globalCatalogs
      );

      for (const [subspaceName, expectedCatalogs] of [
        ['default', commonCatalogs],
        ['other-subspace', commonCatalogs],
        ['own-config-subspace', { default: { react: '^17.0.0' } }]
      ]) {
        const subspace: Subspace = rushConfiguration.getSubspace(subspaceName as string);
        const pnpmSettings = InstallHelpers.resolvePnpmSettings(rushConfiguration, subspace, terminal);
        const catalogs: Record<string, Record<string, string>> | undefined =
          TestUtilities.stripAnnotations(pnpmSettings)?.workspaceFile.catalogs;

        expect(catalogs).toEqual(expectedCatalogs);
        expect(subspace.getPnpmCatalogsHash()).toEqual(
          crypto.createHash('sha1').update(JSON.stringify(catalogs)).digest('hex')
        );
      }
    });

    it('writes pnpmWorkspaceSettings and reports .npmrc settings that PNPM ignores', () => {
      const rushConfiguration: RushConfiguration = RushConfiguration.loadFromConfigurationFile(
        `${__dirname}/pnpmWorkspaceSettings/rush.json`
      );
      const terminalProvider: StringBufferTerminalProvider = new StringBufferTerminalProvider();
      const pnpmSettings = InstallHelpers.resolvePnpmSettings(
        rushConfiguration,
        rushConfiguration.defaultSubspace,
        new Terminal(terminalProvider)
      );

      expect(TestUtilities.stripAnnotations(pnpmSettings?.workspaceFile.additionalSettings)).toEqual({
        hoist: false,
        hoistPattern: [],
        nodeLinker: 'isolated'
      });
      // "hoist" and "hoist-pattern" are specified in pnpmWorkspaceSettings
      expect(terminalProvider.getWarningOutput()).toContain(
        'PNPM 12.24.0 ignores these .npmrc settings: "public-hoist-pattern". Specify them in the ' +
          '"pnpmWorkspaceSettings" field of pnpm-config.json instead, using camelCase names such as ' +
          '"publicHoistPattern".'
      );
    });

    it('does not write pnpmWorkspaceSettings for PNPM versions that cannot read them', () => {
      const rushConfiguration: RushConfiguration = RushConfiguration.loadFromConfigurationFile(
        `${__dirname}/pnpmWorkspaceSettings/rush.json`
      );
      Object.defineProperty(rushConfiguration, 'packageManagerToolVersion', {
        value: '10.5.0',
        configurable: true
      });
      const terminalProvider: StringBufferTerminalProvider = new StringBufferTerminalProvider();
      const pnpmSettings = InstallHelpers.resolvePnpmSettings(
        rushConfiguration,
        rushConfiguration.defaultSubspace,
        new Terminal(terminalProvider)
      );

      expect(pnpmSettings?.workspaceFile.additionalSettings).toBeUndefined();
      const warnings: string = terminalProvider.getWarningOutput();
      expect(warnings).toContain(`doesn't support the "pnpmWorkspaceSettings" field`);
      expect(warnings).not.toContain('ignores these .npmrc settings');
    });

    it('rejects workspace-only settings when workspace installs are disabled', () => {
      const rushConfiguration: RushConfiguration = RushConfiguration.loadFromConfigurationFile(
        `${__dirname}/pnpmWorkspaceSettings/rush.json`
      );
      Object.defineProperty(rushConfiguration.pnpmOptions, 'useWorkspaces', { value: false });
      Object.defineProperty(rushConfiguration, 'packageManagerToolVersion', { value: '10.34.9' });
      expect(() =>
        InstallHelpers.resolvePnpmSettings(
          rushConfiguration,
          rushConfiguration.defaultSubspace,
          new Terminal(new StringBufferTerminalProvider())
        )
      ).toThrow('requires "useWorkspaces": true');
    });

    it('reports the effective subspace config path in compatibility warnings', () => {
      const rushConfiguration: RushConfiguration = RushConfiguration.loadFromConfigurationFile(
        `${__dirname}/repoWithSubspacesCommonCatalogs/rush.json`
      );
      const subspace: Subspace = rushConfiguration.getSubspace('own-config-subspace');
      const pnpmOptions = subspace.getPnpmOptions();
      Object.defineProperty(rushConfiguration, 'packageManagerToolVersion', { value: '10.5.0' });
      Object.defineProperty(pnpmOptions, 'pnpmWorkspaceSettings', { value: { hoist: false } });
      const provider: StringBufferTerminalProvider = new StringBufferTerminalProvider();
      InstallHelpers.resolvePnpmSettings(rushConfiguration, subspace, new Terminal(provider));
      expect(provider.getWarningOutput()).toContain(subspace.getPnpmConfigFilePath());
    });
  });
});
