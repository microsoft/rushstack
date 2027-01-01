// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

/* eslint max-lines: off */

import fs from 'node:fs';
import * as path from 'node:path';

import { FileSystem, JsonFile, PosixModeBits } from '@rushstack/node-core-library';
import { TestUtilities } from '@rushstack/heft-config-file';
import { StringBufferTerminalProvider, Terminal } from '@rushstack/terminal';

import { RushConfiguration } from '../../api/RushConfiguration';
import type { Subspace } from '../../api/Subspace';
import { RushPnpmCommandLineParser } from '../RushPnpmCommandLineParser';
import { InstallHelpers } from '../../logic/installManager/InstallHelpers';
import { PnpmOptionsConfiguration } from '../../logic/pnpm/PnpmOptionsConfiguration';
import * as RushPnpmSyncState from '../../logic/pnpm/RushPnpmSyncState';
import { Utilities } from '../../utilities/Utilities';

// The post-prompt checks reload rush.json, so the version must also be correct on disk.
function loadApprovalConfiguration(folder: string, pnpmVersion: string): RushConfiguration {
  const filename = `${folder}/rush.json`;
  JsonFile.save({ ...JsonFile.load(filename), pnpmVersion }, filename);
  return RushConfiguration.loadFromConfigurationFile(filename);
}

// Fails the edit of the copy that Rush writes before it replaces pnpm-config.json.
function failStagedSave(truncate?: boolean): void {
  const writeFileAsync: typeof FileSystem.writeFileAsync = FileSystem.writeFileAsync;
  jest.spyOn(FileSystem, 'writeFileAsync').mockImplementation(async (filename, contents, options) => {
    if (path.basename(filename).startsWith('.pnpm-config-')) {
      if (truncate) {
        await fs.promises.truncate(filename);
      }
      throw new Error('ENOSPC: disk full');
    }
    return writeFileAsync(filename, contents, options);
  });
}

