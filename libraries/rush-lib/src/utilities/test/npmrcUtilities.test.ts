// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import { FileSystem } from '@rushstack/node-core-library';

import {
  getNpmrcBooleanSetting,
  getNpmrcEnvironmentVariables,
  normalizePnpmEnvironmentVariables,
  syncNpmrc,
  trimNpmrcFileLines
} from '../npmrcUtilities';

describe('npmrcUtilities', () => {
  it('reads the last active link exclusion setting from the merged .npmrc', () => {
    const key = 'exclude-links-from-lockfile';
    const common = `${key}=true\n; ${key}=false`;
    expect(getNpmrcBooleanSetting(common, key, {})).toBe(true);
    expect(getNpmrcBooleanSetting(`${common}\n${key}=false`, key, {})).toBe(false);
    expect(getNpmrcBooleanSetting(`${common}\n${key}=null`, key, {})).toBeNull();
    expect(getNpmrcBooleanSetting(`${common}\n${key}=undefined`, key, {})).toBeUndefined();
    expect(getNpmrcBooleanSetting(`# ${key}=true`, key, {})).toBeUndefined();
    expect(getNpmrcBooleanSetting(common, key, { ['npm_config_exclude_links_from_lockfile']: 'false' })).toBe(
      false
    );
    expect(getNpmrcBooleanSetting(common, key, { PNPM_CONFIG_EXCLUDE_LINKS_FROM_LOCKFILE: 'false' })).toBe(
      true
    );
  });

  it.each(['', '='])('treats a final bare or empty boolean setting ("%s") as true', (suffix) => {
    const key = 'exclude-links-from-lockfile';
    expect(getNpmrcBooleanSetting(`${key}=false\n${key}${suffix}\r\n`, key, {})).toBe(true);
  });

  it('ignores a project .npmrc exclusion that cannot expand in the child environment', () => {
    const key = 'exclude-links-from-lockfile';
    const warn = jest.fn();
    expect(getNpmrcBooleanSetting(`${key}=\${NPM_CONFIG_CHECK_EXCLUDE}`, key, {}, warn)).toBeUndefined();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining(key));
  });

  it('rejects unresolved npm_config_ overrides instead of falling back to .npmrc', () => {
    const key = 'exclude-links-from-lockfile';
    const env = { ['npm_config_exclude_links_from_lockfile']: '${MISSING_LINK_SETTING}' };
    expect(() => getNpmrcBooleanSetting(`${key}=false`, key, env)).toThrow(
      /Unable to resolve.*exclude-links/
    );
  });

  it('falls back to the user config when a project .npmrc setting cannot expand', async () => {
    const home = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'rush-link-settings-'));
    const key = 'exclude-links-from-lockfile';
    const env: NodeJS.ProcessEnv = { HOME: home, USERPROFILE: home, ['npm_config_userconfig']: 'user.ini' };
    const unresolved = `${key}=\${NPM_CONFIG_CHECK_EXCLUDE}`;
    const warn = jest.fn();
    try {
      await FileSystem.writeFileAsync(path.join(home, 'user.ini'), `${key}=true`);
      expect(getNpmrcBooleanSetting(unresolved, key, env, warn, home)).toBe(true);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(getNpmrcBooleanSetting(`${key}=false`, key, env, warn, home)).toBe(false);
      const missing = 'other-flag=${MISSING}';
      expect(getNpmrcBooleanSetting(`${key}=false\n${missing}`, key, env, warn, home)).toBe(true);
      expect(getNpmrcBooleanSetting(`${missing}\nother-flag=true\n${key}=false`, key, env, warn, home)).toBe(
        false
      );
      expect(getNpmrcBooleanSetting(`${key}=undefined`, key, env, warn, home)).toBeUndefined();
      delete env.npm_config_userconfig;
      expect(getNpmrcBooleanSetting(unresolved, key, env, warn, home)).toBeUndefined();
      await FileSystem.writeFileAsync(path.join(home, '.npmrc'), `${key}=true`);
      expect(getNpmrcBooleanSetting('', key, env, warn, home)).toBe(true);
    } finally {
      await FileSystem.deleteFolderAsync(home);
    }
  });

  it('matches the platform casing rules for variable names in a preserved child environment', () => {
    const key = 'exclude-links-from-lockfile';
    const env = { ['check_exclude']: 'true' };
    expect(getNpmrcBooleanSetting(`${key}=\${CHECK_EXCLUDE:-false}`, key, env)).toBe(
      process.platform === 'win32' ? 'true' : 'false'
    );
  });

  it.each(['true', 'false', ''])('does not coerce an interpolated "%s" to a boolean', (value) => {
    const key = 'exclude-links-from-lockfile';
    const env = { CHECK_EXCLUDE: value };
    expect(getNpmrcBooleanSetting(`${key}=\${CHECK_EXCLUDE}`, key, env)).toBe(value);
    expect(getNpmrcBooleanSetting(`${key}=\${CHECK_EXCLUDE-false}`, key, env)).toBe(value);
    expect(getNpmrcBooleanSetting(`${key}=\${CHECK_EXCLUDE:-false}`, key, env)).toBe(value || 'false');
  });

  it('collapses retained npm aliases before merging PNPM settings', () => {
    expect(
      normalizePnpmEnvironmentVariables({
        ['npm_config_userconfig']: '/lowercase.npmrc',
        NPM_CONFIG_USERCONFIG: '/uppercase.npmrc',
        ['npm_config_workspace_dir']: '/workspace'
      })
    ).toEqual({ NPM_CONFIG_USERCONFIG: '/lowercase.npmrc', NPM_CONFIG_WORKSPACE_DIR: '/workspace' });
  });

  it('does not print privacy metadata through the default console logger', async () => {
    const directory: string = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'npmrc-logger-test-'));
    const sourceFolder: string = path.join(directory, 'source');
    const targetFolder: string = path.join(directory, 'target');
    const logSpy: jest.SpyInstance = jest.spyOn(console, 'log').mockImplementation(() => {});
    try {
      await fs.promises.mkdir(sourceFolder);
      await fs.promises.writeFile(path.join(sourceFolder, '.npmrc'), 'registry=https://example.test\n');
      syncNpmrc({
        sourceNpmrcFolder: sourceFolder,
        targetNpmrcFolder: targetFolder,
        supportEnvVarFallbackSyntax: false
      });
      await fs.promises.rm(path.join(sourceFolder, '.npmrc'));
      syncNpmrc({
        sourceNpmrcFolder: sourceFolder,
        targetNpmrcFolder: targetFolder,
        supportEnvVarFallbackSyntax: false
      });

      expect(logSpy.mock.calls.every((call: unknown[]) => call.length === 1)).toBe(true);
      expect(logSpy.mock.calls.flat().join('\n')).not.toContain('local-sensitive');
    } finally {
      logSpy.mockRestore();
      await fs.promises.rm(directory, { recursive: true, force: true });
    }
  });

  describe(trimNpmrcFileLines.name, () => {
    it('collects project settings with environment variables that PNPM ignores', () => {
      const environmentVariableSettingNames: Set<string> = new Set();
      trimNpmrcFileLines(
        [
          'registry=https://${REGISTRY_HOST}/npm/',
          '@scope:registry=https://${REGISTRY_HOST}/npm/',
          'https-proxy=https://${PROXY_HOST}/',
          '//registry.example.com/:_authToken=${NPM_TOKEN}',
          '//${REGISTRY_HOST}/:always-auth=true',
          'store-dir=${STORE_DIR}',
          '; //ignored.example.com/:_authToken=${IGNORED_TOKEN}'
        ],
        {},
        true,
        false,
        false,
        environmentVariableSettingNames
      );

      expect(Array.from(environmentVariableSettingNames)).toEqual([
        'registry',
        '@scope:registry',
        'https-proxy',
        '//registry.example.com/:_authToken',
        '//${REGISTRY_HOST}/:always-auth'
      ]);
    });
  });

  function runTests(supportEnvVarFallbackSyntax: boolean): void {
    it('handles empty input', () => {
      expect(trimNpmrcFileLines([], {}, supportEnvVarFallbackSyntax)).toEqual([]);
    });

    it('supports a variable without a fallback', () => {
      expect(trimNpmrcFileLines(['var1=${foo}'], {}, supportEnvVarFallbackSyntax)).toMatchSnapshot();
      expect(
        trimNpmrcFileLines(['var1=${foo}'], { foo: 'test' }, supportEnvVarFallbackSyntax)
      ).toMatchSnapshot();
    });

    it('supports a variable with a fallback', () => {
      expect(
        trimNpmrcFileLines(['var1=${foo-fallback_value}'], {}, supportEnvVarFallbackSyntax)
      ).toMatchSnapshot();
      expect(
        trimNpmrcFileLines(['var1=${foo-fallback_value}'], { foo: 'test' }, supportEnvVarFallbackSyntax)
      ).toMatchSnapshot();
      expect(
        trimNpmrcFileLines(['var1=${foo:-fallback_value}'], {}, supportEnvVarFallbackSyntax)
      ).toMatchSnapshot();
      expect(
        trimNpmrcFileLines(['var1=${foo:-fallback_value}'], { foo: 'test' }, supportEnvVarFallbackSyntax)
      ).toMatchSnapshot();
      expect(
        trimNpmrcFileLines(['var1=${foo}-${bar}'], { foo: 'test' }, supportEnvVarFallbackSyntax)
      ).toMatchSnapshot();
      expect(
        trimNpmrcFileLines(['var1=${foo}-${bar}'], { bar: 'test' }, supportEnvVarFallbackSyntax)
      ).toMatchSnapshot();
      expect(
        trimNpmrcFileLines(['var1=${foo}-${bar}'], { foo: 'test', bar: 'test' }, supportEnvVarFallbackSyntax)
      ).toMatchSnapshot();
      expect(
        trimNpmrcFileLines(
          ['var1=${foo:-fallback_value}-${bar-fallback_value}'],
          {},
          supportEnvVarFallbackSyntax
        )
      ).toMatchSnapshot();
    });

    it('supports multiple lines', () => {
      expect(
        trimNpmrcFileLines(['var1=${foo}', 'var2=${bar}'], { foo: 'test' }, supportEnvVarFallbackSyntax)
      ).toMatchSnapshot();
      expect(
        trimNpmrcFileLines(
          ['var1=${foo}', 'var2=${bar}'],
          { foo: 'test', bar: 'test' },
          supportEnvVarFallbackSyntax
        )
      ).toMatchSnapshot();
      expect(
        trimNpmrcFileLines(
          ['var1=${foo}', 'var2=${bar-fallback_value}'],
          { foo: 'test' },
          supportEnvVarFallbackSyntax
        )
      ).toMatchSnapshot();
      expect(
        trimNpmrcFileLines(
          ['var1=${foo:-fallback_value}', 'var2=${bar-fallback_value}'],
          {},
          supportEnvVarFallbackSyntax
        )
      ).toMatchSnapshot();
    });

    it('supports malformed lines', () => {
      // Malformed
      expect(
        trimNpmrcFileLines(['var1=${foo_fallback_value}'], {}, supportEnvVarFallbackSyntax)
      ).toMatchSnapshot();
      expect(
        trimNpmrcFileLines(['var1=${foo:fallback_value}'], {}, supportEnvVarFallbackSyntax)
      ).toMatchSnapshot();
      expect(
        trimNpmrcFileLines(['var1=${foo:_fallback_value}'], {}, supportEnvVarFallbackSyntax)
      ).toMatchSnapshot();
      expect(trimNpmrcFileLines(['var1=${foo'], {}, supportEnvVarFallbackSyntax)).toMatchSnapshot();
    });
  }

  describe(trimNpmrcFileLines.name, () => {
    describe('With support for env var fallback syntax', () => runTests(true));
    describe('Without support for env var fallback syntax', () => runTests(false));

    describe('With npm-incompatible properties filtering', () => {
      const supportEnvVarFallbackSyntax = false;
      const filterNpmIncompatibleProperties = true;

      it('filters out pnpm-specific hoisting properties', () => {
        expect(
          trimNpmrcFileLines(
            [
              'registry=https://registry.npmjs.org/',
              'hoist=false',
              'hoist-pattern[]=*eslint*',
              'public-hoist-pattern[]=',
              'shamefully-hoist=true',
              'always-auth=false'
            ],
            {},
            supportEnvVarFallbackSyntax,
            filterNpmIncompatibleProperties
          )
        ).toMatchSnapshot();
      });

      it('filters out deprecated npm properties', () => {
        expect(
          trimNpmrcFileLines(
            ['registry=https://registry.npmjs.org/', 'email=test@example.com', 'publish-branch=main'],
            {},
            supportEnvVarFallbackSyntax,
            filterNpmIncompatibleProperties
          )
        ).toMatchSnapshot();
      });

      it('preserves registry-scoped auth tokens', () => {
        expect(
          trimNpmrcFileLines(
            [
              'registry=https://registry.npmjs.org/',
              '//registry.npmjs.org/:_authToken=${NPM_TOKEN}',
              '//my-registry.com/:_authToken=${MY_TOKEN}',
              'email=test@example.com'
            ],
            { NPM_TOKEN: 'abc123', MY_TOKEN: 'xyz789' },
            supportEnvVarFallbackSyntax,
            filterNpmIncompatibleProperties
          )
        ).toMatchSnapshot();
      });

      it('preserves registry-scoped configurations', () => {
        expect(
          trimNpmrcFileLines(
            [
              'registry=https://registry.npmjs.org/',
              '//registry.npmjs.org/:always-auth=true',
              '//my-registry.com/:_authToken=${MY_TOKEN}',
              'hoist=false'
            ],
            { MY_TOKEN: 'xyz789' },
            supportEnvVarFallbackSyntax,
            filterNpmIncompatibleProperties
          )
        ).toMatchSnapshot();
      });

      it('does not filter when filterNpmIncompatibleProperties is false', () => {
        expect(
          trimNpmrcFileLines(
            ['registry=https://registry.npmjs.org/', 'email=test@example.com', 'hoist=false'],
            {},
            supportEnvVarFallbackSyntax,
            false
          )
        ).toMatchSnapshot();
      });

      it('preserves standard npm properties', () => {
        expect(
          trimNpmrcFileLines(
            [
              'registry=https://registry.npmjs.org/',
              'always-auth=false',
              'strict-ssl=true',
              'save-exact=true',
              'package-lock=true',
              'hoist=false',
              'email=test@example.com'
            ],
            {},
            supportEnvVarFallbackSyntax,
            filterNpmIncompatibleProperties
          )
        ).toMatchSnapshot();
      });

      it('filters out pnpm-specific registry-scoped properties', () => {
        expect(
          trimNpmrcFileLines(
            [
              'registry=https://registry.npmjs.org/',
              '//registry.npmjs.org/:_authToken=${NPM_TOKEN}',
              '//my-registry.com/:tokenHelper=/path/to/helper',
              '//other-registry.com/:urlTokenHelper=/path/to/url-helper',
              '//registry.npmjs.org/:always-auth=true'
            ],
            { NPM_TOKEN: 'abc123' },
            supportEnvVarFallbackSyntax,
            filterNpmIncompatibleProperties
          )
        ).toMatchSnapshot();
      });
    });

    describe('With moveSensitiveSettingsToEnvironment', () => {
      const supportEnvVarFallbackSyntax: boolean = true;
      const filterNpmIncompatibleProperties: boolean = false;
      const moveSensitiveSettingsToEnvironment: boolean = true;

      function trimLines(npmrcFileLines: string[], env: NodeJS.ProcessEnv): string[] {
        return trimNpmrcFileLines(
          npmrcFileLines,
          env,
          supportEnvVarFallbackSyntax,
          filterNpmIncompatibleProperties,
          moveSensitiveSettingsToEnvironment
        );
      }

      it('moves credentials out of the file', () => {
        expect(
          trimLines(
            [
              'registry=https://registry.example.com/npm/registry/',
              '//registry.example.com/npm/registry/:_authToken=${NPM_AUTH_TOKEN}',
              '_authToken=${NPM_AUTH_TOKEN}',
              '//registry.example.com/npm/:_password=${NPM_PASSWORD}',
              '//registry.example.com/npm/:username=${NPM_USERNAME}'
            ],
            { NPM_AUTH_TOKEN: 'token123', NPM_PASSWORD: 'password123', NPM_USERNAME: 'user123' }
          )
        ).toEqual([
          'registry=https://registry.example.com/npm/registry/',
          '; PROVIDED VIA ENVIRONMENT: //registry.example.com/npm/registry/:_authToken=${NPM_AUTH_TOKEN}',
          '; PROVIDED VIA ENVIRONMENT: _authToken=${NPM_AUTH_TOKEN}',
          '; PROVIDED VIA ENVIRONMENT: //registry.example.com/npm/:_password=${NPM_PASSWORD}',
          '; PROVIDED VIA ENVIRONMENT: //registry.example.com/npm/:username=${NPM_USERNAME}'
        ]);
      });

      it('leaves credentials with undefined variables commented out', () => {
        expect(trimLines(['//registry.example.com/npm/:_authToken=${NPM_AUTH_TOKEN}'], {})).toEqual([
          '; MISSING ENVIRONMENT VARIABLE: //registry.example.com/npm/:_authToken=${NPM_AUTH_TOKEN}'
        ]);
      });

      it('honors fallback values', () => {
        expect(
          trimLines(['//registry.example.com/npm/:_authToken=${NPM_AUTH_TOKEN:-fallbackToken}'], {})
        ).toEqual([
          '; PROVIDED VIA ENVIRONMENT: //registry.example.com/npm/:_authToken=${NPM_AUTH_TOKEN:-fallbackToken}'
        ]);
      });

      it('rejects credentials whose names cannot round-trip through an environment variable', () => {
        // PNPM splits an "npm_config_*" variable name on its FIRST colon, so a registry URL that
        // includes an explicit port cannot be expressed as an environment variable
        expect(() =>
          trimLines(['//registry.example.com:8080/:_authToken=${NPM_AUTH_TOKEN}'], {
            NPM_AUTH_TOKEN: 'token123'
          })
        ).toThrow(
          'The .npmrc credential setting "//registry.example.com:8080/:_authToken" cannot be provided via an environment variable'
        );
      });

      it('expands request destinations in the file', () => {
        expect(
          trimLines(
            [
              'registry=https://${REGISTRY_HOST}/npm/registry/',
              '@scope:registry=https://${REGISTRY_HOST}/npm/registry/',
              'https-proxy=https://${PROXY_HOST}/',
              '//${REGISTRY_HOST}/npm/:always-auth=true'
            ],
            { REGISTRY_HOST: 'registry.example.com', PROXY_HOST: 'proxy.example.com' }
          )
        ).toEqual([
          'registry=https://registry.example.com/npm/registry/',
          '@scope:registry=https://registry.example.com/npm/registry/',
          'https-proxy=https://proxy.example.com/',
          '//registry.example.com/npm/:always-auth=true'
        ]);
      });

      it('does not modify settings that PNPM expands itself', () => {
        expect(
          trimLines(
            [
              '; //registry.example.com/npm/:_authToken=${NPM_AUTH_TOKEN}',
              'registry=https://registry.example.com/npm/registry/',
              'store-dir=${STORE_DIR}',
              'always-auth=true'
            ],
            { STORE_DIR: '/tmp/store' }
          )
        ).toEqual([
          '; //registry.example.com/npm/:_authToken=${NPM_AUTH_TOKEN}',
          'registry=https://registry.example.com/npm/registry/',
          'store-dir=${STORE_DIR}',
          'always-auth=true'
        ]);
      });

      it('does not modify anything when the option is disabled', () => {
        expect(
          trimNpmrcFileLines(
            [
              'registry=https://${REGISTRY_HOST}/npm/registry/',
              '//registry.example.com/npm/:_authToken=${NPM_AUTH_TOKEN}'
            ],
            { REGISTRY_HOST: 'registry.example.com', NPM_AUTH_TOKEN: 'token123' },
            supportEnvVarFallbackSyntax,
            filterNpmIncompatibleProperties,
            false
          )
        ).toEqual([
          'registry=https://${REGISTRY_HOST}/npm/registry/',
          '//registry.example.com/npm/:_authToken=${NPM_AUTH_TOKEN}'
        ]);
      });
    });
  });

  describe(getNpmrcEnvironmentVariables.name, () => {
    it('returns credentials moved by syncNpmrc', async () => {
      const tempFolder: string = `${__dirname}/../../../../temp/test/npmrcUtilities/roundtrip`;
      const sourceFolder: string = `${tempFolder}/source`;
      const targetFolder: string = `${tempFolder}/target`;
      await FileSystem.deleteFolderAsync(tempFolder);
      await FileSystem.writeFileAsync(
        `${sourceFolder}/.npmrc`,
        [
          '//registry.example.com/npm/:_authToken=${NPM_AUTH_TOKEN}',
          '//other.example.com/npm/:_password=${NPM_PASSWORD:-fallbackPassword}'
        ].join('\n'),
        { ensureFolderExists: true }
      );

      try {
        syncNpmrc({
          sourceNpmrcFolder: sourceFolder,
          targetNpmrcFolder: targetFolder,
          supportEnvVarFallbackSyntax: true,
          moveSensitiveSettingsToEnvironment: true,
          env: { NPM_AUTH_TOKEN: 'token123' },
          logger: { info: () => {}, error: () => {} }
        });

        expect(
          getNpmrcEnvironmentVariables({
            npmrcFolder: targetFolder,
            supportEnvVarFallbackSyntax: true,
            env: { NPM_AUTH_TOKEN: 'token123' }
          })
        ).toEqual({
          'npm_config_//registry.example.com/npm/:_authToken': 'token123',
          'npm_config_//other.example.com/npm/:_password': 'fallbackPassword'
        });
      } finally {
        await FileSystem.deleteFolderAsync(tempFolder);
      }
    });

    it('returns undefined when the generated .npmrc file is missing', async () => {
      const tempFolder: string = `${__dirname}/../../../../temp/test/npmrcUtilities/missing`;
      await FileSystem.deleteFolderAsync(tempFolder);
      await FileSystem.ensureFolderAsync(tempFolder);
      try {
        expect(
          getNpmrcEnvironmentVariables({
            npmrcFolder: tempFolder,
            supportEnvVarFallbackSyntax: true
          })
        ).toBeUndefined();
      } finally {
        await FileSystem.deleteFolderAsync(tempFolder);
      }
    });
  });
});
