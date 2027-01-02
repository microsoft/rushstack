// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import * as path from 'node:path';

import { FileSystem, JsonFile } from '@rushstack/node-core-library';
import { StringBufferTerminalProvider, Terminal } from '@rushstack/terminal';

import { RushConfiguration } from '../../api/RushConfiguration';
import type { Subspace } from '../../api/Subspace';
import { PnpmOptionsConfiguration } from '../../logic/pnpm/PnpmOptionsConfiguration';
import * as RushPnpmSyncState from '../../logic/pnpm/RushPnpmSyncState';
import { Utilities } from '../../utilities/Utilities';
import { RushPnpmCommandLineParser } from '../RushPnpmCommandLineParser';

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

  it('journals the explicit denial of a saved approval, so that an interruption restores the pending build', async () => {
    await setPnpmVersionAsync('11.29.0');
    const { parserOptions, pnpmConfigFilename } = createParserForCommand(TEST_TEMP_FOLDER, 'approve-builds');
    const temp = parserOptions.rushConfiguration.commonTempFolder;
    await JsonFile.saveAsync(
      { ...(await JsonFile.loadAsync(pnpmConfigFilename)), globalAllowBuilds: { probe: true, kept: true } },
      pnpmConfigFilename
    );
    const approved = PnpmOptionsConfiguration.loadFromJsonFileOrThrow(pnpmConfigFilename, temp);
    const workspace = `${temp}/pnpm-workspace.yaml`;
    await JsonFile.saveAsync({ allowBuilds: { probe: true, kept: true } }, workspace);
    const execute: jest.Mock = jest.fn(async () => {
      await JsonFile.saveAsync({ allowBuilds: { probe: false, kept: true } }, workspace);
      return { exitCode: 0, signal: null };
    });
    jest.spyOn(Utilities, 'executeCommandAsync').mockImplementation(execute);
    let journal: RushPnpmSyncState.IRushPnpmRollback | undefined;
    const saveAsync = JsonFile.saveAsync.bind(JsonFile);
    jest.spyOn(JsonFile, 'saveAsync').mockImplementation(async (object, file, ...rest) => {
      if (file.includes('rush-pnpm-rollback.json') && object.allowBuilds) {
        journal = object;
      }
      return saveAsync(object, file, ...rest);
    });
    const originalExitCode = process.exitCode;
    try {
      await RushPnpmCommandLineParser._runForTestingAsync({ ...parserOptions, doRushUpdateAsync: jest.fn() });
      expect(process.exitCode).toBe(0);
      expect((await JsonFile.loadAsync(pnpmConfigFilename)).globalAllowBuilds).toEqual({
        probe: false,
        kept: true
      });
      // The entry that changed is a decision, but the approval that PNPM left as it was is not.
      expect(journal?.allowBuilds).toEqual({ probe: false });
      expect(RushPnpmSyncState.wereBuildDecisionsSaved(journal!, approved)).toBe(false);
      const saved = PnpmOptionsConfiguration.loadFromJsonFileOrThrow(pnpmConfigFilename, temp);
      expect(RushPnpmSyncState.wereBuildDecisionsSaved(journal!, saved)).toBe(true);
    } finally {
      jest.restoreAllMocks();
      process.exitCode = originalExitCode;
    }
  });
});