describe(`${RushPnpmCommandLineParser.name} approve-builds`, () => {
  const PACKAGE_ROOT: string = path.resolve(__dirname, '../../..');
  const TEST_TEMP_FOLDER: string = `${PACKAGE_ROOT}/temp/rush-pnpm-approve-builds-test`;
  const FIXTURE_FOLDER: string = `${__dirname}/catalogSyncTestRepo`;
  const PNPM_CONFIG_FILENAME: string = `${TEST_TEMP_FOLDER}/common/config/rush/pnpm-config.json`;
  const WORKSPACE_YAML_FILENAME: string = `${TEST_TEMP_FOLDER}/common/temp/pnpm-workspace.yaml`;
  const COMMON_PACKAGE_JSON_FILENAME: string = `${TEST_TEMP_FOLDER}/common/temp/package.json`;
  // The selector that PNPM records for a package that was installed from a local tarball
  const TARBALL_SELECTOR: string = 'rush-probe-build@file:../../probe.tgz';
  const originalExitCode: typeof process.exitCode = process.exitCode;

  interface IApproveBuildsTestOptions {
    pnpmVersion: string;
    /** The contents of pnpm-config.json, which intentionally has no "$schema" property by default */
    pnpmConfig: Record<string, unknown>;
    /** The "allowBuilds" that PNPM wrote to the generated pnpm-workspace.yaml */
    workspaceAllowBuilds?: Record<string, boolean | string>;
    /** Other settings of the generated pnpm-workspace.yaml */
    workspaceSettings?: Record<string, unknown>;
    /** The "pnpm" field that PNPM 10 wrote to the generated package.json */
    packageJsonPnpm?: Record<string, unknown>;
    /** Whether the update that follows an approval regenerates the pnpm-workspace.yaml (default: true) */
    updateAppliesSettings?: boolean;
  }

  interface IApproveBuildsTestContext {
    rushConfiguration: RushConfiguration;
    subspace: Subspace;
    terminalProvider: StringBufferTerminalProvider;
    doRushUpdateAsync: jest.Mock;
    /** The "allowBuilds" that Rush would have installed with when the update ran */
    allowBuildsSeenByUpdate: Array<Record<string, boolean> | undefined>;
    parserOptions: Parameters<typeof RushPnpmCommandLineParser._postExecuteForTestingAsync>[0];
  }

  async function setupAsync(options: IApproveBuildsTestOptions): Promise<IApproveBuildsTestContext> {
    await JsonFile.saveAsync(options.pnpmConfig, PNPM_CONFIG_FILENAME);
    await FileSystem.writeFileAsync(
      WORKSPACE_YAML_FILENAME,
      JSON.stringify({
        packages: ['../../apps/*'],
        allowBuilds: options.workspaceAllowBuilds,
        ...options.workspaceSettings
      })
    );
    await FileSystem.writeFileAsync(
      COMMON_PACKAGE_JSON_FILENAME,
      JSON.stringify({ name: 'rush-common', pnpm: options.packageJsonPnpm })
    );

    const rushConfiguration = loadApprovalConfiguration(TEST_TEMP_FOLDER, options.pnpmVersion);
    const subspace: Subspace = rushConfiguration.defaultSubspace;
    const terminalProvider: StringBufferTerminalProvider = new StringBufferTerminalProvider();
    const terminal: Terminal = new Terminal(terminalProvider);
    const allowBuildsSeenByUpdate: Array<Record<string, boolean> | undefined> = [];
    const doRushUpdateAsync: jest.Mock = jest.fn(async () => {
      // "rush update" installs with the settings that the subspace has in memory
      const resolved: ReturnType<typeof InstallHelpers.resolvePnpmSettings> =
        InstallHelpers.resolvePnpmSettings(rushConfiguration, subspace, terminal);
      const allowBuilds: Record<string, boolean> | undefined = resolved?.workspaceFile.allowBuilds;
      allowBuildsSeenByUpdate.push(allowBuilds && { ...allowBuilds });
      await FileSystem.writeFileAsync(
        WORKSPACE_YAML_FILENAME,
        JSON.stringify({
          packages: ['../../apps/*'],
          allowBuilds: options.updateAppliesSettings === false ? undefined : allowBuilds
        })
      );
    });

    return {
      rushConfiguration,
      subspace,
      terminalProvider,
      doRushUpdateAsync,
      allowBuildsSeenByUpdate,
      parserOptions: {
        commandName: 'approve-builds',
        doRushUpdateAsync,
        rushConfiguration,
        subspace,
        terminal
      }
    };
  }

  async function loadSavedConfigAsync(): Promise<Record<string, unknown>> {
    return await JsonFile.loadAsync(PNPM_CONFIG_FILENAME);
  }

  function errorText({ terminalProvider }: IApproveBuildsTestContext): string {
    return terminalProvider.getErrorOutput({ normalizeSpecialCharacters: false }).replace(/\s+/g, ' ');
  }

  async function validateAsync(pnpmVersion: string): Promise<void> {
    const rushConfiguration = loadApprovalConfiguration(TEST_TEMP_FOLDER, pnpmVersion);
    await RushPnpmCommandLineParser._validatePnpmUsageForTestingAsync(['approve-builds', '--yes'], {
      rushConfiguration,
      subspace: rushConfiguration.defaultSubspace
    });
  }

  // PNPM 10 writes its answers, together with the settings that it started with, to this "pnpm" field
  async function writePackageJsonPnpmAsync(pnpm: Record<string, unknown>): Promise<void> {
    await JsonFile.saveAsync({ name: 'rush-common', pnpm }, COMMON_PACKAGE_JSON_FILENAME);
  }

  // The flags that let "rush install" and the build commands trust the installation
  const INSTALLATION_FLAGS: string[] = ['last-install.flag', 'last-link.flag'];
  async function writeInstallationFlagsAsync(): Promise<void> {
    for (const flag of INSTALLATION_FLAGS) {
      await FileSystem.writeFileAsync(`${TEST_TEMP_FOLDER}/common/temp/${flag}`, '{}');
    }
  }
  async function getInstallationFlagsAsync(): Promise<string[]> {
    const names: string[] = await FileSystem.readFolderItemNamesAsync(`${TEST_TEMP_FOLDER}/common/temp`);
    return INSTALLATION_FLAGS.filter((flag) => names.includes(flag));
  }

  // Runs the whole command, with a PNPM that makes the changes of "pnpmEffect" to the generated files
  async function runPnpmAsync(
    context: IApproveBuildsTestContext,
    pnpmExitCode: number,
    pnpmEffect: () => Promise<void>
  ): Promise<{ exitCode: typeof process.exitCode }> {
    const executeCommandAsync: jest.Mock = jest.fn(async () => {
      await pnpmEffect();
      return { exitCode: pnpmExitCode, signal: null };
    });
    jest.spyOn(Utilities, 'executeCommandAsync').mockImplementation(executeCommandAsync);
    jest.spyOn(InstallHelpers, 'shouldProvideNpmrcCredentialsViaEnvironment').mockReturnValue(false);
    Object.defineProperty(context.rushConfiguration, 'packageManagerToolFilename', {
      value: '/repo/common/temp/pnpm-local/node_modules/.bin/pnpm',
      configurable: true
    });

    await RushPnpmCommandLineParser._runForTestingAsync(context.parserOptions);
    return { exitCode: process.exitCode };
  }

  // Runs the command with a PNPM that records its approval in pnpm-workspace.yaml, as it does when it succeeds
  async function runAsync(
    context: IApproveBuildsTestContext,
    pnpmExitCode: number,
    pnpmApprovals: Record<string, boolean | string> = { [TARBALL_SELECTOR]: true }
  ): Promise<{ exitCode: typeof process.exitCode }> {
    return await runPnpmAsync(context, pnpmExitCode, async () => {
      const workspaceYaml: { allowBuilds?: Record<string, boolean | string> } = JSON.parse(
        await FileSystem.readFileAsync(WORKSPACE_YAML_FILENAME)
      );
      await FileSystem.writeFileAsync(
        WORKSPACE_YAML_FILENAME,
        JSON.stringify({ ...workspaceYaml, allowBuilds: { ...workspaceYaml.allowBuilds, ...pnpmApprovals } })
      );
    });
  }

  beforeEach(async () => {
    jest.replaceProperty(process, 'env', {
      ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^p?npm_config_/i.test(key))),
      HOME: TEST_TEMP_FOLDER,
      USERPROFILE: TEST_TEMP_FOLDER,
      XDG_CONFIG_HOME: `${TEST_TEMP_FOLDER}/config`,
      PREFIX: TEST_TEMP_FOLDER
    });
    jest.spyOn(process, 'cwd').mockReturnValue(path.dirname(WORKSPACE_YAML_FILENAME));
    await FileSystem.deleteFolderAsync(TEST_TEMP_FOLDER);
    await FileSystem.copyFilesAsync({
      sourcePath: FIXTURE_FOLDER,
      destinationPath: TEST_TEMP_FOLDER
    });
  });

  afterEach(async () => {
    process.exitCode = originalExitCode;
    jest.restoreAllMocks();
    await FileSystem.deleteFolderAsync(TEST_TEMP_FOLDER);
  });

  describe('with PNPM 11 and newer', () => {
    it.each(['11.29.0', '12.24.0'])(
      'records an approval from PNPM %s in a pnpm-config.json without "$schema" and installs it',
      async (pnpmVersion: string) => {
        const { parserOptions, doRushUpdateAsync, allowBuildsSeenByUpdate, terminalProvider } =
          await setupAsync({
            pnpmVersion,
            pnpmConfig: { useWorkspaces: true },
            workspaceAllowBuilds: { [TARBALL_SELECTOR]: true }
          });

        await RushPnpmCommandLineParser._postExecuteForTestingAsync(parserOptions);

        expect(await loadSavedConfigAsync()).toEqual({
          useWorkspaces: true,
          globalAllowBuilds: { [TARBALL_SELECTOR]: true }
        });
        // The update in this process must see the approval, not the settings that were loaded before it
        expect(doRushUpdateAsync).toHaveBeenCalledTimes(1);
        expect(allowBuildsSeenByUpdate).toEqual([{ [TARBALL_SELECTOR]: true }]);
        expect(terminalProvider.getWarningOutput()).toContain('Rush refreshed the pnpm-config.json');
      }
    );

    it('keeps the existing entries, including denials, when adding an approval', async () => {
      const { parserOptions, allowBuildsSeenByUpdate } = await setupAsync({
        pnpmVersion: '12.24.0',
        pnpmConfig: { useWorkspaces: true, globalAllowBuilds: { esbuild: true, fsevents: false } },
        // PNPM does not write entries that it did not change when its settings were out of date
        workspaceAllowBuilds: { [TARBALL_SELECTOR]: true }
      });

      await RushPnpmCommandLineParser._postExecuteForTestingAsync(parserOptions);

      const expected: Record<string, boolean> = {
        esbuild: true,
        fsevents: false,
        [TARBALL_SELECTOR]: true
      };
      expect((await loadSavedConfigAsync()).globalAllowBuilds).toEqual(expected);
      expect(allowBuildsSeenByUpdate).toEqual([expected]);
    });

    it('does not update anything when nothing was approved', async () => {
      const { parserOptions, doRushUpdateAsync } = await setupAsync({
        pnpmVersion: '12.24.0',
        pnpmConfig: { useWorkspaces: true, globalAllowBuilds: { esbuild: true } },
        workspaceAllowBuilds: { esbuild: true }
      });
      const originalConfig: string = await FileSystem.readFileAsync(PNPM_CONFIG_FILENAME);

      await RushPnpmCommandLineParser._postExecuteForTestingAsync(parserOptions);

      expect(doRushUpdateAsync).not.toHaveBeenCalled();
      expect(await FileSystem.readFileAsync(PNPM_CONFIG_FILENAME)).toEqual(originalConfig);
    });

    it.each([true, false])(
      'records a new decision (%s) for a package named like an inherited JavaScript property',
      async (allowed: boolean) => {
        const { parserOptions, allowBuildsSeenByUpdate, terminalProvider } = await setupAsync({
          pnpmVersion: '12.24.0',
          pnpmConfig: { useWorkspaces: true, globalAllowBuilds: { esbuild: true } },
          workspaceAllowBuilds: { esbuild: true, constructor: allowed }
        });

        await RushPnpmCommandLineParser._postExecuteForTestingAsync(parserOptions);

        const expected: Record<string, boolean> = { esbuild: true, constructor: allowed };
        expect((await loadSavedConfigAsync()).globalAllowBuilds).toEqual(expected);
        expect(allowBuildsSeenByUpdate).toEqual([expected]);
        expect(terminalProvider.getWarningOutput()).not.toContain('Rush kept');
      }
    );

    it('does not record the placeholders that PNPM writes for the packages that it has not asked about', async () => {
      const { parserOptions, allowBuildsSeenByUpdate } = await setupAsync({
        pnpmVersion: '11.29.0',
        pnpmConfig: { useWorkspaces: true },
        workspaceAllowBuilds: {
          [TARBALL_SELECTOR]: true,
          'pending-package': 'set this to true or false'
        }
      });

      await RushPnpmCommandLineParser._postExecuteForTestingAsync(parserOptions);

      // The schema requires booleans, so a placeholder would make every later Rush command fail to load the file
      expect((await loadSavedConfigAsync()).globalAllowBuilds).toEqual({ [TARBALL_SELECTOR]: true });
      expect(allowBuildsSeenByUpdate).toEqual([{ [TARBALL_SELECTOR]: true }]);
      expect(() =>
        RushConfiguration.loadFromConfigurationFile(
          `${TEST_TEMP_FOLDER}/rush.json`
        ).defaultSubspace.getPnpmOptions()
      ).not.toThrow();
    });

    it('does not update anything when PNPM only added placeholders', async () => {
      const { parserOptions, doRushUpdateAsync } = await setupAsync({
        pnpmVersion: '11.29.0',
        pnpmConfig: { useWorkspaces: true, globalAllowBuilds: { esbuild: true } },
        workspaceAllowBuilds: { esbuild: true, 'pending-package': 'set this to true or false' }
      });

      await RushPnpmCommandLineParser._postExecuteForTestingAsync(parserOptions);

      expect(doRushUpdateAsync).not.toHaveBeenCalled();
      expect((await loadSavedConfigAsync()).globalAllowBuilds).toEqual({ esbuild: true });
    });

    it('replaces the legacy lists, which cannot be combined with globalAllowBuilds', async () => {
      const { parserOptions, allowBuildsSeenByUpdate } = await setupAsync({
        pnpmVersion: '11.29.0',
        pnpmConfig: {
          useWorkspaces: true,
          globalOnlyBuiltDependencies: ['esbuild'],
          globalNeverBuiltDependencies: ['fsevents']
        },
        workspaceAllowBuilds: { esbuild: true, fsevents: false, [TARBALL_SELECTOR]: true }
      });

      await RushPnpmCommandLineParser._postExecuteForTestingAsync(parserOptions);

      const expected: Record<string, boolean> = {
        esbuild: true,
        fsevents: false,
        [TARBALL_SELECTOR]: true
      };
      expect(await loadSavedConfigAsync()).toEqual({ useWorkspaces: true, globalAllowBuilds: expected });
      expect(allowBuildsSeenByUpdate).toEqual([expected]);
      // The saved file must still load
      expect(() =>
        RushConfiguration.loadFromConfigurationFile(
          `${TEST_TEMP_FOLDER}/rush.json`
        ).defaultSubspace.getPnpmOptions()
      ).not.toThrow();
    });

    it('fails when the installation did not apply the saved approval', async () => {
      const { parserOptions, terminalProvider } = await setupAsync({
        pnpmVersion: '12.24.0',
        pnpmConfig: { useWorkspaces: true },
        workspaceAllowBuilds: { [TARBALL_SELECTOR]: true },
        updateAppliesSettings: false
      });

      await expect(RushPnpmCommandLineParser._postExecuteForTestingAsync(parserOptions)).rejects.toThrow(
        /did not apply it/
      );
      expect(terminalProvider.getWarningOutput()).not.toContain('Rush refreshed');
    });
  });

  describe('with PNPM 10.26 and newer', () => {
    it('records the approvals from package.json as globalAllowBuilds when there are no legacy lists', async () => {
      const { parserOptions, allowBuildsSeenByUpdate } = await setupAsync({
        pnpmVersion: '10.27.0',
        pnpmConfig: { useWorkspaces: true, globalAllowBuilds: { esbuild: true, fsevents: false } },
        // "pnpm approve-builds" writes the union of the current settings and its answers to these lists
        packageJsonPnpm: {
          onlyBuiltDependencies: ['esbuild', TARBALL_SELECTOR],
          ignoredBuiltDependencies: ['fsevents', 'unwanted']
        }
      });

      await RushPnpmCommandLineParser._postExecuteForTestingAsync(parserOptions);

      const expected: Record<string, boolean> = {
        esbuild: true,
        fsevents: false,
        [TARBALL_SELECTOR]: true,
        unwanted: false
      };
      expect((await loadSavedConfigAsync()).globalAllowBuilds).toEqual(expected);
      expect(await loadSavedConfigAsync()).not.toHaveProperty('globalOnlyBuiltDependencies');
      expect(allowBuildsSeenByUpdate).toEqual([expected]);
    });

    it('does not turn a denial into an approval', async () => {
      const { parserOptions, terminalProvider } = await setupAsync({
        pnpmVersion: '10.27.0',
        pnpmConfig: { useWorkspaces: true, globalAllowBuilds: { fsevents: false } },
        packageJsonPnpm: { onlyBuiltDependencies: ['fsevents', 'esbuild'] }
      });

      await RushPnpmCommandLineParser._postExecuteForTestingAsync(parserOptions);

      expect((await loadSavedConfigAsync()).globalAllowBuilds).toEqual({ fsevents: false, esbuild: true });
      expect(terminalProvider.getWarningOutput()).toContain('"fsevents"');
      expect(terminalProvider.getWarningOutput()).toContain('denies it');
    });

    it('does not move the packages ignored by pnpmWorkspaceSettings into globalAllowBuilds', async () => {
      const { parserOptions } = await setupAsync({
        pnpmVersion: '10.27.0',
        pnpmConfig: {
          useWorkspaces: true,
          pnpmWorkspaceSettings: { ignoredBuiltDependencies: ['fsevents'] }
        },
        packageJsonPnpm: { onlyBuiltDependencies: ['esbuild'], ignoredBuiltDependencies: ['fsevents'] }
      });

      await RushPnpmCommandLineParser._postExecuteForTestingAsync(parserOptions);

      expect((await loadSavedConfigAsync()).globalAllowBuilds).toEqual({ esbuild: true });
    });
  });

  describe('with PNPM 10 and the legacy lists', () => {
    it.each(['10.1.0', '10.25.0', '10.27.0'])(
      'keeps recording the approvals from PNPM %s in globalOnlyBuiltDependencies',
      async (pnpmVersion: string) => {
        const { parserOptions, doRushUpdateAsync } = await setupAsync({
          pnpmVersion,
          pnpmConfig: { globalOnlyBuiltDependencies: ['esbuild'] },
          packageJsonPnpm: { onlyBuiltDependencies: ['esbuild', 'node-gyp'] }
        });

        await RushPnpmCommandLineParser._postExecuteForTestingAsync(parserOptions);

        expect(await loadSavedConfigAsync()).toEqual({
          globalOnlyBuiltDependencies: ['esbuild', 'node-gyp']
        });
        expect(doRushUpdateAsync).toHaveBeenCalledTimes(1);
      }
    );

    it('records the approvals from PNPM 10.25 in globalOnlyBuiltDependencies without any list', async () => {
      // PNPM 10.25 does not read allowBuilds
      const { parserOptions } = await setupAsync({
        pnpmVersion: '10.25.0',
        pnpmConfig: { useWorkspaces: true },
        packageJsonPnpm: { onlyBuiltDependencies: ['esbuild'] }
      });

      await RushPnpmCommandLineParser._postExecuteForTestingAsync(parserOptions);

      expect(await loadSavedConfigAsync()).toEqual({
        useWorkspaces: true,
        globalOnlyBuiltDependencies: ['esbuild']
      });
    });

    it('records a package that PNPM 10 ignored in pnpmWorkspaceSettings and keeps the other settings', async () => {
      const context: IApproveBuildsTestContext = await setupAsync({
        pnpmVersion: '10.27.0',
        pnpmConfig: {
          useWorkspaces: true,
          globalOnlyBuiltDependencies: ['existing-allow'],
          pnpmWorkspaceSettings: { ignoredBuiltDependencies: ['existing-ignore'], strictDepBuilds: false }
        },
        packageJsonPnpm: {
          onlyBuiltDependencies: ['existing-allow'],
          ignoredBuiltDependencies: ['existing-ignore']
        }
      });

      // PNPM 10 writes its answers, together with the settings that it started with, to package.json
      expect(
        await runPnpmAsync(context, 0, async () => {
          await writePackageJsonPnpmAsync({
            onlyBuiltDependencies: ['existing-allow'],
            ignoredBuiltDependencies: ['existing-ignore', 'rush-probe-build']
          });
        })
      ).toEqual({ exitCode: 0 });

      expect(await loadSavedConfigAsync()).toEqual({
        useWorkspaces: true,
        globalOnlyBuiltDependencies: ['existing-allow'],
        pnpmWorkspaceSettings: {
          ignoredBuiltDependencies: ['existing-ignore', 'rush-probe-build'],
          strictDepBuilds: false
        }
      });
      expect(context.doRushUpdateAsync).toHaveBeenCalledTimes(1);
    });

    it.each([
      ['onlyBuiltDependencies', { onlyBuiltDependencies: [] }],
      ['onlyBuiltDependencies', { allowBuilds: {} }],
      ['ignoredBuiltDependencies', { ignoredBuiltDependencies: [] }],
      ['ignoredBuiltDependencies', { allowBuilds: {} }]
    ] as const)(
      'refuses stale package.json %s shadowed by %j before PNPM can write an identical answer',
      async (list, workspaceSettings) => {
        const pnpmConfig = { useWorkspaces: true, globalOnlyBuiltDependencies: ['esbuild'] };
        const context = await setupAsync({
          pnpmVersion: '10.27.0',
          pnpmConfig,
          packageJsonPnpm: { [list]: ['removed-from-config'] },
          workspaceSettings
        });
        expect(await runAsync(context, 0)).toEqual({ exitCode: 1 });
        expect(Utilities.executeCommandAsync).not.toHaveBeenCalled();
        expect(context.terminalProvider.getErrorOutput()).toMatch(/removed-from-config[\s\S]*rush update/);
        expect(await loadSavedConfigAsync()).toEqual(pnpmConfig);
      }
    );

    it('does not update anything when PNPM 10 changed nothing', async () => {
      const context: IApproveBuildsTestContext = await setupAsync({
        pnpmVersion: '10.27.0',
        pnpmConfig: { useWorkspaces: true, globalOnlyBuiltDependencies: ['esbuild'] },
        packageJsonPnpm: { onlyBuiltDependencies: ['esbuild'] }
      });
      await writeInstallationFlagsAsync();

      expect(await runPnpmAsync(context, 0, async () => {})).toEqual({ exitCode: 0 });

      expect(context.doRushUpdateAsync).not.toHaveBeenCalled();
      expect(await loadSavedConfigAsync()).toEqual({
        useWorkspaces: true,
        globalOnlyBuiltDependencies: ['esbuild']
      });
      expect(await getInstallationFlagsAsync()).toEqual(INSTALLATION_FLAGS);
    });

    it('fails instead of dropping a denial that cannot be recorded without useWorkspaces', async () => {
      const context: IApproveBuildsTestContext = await setupAsync({
        pnpmVersion: '10.27.0',
        pnpmConfig: { globalOnlyBuiltDependencies: ['esbuild'] },
        packageJsonPnpm: { onlyBuiltDependencies: ['esbuild'] }
      });

      await runPnpmAsync(context, 0, async () => {
        await writePackageJsonPnpmAsync({
          onlyBuiltDependencies: ['esbuild'],
          ignoredBuiltDependencies: ['rush-probe-build']
        });
      });

      expect(process.exitCode).toBe(1);
      expect(context.terminalProvider.getErrorOutput()).toContain('"rush-probe-build"');
      expect(context.doRushUpdateAsync).not.toHaveBeenCalled();
      expect(await loadSavedConfigAsync()).toEqual({ globalOnlyBuiltDependencies: ['esbuild'] });
    });

    it('does not save approvals if a denial cannot be recorded on PNPM 10.5', async () => {
      const context = await setupAsync({ pnpmVersion: '10.5.0', pnpmConfig: { useWorkspaces: true } });
      const pnpm = { onlyBuiltDependencies: ['allowed'], ignoredBuiltDependencies: ['declined'] };
      expect(await runPnpmAsync(context, 0, () => writePackageJsonPnpmAsync(pnpm))).toEqual({ exitCode: 1 });
      expect(context.doRushUpdateAsync).not.toHaveBeenCalled();
      expect(await loadSavedConfigAsync()).toEqual({ useWorkspaces: true });
      // Nothing was saved, so the unsaved PNPM changes are discarded and PNPM asks again.
      expect((await JsonFile.loadAsync(COMMON_PACKAGE_JSON_FILENAME)).pnpm).toBeUndefined();
      expect(errorText(context)).toMatch(/"allowed".*globalOnlyBuiltDependencies.*"declined".*10\.6/);
    });
  });

  describe('with settings that conflict or change while PNPM runs', () => {
    const IGNORED_PACKAGE: string = 'rush-probe-build';
    // PNPM records a dependency path rather than the name for a package that is not from a registry
    const IGNORED_PACKAGE_KEYS: string[] = [IGNORED_PACKAGE, `${IGNORED_PACKAGE}@file:../../probe.tgz`];

    it.each([
      ['10.27.0', true],
      ['11.29.0', true],
      ['12.24.0', false]
    ] as const)(
      'blocks PNPM %s if it could run scripts despite ignoreScripts (installed: %s)',
      async (pnpmVersion, installed) => {
        const globalAllowBuilds = { probe: true };
        const context = await setupAsync({
          pnpmVersion,
          pnpmConfig: {
            useWorkspaces: true,
            globalAllowBuilds,
            pnpmWorkspaceSettings: { ignoreScripts: true }
          },
          workspaceAllowBuilds: globalAllowBuilds,
          workspaceSettings: { ignoreScripts: installed }
        });
        expect(await runAsync(context, 0)).toEqual({ exitCode: 1 });
        expect(Utilities.executeCommandAsync).not.toHaveBeenCalled();
        expect(context.terminalProvider.getErrorOutput()).toContain('ignoreScripts');
      }
    );

    it('keeps PNPM 12 script suppression despite a conflicting environment variable', async () => {
      const workspaceSettings = { ignoreScripts: true };
      const context = await setupAsync({
        pnpmVersion: '12.29.0',
        pnpmConfig: {
          useWorkspaces: true,
          pnpmWorkspaceSettings: workspaceSettings,
          environmentVariables: { PNPM_CONFIG_IGNORE_SCRIPTS: { value: 'false', override: true } }
        },
        workspaceSettings
      });
      expect(await runAsync(context, 0)).toEqual({ exitCode: 0 });
      expect(Utilities.executeCommandAsync).toHaveBeenCalledWith(
        expect.objectContaining({
          environment: expect.objectContaining({ PNPM_CONFIG_IGNORE_SCRIPTS: 'true' })
        })
      );
    });

    it.each(['config', 'workspace', 'package'])(
      'blocks file approvals in %s before the first map write',
      async (source) => {
        const file = { onlyBuiltDependenciesFile: 'allowed.json' };
        const context = await setupAsync({
          pnpmVersion: '10.27.0',
          pnpmConfig: { useWorkspaces: true, ...(source === 'config' && { pnpmWorkspaceSettings: file }) },
          workspaceSettings: source === 'workspace' ? file : {},
          packageJsonPnpm: source === 'package' ? file : {}
        });
        expect(await runAsync(context, 0)).toEqual({ exitCode: 1 });
        expect(Utilities.executeCommandAsync).not.toHaveBeenCalled();
        expect(context.terminalProvider.getErrorOutput()).toContain('onlyBuiltDependenciesFile');
      }
    );

    it.each([
      ['10.27.0', 'probe@1.2.3', 'probe', false],
      ['10.27.0', 'probe@1.2.3 || 1.2.4', 'probe', true],
      ['10.25.0', 'probe', 'probe', true],
      ['10.34.9', 'probe', 'probe', false],
      ['11.29.0', 'probe', 'probe', false],
      ['12.24.0', 'probe', 'probe', false]
    ] as const)(
      'fails if PNPM %s cannot deny an existing approval (%s vs %s, legacy: %s)',
      async (pnpmVersion, approved, denied, legacy) => {
        const pnpmConfig = {
          useWorkspaces: true,
          ...(legacy
            ? { globalOnlyBuiltDependencies: [approved] }
            : { globalAllowBuilds: { [approved]: true } })
        };
        const context = await setupAsync({ pnpmVersion, pnpmConfig });
        const result = pnpmVersion.startsWith('10.')
          ? await runPnpmAsync(context, 0, () =>
              writePackageJsonPnpmAsync({ ignoredBuiltDependencies: [denied] })
            )
          : await runAsync(context, 0, { [denied]: false });
        expect(result.exitCode).toBe(1);
        expect(context.terminalProvider.getErrorOutput()).toContain(approved);
        expect(context.doRushUpdateAsync).not.toHaveBeenCalled();
        expect(await loadSavedConfigAsync()).toEqual(pnpmConfig);
      }
    );

    it.each(['11.29.0', '12.24.0'])('allows a more specific denial on PNPM %s', async (pnpmVersion) => {
      const context = await setupAsync({
        pnpmVersion,
        pnpmConfig: { useWorkspaces: true, globalAllowBuilds: { probe: true } }
      });
      expect(await runAsync(context, 0, { 'probe@1.2.3': false })).toEqual({ exitCode: 0 });
      expect(context.allowBuildsSeenByUpdate).toEqual([{ probe: true, 'probe@1.2.3': false }]);
    });

    it.each(IGNORED_PACKAGE_KEYS)(
      'does not approve %s when pnpmWorkspaceSettings ignores the package with PNPM 10.26 and newer',
      async (recordedKey: string) => {
        const context: IApproveBuildsTestContext = await setupAsync({
          pnpmVersion: '10.27.0',
          pnpmConfig: {
            useWorkspaces: true,
            globalAllowBuilds: { esbuild: true },
            pnpmWorkspaceSettings: { ignoredBuiltDependencies: [IGNORED_PACKAGE] }
          },
          workspaceAllowBuilds: { esbuild: true },
          workspaceSettings: { ignoredBuiltDependencies: [IGNORED_PACKAGE] },
          packageJsonPnpm: { onlyBuiltDependencies: ['esbuild'] }
        });
        const configBefore: string = await FileSystem.readFileAsync(PNPM_CONFIG_FILENAME);

        expect(
          await runPnpmAsync(context, 0, async () => {
            // For example, if the package was named on the command line
            await writePackageJsonPnpmAsync({ onlyBuiltDependencies: ['esbuild', recordedKey] });
          })
        ).toEqual({ exitCode: 0 });

        expect(await FileSystem.readFileAsync(PNPM_CONFIG_FILENAME)).toEqual(configBefore);
        expect(context.doRushUpdateAsync).not.toHaveBeenCalled();
        expect(context.terminalProvider.getWarningOutput()).toContain(`"${recordedKey}"`);
        expect(context.terminalProvider.getWarningOutput()).toContain('ignoredBuiltDependencies');
      }
    );

    it.each(IGNORED_PACKAGE_KEYS)(
      'does not approve %s when pnpmWorkspaceSettings ignores the package with the legacy lists',
      async (recordedKey: string) => {
        const context: IApproveBuildsTestContext = await setupAsync({
          pnpmVersion: '10.27.0',
          pnpmConfig: {
            useWorkspaces: true,
            globalOnlyBuiltDependencies: ['esbuild'],
            pnpmWorkspaceSettings: { ignoredBuiltDependencies: [IGNORED_PACKAGE] }
          },
          workspaceSettings: { ignoredBuiltDependencies: [IGNORED_PACKAGE] },
          packageJsonPnpm: { onlyBuiltDependencies: ['esbuild'] }
        });
        const configBefore: string = await FileSystem.readFileAsync(PNPM_CONFIG_FILENAME);

        await runPnpmAsync(context, 0, async () => {
          await writePackageJsonPnpmAsync({ onlyBuiltDependencies: ['esbuild', recordedKey] });
        });

        expect(process.exitCode).toBe(0);
        expect(await FileSystem.readFileAsync(PNPM_CONFIG_FILENAME)).toEqual(configBefore);
        expect(context.doRushUpdateAsync).not.toHaveBeenCalled();
        expect(context.terminalProvider.getWarningOutput()).toContain(`"${recordedKey}"`);
      }
    );

    it.each([
      ['10.27.0', { globalAllowBuilds: { [IGNORED_PACKAGE]: false } }],
      ['12.24.0', { globalAllowBuilds: { [IGNORED_PACKAGE]: false } }],
      ['12.24.0', { globalNeverBuiltDependencies: [IGNORED_PACKAGE] }],
      [
        '10.27.0',
        {
          globalOnlyBuiltDependencies: ['esbuild'],
          pnpmWorkspaceSettings: { ignoredBuiltDependencies: [IGNORED_PACKAGE] }
        }
      ]
    ])(
      'is rejected before PNPM %s runs when the generated files do not deny the package yet (%j)',
      async (pnpmVersion: string, settings: Record<string, unknown>) => {
        const context: IApproveBuildsTestContext = await setupAsync({
          pnpmVersion,
          pnpmConfig: { useWorkspaces: true, ...settings }
        });
        const configBefore: string = await FileSystem.readFileAsync(PNPM_CONFIG_FILENAME);

        const result = await runPnpmAsync(context, 0, async () => {
          throw new Error('PNPM must not run');
        });

        expect(result.exitCode).toBe(1);
        expect(Utilities.executeCommandAsync).not.toHaveBeenCalled();
        expect(await FileSystem.readFileAsync(PNPM_CONFIG_FILENAME)).toEqual(configBefore);
        expect(
          context.terminalProvider.getErrorOutput({ normalizeSpecialCharacters: false }).replace(/\s+/g, ' ')
        ).toContain(`do not include the denials "${IGNORED_PACKAGE}"`);
      }
    );

    it.each([{ ignoredBuiltDependencies: ['other'] }, { ignoredBuiltDependencies: [] }, { allowBuilds: {} }])(
      'rejects a package.json denial shadowed by PNPM 10 workspace settings (%j)',
      async (workspaceSettings) => {
        const ignoredBuiltDependencies = [IGNORED_PACKAGE];
        const context = await setupAsync({
          pnpmVersion: '10.27.0',
          pnpmConfig: {
            useWorkspaces: true,
            globalOnlyBuiltDependencies: ['esbuild'],
            pnpmWorkspaceSettings: { ignoredBuiltDependencies }
          },
          packageJsonPnpm: { ignoredBuiltDependencies },
          workspaceSettings
        });

        expect(await runAsync(context, 0)).toEqual({ exitCode: 1 });
        expect(Utilities.executeCommandAsync).not.toHaveBeenCalled();
        expect(context.terminalProvider.getErrorOutput()).toContain(IGNORED_PACKAGE);
      }
    );

    it('rejects a stale PNPM 10 approval that still overrides an installed denial', async () => {
      const context = await setupAsync({
        pnpmVersion: '10.27.0',
        pnpmConfig: { useWorkspaces: true, globalAllowBuilds: { [IGNORED_PACKAGE]: false } },
        workspaceAllowBuilds: { [IGNORED_PACKAGE]: false, [IGNORED_PACKAGE_KEYS[1]]: true }
      });

      expect(await runAsync(context, 0)).toEqual({ exitCode: 1 });
      expect(Utilities.executeCommandAsync).not.toHaveBeenCalled();
      expect(context.doRushUpdateAsync).not.toHaveBeenCalled();
      expect(context.terminalProvider.getErrorOutput()).toContain(IGNORED_PACKAGE_KEYS[1]);
    });

    it('stops a conflicting PNPM 10 policy even if the generated files contain the denial', async () => {
      const globalAllowBuilds = { probe: false, 'probe@1.2.3': true };
      const context = await setupAsync({
        pnpmVersion: '10.27.0',
        pnpmConfig: { useWorkspaces: true, globalAllowBuilds },
        workspaceAllowBuilds: { probe: false }
      });
      expect(await runAsync(context, 0)).toEqual({ exitCode: 1 });
      expect(Utilities.executeCommandAsync).not.toHaveBeenCalled();
    });

    it.each([
      ['10.27.0', IGNORED_PACKAGE, IGNORED_PACKAGE_KEYS[1]],
      ['12.8.0', `${IGNORED_PACKAGE}@1.0.0`, `${IGNORED_PACKAGE}@tool:1.0.0`],
      ['12.17.0', `${IGNORED_PACKAGE}@1.0.0`, `${IGNORED_PACKAGE}@lab:1.0.0`],
      ['12.24.0', IGNORED_PACKAGE, IGNORED_PACKAGE_KEYS[1]],
      ['12.24.0', `${IGNORED_PACKAGE}@1.0.0`, IGNORED_PACKAGE]
    ])(
      'keeps the denial of %s "%s" when PNPM approves the overlapping "%s"',
      async (pnpmVersion: string, deniedKey: string, approvedKey: string) => {
        const allowBuilds: Record<string, boolean> = { [deniedKey]: false, esbuild: true };
        const context: IApproveBuildsTestContext = await setupAsync({
          pnpmVersion,
          pnpmConfig: { useWorkspaces: true, globalAllowBuilds: allowBuilds },
          workspaceAllowBuilds: allowBuilds
        });

        expect(await runAsync(context, 0, { [approvedKey]: true, 'other-dep': true })).toEqual({
          exitCode: 0
        });

        const expected: Record<string, boolean> = { ...allowBuilds, 'other-dep': true };
        expect((await loadSavedConfigAsync()).globalAllowBuilds).toEqual(expected);
        expect(context.allowBuildsSeenByUpdate).toEqual([expected]);
        expect(context.terminalProvider.getWarningOutput({ normalizeSpecialCharacters: false })).toContain(
          `PNPM recorded "${approvedKey}": true, but "${deniedKey}": false in "globalAllowBuilds"`
        );
      }
    );

    it('is rejected before PNPM runs when pnpmWorkspaceSettings has "permissions" for PNPM 12.11 and newer', async () => {
      await setupAsync({
        pnpmVersion: '12.30.1',
        pnpmConfig: { useWorkspaces: true, pnpmWorkspaceSettings: { permissions: {} } }
      });

      await expect(validateAsync('12.11.0')).rejects.toThrow(
        /"permissions" is set in "pnpmWorkspaceSettings"/
      );
      await expect(validateAsync('12.30.1')).rejects.toThrow(
        /"permissions" is set in "pnpmWorkspaceSettings"/
      );
      // Older versions do not read it
      await expect(validateAsync('12.10.0')).resolves.toBeUndefined();
    });

    it('refuses stale permissions in pnpm-workspace.yaml after they were removed from pnpm-config.json', async () => {
      const context = await setupAsync({
        pnpmVersion: '12.11.0',
        pnpmConfig: { useWorkspaces: true },
        workspaceSettings: { permissions: {} }
      });
      const before: string = await FileSystem.readFileAsync(WORKSPACE_YAML_FILENAME);

      expect(await runAsync(context, 0)).toEqual({ exitCode: 1 });
      expect(Utilities.executeCommandAsync).not.toHaveBeenCalled();
      expect(context.doRushUpdateAsync).not.toHaveBeenCalled();
      expect(await loadSavedConfigAsync()).toEqual({ useWorkspaces: true });
      expect(await FileSystem.readFileAsync(WORKSPACE_YAML_FILENAME)).toBe(before);
      expect(
        context.terminalProvider.getErrorOutput({ normalizeSpecialCharacters: false }).replace(/\s+/g, ' ')
      ).toMatch(/"permissions".*pnpm-workspace\.yaml.*rush update/);
    });

    it('still records approvals when PNPM is too old to use permissions in pnpm-workspace.yaml', async () => {
      const context = await setupAsync({
        pnpmVersion: '12.10.0',
        pnpmConfig: { useWorkspaces: true },
        workspaceSettings: { permissions: {} }
      });

      expect(await runAsync(context, 0)).toEqual({ exitCode: 0 });
      expect((await loadSavedConfigAsync()).globalAllowBuilds).toEqual({ [TARBALL_SELECTOR]: true });
    });

    it.each([true, false])(
      'compares extensions with the latest annotated config (removed: %s)',
      async (removed) => {
        const packageExtensions = { probe: { peerDependencies: { node: '*' } } };
        const context = await setupAsync({
          pnpmVersion: '12.30.1',
          pnpmConfig: {
            useWorkspaces: true,
            globalPackageExtensions: packageExtensions,
            pnpmWorkspaceSettings: { projectScopedOptionalPeers: true }
          }
        });
        const result = await runPnpmAsync(context, 0, async () => {
          if (removed) {
            await JsonFile.saveAsync({ useWorkspaces: true }, PNPM_CONFIG_FILENAME);
          }
          await JsonFile.saveAsync(
            {
              packages: [],
              allowBuilds: { probe: true },
              packageExtensions,
              projectScopedOptionalPeers: true
            },
            WORKSPACE_YAML_FILENAME
          );
        });
        expect(result.exitCode).toBe(removed ? 1 : 0);
        expect(context.doRushUpdateAsync).toHaveBeenCalledTimes(removed ? 0 : 1);
        if (removed) {
          expect(context.terminalProvider.getErrorOutput()).toContain('globalPackageExtensions');
          expect(context.terminalProvider.getErrorOutput()).toContain('projectScopedOptionalPeers');
          expect(await loadSavedConfigAsync()).toEqual({
            useWorkspaces: true,
            globalAllowBuilds: { probe: true }
          });
        }
      }
    );

    it.each([
      { projectScopedOptionalPeers: true },
      { packageExtensions: { probe: { peerDependencies: { node: '*' } } } }
    ])('protects runtime settings left behind by a previous approval: %j', async (workspaceSettings) => {
      const context = await setupAsync({
        pnpmVersion: '12.30.1',
        pnpmConfig: { useWorkspaces: true, globalAllowBuilds: { probe: true } },
        workspaceAllowBuilds: { probe: true },
        workspaceSettings
      });
      expect(await runAsync(context, 0, { other: true })).toEqual({ exitCode: 1 });
      expect((await loadSavedConfigAsync()).globalAllowBuilds).toEqual({ probe: true, other: true });
      expect(context.doRushUpdateAsync).not.toHaveBeenCalled();
      expect(context.terminalProvider.getErrorOutput()).toContain(Object.keys(workspaceSettings)[0]);
    });

    it('saves the approval but stops before rush update can discard PNPM 12.30 package extensions', async () => {
      const configuredExtension: Record<string, unknown> = { peerDependencies: { react: '*' } };
      const nodePeer: Record<string, unknown> = {
        peerDependencies: { node: '*' },
        peerDependenciesMeta: { node: { optional: true } }
      };
      const context: IApproveBuildsTestContext = await setupAsync({
        pnpmVersion: '12.30.1',
        pnpmConfig: {
          useWorkspaces: true,
          globalPackageExtensions: { 'configured-dep': configuredExtension }
        },
        workspaceSettings: { packageExtensions: { 'configured-dep': configuredExtension } }
      });
      await writeInstallationFlagsAsync();

      expect(
        await runPnpmAsync(context, 0, async () => {
          await JsonFile.saveAsync(
            {
              packages: ['../../apps/*'],
              allowBuilds: { [TARBALL_SELECTOR]: true },
              projectScopedOptionalPeers: true,
              packageExtensions: { 'configured-dep': configuredExtension, [TARBALL_SELECTOR]: nodePeer }
            },
            WORKSPACE_YAML_FILENAME
          );
        })
      ).toEqual({ exitCode: 1 });

      expect(context.doRushUpdateAsync).not.toHaveBeenCalled();
      expect((await loadSavedConfigAsync()).globalAllowBuilds).toEqual({ [TARBALL_SELECTOR]: true });
      // The saved approval retired the journal, but the installation that PNPM changed was not refreshed
      expect(await getInstallationFlagsAsync()).toEqual([]);
      expect((await JsonFile.loadAsync(WORKSPACE_YAML_FILENAME)).packageExtensions).toEqual({
        'configured-dep': configuredExtension,
        [TARBALL_SELECTOR]: nodePeer
      });
      const errors: string = context.terminalProvider
        .getErrorOutput({ normalizeSpecialCharacters: false })
        .replace(/\s+/g, ' ');
      expect(errors).toMatch(/"globalPackageExtensions".*pnpm-config\.json.*rush update/);
      expect(errors).toMatch(/"projectScopedOptionalPeers": true.*pnpmWorkspaceSettings/);
      expect(errors).toContain(JSON.stringify({ [TARBALL_SELECTOR]: nodePeer }));
      expect(errors).not.toContain('configured-dep');
    });

    it('is rejected before PNPM runs when PNPM 10 would get both globalNeverBuiltDependencies and an approval list', async () => {
      const context: IApproveBuildsTestContext = await setupAsync({
        pnpmVersion: '10.27.0',
        pnpmConfig: { useWorkspaces: true, globalNeverBuiltDependencies: ['fsevents'] },
        packageJsonPnpm: { neverBuiltDependencies: ['fsevents'] }
      });

      await expect(
        RushPnpmCommandLineParser._validatePnpmUsageForTestingAsync(['approve-builds', '--yes'], {
          rushConfiguration: context.rushConfiguration,
          subspace: context.subspace
        })
      ).rejects.toThrow(/"globalNeverBuiltDependencies".*"globalOnlyBuiltDependencies"/);
    });

    it('does not save an approval that PNPM 10 would reject together with globalNeverBuiltDependencies', async () => {
      const { parserOptions, doRushUpdateAsync } = await setupAsync({
        pnpmVersion: '10.27.0',
        pnpmConfig: { useWorkspaces: true, globalNeverBuiltDependencies: ['fsevents'] },
        packageJsonPnpm: { onlyBuiltDependencies: ['esbuild'] }
      });
      const configBefore: string = await FileSystem.readFileAsync(PNPM_CONFIG_FILENAME);

      await expect(RushPnpmCommandLineParser._postExecuteForTestingAsync(parserOptions)).rejects.toThrow(
        /"globalNeverBuiltDependencies"[\s\S]*"globalOnlyBuiltDependencies"/
      );

      expect(doRushUpdateAsync).not.toHaveBeenCalled();
      expect(await FileSystem.readFileAsync(PNPM_CONFIG_FILENAME)).toEqual(configBefore);
    });

    it.each([
      ['10.27.0', 'workspace'],
      ['10.27.0', 'package'],
      ['11.29.0', 'map'],
      ['12.29.0', 'map']
    ])(
      'rejects an obsolete PNPM %s denial in the %s before an identical answer can be lost',
      async (pnpmVersion, source) => {
        const ignored = { ignoredBuiltDependencies: ['stale-ignore'] };
        const context = await setupAsync({
          pnpmVersion,
          pnpmConfig: { useWorkspaces: true },
          workspaceAllowBuilds: source === 'map' ? { 'stale-ignore': false } : undefined,
          workspaceSettings: source === 'workspace' ? ignored : {},
          packageJsonPnpm: source === 'package' ? ignored : {}
        });
        expect(await runAsync(context, 0)).toEqual({ exitCode: 1 });
        expect(Utilities.executeCommandAsync).not.toHaveBeenCalled();
        expect(context.terminalProvider.getErrorOutput()).toMatch(/stale-ignore[\s\S]*rush update/);
        expect(await loadSavedConfigAsync()).toEqual({ useWorkspaces: true });
      }
    );

    it('refuses to merge into a pnpm-config.json that was changed while PNPM was running', async () => {
      const context: IApproveBuildsTestContext = await setupAsync({
        pnpmVersion: '12.24.0',
        pnpmConfig: { useWorkspaces: true, globalAllowBuilds: { old: true } },
        workspaceAllowBuilds: { old: true }
      });
      const revokedConfig: Record<string, unknown> = {
        useWorkspaces: true,
        globalAllowBuilds: { old: false }
      };

      expect(
        await runPnpmAsync(context, 0, async () => {
          // The user revokes the permission while the prompt of PNPM is open
          await JsonFile.saveAsync(revokedConfig, PNPM_CONFIG_FILENAME);
          await FileSystem.writeFileAsync(
            WORKSPACE_YAML_FILENAME,
            JSON.stringify({ packages: [], allowBuilds: { old: true, [TARBALL_SELECTOR]: true } })
          );
        })
      ).toEqual({ exitCode: 1 });

      expect(await loadSavedConfigAsync()).toEqual(revokedConfig);
      expect(context.doRushUpdateAsync).not.toHaveBeenCalled();
      expect(context.terminalProvider.getErrorOutput()).toContain('changed while PNPM was running');
      expect(context.terminalProvider.getErrorOutput()).toContain(TARBALL_SELECTOR);
    });

    it('refuses to save if permissions became authoritative during approval', async () => {
      const context = await setupAsync({ pnpmVersion: '12.30.1', pnpmConfig: { useWorkspaces: true } });
      const edited = { useWorkspaces: true, pnpmWorkspaceSettings: { permissions: {} } };
      const result = await runPnpmAsync(context, 0, async () => {
        await JsonFile.saveAsync(edited, PNPM_CONFIG_FILENAME);
        await JsonFile.saveAsync({ packages: [], allowBuilds: { probe: true } }, WORKSPACE_YAML_FILENAME);
      });
      expect(result.exitCode).toBe(1);
      expect(context.doRushUpdateAsync).not.toHaveBeenCalled();
      expect(await loadSavedConfigAsync()).toEqual(edited);
      expect(context.terminalProvider.getErrorOutput()).toContain('pnpmWorkspaceSettings.permissions');
      expect(context.terminalProvider.getErrorOutput()).not.toContain('"probe": true');
    });

    it('keeps the other pnpmWorkspaceSettings that changed while PNPM was running when it records a denial', async () => {
      const context: IApproveBuildsTestContext = await setupAsync({
        pnpmVersion: '10.25.0',
        pnpmConfig: { useWorkspaces: true, pnpmWorkspaceSettings: { strictDepBuilds: false } }
      });

      expect(
        await runPnpmAsync(context, 0, async () => {
          // The user edits the other settings while PNPM waits for its answers
          await JsonFile.saveAsync(
            { useWorkspaces: true, pnpmWorkspaceSettings: { strictDepBuilds: true } },
            PNPM_CONFIG_FILENAME
          );
          await writePackageJsonPnpmAsync({ ignoredBuiltDependencies: [IGNORED_PACKAGE] });
        })
      ).toEqual({ exitCode: 0 });

      expect((await loadSavedConfigAsync()).pnpmWorkspaceSettings).toEqual({
        strictDepBuilds: true,
        ignoredBuiltDependencies: [IGNORED_PACKAGE]
      });
      expect(context.doRushUpdateAsync).toHaveBeenCalledTimes(1);
    });

    it('does not refuse an approval because pnpmWorkspaceSettings without ignored packages appeared while PNPM was running', async () => {
      const context: IApproveBuildsTestContext = await setupAsync({
        pnpmVersion: '12.24.0',
        pnpmConfig: { useWorkspaces: true }
      });

      expect(
        await runPnpmAsync(context, 0, async () => {
          await JsonFile.saveAsync(
            { useWorkspaces: true, pnpmWorkspaceSettings: { strictDepBuilds: false } },
            PNPM_CONFIG_FILENAME
          );
          await FileSystem.writeFileAsync(
            WORKSPACE_YAML_FILENAME,
            JSON.stringify({ packages: [], allowBuilds: { [TARBALL_SELECTOR]: true } })
          );
        })
      ).toEqual({ exitCode: 0 });

      expect(await loadSavedConfigAsync()).toEqual({
        useWorkspaces: true,
        pnpmWorkspaceSettings: { strictDepBuilds: false },
        globalAllowBuilds: { [TARBALL_SELECTOR]: true }
      });
      expect(context.doRushUpdateAsync).toHaveBeenCalledTimes(1);
    });
  });

  describe('exit status', () => {
    function setupWorkspaceAsync(pnpmVersion: string = '12.24.0'): Promise<IApproveBuildsTestContext> {
      return setupAsync({ pnpmVersion, pnpmConfig: { useWorkspaces: true } });
    }

    it.each([
      ['10.25.0', '12.24.0'],
      ['12.24.0', '10.25.0'],
      ['12.24.0', '12.24.1'],
      ['10.26.0', 'useWorkspaces'],
      ['12.24.0', 'npm']
    ])('refuses to save after switching from PNPM %s to %s during approval', async (version, change) => {
      const context = await setupWorkspaceAsync(version);
      const result = await runPnpmAsync(context, 0, async () => {
        const filename = context.rushConfiguration.rushJsonFile;
        const rush = JsonFile.load(filename);
        if (change === 'useWorkspaces') {
          JsonFile.save({ useWorkspaces: false }, PNPM_CONFIG_FILENAME);
        } else if (change === 'npm') {
          delete rush.pnpmVersion;
          JsonFile.save({ ...rush, npmVersion: version }, filename);
        } else {
          JsonFile.save({ ...rush, pnpmVersion: change }, filename);
        }
        if (version.startsWith('10.')) {
          await writePackageJsonPnpmAsync({ ignoredBuiltDependencies: ['probe'] });
        } else {
          JsonFile.save({ packages: [], allowBuilds: { probe: false } }, WORKSPACE_YAML_FILENAME);
        }
      });
      expect(result.exitCode).toBe(1);
      expect(context.doRushUpdateAsync).not.toHaveBeenCalled();
      expect(await loadSavedConfigAsync()).toEqual({ useWorkspaces: change !== 'useWorkspaces' });
      expect(errorText(context)).toMatch(/changed while PNPM was running.*"probe"/);
    });

    it('succeeds after PNPM ran and the approval was recorded', async () => {
      const context = await setupWorkspaceAsync();

      expect(await runAsync(context, 0)).toEqual({ exitCode: 0 });
      expect((await loadSavedConfigAsync()).globalAllowBuilds).toEqual({ [TARBALL_SELECTOR]: true });
    });

    it('fails when the approval could not be recorded', async () => {
      const context = await setupWorkspaceAsync();
      context.doRushUpdateAsync.mockRejectedValue(new Error('The install failed'));

      expect(await runAsync(context, 0)).toEqual({ exitCode: 1 });
      expect(context.terminalProvider.getErrorOutput()).toContain('The install failed');
      expect(errorText(context)).not.toContain('PNPM recorded');
      expect(context.terminalProvider.getWarningOutput()).not.toContain('Rush refreshed');
    });

    it.each(['10.25.0', '10.27.0', '12.29.0'])(
      'reports unsaved siblings of a conflicting denial on PNPM %s',
      async (pnpmVersion) => {
        const legacy = pnpmVersion === '10.25.0';
        const pnpmConfig = {
          useWorkspaces: true,
          ...(legacy ? { globalOnlyBuiltDependencies: ['probe'] } : { globalAllowBuilds: { probe: true } })
        };
        const context = await setupAsync({ pnpmVersion, pnpmConfig });
        const result = await runPnpmAsync(context, 0, async () => {
          if (pnpmVersion.startsWith('10.')) {
            await writePackageJsonPnpmAsync({
              onlyBuiltDependencies: ['other'],
              ignoredBuiltDependencies: ['probe', 'third']
            });
          } else {
            JsonFile.save(
              {
                packages: [],
                allowBuilds: { other: true, probe: false, third: false },
                projectScopedOptionalPeers: true
              },
              WORKSPACE_YAML_FILENAME
            );
          }
        });
        expect(result.exitCode).toBe(1);
        expect(context.doRushUpdateAsync).not.toHaveBeenCalled();
        expect(await loadSavedConfigAsync()).toEqual(pnpmConfig);
        const error = errorText(context);
        expect(error).toMatch(/probe.*other.*third/);
        expect(error).toContain(legacy ? 'globalOnlyBuiltDependencies' : 'globalAllowBuilds');
        expect(error.match(/"other"/g)).toHaveLength(1);
        if (!pnpmVersion.startsWith('10.')) {
          expect(error.match(/projectScopedOptionalPeers/g)).toHaveLength(1);
        }
      }
    );

    it('reports the legacy list destinations on native failure even on PNPM 10.27', async () => {
      const context = await setupAsync({
        pnpmVersion: '10.27.0',
        pnpmConfig: { useWorkspaces: true, globalOnlyBuiltDependencies: ['saved'] }
      });
      expect(
        await runPnpmAsync(context, 7, () =>
          writePackageJsonPnpmAsync({
            onlyBuiltDependencies: ['saved', 'new'],
            ignoredBuiltDependencies: ['blocked']
          })
        )
      ).toEqual({ exitCode: 7 });
      const advice = context.terminalProvider
        .getWarningOutput({ normalizeSpecialCharacters: false })
        .replace(/\s+/g, ' ');
      expect(advice).toMatch(
        /"new".*globalOnlyBuiltDependencies.*"blocked".*pnpmWorkspaceSettings.ignoredBuiltDependencies.*useWorkspaces.*10\.6/
      );
      expect(advice).not.toMatch(/"saved"|"new": true|globalAllowBuilds/);
    });

    it('fails when the approval could not be saved, and names what PNPM recorded', async () => {
      const context = await setupWorkspaceAsync();
      failStagedSave();

      expect(await runAsync(context, 0)).toEqual({ exitCode: 1 });
      const errorOutput = errorText(context);
      expect(errorOutput).toContain('disk full');
      // PNPM may not ask again, because it already recorded the approval in the generated files
      expect(errorOutput).toContain(
        `PNPM recorded "${TARBALL_SELECTOR}": true. Add these entries to "globalAllowBuilds"`
      );
      expect(context.doRushUpdateAsync).not.toHaveBeenCalled();
    });

    it.each([false, true])(
      'keeps the owner intact and reports both PNPM 10 decisions on a failed save (truncated: %s)',
      async (truncate) => {
        const context = await setupWorkspaceAsync('10.25.0');
        const before = FileSystem.readFile(PNPM_CONFIG_FILENAME);
        const folder: string = path.dirname(PNPM_CONFIG_FILENAME);
        const originalFiles: string[] = FileSystem.readFolderItemNames(folder).sort();
        const result = await runPnpmAsync(context, 0, async () => {
          await writePackageJsonPnpmAsync({
            onlyBuiltDependencies: ['allowed-dep'],
            ignoredBuiltDependencies: ['blocked-dep']
          });
          failStagedSave(truncate);
        });

        expect(result.exitCode).toBe(1);
        expect(context.doRushUpdateAsync).not.toHaveBeenCalled();
        const error = errorText(context);
        expect(error).toContain('ENOSPC: disk full');
        expect(FileSystem.readFolderItemNames(folder).sort()).toEqual(originalFiles);
        expect(FileSystem.readFile(PNPM_CONFIG_FILENAME)).toBe(before);
        expect(context.subspace.getPnpmOptions()?.globalOnlyBuiltDependencies).toBeUndefined();
        expect(context.subspace.getPnpmOptions()?.pnpmWorkspaceSettings).toBeUndefined();
        expect(error).toMatch(
          /"allowed-dep".*globalOnlyBuiltDependencies.*"blocked-dep".*pnpmWorkspaceSettings.ignoredBuiltDependencies/
        );
      }
    );

    it.each([
      ['before saving the decisions', true, true],
      ['after saving both decisions', false, false]
    ])(
      'restores the PNPM 10 pending list only while a decision is unsaved (stop %s)',
      async (stopped, stopBeforeSave, restored) => {
        const context = await setupWorkspaceAsync('10.25.0');
        const journal: string = `${context.subspace.getSubspaceTempFolderPath()}/rush-pnpm-rollback.json`;
        const originalPackageJson: string = await FileSystem.readFileAsync(COMMON_PACKAGE_JSON_FILENAME);
        const decisions = {
          onlyBuiltDependencies: ['allowed-dep'],
          ignoredBuiltDependencies: ['blocked-dep']
        };
        let atStop: { journal: string; config: string } | undefined;
        // The save displaces the file before it links the new one, so a stop before it leaves the original.
        const originalConfig: string = FileSystem.readFile(PNPM_CONFIG_FILENAME);
        expect(
          await runPnpmAsync(context, 0, async () => {
            await writePackageJsonPnpmAsync(decisions);
            const link = fs.linkSync;
            jest.spyOn(fs, 'linkSync').mockImplementation((from, to) => {
              const isSave: boolean = String(to).endsWith('pnpm-config.json');
              if (isSave && stopBeforeSave) {
                atStop ??= { journal: FileSystem.readFile(journal), config: originalConfig };
              }
              link(from, to);
              if (isSave && !stopBeforeSave) {
                atStop ??= {
                  journal: FileSystem.readFile(journal),
                  config: FileSystem.readFile(PNPM_CONFIG_FILENAME)
                };
              }
            });
          })
        ).toEqual({ exitCode: 0 });
        jest.restoreAllMocks();

        // Replay a process stop immediately before or after that single save
        await FileSystem.writeFileAsync(journal, atStop!.journal);
        await FileSystem.writeFileAsync(PNPM_CONFIG_FILENAME, atStop!.config);
        await writeInstallationFlagsAsync();
        // Like a new process, the retry loads the configuration that the stop left
        const rushConfiguration: RushConfiguration = loadApprovalConfiguration(TEST_TEMP_FOLDER, '10.25.0');
        const retry: IApproveBuildsTestContext = {
          ...context,
          rushConfiguration,
          subspace: rushConfiguration.defaultSubspace,
          parserOptions: {
            ...context.parserOptions,
            rushConfiguration,
            subspace: rushConfiguration.defaultSubspace
          }
        };
        // A retry runs PNPM, which asks again about a decision that Rush did not save
        expect(await runPnpmAsync(retry, 0, async () => {})).toEqual({ exitCode: 0 });
        expect(Utilities.executeCommandAsync).toHaveBeenCalledTimes(1);

        expect(await FileSystem.existsAsync(journal)).toBe(false);
        expect(await FileSystem.readFileAsync(PNPM_CONFIG_FILENAME)).toBe(atStop!.config);
        // Either way, the stopped command may have changed the installation without refreshing it
        expect(await getInstallationFlagsAsync()).toEqual([]);
        const warnings: string = context.terminalProvider.getWarningOutput();
        if (restored) {
          expect(await FileSystem.readFileAsync(COMMON_PACKAGE_JSON_FILENAME)).toBe(originalPackageJson);
          expect(warnings).toContain('discarded the unsaved PNPM changes');
        } else {
          expect((await JsonFile.loadAsync(COMMON_PACKAGE_JSON_FILENAME)).pnpm).toEqual(decisions);
          expect(warnings).toContain('Build decisions were saved before interruption');
        }
      }
    );

    it.each(['deleted', 'invalid'])(
      'keeps the reload error but does not recommend approvals when pnpm-config.json becomes %s',
      async (state: string) => {
        const context = await setupWorkspaceAsync();

        const result = await runPnpmAsync(context, 0, async () => {
          if (state === 'deleted') {
            await FileSystem.deleteFileAsync(PNPM_CONFIG_FILENAME);
          } else {
            await JsonFile.saveAsync({ useWorkspaces: 'invalid' }, PNPM_CONFIG_FILENAME);
          }
          await JsonFile.saveAsync(
            { packages: [], allowBuilds: { 'allowed-dep': true, 'blocked-dep': false } },
            WORKSPACE_YAML_FILENAME
          );
        });

        expect(result.exitCode).toBe(1);
        expect(context.doRushUpdateAsync).not.toHaveBeenCalled();
        const error = errorText(context);
        expect(error).toContain(state === 'deleted' ? 'does not exist' : 'must be boolean');
        expect(error).not.toContain('"allowed-dep": true');
        expect(error).toContain('PNPM recorded "blocked-dep": false.');
      }
    );

    it('does not record anything after PNPM failed, and restores the pending builds that PNPM recorded', async () => {
      const allowBuilds: Record<string, boolean> = { 'denied-dep': false };
      const context = await setupAsync({
        pnpmVersion: '12.24.0',
        pnpmConfig: { useWorkspaces: true, globalAllowBuilds: allowBuilds },
        workspaceAllowBuilds: allowBuilds
      });
      const workspaceYaml: string = await FileSystem.readFileAsync(WORKSPACE_YAML_FILENAME);
      await writeInstallationFlagsAsync();

      expect(await runAsync(context, 1, { [TARBALL_SELECTOR]: true, 'denied-dep@1.0.0': true })).toEqual({
        exitCode: 1
      });
      expect(context.doRushUpdateAsync).not.toHaveBeenCalled();
      expect(await loadSavedConfigAsync()).toEqual({ useWorkspaces: true, globalAllowBuilds: allowBuilds });
      // PNPM keeps an approval whose build script failed, so Rush restores the generated file to ask again
      expect(await FileSystem.readFileAsync(WORKSPACE_YAML_FILENAME)).toBe(workspaceYaml);
      // The failed build script may have left its package incomplete, so the next install must not trust it
      expect(await getInstallationFlagsAsync()).toEqual([]);
      const warnings: string = context.terminalProvider
        .getWarningOutput({ normalizeSpecialCharacters: false })
        .replace(/\s+/g, ' ');
      expect(warnings).toContain(
        'PNPM failed, so Rush did not save its decisions. Rush restored the pending builds, so ' +
          '"rush-pnpm approve-builds" asks about them again. To save the same decisions manually instead: ' +
          `PNPM recorded "${TARBALL_SELECTOR}": true. Add these entries to "globalAllowBuilds".`
      );
      expect(warnings).not.toContain('denied-dep@1.0.0');
      expect(warnings).not.toContain('may not ask');
    });

    it('names what PNPM recorded if Rush cannot restore the pending builds after PNPM failed', async () => {
      const context = await setupAsync({
        pnpmVersion: '12.24.0',
        pnpmConfig: { useWorkspaces: true },
        workspaceAllowBuilds: {}
      });
      jest
        .spyOn(RushPnpmSyncState, 'restoreRushPnpmRollbackAsync')
        .mockRejectedValue(new Error('Cannot restore'));

      expect(await runAsync(context, 1)).toEqual({ exitCode: 1 });
      expect(errorText(context)).toContain('Cannot restore');
      const warnings: string = context.terminalProvider
        .getWarningOutput({ normalizeSpecialCharacters: false })
        .replace(/\s+/g, ' ');
      expect(warnings).toContain(
        `PNPM failed, so Rush did not save its decisions. PNPM recorded "${TARBALL_SELECTOR}": true. Add these entries`
      );
      expect(warnings).not.toContain('asks about them again');
    });

    it.each([0, 7])(
      'reports new runtime settings but not newly denied approvals after PNPM exits %s',
      async (pnpmExitCode) => {
        const context = await setupWorkspaceAsync('12.30.1');
        const edited = { useWorkspaces: true, globalAllowBuilds: { blocked: false } };
        const packageExtensions = {
          probe: { peerDependencies: { node: '*' }, peerDependenciesMeta: { node: { optional: true } } }
        };
        const result = await runPnpmAsync(context, pnpmExitCode, async () => {
          await JsonFile.saveAsync(edited, PNPM_CONFIG_FILENAME);
          await JsonFile.saveAsync(
            {
              packages: [],
              allowBuilds: { 'blocked@1.2.3': true, probe: true },
              packageExtensions,
              projectScopedOptionalPeers: true
            },
            WORKSPACE_YAML_FILENAME
          );
        });
        expect(result.exitCode).toBe(pnpmExitCode || 1);
        expect(await loadSavedConfigAsync()).toEqual(edited);
        expect(context.doRushUpdateAsync).not.toHaveBeenCalled();
        const advice = pnpmExitCode
          ? context.terminalProvider.getWarningOutput({ normalizeSpecialCharacters: false })
          : errorText(context);
        expect(advice).not.toContain('blocked@1.2.3');
        expect(advice).toContain('"probe": true');
        expect(advice).toContain('globalPackageExtensions');
        expect(advice).toContain(JSON.stringify(packageExtensions));
        expect(advice).toContain('"projectScopedOptionalPeers": true');
      }
    );

    it('retains extension advice alongside a failed write', async () => {
      const context = await setupWorkspaceAsync('12.30.1');
      const packageExtensions = { probe: { peerDependencies: { node: '*' } } };
      failStagedSave();
      const result = await runPnpmAsync(context, 0, async () => {
        await JsonFile.saveAsync(
          { packages: [], allowBuilds: { probe: true }, packageExtensions },
          WORKSPACE_YAML_FILENAME
        );
      });
      expect(result.exitCode).toBe(1);
      expect(errorText(context)).toMatch(/ENOSPC.*"probe": true.*globalPackageExtensions/);
      expect(errorText(context)).toContain(JSON.stringify(packageExtensions));
      expect(context.doRushUpdateAsync).not.toHaveBeenCalled();
    });

    it('reports the companion setting even when PNPM fails before writing an extension', async () => {
      const context = await setupWorkspaceAsync('12.30.1');
      const result = await runPnpmAsync(context, 7, async () => {
        await JsonFile.saveAsync({ packages: [], projectScopedOptionalPeers: true }, WORKSPACE_YAML_FILENAME);
      });
      expect(result.exitCode).toBe(7);
      expect(context.terminalProvider.getWarningOutput()).toContain('projectScopedOptionalPeers');
    });

    describe('with an out-of-date pnpm-workspace.yaml', () => {
      it.each(['10.27.0', '11.29.0', '12.24.0'])(
        'refuses to start PNPM %s with a removed approval still in the workspace',
        async (pnpmVersion: string) => {
          const context: IApproveBuildsTestContext = await setupAsync({
            pnpmVersion,
            // "unrelated-script" was allowed by the last "rush update", and was removed from the file afterwards
            pnpmConfig: { useWorkspaces: true, globalAllowBuilds: { esbuild: true } },
            workspaceAllowBuilds: { esbuild: true, 'unrelated-script': true }
          });

          expect(await runAsync(context, 0)).toEqual({ exitCode: 1 });
          expect(Utilities.executeCommandAsync).not.toHaveBeenCalled();
          expect(context.doRushUpdateAsync).not.toHaveBeenCalled();
          expect(errorText(context)).toMatch(/unrelated-script.*rush update/);
          expect((await loadSavedConfigAsync()).globalAllowBuilds).toEqual({ esbuild: true });
        }
      );

      it('rejects a removed approval in the effective PNPM 10 legacy list', async () => {
        const context: IApproveBuildsTestContext = await setupAsync({
          pnpmVersion: '10.27.0',
          pnpmConfig: { useWorkspaces: true, globalOnlyBuiltDependencies: ['esbuild'] },
          packageJsonPnpm: { onlyBuiltDependencies: ['esbuild', 'unrelated-script'] }
        });

        expect(await runAsync(context, 0)).toEqual({ exitCode: 1 });
        expect(Utilities.executeCommandAsync).not.toHaveBeenCalled();
        expect(errorText(context)).toMatch(/unrelated-script.*rush update/);
      });

      it('still records a package that PNPM replaced a placeholder for', async () => {
        const context: IApproveBuildsTestContext = await setupAsync({
          pnpmVersion: '11.29.0',
          pnpmConfig: { useWorkspaces: true },
          workspaceAllowBuilds: { [TARBALL_SELECTOR]: 'set this to true or false' }
        });

        expect(await runAsync(context, 0)).toEqual({ exitCode: 0 });
        expect((await loadSavedConfigAsync()).globalAllowBuilds).toEqual({ [TARBALL_SELECTOR]: true });
      });
    });
  });

  it('keeps common/config/rush valid for another Rush command during approval verification', async () => {
    const { rushConfiguration } = await setupAsync({
      pnpmVersion: '12.24.0',
      pnpmConfig: { useWorkspaces: true }
    });
    const save: typeof JsonFile.save = JsonFile.save;
    const saveSpy: jest.SpyInstance = jest.spyOn(JsonFile, 'save').mockImplementationOnce((...args) => {
      const saved: boolean = save(...args);
      // Load a second Rush configuration while the verification copy still exists.
      RushConfiguration.loadFromConfigurationFile(`${TEST_TEMP_FOLDER}/rush.json`);
      return saved;
    });

    await rushConfiguration.pnpmOptions.updateGlobalAllowBuildsAsync({ probe: true });

    expect(saveSpy).toHaveBeenCalled();
    expect((await loadSavedConfigAsync()).globalAllowBuilds).toEqual({ probe: true });
  });

  describe('with a pnpm-config.json that extends another file', () => {
    // Rush does not allow other files in the folder of pnpm-config.json
    const BASE_PNPM_CONFIG_FILENAME: string = `${TEST_TEMP_FOLDER}/base-pnpm-config.json`;
    const EXTENDS_BASE: string = '../../../base-pnpm-config.json';

    it('records an approval without changing the other file or the other settings of the file', async () => {
      await JsonFile.saveAsync(
        {
          useWorkspaces: true,
          strictPeerDependencies: true,
          pnpmWorkspaceSettings: { strictDepBuilds: false },
          globalAllowBuilds: { 'unrelated-script': false }
        },
        BASE_PNPM_CONFIG_FILENAME
      );
      const baseContent: string = await FileSystem.readFileAsync(BASE_PNPM_CONFIG_FILENAME);
      const context: IApproveBuildsTestContext = await setupAsync({
        pnpmVersion: '12.24.0',
        pnpmConfig: { extends: EXTENDS_BASE, minimumReleaseAgeMinutes: 0 },
        workspaceAllowBuilds: { 'unrelated-script': false }
      });

      expect(await runAsync(context, 0)).toEqual({ exitCode: 0 });

      expect(await loadSavedConfigAsync()).toEqual({
        extends: EXTENDS_BASE,
        minimumReleaseAgeMinutes: 0,
        '$globalAllowBuilds.inheritanceType': 'merge',
        globalAllowBuilds: { [TARBALL_SELECTOR]: true }
      });
      expect(await FileSystem.readFileAsync(BASE_PNPM_CONFIG_FILENAME)).toEqual(baseContent);
      expect(context.allowBuildsSeenByUpdate).toEqual([
        { 'unrelated-script': false, [TARBALL_SELECTOR]: true }
      ]);
    });

    it('does not bring back an inherited approval that the file hides when it records an approval', async () => {
      await JsonFile.saveAsync(
        { useWorkspaces: true, globalAllowBuilds: { 'unrelated-script': true } },
        BASE_PNPM_CONFIG_FILENAME
      );
      const context: IApproveBuildsTestContext = await setupAsync({
        pnpmVersion: '12.24.0',
        pnpmConfig: {
          extends: EXTENDS_BASE,
          '$globalAllowBuilds.inheritanceType': 'merge',
          globalAllowBuilds: null
        }
      });

      expect(await runAsync(context, 0)).toEqual({ exitCode: 0 });

      expect(await loadSavedConfigAsync()).toEqual({
        extends: EXTENDS_BASE,
        '$globalAllowBuilds.inheritanceType': 'replace',
        globalAllowBuilds: { [TARBALL_SELECTOR]: true }
      });
      // The immediate update and a later install use the same policy
      expect(context.allowBuildsSeenByUpdate).toEqual([{ [TARBALL_SELECTOR]: true }]);
      expect(
        TestUtilities.stripAnnotations(
          RushConfiguration.loadFromConfigurationFile(
            `${TEST_TEMP_FOLDER}/rush.json`
          ).defaultSubspace.getPnpmOptions()?.globalAllowBuilds
        )
      ).toEqual({ [TARBALL_SELECTOR]: true });
    });

    it('saves both PNPM 10 lists without copying inherited approvals or unmasking ignored packages', async () => {
      const ignoredPackage: string = 'rush-probe-build';
      await JsonFile.saveAsync(
        {
          useWorkspaces: true,
          globalOnlyBuiltDependencies: ['existing-allow'],
          pnpmWorkspaceSettings: { ignoredBuiltDependencies: ['base-ignore'], strictDepBuilds: false }
        },
        BASE_PNPM_CONFIG_FILENAME
      );
      const baseContent: string = await FileSystem.readFileAsync(BASE_PNPM_CONFIG_FILENAME);
      const context: IApproveBuildsTestContext = await setupAsync({
        pnpmVersion: '10.25.0',
        pnpmConfig: {
          extends: EXTENDS_BASE,
          '$pnpmWorkspaceSettings.inheritanceType': 'merge',
          pnpmWorkspaceSettings: { ignoredBuiltDependencies: null }
        }
      });

      expect(
        await runPnpmAsync(context, 0, async () => {
          await writePackageJsonPnpmAsync({
            onlyBuiltDependencies: ['existing-allow', 'new-allow'],
            ignoredBuiltDependencies: [ignoredPackage]
          });
        })
      ).toEqual({ exitCode: 0 });

      expect(await FileSystem.readFileAsync(BASE_PNPM_CONFIG_FILENAME)).toEqual(baseContent);
      expect(await loadSavedConfigAsync()).toEqual({
        extends: EXTENDS_BASE,
        globalOnlyBuiltDependencies: ['new-allow'],
        '$pnpmWorkspaceSettings.inheritanceType': 'merge',
        pnpmWorkspaceSettings: {
          '$ignoredBuiltDependencies.inheritanceType': 'replace',
          ignoredBuiltDependencies: [ignoredPackage]
        }
      });
      const options = context.subspace.getPnpmOptions()!;
      expect(options.globalOnlyBuiltDependencies).toEqual(['existing-allow', 'new-allow']);
      expect(TestUtilities.stripAnnotations(options.pnpmWorkspaceSettings?.ignoredBuiltDependencies)).toEqual(
        [ignoredPackage]
      );
      expect(
        TestUtilities.stripAnnotations(
          RushConfiguration.loadFromConfigurationFile(
            `${TEST_TEMP_FOLDER}/rush.json`
          ).defaultSubspace.getPnpmOptions()?.pnpmWorkspaceSettings
        )
      ).toEqual({ strictDepBuilds: false, ignoredBuiltDependencies: [ignoredPackage] });
    });

    it('omits inheritance types inside arrays from the workspace YAML after the parent drops its settings', async () => {
      await JsonFile.saveAsync(
        { useWorkspaces: true, pnpmWorkspaceSettings: { ignoredBuiltDependencies: ['base-ignore'] } },
        BASE_PNPM_CONFIG_FILENAME
      );
      const rules = [{ '$patterns.inheritanceType': 'replace', patterns: ['one', 'two'] }];
      const { rushConfiguration } = await setupAsync({
        pnpmVersion: '10.25.0',
        pnpmConfig: {
          extends: EXTENDS_BASE,
          '$pnpmWorkspaceSettings.inheritanceType': 'merge',
          pnpmWorkspaceSettings: { ignoredBuiltDependencies: null, rules }
        }
      });
      await rushConfiguration.pnpmOptions._addIgnoredBuiltDependenciesAsync(['declined']);
      await JsonFile.saveAsync({ useWorkspaces: true }, BASE_PNPM_CONFIG_FILENAME);

      const reloaded: RushConfiguration = RushConfiguration.loadFromConfigurationFile(
        `${TEST_TEMP_FOLDER}/rush.json`
      );
      const { workspaceFile } = InstallHelpers.resolvePnpmSettings(
        reloaded,
        reloaded.defaultSubspace,
        new Terminal(new StringBufferTerminalProvider())
      )!;
      await workspaceFile.saveAsync(WORKSPACE_YAML_FILENAME, {});

      const yaml: typeof import('js-yaml') = await import('js-yaml');
      expect(yaml.load(await FileSystem.readFileAsync(WORKSPACE_YAML_FILENAME))).toEqual({
        packages: [],
        ignoredBuiltDependencies: ['declined'],
        rules: [{ patterns: ['one', 'two'] }]
      });
      expect((await loadSavedConfigAsync()).pnpmWorkspaceSettings).toMatchObject({ rules });
    });

    it('does not change a file that overrides an inherited map with an empty one when nothing was approved', async () => {
      await JsonFile.saveAsync(
        { useWorkspaces: true, globalAllowBuilds: { old: true } },
        BASE_PNPM_CONFIG_FILENAME
      );
      const context: IApproveBuildsTestContext = await setupAsync({
        pnpmVersion: '12.24.0',
        pnpmConfig: { extends: EXTENDS_BASE, globalAllowBuilds: {} }
      });
      const configBefore: string = await FileSystem.readFileAsync(PNPM_CONFIG_FILENAME);

      expect(await runAsync(context, 0, {})).toEqual({ exitCode: 0 });

      expect(await FileSystem.readFileAsync(PNPM_CONFIG_FILENAME)).toEqual(configBefore);
      expect(context.doRushUpdateAsync).not.toHaveBeenCalled();
      // The empty map still replaces the inherited one
      expect(
        TestUtilities.stripAnnotations(
          RushConfiguration.loadFromConfigurationFile(
            `${TEST_TEMP_FOLDER}/rush.json`
          ).defaultSubspace.getPnpmOptions()?.globalAllowBuilds
        )
      ).toEqual({});
    });

    it('is rejected before PNPM runs when the legacy lists come from the other file, for PNPM 11 and newer', async () => {
      await JsonFile.saveAsync({ globalOnlyBuiltDependencies: ['esbuild'] }, BASE_PNPM_CONFIG_FILENAME);
      await JsonFile.saveAsync({ extends: EXTENDS_BASE, useWorkspaces: true }, PNPM_CONFIG_FILENAME);

      await expect(validateAsync('12.24.0')).rejects.toThrow(
        /"globalOnlyBuiltDependencies".*"esbuild" come from a file that it extends/
      );
      // PNPM 10 keeps using the legacy lists, so nothing has to be migrated
      await expect(validateAsync('10.27.0')).resolves.toBeUndefined();
    });
  });

  it('is rejected before PNPM runs when there is no pnpm-config.json to record the approvals in', async () => {
    await FileSystem.deleteFileAsync(PNPM_CONFIG_FILENAME);
    await expect(validateAsync('12.24.0')).rejects.toThrow(/cannot proceed without a pnpm-config\.json file/);
  });

  // A superuser can write to a read-only file
  (process.getuid?.() === 0 ? it.skip : it).each(['10.25.0', '12.24.0'])(
    'is rejected before PNPM %s runs when pnpm-config.json cannot be written',
    async (pnpmVersion: string) => {
      await JsonFile.saveAsync({ useWorkspaces: true }, PNPM_CONFIG_FILENAME);
      FileSystem.changePosixModeBits(PNPM_CONFIG_FILENAME, PosixModeBits.AllRead);
      try {
        await expect(validateAsync(pnpmVersion)).rejects.toThrow(
          /Cannot save .*pnpm-config\.json because it cannot be written/
        );
      } finally {
        FileSystem.changePosixModeBits(PNPM_CONFIG_FILENAME, PosixModeBits.AllRead + PosixModeBits.UserWrite);
      }
    }
  );
});

