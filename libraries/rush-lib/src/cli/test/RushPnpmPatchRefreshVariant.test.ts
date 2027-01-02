// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import * as path from 'node:path';

import { FileSystem, JsonFile } from '@rushstack/node-core-library';
import { StringBufferTerminalProvider, Terminal } from '@rushstack/terminal';

import { RushConfiguration } from '../../api/RushConfiguration';
import { RUSH_PNPM_INSTALLED_VARIANT_FILENAME } from '../../logic/pnpm/RushPnpmSyncState';
import { Utilities } from '../../utilities/Utilities';
import { RushPnpmCommandLineParser } from '../RushPnpmCommandLineParser';

// The update after a patch change refreshes the lockfile of one variant, so its checks must use the same one.
describe(`${RushPnpmCommandLineParser.name} patch refresh variant`, () => {
  const PACKAGE_ROOT: string = path.resolve(__dirname, '../../..');
  const TEST_TEMP_FOLDER: string = `${PACKAGE_ROOT}/temp/rush-pnpm-patch-variant-test`;
  const FIXTURE_FOLDER: string = `${__dirname}/catalogSyncTestRepo`;

  interface IVariantState {
    installed?: string | null;
    recorded?: string | null;
    current?: string;
    environment?: string;
  }

  async function setUpAsync(
    commandName: string,
    { installed, recorded, current }: IVariantState
  ): Promise<{
    parserOptions: Parameters<typeof RushPnpmCommandLineParser._runForTestingAsync>[0];
    pnpmConfigFilename: string;
    temp: string;
  }> {
    const rushJson: string = `${TEST_TEMP_FOLDER}/rush.json`;
    await JsonFile.saveAsync(
      {
        ...(await JsonFile.loadAsync(rushJson)),
        pnpmVersion: '11.29.0',
        variants: [{ variantName: 'canary', description: 'Canary' }]
      },
      rushJson
    );
    const rushConfiguration: RushConfiguration = RushConfiguration.loadFromConfigurationFile(rushJson);
    const temp: string = rushConfiguration.defaultSubspace.getSubspaceTempFolderPath();
    if (installed !== undefined) {
      await JsonFile.saveAsync({ variant: installed }, `${temp}/last-install.flag`);
    }
    if (recorded !== undefined) {
      await JsonFile.saveAsync({ variant: recorded }, `${temp}/${RUSH_PNPM_INSTALLED_VARIANT_FILENAME}`);
    }
    if (current !== undefined) {
      await JsonFile.saveAsync({ variant: current }, rushConfiguration.currentVariantJsonFilePath);
    }
    return {
      parserOptions: {
        commandName,
        doRushUpdateAsync: async () => {},
        rushConfiguration,
        subspace: rushConfiguration.defaultSubspace,
        terminal: new Terminal(new StringBufferTerminalProvider())
      },
      pnpmConfigFilename: `${TEST_TEMP_FOLDER}/common/config/rush/pnpm-config.json`,
      temp
    };
  }

  const originalVariant: string | undefined = process.env.RUSH_VARIANT;
  const originalExitCode: typeof process.exitCode = process.exitCode;

  beforeEach(async () => {
    delete process.env.RUSH_VARIANT;
    await FileSystem.deleteFolderAsync(TEST_TEMP_FOLDER);
    await FileSystem.copyFilesAsync({ sourcePath: FIXTURE_FOLDER, destinationPath: TEST_TEMP_FOLDER });
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    process.exitCode = originalExitCode;
    if (originalVariant === undefined) {
      delete process.env.RUSH_VARIANT;
    } else {
      process.env.RUSH_VARIANT = originalVariant;
    }
    await FileSystem.deleteFolderAsync(TEST_TEMP_FOLDER);
  });

  it.each([
    // After an update of "canary", only the lockfile of the default variant still needs the patch change.
    { state: { installed: 'canary' }, pending: 'default', refresh: false },
    { state: { installed: 'canary' }, pending: 'canary', refresh: true },
    // A failed update invalidated the flag, but the variant was recorded.
    { state: { recorded: 'canary' }, pending: 'default', refresh: false },
    { state: { recorded: 'canary' }, pending: 'canary', refresh: true },
    // Without a record of the subspace, the variant that Rush installed last.
    { state: { current: 'canary' }, pending: 'default', refresh: false },
    { state: { current: 'canary' }, pending: 'canary', refresh: true },
    { state: { installed: null }, pending: 'default', refresh: true },
    { state: { installed: null }, pending: 'canary', refresh: false },
    { state: { installed: null, environment: 'canary' }, pending: 'canary', refresh: true },
    { state: { installed: 'canary', environment: 'canary' }, pending: 'default', refresh: false }
  ])(
    'refreshes an identical patch-commit retry with $state if the lockfile of $pending is pending: $refresh',
    async ({ state, pending, refresh }: { state: IVariantState; pending: string; refresh: boolean }) => {
      const { parserOptions, temp } = await setUpAsync('patch-commit', state);
      if (state.environment !== undefined) process.env.RUSH_VARIANT = state.environment;
      const patch: string = `${temp}/patches/a.patch`;
      const edits: string = `${temp}/node_modules/.pnpm_patches`;
      await FileSystem.writeFileAsync(patch, 'unchanged', { ensureFolderExists: true });
      await FileSystem.writeFileAsync(
        `${temp}/.pnpm-patch-refresh${pending === 'default' ? '' : `-${pending}`}.flag`,
        ''
      );
      await JsonFile.saveAsync(
        { [`${edits}/a@1.0.0`]: { patchedPkg: 'a@1.0.0', applyToAll: false } },
        `${edits}/state.json`,
        { ensureFolderExists: true }
      );
      await FileSystem.ensureFolderAsync(`${edits}/a@1.0.0`);
      // PNPM writes the same patch again.
      const execute: jest.Mock = jest.fn(async () => {
        await FileSystem.writeFileAsync(patch, 'unchanged');
        return { exitCode: 0, signal: null };
      });
      jest.spyOn(Utilities, 'executeCommandAsync').mockImplementation(execute);
      const warning: jest.SpyInstance = jest.spyOn(parserOptions.terminal, 'writeWarningLine');
      const doRushUpdateAsync: jest.Mock = jest.fn().mockResolvedValue(undefined);
      await RushPnpmCommandLineParser._runForTestingAsync({ ...parserOptions, doRushUpdateAsync }, [
        'a@1.0.0'
      ]);
      expect(process.exitCode).toBe(0);
      expect(doRushUpdateAsync).toHaveBeenCalledTimes(refresh ? 1 : 0);
      expect(warning).not.toHaveBeenCalledWith(expect.stringContaining('has not been applied'));
    }
  );

  it('names the variant that the subspace installed when the saved patches must be applied first', async () => {
    const { parserOptions, pnpmConfigFilename, temp } = await setUpAsync('patch-commit', {
      installed: 'canary'
    });
    const generated: string = `${temp}/patches/a.patch`;
    // The saved mapping changed after Rush generated the workspace.
    await JsonFile.saveAsync(
      {
        ...(await JsonFile.loadAsync(pnpmConfigFilename)),
        globalPatchedDependencies: { 'a@1.0.0': 'patches/manual.patch' }
      },
      pnpmConfigFilename
    );
    await FileSystem.appendToFileAsync(
      `${temp}/pnpm-workspace.yaml`,
      '\npatchedDependencies: { a@1.0.0: patches/a.patch }\n'
    );
    await FileSystem.writeFileAsync(`${TEST_TEMP_FOLDER}/common/pnpm-patches/a.patch`, 'V1', {
      ensureFolderExists: true
    });
    await FileSystem.writeFileAsync(generated, 'V1', { ensureFolderExists: true });
    const execute: jest.Mock = jest.fn(async () => {
      await FileSystem.writeFileAsync(generated, 'V2');
      return { exitCode: 0, signal: null };
    });
    jest.spyOn(Utilities, 'executeCommandAsync').mockImplementation(execute);
    const error: jest.SpyInstance = jest.spyOn(parserOptions.terminal, 'writeErrorLine');
    const doRushUpdateAsync: jest.Mock = jest.fn();
    await RushPnpmCommandLineParser._runForTestingAsync({ ...parserOptions, doRushUpdateAsync }, ['edit']);
    expect(process.exitCode).toBe(1);
    expect(error).toHaveBeenCalledWith(
      // The terminal wraps long messages.
      expect.stringMatching(/are not the ones that PNPM changed[\s\S]*"rush\s+update\s+--variant\s+canary"/)
    );
    expect(doRushUpdateAsync).not.toHaveBeenCalled();
  });
});