describe(`${RushPnpmCommandLineParser.name} approve-builds with subspaces`, () => {
  const PACKAGE_ROOT: string = path.resolve(__dirname, '../../..');
  const TEST_TEMP_FOLDER: string = `${PACKAGE_ROOT}/temp/rush-pnpm-approve-builds-subspaces-test`;
  // Only "own-config-subspace" has its own pnpm-config.json
  const FIXTURE_FOLDER: string = path.resolve(__dirname, '../../logic/test/repoWithSubspacesCommonCatalogs');
  const COMMON_PNPM_CONFIG_FILENAME: string = `${TEST_TEMP_FOLDER}/common/config/rush/pnpm-config.json`;
  const OWN_PNPM_CONFIG_FILENAME: string = `${TEST_TEMP_FOLDER}/common/config/subspaces/own-config-subspace/pnpm-config.json`;
  const OTHER_PNPM_CONFIG_FILENAME: string = `${TEST_TEMP_FOLDER}/common/config/subspaces/other-subspace/pnpm-config.json`;
  const TARBALL_SELECTOR: string = 'rush-probe-build@file:../../../probe.tgz';

  async function linkOwnerToAsync(linkTargetPath: string): Promise<void> {
    await FileSystem.deleteFileAsync(OWN_PNPM_CONFIG_FILENAME);
    const link = { linkTargetPath, newLinkPath: OWN_PNPM_CONFIG_FILENAME };
    try {
      await FileSystem.createSymbolicLinkFileAsync(link);
    } catch (error) {
      if (process.platform !== 'win32' || (error as NodeJS.ErrnoException).code !== 'EPERM') {
        throw error;
      }
      // Windows hosts without Developer Mode need elevated privileges to create a file symlink.
      await FileSystem.createHardLinkAsync(link);
    }
  }

  function approvalOptions(
    name: string = 'own-config-subspace',
    pnpmVersion: string = '12.24.0'
  ): Parameters<typeof RushPnpmCommandLineParser._postExecuteForTestingAsync>[0] {
    const rushConfiguration = loadApprovalConfiguration(TEST_TEMP_FOLDER, pnpmVersion);
    return {
      commandName: 'approve-builds',
      doRushUpdateAsync: jest.fn(),
      terminal: new Terminal(new StringBufferTerminalProvider()),
      rushConfiguration,
      subspace: rushConfiguration.getSubspace(name)
    };
  }

  async function validateOwnerAsync(pnpmVersion?: string): Promise<void> {
    const options = approvalOptions('own-config-subspace', pnpmVersion);
    await RushPnpmCommandLineParser._validatePnpmUsageForTestingAsync(['approve-builds'], options);
  }

  beforeEach(async () => {
    await FileSystem.deleteFolderAsync(TEST_TEMP_FOLDER);
    await FileSystem.copyFilesAsync({
      sourcePath: FIXTURE_FOLDER,
      destinationPath: TEST_TEMP_FOLDER
    });
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    await FileSystem.deleteFolderAsync(TEST_TEMP_FOLDER);
  });

  it.each(['default', 'other-subspace'])(
    'rejects the shared fallback for "%s" before PNPM runs',
    async (name) => {
      const other = name === 'default' ? 'other-subspace' : 'default';
      await expect(
        RushPnpmCommandLineParser._validatePnpmUsageForTestingAsync(
          ['approve-builds', '--yes'],
          approvalOptions(name)
        )
      ).rejects.toThrow(
        new RegExp(
          `"${name}" subspace has no pnpm-config\\.json .*also used by the "${other}" .*also allow them`
        )
      );
    }
  );

  it('accepts a subspace that has a pnpm-config.json of its own', async () => {
    await expect(validateOwnerAsync()).resolves.toBeUndefined();
  });

  it('still rejects a common .pnpmfile.cjs when ignoring hidden approval files', async () => {
    await FileSystem.writeFileAsync(`${TEST_TEMP_FOLDER}/common/config/rush/.pnpmfile.cjs`, '');
    await expect(validateOwnerAsync()).rejects.toThrow(/remove this file: .*\.pnpmfile\.cjs/);
  });

  it.each([
    ['{', 'Unexpected end of input'],
    ['{"extends":"./missing.json"}', 'missing.json'],
    ['{"extends":"@rushstack/missing-config"}', '@rushstack/missing-config'],
    ['{"extends":"./pnpm-config.json"}', 'Circular reference']
  ])('explains why a broken sibling blocks approvals: %s', async (json, cause) => {
    await FileSystem.writeFileAsync(OTHER_PNPM_CONFIG_FILENAME, json);
    await expect(validateOwnerAsync()).rejects.toThrow(
      new RegExp(
        `Build approvals are blocked until .*other-subspace[/\\\\]pnpm-config\\.json.*fixed[\\s\\S]*${cause}`
      )
    );
  });

  it.each(['10.25.0', '12.24.0'])(
    'rejects PNPM %s approval before a linked subspace config can change the common fallback',
    async (pnpmVersion: string) => {
      if (pnpmVersion === '10.25.0') {
        const base: string = `${TEST_TEMP_FOLDER}/base.json`;
        await JsonFile.saveAsync({ globalOnlyBuiltDependencies: ['hidden'] }, base);
        await JsonFile.saveAsync(
          { extends: base, useWorkspaces: true, globalOnlyBuiltDependencies: null },
          COMMON_PNPM_CONFIG_FILENAME
        );
      }
      await linkOwnerToAsync(COMMON_PNPM_CONFIG_FILENAME);
      await expect(validateOwnerAsync(pnpmVersion)).rejects.toThrow(
        /"own-config-subspace"[\s\S]*"other-subspace"/
      );
    }
  );

  describe('inherited approval scope', () => {
    const base: string = `${TEST_TEMP_FOLDER}/base.json`;

    beforeEach(async () => {
      await JsonFile.saveAsync({ globalAllowBuilds: { original: false } }, base);
      await linkOwnerToAsync(base);
      await JsonFile.saveAsync({ extends: './base.json' }, `${TEST_TEMP_FOLDER}/middle.json`);
    });

    it.each([
      { description: 'inherited', overrides: {} },
      {
        description: 'merged',
        overrides: { '$globalAllowBuilds.inheritanceType': 'merge', globalAllowBuilds: { local: false } }
      }
    ])(
      'rejects a linked source of $description approvals through multiple extends',
      async ({ overrides }) => {
        await JsonFile.saveAsync(
          { extends: '../../../../middle.json', ...overrides },
          OTHER_PNPM_CONFIG_FILENAME
        );
        const other = approvalOptions('other-subspace').subspace;
        expect(other.getPnpmOptions()?.globalAllowBuilds?.original).toBe(false);
        await expect(validateOwnerAsync()).rejects.toThrow(/"own-config-subspace"[\s\S]*"other-subspace"/);
      }
    );

    it('rejects a new policy that the common configuration would inherit', async () => {
      await JsonFile.saveAsync({}, base);
      await JsonFile.saveAsync(
        { extends: '../../../base.json', useWorkspaces: true },
        COMMON_PNPM_CONFIG_FILENAME
      );
      await expect(validateOwnerAsync()).rejects.toThrow(/common configuration/);
    });

    it('allows a child that replaces the approval map in the middle of the chain', async () => {
      await JsonFile.saveAsync(
        { extends: './base.json', globalAllowBuilds: {} },
        `${TEST_TEMP_FOLDER}/middle.json`
      );
      await JsonFile.saveAsync({ extends: '../../../../middle.json' }, OTHER_PNPM_CONFIG_FILENAME);
      await expect(validateOwnerAsync()).resolves.toBeUndefined();
    });

    it('respects append, replace and hidden ignored lists in merged workspace settings on PNPM 10', async () => {
      await JsonFile.saveAsync(
        {
          globalOnlyBuiltDependencies: ['original'],
          pnpmWorkspaceSettings: { ignoredBuiltDependencies: [] }
        },
        base
      );
      const child = {
        extends: '../../../../base.json',
        globalOnlyBuiltDependencies: [],
        '$pnpmWorkspaceSettings.inheritanceType': 'merge',
        pnpmWorkspaceSettings: { ignoredBuiltDependencies: null }
      };
      await JsonFile.saveAsync(child, OTHER_PNPM_CONFIG_FILENAME);
      await expect(validateOwnerAsync('10.25.0')).rejects.toThrow(/"other-subspace"/);
      const replaced = { ...child, '$globalOnlyBuiltDependencies.inheritanceType': 'replace' };
      await JsonFile.saveAsync(replaced, OTHER_PNPM_CONFIG_FILENAME);
      await expect(validateOwnerAsync('10.25.0')).resolves.toBeUndefined();
      await JsonFile.saveAsync(
        {
          ...replaced,
          pnpmWorkspaceSettings: { ignoredBuiltDependencies: ['local'] }
        },
        OTHER_PNPM_CONFIG_FILENAME
      );
      await expect(validateOwnerAsync('10.25.0')).rejects.toThrow(/"other-subspace"/);
    });
  });

  it.each([{ ino: 0n }, { ino: 0xffffffffffffffffn }, { ino: -1n }, { ino: 42n, dev: undefined }])(
    'distinguishes separate files from a shared link with unavailable file IDs (%p)',
    async (id) => {
      const nativeFs: typeof fs = jest.requireActual('node:fs');
      const statSync: typeof fs.statSync = nativeFs.statSync;
      jest.spyOn(nativeFs, 'statSync').mockImplementation((filename, options) => {
        const stats = statSync(filename, options);
        if (stats && options?.bigint && String(filename).endsWith('pnpm-config.json')) {
          Object.assign(stats, id);
        }
        return stats;
      });
      await expect(validateOwnerAsync()).resolves.toBeUndefined();
      await linkOwnerToAsync(COMMON_PNPM_CONFIG_FILENAME);
      await expect(validateOwnerAsync()).rejects.toThrow(
        /"own-config-subspace"[\s\S]*"other-subspace"|hard links/
      );
    }
  );

  it.each(['hard link', 'new subspace', 'swap', 'removal', 'relocation'])(
    'rechecks subspace scope after a %s during the prompt',
    async (change) => {
      const options = approvalOptions();
      const { rushConfiguration, subspace } = options;
      const before: string = await FileSystem.readFileAsync(OWN_PNPM_CONFIG_FILENAME);
      await RushPnpmCommandLineParser._validatePnpmUsageForTestingAsync(['approve-builds'], options);
      const other = change === 'new subspace' ? 'new-subspace' : 'other-subspace';
      const rush = JsonFile.load(rushConfiguration.rushJsonFile);
      let reason = `"${other}"`;
      if (change === 'hard link') {
        await FileSystem.createHardLinkAsync({
          linkTargetPath: OWN_PNPM_CONFIG_FILENAME,
          newLinkPath: OTHER_PNPM_CONFIG_FILENAME
        });
      } else if (change === 'new subspace') {
        const subspacesFile = `${rushConfiguration.commonRushConfigFolder}/subspaces.json`;
        const subspaces = JsonFile.load(subspacesFile);
        subspaces.subspaceNames.push(other);
        JsonFile.save(subspaces, subspacesFile);
        rush.projects[0].subspaceName = other;
        JsonFile.save(
          { extends: '../own-config-subspace/pnpm-config.json' },
          `${TEST_TEMP_FOLDER}/common/config/subspaces/${other}/pnpm-config.json`,
          { ensureFolderExists: true }
        );
      } else {
        reason = 'projects.*"own-config-subspace"';
        const [, , sibling, owner] = rush.projects;
        if (change === 'relocation') {
          await fs.promises.rename(`${TEST_TEMP_FOLDER}/e`, `${TEST_TEMP_FOLDER}/moved`);
          owner.projectFolder = 'moved';
        } else {
          if (change === 'swap') {
            sibling.subspaceName = owner.subspaceName;
          }
          owner.subspaceName = other;
        }
      }
      JsonFile.save(rush, rushConfiguration.rushJsonFile);
      await JsonFile.saveAsync(
        { packages: [], allowBuilds: { probe: true } },
        `${subspace.getSubspaceTempFolderPath()}/pnpm-workspace.yaml`,
        { ensureFolderExists: true }
      );
      await expect(RushPnpmCommandLineParser._postExecuteForTestingAsync(options)).rejects.toThrow(
        new RegExp(`${reason}[\\s\\S]*PNPM recorded "probe": true`)
      );
      expect(options.doRushUpdateAsync).not.toHaveBeenCalled();
      expect(await FileSystem.readFileAsync(OWN_PNPM_CONFIG_FILENAME)).toBe(before);
      const reloaded = RushConfiguration.loadFromConfigurationFile(rushConfiguration.rushJsonFile);
      expect(reloaded.getSubspace(other).getPnpmOptions()?.globalAllowBuilds).toBeUndefined();
    }
  );

  it('never writes the approvals of a subspace without its own pnpm-config.json to the shared one', async () => {
    const options = approvalOptions('default');
    const commonPnpmConfig: string = await FileSystem.readFileAsync(COMMON_PNPM_CONFIG_FILENAME);
    await FileSystem.writeFileAsync(
      `${options.subspace.getSubspaceTempFolderPath()}/pnpm-workspace.yaml`,
      JSON.stringify({ packages: [], allowBuilds: { [TARBALL_SELECTOR]: true } }),
      { ensureFolderExists: true }
    );

    // The command can still reach this point when the checks are skipped with "--rush-skip-checks"
    await expect(RushPnpmCommandLineParser._postExecuteForTestingAsync(options)).rejects.toThrow(
      /no pnpm-config\.json file of its own/
    );

    expect(options.doRushUpdateAsync).not.toHaveBeenCalled();
    expect(await FileSystem.readFileAsync(COMMON_PNPM_CONFIG_FILENAME)).toEqual(commonPnpmConfig);
  });

  it('saves both PNPM 10 lists with the repository-wide useWorkspaces setting', async () => {
    // The pnpm-config.json of the subspace does not repeat "useWorkspaces", which the common file defines
    await JsonFile.saveAsync(
      { globalOnlyBuiltDependencies: ['esbuild'], globalCatalogs: { default: { react: '^17.0.0' } } },
      OWN_PNPM_CONFIG_FILENAME
    );
    const options = approvalOptions('own-config-subspace', '10.27.0');
    const terminalProvider: StringBufferTerminalProvider = new StringBufferTerminalProvider();
    await JsonFile.saveAsync(
      {
        name: 'rush-common',
        pnpm: {
          onlyBuiltDependencies: ['esbuild', 'approved'],
          ignoredBuiltDependencies: ['rush-probe-build']
        }
      },
      `${options.subspace.getSubspaceTempFolderPath()}/package.json`,
      { ensureFolderExists: true }
    );
    await RushPnpmCommandLineParser._postExecuteForTestingAsync({
      ...options,
      terminal: new Terminal(terminalProvider)
    });

    expect(await JsonFile.loadAsync(OWN_PNPM_CONFIG_FILENAME)).toMatchObject({
      globalOnlyBuiltDependencies: ['esbuild', 'approved'],
      pnpmWorkspaceSettings: { ignoredBuiltDependencies: ['rush-probe-build'] }
    });
    expect(options.doRushUpdateAsync).toHaveBeenCalledTimes(1);
    expect(terminalProvider.getWarningOutput()).not.toContain('no place to record');
  });

  it('records the approvals in the pnpm-config.json of the subspace only', async () => {
    const options = approvalOptions();
    const { rushConfiguration, subspace, terminal } = options;
    const commonPnpmConfig: string = await FileSystem.readFileAsync(COMMON_PNPM_CONFIG_FILENAME);
    const workspaceYamlFilename: string = `${subspace.getSubspaceTempFolderPath()}/pnpm-workspace.yaml`;
    await FileSystem.writeFileAsync(
      workspaceYamlFilename,
      JSON.stringify({ packages: [], allowBuilds: { [TARBALL_SELECTOR]: true } }),
      { ensureFolderExists: true }
    );
    const allowBuildsSeenByUpdate: Array<Record<string, boolean> | undefined> = [];
    const doRushUpdateAsync: jest.Mock = jest.fn(async () => {
      const allowBuilds: Record<string, boolean> | undefined = InstallHelpers.resolvePnpmSettings(
        rushConfiguration,
        subspace,
        terminal
      )?.workspaceFile.allowBuilds;
      allowBuildsSeenByUpdate.push(allowBuilds && { ...allowBuilds });
      await FileSystem.writeFileAsync(workspaceYamlFilename, JSON.stringify({ packages: [], allowBuilds }));
    });

    await RushPnpmCommandLineParser._postExecuteForTestingAsync({ ...options, doRushUpdateAsync });

    const ownConfig: Record<string, unknown> = await JsonFile.loadAsync(OWN_PNPM_CONFIG_FILENAME);
    expect(ownConfig.globalAllowBuilds).toEqual({ [TARBALL_SELECTOR]: true });
    expect(ownConfig.globalCatalogs).toEqual({ default: { react: '^17.0.0' } });
    expect(allowBuildsSeenByUpdate).toEqual([{ [TARBALL_SELECTOR]: true }]);
    expect(await FileSystem.readFileAsync(COMMON_PNPM_CONFIG_FILENAME)).toEqual(commonPnpmConfig);
  });
});

// Approvals saved through the generated catalog sync fixture, including concurrent edits and interrupted commands.
describe(`${RushPnpmCommandLineParser.name} approve-builds sync`, () => {
  const PACKAGE_ROOT: string = path.resolve(__dirname, '../../..');
  const TEST_TEMP_FOLDER: string = `${PACKAGE_ROOT}/temp/rush-pnpm-approval-sync-test`;
  const FIXTURE_FOLDER: string = `${__dirname}/catalogSyncTestRepo`;

  async function setPnpmVersionAsync(pnpmVersion: string): Promise<void> {
    const rushJson = `${TEST_TEMP_FOLDER}/rush.json`;
    await JsonFile.saveAsync({ ...(await JsonFile.loadAsync(rushJson)), pnpmVersion }, rushJson);
  }

  function createParserForCommand(
    repoFolder: string,
    commandName: string
  ): {
    parserOptions: Parameters<typeof RushPnpmCommandLineParser._postExecuteForTestingAsync>[0];
    pnpmConfigFilename: string;
  } {
    const rushConfiguration: RushConfiguration = RushConfiguration.loadFromConfigurationFile(
      `${repoFolder}/rush.json`
    );
    const subspace: Subspace = rushConfiguration.defaultSubspace;
    const terminal: Terminal = new Terminal(new StringBufferTerminalProvider());

    return {
      parserOptions: {
        commandName,
        doRushUpdateAsync: async () => {},
        rushConfiguration,
        subspace,
        terminal
      },
      pnpmConfigFilename: `${repoFolder}/common/config/rush/pnpm-config.json`
    };
  }

  beforeEach(async () => {
    await FileSystem.deleteFolderAsync(TEST_TEMP_FOLDER);
    await FileSystem.copyFilesAsync({
      sourcePath: FIXTURE_FOLDER,
      destinationPath: TEST_TEMP_FOLDER
    });
  });

  afterEach(async () => {
    await FileSystem.deleteFolderAsync(TEST_TEMP_FOLDER);
  });

  it('keeps PNPM 10 approvals pending when a concurrent edit switches to a denylist', async () => {
    await setPnpmVersionAsync('10.27.0');
    const { parserOptions, pnpmConfigFilename } = createParserForCommand(TEST_TEMP_FOLDER, 'approve-builds');
    const temp = parserOptions.rushConfiguration.commonTempFolder;
    const pending = `${temp}/node_modules/.modules.yaml`;
    const generated = `${temp}/package.json`;
    const policy = { ...(await JsonFile.loadAsync(pnpmConfigFilename)), globalNeverBuiltDependencies: ['b'] };
    await JsonFile.saveAsync({ ignoredBuilds: ['a'] }, pending, { ensureFolderExists: true });
    await JsonFile.saveAsync({ pnpm: { onlyBuiltDependencies: [] } }, generated);
    const execute: jest.Mock = jest.fn(async () => {
      await JsonFile.saveAsync(policy, pnpmConfigFilename);
      await JsonFile.saveAsync({ ignoredBuilds: [] }, pending);
      await JsonFile.saveAsync({ pnpm: { onlyBuiltDependencies: ['a'] } }, generated);
      return { exitCode: 0, signal: null };
    });
    jest.spyOn(Utilities, 'executeCommandAsync').mockImplementation(execute);
    const doRushUpdateAsync = jest.fn();
    const originalExitCode = process.exitCode;
    try {
      await RushPnpmCommandLineParser._runForTestingAsync({ ...parserOptions, doRushUpdateAsync });
      expect(process.exitCode).toBe(1);
      expect(execute).toHaveBeenCalledTimes(1);
      expect(doRushUpdateAsync).not.toHaveBeenCalled();
      expect(await JsonFile.loadAsync(pnpmConfigFilename)).toEqual(policy);
      expect(await JsonFile.loadAsync(pending)).toEqual({ ignoredBuilds: ['a'] });
      expect(await JsonFile.loadAsync(generated)).toEqual({ pnpm: { onlyBuiltDependencies: [] } });
    } finally {
      jest.restoreAllMocks();
      process.exitCode = originalExitCode;
    }
  });

  // Rush saves only what PNPM decided. If the build settings changed while PNPM was running, it saves nothing
  // and keeps the other edit. Once the decisions are saved, a failed install keeps its new pending list.
  it.each([
    ['10.27.0', false],
    ['10.27.0', true],
    ['11.29.0', false],
    ['11.29.0', true]
  ])(
    'saves only new approval decisions on PNPM %s (concurrent edit: %s)',
    async (pnpmVersion, concurrentEdit) => {
      const rushJson = `${TEST_TEMP_FOLDER}/rush.json`;
      await JsonFile.saveAsync({ ...(await JsonFile.loadAsync(rushJson)), pnpmVersion }, rushJson);
      const { parserOptions, pnpmConfigFilename } = createParserForCommand(
        TEST_TEMP_FOLDER,
        'approve-builds'
      );
      const temp = parserOptions.rushConfiguration.commonTempFolder;
      const legacy = pnpmVersion.startsWith('10.');
      // PNPM 10.26+ records its answers in the legacy lists only when the configuration uses them. The
      // configuration matches the generated files, which PNPM may otherwise rebuild without prompting.
      const original = await JsonFile.loadAsync(pnpmConfigFilename);
      await JsonFile.saveAsync(
        {
          ...original,
          ...(legacy ? { globalOnlyBuiltDependencies: ['old'] } : { globalAllowBuilds: { old: true } })
        },
        pnpmConfigFilename
      );
      const config = await JsonFile.loadAsync(pnpmConfigFilename);
      const generated = legacy ? `${temp}/package.json` : `${temp}/pnpm-workspace.yaml`;
      const pending = `${temp}/node_modules/.modules.yaml`;
      const updated = legacy
        ? { pnpm: { onlyBuiltDependencies: ['a', 'old'] } }
        : { allowBuilds: { a: true, old: true, pending: 'set this to true or false' } };
      await JsonFile.saveAsync(
        legacy ? { pnpm: { onlyBuiltDependencies: ['old'] } } : { allowBuilds: { old: true } },
        generated
      );
      await JsonFile.saveAsync({ ignoredBuilds: ['a'] }, pending, { ensureFolderExists: true });
      const execute: jest.Mock = jest.fn(async () => {
        await JsonFile.saveAsync(updated, generated);
        await JsonFile.saveAsync({ ignoredBuilds: [] }, pending);
        if (concurrentEdit) {
          await JsonFile.saveAsync(
            {
              ...config,
              ...(legacy ? { globalOnlyBuiltDependencies: ['other'] } : { globalAllowBuilds: { old: false } })
            },
            pnpmConfigFilename
          );
        }
        return { exitCode: 0, signal: null };
      });
      jest.spyOn(Utilities, 'executeCommandAsync').mockImplementation(execute);
      // Another edit is saved while Rush records the decisions that it is about to save.
      const concurrent = { concurrent: { demo: '2.0.0' } };
      const saveAsync = JsonFile.saveAsync.bind(JsonFile);
      jest.spyOn(JsonFile, 'saveAsync').mockImplementation(async (object, file, ...rest) => {
        if (
          file.endsWith('rush-pnpm-rollback.json.tmp') &&
          (object.allowBuilds || object.onlyBuiltDependencies)
        ) {
          JsonFile.save(
            { ...JsonFile.load(pnpmConfigFilename), globalCatalogs: concurrent },
            pnpmConfigFilename
          );
        }
        return saveAsync(object, file, ...rest);
      });
      const doRushUpdateAsync = jest.fn(async () => {
        await JsonFile.saveAsync({ ignoredBuilds: ['pending'] }, pending);
        throw new Error('new pending builds');
      });
      const originalExitCode = process.exitCode;
      try {
        await RushPnpmCommandLineParser._runForTestingAsync({ ...parserOptions, doRushUpdateAsync });
        expect(process.exitCode).toBe(1);
        const saved = await JsonFile.loadAsync(pnpmConfigFilename);
        expect(saved.globalCatalogs).toEqual(concurrent);
        if (concurrentEdit) {
          expect(doRushUpdateAsync).not.toHaveBeenCalled();
          if (legacy) {
            expect(saved.globalOnlyBuiltDependencies).toEqual(['other']);
          } else {
            expect(saved.globalAllowBuilds).toEqual({ old: false });
          }
          expect(await JsonFile.loadAsync(pending)).toEqual({ ignoredBuilds: ['a'] });
          expect(await JsonFile.loadAsync(generated)).toEqual(
            legacy ? { pnpm: { onlyBuiltDependencies: ['old'] } } : { allowBuilds: { old: true } }
          );
        } else {
          expect(doRushUpdateAsync).toHaveBeenCalledTimes(1);
          if (legacy) {
            expect(saved.globalOnlyBuiltDependencies).toEqual(['old', 'a']);
          } else {
            expect(saved.globalAllowBuilds).toEqual({ old: true, a: true });
          }
          expect(await JsonFile.loadAsync(pending)).toEqual({ ignoredBuilds: ['pending'] });
          expect(await JsonFile.loadAsync(generated)).toEqual(updated);
        }
      } finally {
        jest.restoreAllMocks();
        process.exitCode = originalExitCode;
      }
    }
  );

  it('migrates both legacy build lists when approving a package on PNPM 11', async () => {
    await setPnpmVersionAsync('11.29.0');
    const { parserOptions, pnpmConfigFilename } = createParserForCommand(TEST_TEMP_FOLDER, 'approve-builds');
    await JsonFile.saveAsync(
      {
        ...(await JsonFile.loadAsync(pnpmConfigFilename)),
        globalOnlyBuiltDependencies: ['kept'],
        globalNeverBuiltDependencies: ['denied']
      },
      pnpmConfigFilename
    );
    const workspace = `${parserOptions.rushConfiguration.commonTempFolder}/pnpm-workspace.yaml`;
    await JsonFile.saveAsync({ allowBuilds: { kept: true, denied: false } }, workspace);
    const execute: jest.Mock = jest.fn(async () => {
      await JsonFile.saveAsync({ allowBuilds: { kept: true, denied: false, added: true } }, workspace);
      return { exitCode: 0, signal: null };
    });
    jest.spyOn(Utilities, 'executeCommandAsync').mockImplementation(execute);
    const originalExitCode = process.exitCode;
    try {
      await RushPnpmCommandLineParser._runForTestingAsync(parserOptions);
      expect(process.exitCode).toBe(0);
      const saved = await JsonFile.loadAsync(pnpmConfigFilename);
      expect(saved.globalAllowBuilds).toEqual({ kept: true, denied: false, added: true });
      expect(saved.globalOnlyBuiltDependencies).toBeUndefined();
      expect(saved.globalNeverBuiltDependencies).toBeUndefined();
    } finally {
      jest.restoreAllMocks();
      process.exitCode = originalExitCode;
    }
  });

  it('journals only new PNPM 10 approvals and denials, so later removals keep them saved', async () => {
    await setPnpmVersionAsync('10.27.0');
    const pnpmConfigFilename = `${TEST_TEMP_FOLDER}/common/config/rush/pnpm-config.json`;
    await JsonFile.saveAsync(
      {
        useWorkspaces: true,
        globalOnlyBuiltDependencies: ['old'],
        pnpmWorkspaceSettings: { ignoredBuiltDependencies: ['ignored'] }
      },
      pnpmConfigFilename
    );
    const { parserOptions } = createParserForCommand(TEST_TEMP_FOLDER, 'approve-builds');
    const temp = parserOptions.rushConfiguration.commonTempFolder;
    const generated = `${temp}/package.json`;
    await JsonFile.saveAsync({ pnpm: { onlyBuiltDependencies: ['old'] } }, generated);
    // As generated from "pnpmWorkspaceSettings" by the last "rush install"
    await JsonFile.saveAsync(
      { packages: [], ignoredBuiltDependencies: ['ignored'] },
      `${temp}/pnpm-workspace.yaml`
    );
    const execute: jest.Mock = jest.fn(async () => {
      await JsonFile.saveAsync(
        { pnpm: { onlyBuiltDependencies: ['a', 'old'], ignoredBuiltDependencies: ['ignored', 'b'] } },
        generated
      );
      return { exitCode: 0, signal: null };
    });
    jest.spyOn(Utilities, 'executeCommandAsync').mockImplementation(execute);
    let journal: RushPnpmSyncState.IRushPnpmRollback | undefined;
    const saveAsync = JsonFile.saveAsync.bind(JsonFile);
    jest.spyOn(JsonFile, 'saveAsync').mockImplementation(async (object, file, ...rest) => {
      if (file.includes('rush-pnpm-rollback.json') && object.onlyBuiltDependencies) {
        journal = object;
      }
      return saveAsync(object, file, ...rest);
    });
    const originalExitCode = process.exitCode;
    try {
      await RushPnpmCommandLineParser._runForTestingAsync({ ...parserOptions, doRushUpdateAsync: jest.fn() });
      expect(process.exitCode).toBe(0);
      expect((await JsonFile.loadAsync(pnpmConfigFilename)).globalOnlyBuiltDependencies).toEqual([
        'old',
        'a'
      ]);
      expect(journal?.onlyBuiltDependencies).toEqual(['a']);
      expect(journal?.ignoredBuiltDependencies).toEqual(['b']);
      // Later removal of unrelated approvals and denials must not make either new decision pending again.
      await JsonFile.saveAsync(
        {
          useWorkspaces: true,
          globalOnlyBuiltDependencies: ['a'],
          pnpmWorkspaceSettings: { ignoredBuiltDependencies: ['b'] }
        },
        pnpmConfigFilename
      );
      const saved = PnpmOptionsConfiguration.loadFromJsonFileOrThrow(pnpmConfigFilename, temp);
      expect(RushPnpmSyncState.wereBuildDecisionsSaved(journal!, saved)).toBe(true);
    } finally {
      jest.restoreAllMocks();
      process.exitCode = originalExitCode;
    }
  });
});
