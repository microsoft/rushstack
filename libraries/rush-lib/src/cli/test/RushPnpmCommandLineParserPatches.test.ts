// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import * as fs from 'node:fs';
import * as path from 'node:path';

import { FileSystem, JsonFile } from '@rushstack/node-core-library';
import { StringBufferTerminalProvider, Terminal } from '@rushstack/terminal';

import { RushConfiguration } from '../../api/RushConfiguration';
import type { Subspace } from '../../api/Subspace';
import { RushPnpmCommandLineParser } from '../RushPnpmCommandLineParser';
import { getPatchFileHash, isRushPnpmLockHeldByParent } from '../../logic/pnpm/RushPnpmSyncState';
import { Utilities } from '../../utilities/Utilities';

// How a process that this one starts sees the lock marker, with this process as its parent.
function isLockHeldForChild(environment: NodeJS.ProcessEnv, folder: string): boolean {
  const owners: [number, ...string[]][] = JSON.parse(environment._RUSH_PNPM_LOCK_OWNER ?? '[]');
  return isRushPnpmLockHeldByParent(folder, {
    _RUSH_PNPM_LOCK_OWNER: JSON.stringify(
      owners.map(([pid, ...owner]) => [pid === process.pid ? process.ppid : pid, ...owner])
    )
  });
}

// Whether `name` has the name of a temporary file that Rush writes before publishing `target`.
function isTemporaryFileFor(name: string, target: string): boolean {
  return name.startsWith(target) && /^\.[0-9a-f]{16}\.tmp$/.test(name.slice(target.length));
}

function isTemporaryFileOf(file: string, target: string): boolean {
  return (
    path.dirname(path.resolve(file)) === path.dirname(path.resolve(target)) &&
    isTemporaryFileFor(path.basename(file), path.basename(target))
  );
}

async function getTemporaryFilesAsync(target: string): Promise<string[]> {
  return (await FileSystem.readFolderItemNamesAsync(path.dirname(target))).filter((name) =>
    isTemporaryFileFor(name, path.basename(target))
  );
}

describe(`${RushPnpmCommandLineParser.name} patch sync`, () => {
  const PACKAGE_ROOT: string = path.resolve(__dirname, '../../..');
  const TEST_TEMP_FOLDER: string = `${PACKAGE_ROOT}/temp/rush-pnpm-patch-sync-test`;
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

  it.each([
    { key: 'a@1.0.0', edit: 'a@1.0.0', otherEdit: 'a@3.0.0' },
    { key: 'a@^1', edit: 'a@1.0.0', otherEdit: 'a@2.0.0' },
    { key: 'a@*', edit: 'a@1.0.0-beta.1', otherEdit: 'a@1.0.0.bak' },
    { key: 'a', edit: 'a@1.0.0', otherEdit: 'a@1.0.0.bak' },
    { key: 'constructor', edit: 'constructor@1.0.0', otherEdit: 'other@1.0.0', interactive: true },
    { key: '@scope/a', edit: '@scope/a@1.0.0', otherEdit: '@scope/another@1.0.0' },
    { key: '@scope/a@~1.2', edit: '@scope/a@1.2.1', otherEdit: '@scope/a@1.3.0', interactive: true },
    { key: '@scope/a@1.0.0', edit: '@scope/a@1.0.0', otherEdit: '@scope/a@2.0.0', interactive: true }
  ])(
    'refuses PNPM 10 patch-remove for an occupied $key edit until it is moved aside',
    async ({ key, edit, otherEdit, interactive }) => {
      await setPnpmVersionAsync('10.27.0');
      const { parserOptions, pnpmConfigFilename } = createParserForCommand(TEST_TEMP_FOLDER, 'patch-remove');
      const temp = parserOptions.subspace.getSubspaceTempFolderPath();
      const generated = `${temp}/package.json`;
      const committed = `${TEST_TEMP_FOLDER}/common/pnpm-patches/a.patch`;
      const edits = `${temp}/node_modules/.pnpm_patches`;
      const folder = path.join(edits, edit);
      const other = path.join(edits, otherEdit);
      const args = interactive ? [] : ['b@2.0.0', key];
      const otherMapping = { 'b@2.0.0': 'patches/b.patch' };
      const mappings = { [key]: 'patches/a.patch', ...otherMapping };
      const retained = interactive ? otherMapping : undefined;
      await JsonFile.saveAsync(
        { ...(await JsonFile.loadAsync(pnpmConfigFilename)), globalPatchedDependencies: mappings },
        pnpmConfigFilename
      );
      await JsonFile.saveAsync({ pnpm: { patchedDependencies: mappings } }, generated);
      await FileSystem.writeFileAsync(committed, 'original', { ensureFolderExists: true });
      await FileSystem.writeFileAsync(`${temp}/patches/a.patch`, 'original', { ensureFolderExists: true });
      await FileSystem.writeFileAsync(`${folder}/index.js`, 'unsaved', { ensureFolderExists: true });
      await FileSystem.writeFileAsync(`${other}/index.js`, 'other edit', { ensureFolderExists: true });
      const state = { [folder]: { patchedPkg: key, applyToAll: key === '@scope/a' } };
      await JsonFile.saveAsync(state, `${edits}/state.json`);
      const execute: jest.Mock = jest.fn(async () => {
        await JsonFile.saveAsync({ pnpm: retained ? { patchedDependencies: retained } : {} }, generated);
        await FileSystem.deleteFileAsync(`${temp}/patches/a.patch`);
        return { exitCode: 0, signal: null };
      });
      jest.spyOn(Utilities, 'executeCommandAsync').mockImplementation(execute);
      const error = jest.spyOn(parserOptions.terminal, 'writeErrorLine');
      const doRushUpdateAsync = jest.fn();
      const originalExitCode = process.exitCode;
      try {
        execute.mockResolvedValueOnce({ exitCode: 0, signal: null });
        await RushPnpmCommandLineParser._runForTestingAsync({ ...parserOptions, doRushUpdateAsync }, [
          key,
          '--help',
          '--color=always'
        ]);
        expect(process.exitCode).toBe(0);
        expect(execute).toHaveBeenCalledTimes(1);
        execute.mockClear();
        await RushPnpmCommandLineParser._runForTestingAsync({ ...parserOptions, doRushUpdateAsync }, args);
        expect(process.exitCode).toBe(1);
        expect(error).toHaveBeenCalledWith(expect.stringContaining(folder));
        // Only the interactive target is unknown until PNPM returns. Undo its generated changes.
        expect(execute).toHaveBeenCalledTimes(interactive ? 1 : 0);
        expect((await JsonFile.loadAsync(generated)).pnpm.patchedDependencies).toEqual(mappings);
        expect(await FileSystem.readFileAsync(`${temp}/patches/a.patch`)).toBe('original');
        expect(doRushUpdateAsync).not.toHaveBeenCalled();
        expect((await JsonFile.loadAsync(pnpmConfigFilename)).globalPatchedDependencies).toEqual(mappings);
        expect(await FileSystem.readFileAsync(committed)).toBe('original');
        expect(await FileSystem.readFileAsync(`${folder}/index.js`)).toBe('unsaved');
        expect(await FileSystem.existsAsync(`${temp}/.pnpm-patch-refresh.flag`)).toBe(false);
        expect(await FileSystem.existsAsync(`${temp}/rush-pnpm-rollback.json`)).toBe(false);

        // Moving the edit aside leaves a stale state entry, but frees the default folder for reuse.
        await FileSystem.moveAsync({ sourcePath: folder, destinationPath: `${temp}/saved-edit` });
        execute.mockClear();
        await RushPnpmCommandLineParser._runForTestingAsync({ ...parserOptions, doRushUpdateAsync }, args);
        expect(process.exitCode).toBe(0);
        expect(execute).toHaveBeenCalledTimes(1);
        expect(doRushUpdateAsync).toHaveBeenCalledTimes(1);
        expect((await JsonFile.loadAsync(pnpmConfigFilename)).globalPatchedDependencies).toEqual(retained);
        expect(await FileSystem.existsAsync(committed)).toBe(false);
        expect(await FileSystem.readFileAsync(`${temp}/saved-edit/index.js`)).toBe('unsaved');
        expect(await FileSystem.readFileAsync(`${other}/index.js`)).toBe('other edit');
        expect(await JsonFile.loadAsync(`${edits}/state.json`)).toEqual(state);
      } finally {
        jest.restoreAllMocks();
        process.exitCode = originalExitCode;
      }
    }
  );

  it.each(['a@1.0.0', 'a@^1'])(
    'keeps the more specific PNPM 10 edit for %s when removing fallback keys',
    async (key) => {
      await setPnpmVersionAsync('10.27.0');
      const { parserOptions, pnpmConfigFilename } = createParserForCommand(TEST_TEMP_FOLDER, 'patch-remove');
      const temp = parserOptions.subspace.getSubspaceTempFolderPath();
      const retained = { [key]: 'patches/one.patch' };
      const removed = key === 'a@1.0.0' ? ['a', 'a@^1'] : ['a'];
      const mappings = { a: 'patches/all.patch', 'a@^1': 'patches/range.patch', ...retained };
      await JsonFile.saveAsync({ globalPatchedDependencies: mappings }, pnpmConfigFilename);
      const manifest = `${temp}/package.json`;
      await JsonFile.saveAsync({ pnpm: { patchedDependencies: mappings } }, manifest);
      await FileSystem.writeFileAsync(`${temp}/node_modules/.pnpm_patches/a@1.0.0/index.js`, 'edit', {
        ensureFolderExists: true
      });
      const execute: jest.Mock = jest.fn(async () => {
        await JsonFile.saveAsync({ pnpm: { patchedDependencies: retained } }, manifest);
        return { exitCode: 0, signal: null };
      });
      jest.spyOn(Utilities, 'executeCommandAsync').mockImplementation(execute);
      const originalExitCode = process.exitCode;
      try {
        await RushPnpmCommandLineParser._runForTestingAsync(parserOptions, removed);
        expect(process.exitCode).toBe(0);
        expect((await JsonFile.loadAsync(pnpmConfigFilename)).globalPatchedDependencies).toEqual(retained);
      } finally {
        jest.restoreAllMocks();
        process.exitCode = originalExitCode;
      }
    }
  );

  it.each([[['a@1.0.0']], [[]]])(
    'refuses a PNPM 10 patch-remove of a patch set by unsupportedPackageJsonSettings (targets: %j)',
    async (targets) => {
      await setPnpmVersionAsync('10.27.0');
      const { parserOptions, pnpmConfigFilename } = createParserForCommand(TEST_TEMP_FOLDER, 'patch-remove');
      const temp = parserOptions.subspace.getSubspaceTempFolderPath();
      const generated = `${temp}/package.json`;
      const committed = `${TEST_TEMP_FOLDER}/common/pnpm-patches/a.patch`;
      const mappings = { 'a@1.0.0': 'patches/a.patch' };
      const config = {
        ...(await JsonFile.loadAsync(pnpmConfigFilename)),
        unsupportedPackageJsonSettings: { pnpm: { patchedDependencies: mappings } }
      };
      await JsonFile.saveAsync(config, pnpmConfigFilename);
      await JsonFile.saveAsync({ pnpm: { patchedDependencies: mappings } }, generated);
      await FileSystem.writeFileAsync(committed, 'original', { ensureFolderExists: true });
      await FileSystem.writeFileAsync(`${temp}/patches/a.patch`, 'original', { ensureFolderExists: true });
      const execute: jest.Mock = jest.fn(async () => {
        await JsonFile.saveAsync({ pnpm: {} }, generated);
        await FileSystem.deleteFileAsync(`${temp}/patches/a.patch`);
        return { exitCode: 0, signal: null };
      });
      jest.spyOn(Utilities, 'executeCommandAsync').mockImplementation(execute);
      const error = jest.spyOn(parserOptions.terminal, 'writeErrorLine');
      const doRushUpdateAsync = jest.fn();
      const originalExitCode = process.exitCode;
      try {
        await RushPnpmCommandLineParser._runForTestingAsync({ ...parserOptions, doRushUpdateAsync }, targets);
        expect(process.exitCode).toBe(1);
        expect(error).toHaveBeenCalledWith(expect.stringContaining('"unsupportedPackageJsonSettings"'));
        // Without targets, the removal is known only after PNPM runs. Undo its generated changes.
        expect(execute).toHaveBeenCalledTimes(targets.length ? 0 : 1);
        expect(await JsonFile.loadAsync(generated)).toEqual({ pnpm: { patchedDependencies: mappings } });
        expect(await FileSystem.readFileAsync(`${temp}/patches/a.patch`)).toBe('original');
        expect(await JsonFile.loadAsync(pnpmConfigFilename)).toEqual(config);
        expect(await FileSystem.readFileAsync(committed)).toBe('original');
        expect(doRushUpdateAsync).not.toHaveBeenCalled();
        expect(await FileSystem.existsAsync(`${temp}/.pnpm-patch-refresh.flag`)).toBe(false);
        expect(await FileSystem.existsAsync(`${temp}/rush-pnpm-rollback.json`)).toBe(false);
      } finally {
        jest.restoreAllMocks();
        process.exitCode = originalExitCode;
      }
    }
  );

  it.each([undefined, 'old'])(
    'publishes a patch file atomically before the mapping that refers to it (committed: %s)',
    async (old) => {
      await setPnpmVersionAsync('11.29.0');
      const { parserOptions, pnpmConfigFilename } = createParserForCommand(TEST_TEMP_FOLDER, 'patch-commit');
      const temp = parserOptions.subspace.getSubspaceTempFolderPath();
      const committed = `${TEST_TEMP_FOLDER}/common/pnpm-patches/a.patch`;
      const workspace = `${temp}/pnpm-workspace.yaml`;
      const mapping = '\npatchedDependencies: { a@1.0.0: patches/a.patch }\n';
      if (old) {
        await JsonFile.saveAsync(
          {
            ...(await JsonFile.loadAsync(pnpmConfigFilename)),
            globalPatchedDependencies: { 'a@1.0.0': 'patches/a.patch' }
          },
          pnpmConfigFilename
        );
        await FileSystem.appendToFileAsync(workspace, mapping);
        await FileSystem.writeFileAsync(committed, old, { ensureFolderExists: true });
        await FileSystem.writeFileAsync(`${temp}/patches/a.patch`, old, { ensureFolderExists: true });
      }
      const original = await FileSystem.readFileAsync(workspace);
      const config = await JsonFile.loadAsync(pnpmConfigFilename);
      const execute: jest.Mock = jest.fn(async () => {
        await FileSystem.writeFileAsync(`${temp}/patches/a.patch`, 'new', { ensureFolderExists: true });
        if (!old) await FileSystem.writeFileAsync(workspace, `${original}${mapping}`);
        return { exitCode: 0, signal: null };
      });
      jest.spyOn(Utilities, 'executeCommandAsync').mockImplementation(execute);
      const writeFileAsync = FileSystem.writeFileAsync.bind(FileSystem);
      const write = jest.spyOn(FileSystem, 'writeFileAsync').mockImplementation(async (file, ...rest) => {
        if (isTemporaryFileOf(file, committed)) {
          expect(await JsonFile.loadAsync(pnpmConfigFilename)).toEqual(config);
          // Fail after a partial write.
          await writeFileAsync(file, 'ne');
          throw new Error('ENOSPC');
        }
        return writeFileAsync(file, ...rest);
      });
      const doRushUpdateAsync = jest.fn();
      const originalExitCode = process.exitCode;
      try {
        await RushPnpmCommandLineParser._runForTestingAsync({ ...parserOptions, doRushUpdateAsync }, [
          'edit'
        ]);
        expect(process.exitCode).toBe(1);
        expect(await JsonFile.loadAsync(pnpmConfigFilename)).toEqual(config);
        expect(await FileSystem.existsAsync(committed)).toBe(!!old);
        if (old) expect(await FileSystem.readFileAsync(committed)).toBe(old);
        expect(await getTemporaryFilesAsync(committed)).toEqual([]);
        expect(await FileSystem.readFileAsync(workspace)).toBe(original);
        expect(await FileSystem.existsAsync(`${temp}/rush-pnpm-rollback.json`)).toBe(false);
        expect(doRushUpdateAsync).not.toHaveBeenCalled();

        write.mockRestore();
        await RushPnpmCommandLineParser._runForTestingAsync({ ...parserOptions, doRushUpdateAsync }, [
          'edit'
        ]);
        expect(process.exitCode).toBe(0);
        expect(doRushUpdateAsync).toHaveBeenCalledTimes(1);
        expect(await FileSystem.readFileAsync(committed)).toBe('new');
        expect((await JsonFile.loadAsync(pnpmConfigFilename)).globalPatchedDependencies).toEqual({
          'a@1.0.0': 'patches/a.patch'
        });
      } finally {
        jest.restoreAllMocks();
        process.exitCode = originalExitCode;
      }
    }
  );

  it.each([
    { conflict: false, old: undefined },
    { conflict: true, old: undefined },
    { conflict: true, old: 'old' }
  ])(
    'saves a patch mapping on top of configuration edits made while publishing its file (conflict: $conflict, committed: $old)',
    async ({ conflict, old }) => {
      await setPnpmVersionAsync('11.29.0');
      const { parserOptions, pnpmConfigFilename } = createParserForCommand(TEST_TEMP_FOLDER, 'patch-commit');
      const temp = parserOptions.subspace.getSubspaceTempFolderPath();
      const committed = `${TEST_TEMP_FOLDER}/common/pnpm-patches/a.patch`;
      const workspace = `${temp}/pnpm-workspace.yaml`;
      const mapping = '\npatchedDependencies: { a@1.0.0: patches/a.patch }\n';
      if (old) {
        // Recommitting a patch changes only its contents.
        await JsonFile.saveAsync(
          {
            ...(await JsonFile.loadAsync(pnpmConfigFilename)),
            globalPatchedDependencies: { 'a@1.0.0': 'patches/a.patch' }
          },
          pnpmConfigFilename
        );
        await FileSystem.appendToFileAsync(workspace, mapping);
        await FileSystem.writeFileAsync(committed, old, { ensureFolderExists: true });
        await FileSystem.writeFileAsync(`${temp}/patches/a.patch`, old, { ensureFolderExists: true });
      }
      const original = await FileSystem.readFileAsync(workspace);
      const execute: jest.Mock = jest.fn(async () => {
        await FileSystem.writeFileAsync(`${temp}/patches/a.patch`, 'new', { ensureFolderExists: true });
        if (!old) await FileSystem.writeFileAsync(workspace, `${original}${mapping}`);
        return { exitCode: 0, signal: null };
      });
      jest.spyOn(Utilities, 'executeCommandAsync').mockImplementation(execute);
      const edited = {
        ...(await JsonFile.loadAsync(pnpmConfigFilename)),
        ...(conflict
          ? { globalPatchedDependencies: { 'a@1.0.0': 'patches/other.patch' } }
          : { globalCatalogs: { concurrent: { demo: '2.0.0' } } })
      };
      const writeFileAsync = FileSystem.writeFileAsync.bind(FileSystem);
      jest.spyOn(FileSystem, 'writeFileAsync').mockImplementation(async (file, ...rest) => {
        if (isTemporaryFileOf(file, committed)) {
          JsonFile.save(edited, pnpmConfigFilename);
        }
        return writeFileAsync(file, ...rest);
      });
      const error = jest.spyOn(parserOptions.terminal, 'writeErrorLine');
      const doRushUpdateAsync = jest.fn();
      const originalExitCode = process.exitCode;
      try {
        await RushPnpmCommandLineParser._runForTestingAsync({ ...parserOptions, doRushUpdateAsync }, [
          'edit'
        ]);
        const saved = await JsonFile.loadAsync(pnpmConfigFilename);
        if (conflict) {
          expect(process.exitCode).toBe(1);
          expect(error).toHaveBeenCalledWith(expect.stringContaining('while "rush-pnpm" was running'));
          expect(saved).toEqual(edited);
          // No saved mapping refers to the new file, and a rewritten file has its previous contents.
          expect(await FileSystem.existsAsync(committed)).toBe(!!old);
          if (old) expect(await FileSystem.readFileAsync(committed)).toBe(old);
          expect(doRushUpdateAsync).not.toHaveBeenCalled();
        } else {
          expect(process.exitCode).toBe(0);
          expect(saved).toEqual({ ...edited, globalPatchedDependencies: { 'a@1.0.0': 'patches/a.patch' } });
          expect(await FileSystem.readFileAsync(committed)).toBe('new');
          expect(doRushUpdateAsync).toHaveBeenCalledTimes(1);
        }
      } finally {
        jest.restoreAllMocks();
        process.exitCode = originalExitCode;
      }
    }
  );

  it.each([
    ['patches/x.patch', 'patches/x.patch'],
    ['../pnpm-patches/x.patch', '../pnpm-patches/x.patch'],
    ['../pnpm-patches/x.patch', 'patches/x.patch']
  ])('keeps a removed patch file that another mapping shares (%s, %s)', async (file, other) => {
    await setPnpmVersionAsync('11.29.0');
    const { parserOptions, pnpmConfigFilename } = createParserForCommand(TEST_TEMP_FOLDER, 'patch-remove');
    const temp = parserOptions.subspace.getSubspaceTempFolderPath();
    const committed = `${TEST_TEMP_FOLDER}/common/pnpm-patches/x.patch`;
    const generated = `${temp}/patches/x.patch`;
    const workspace = `${temp}/pnpm-workspace.yaml`;
    const original = await FileSystem.readFileAsync(workspace);
    await JsonFile.saveAsync(
      {
        ...(await JsonFile.loadAsync(pnpmConfigFilename)),
        globalPatchedDependencies: { a: file, b: other }
      },
      pnpmConfigFilename
    );
    await FileSystem.writeFileAsync(
      workspace,
      `${original}\npatchedDependencies: { a: ${file}, b: ${other} }\n`
    );
    await FileSystem.writeFileAsync(committed, 'shared', { ensureFolderExists: true });
    if (other.startsWith('patches/')) {
      await FileSystem.writeFileAsync(generated, 'shared', { ensureFolderExists: true });
    }
    // Like PNPM, delete the file of the removed patch.
    const execute: jest.Mock = jest.fn(async () => {
      await FileSystem.writeFileAsync(workspace, `${original}\npatchedDependencies: { b: ${other} }\n`);
      await FileSystem.deleteFileAsync(path.resolve(temp, file));
      return { exitCode: 0, signal: null };
    });
    jest.spyOn(Utilities, 'executeCommandAsync').mockImplementation(execute);
    const doRushUpdateAsync = jest.fn();
    const originalExitCode = process.exitCode;
    try {
      await RushPnpmCommandLineParser._runForTestingAsync({ ...parserOptions, doRushUpdateAsync }, ['a']);
      expect(process.exitCode).toBe(0);
      expect((await JsonFile.loadAsync(pnpmConfigFilename)).globalPatchedDependencies).toEqual({ b: other });
      expect(await FileSystem.readFileAsync(committed)).toBe('shared');
      expect(doRushUpdateAsync).toHaveBeenCalledTimes(1);
    } finally {
      jest.restoreAllMocks();
      process.exitCode = originalExitCode;
    }
  });

  it('removes both mappings of a committed patch file, which PNPM deletes directly', async () => {
    await setPnpmVersionAsync('9.15.9');
    const { parserOptions, pnpmConfigFilename } = createParserForCommand(TEST_TEMP_FOLDER, 'patch-remove');
    const temp = parserOptions.subspace.getSubspaceTempFolderPath();
    const committed = `${TEST_TEMP_FOLDER}/common/pnpm-patches/x.patch`;
    const generated = `${temp}/patches/x.patch`;
    const mappings = { 'a@1.0.0': '../pnpm-patches/x.patch', 'b@1.0.0': 'patches/x.patch' };
    await JsonFile.saveAsync(
      { ...(await JsonFile.loadAsync(pnpmConfigFilename)), globalPatchedDependencies: mappings },
      pnpmConfigFilename
    );
    await JsonFile.saveAsync({ pnpm: { patchedDependencies: mappings } }, `${temp}/package.json`);
    await FileSystem.writeFileAsync(committed, 'shared', { ensureFolderExists: true });
    await FileSystem.writeFileAsync(generated, 'shared', { ensureFolderExists: true });
    // Like PNPM, delete the file of each removed patch, including the committed one.
    const execute: jest.Mock = jest.fn(async () => {
      await JsonFile.saveAsync({ pnpm: {} }, `${temp}/package.json`);
      await FileSystem.deleteFileAsync(committed);
      await FileSystem.deleteFileAsync(generated);
      return { exitCode: 0, signal: null };
    });
    jest.spyOn(Utilities, 'executeCommandAsync').mockImplementation(execute);
    let journal: { patchMappingsSaved?: boolean } | undefined;
    const doRushUpdateAsync = jest.fn(async () => {
      // The record stays until the command finishes, and tells that the removal of the patches was saved.
      journal = await JsonFile.loadAsync(`${temp}/rush-pnpm-rollback.json`);
    });
    const originalExitCode = process.exitCode;
    try {
      await RushPnpmCommandLineParser._runForTestingAsync({ ...parserOptions, doRushUpdateAsync }, [
        'a@1.0.0',
        'b@1.0.0'
      ]);
      expect(process.exitCode).toBe(0);
      expect((await JsonFile.loadAsync(pnpmConfigFilename)).globalPatchedDependencies).toBeUndefined();
      expect(await FileSystem.existsAsync(committed)).toBe(false);
      expect(doRushUpdateAsync).toHaveBeenCalledTimes(1);
      expect(journal?.patchMappingsSaved).toBe(true);
    } finally {
      jest.restoreAllMocks();
      process.exitCode = originalExitCode;
    }
  });

  it('restores the direct patch that PNPM deleted if its mapping changed while PNPM was running', async () => {
    await setPnpmVersionAsync('9.15.9');
    const { parserOptions, pnpmConfigFilename } = createParserForCommand(TEST_TEMP_FOLDER, 'patch-remove');
    const temp = parserOptions.subspace.getSubspaceTempFolderPath();
    const committed = path.resolve(TEST_TEMP_FOLDER, 'common/pnpm-patches/x.patch');
    const mappings = { 'a@1.0.0': '../pnpm-patches/x.patch' };
    const config = await JsonFile.loadAsync(pnpmConfigFilename);
    await JsonFile.saveAsync({ ...config, globalPatchedDependencies: mappings }, pnpmConfigFilename);
    await JsonFile.saveAsync({ pnpm: { patchedDependencies: mappings } }, `${temp}/package.json`);
    await FileSystem.writeFileAsync(committed, 'shared', { ensureFolderExists: true });
    // PNPM removes the patch and deletes its file, while someone else maps the dependency to another patch.
    const execute: jest.Mock = jest.fn(async () => {
      await JsonFile.saveAsync({ pnpm: {} }, `${temp}/package.json`);
      await FileSystem.deleteFileAsync(committed);
      await JsonFile.saveAsync(
        { ...config, globalPatchedDependencies: { 'a@1.0.0': 'patches/other.patch' } },
        pnpmConfigFilename
      );
      return { exitCode: 0, signal: null };
    });
    jest.spyOn(Utilities, 'executeCommandAsync').mockImplementation(execute);
    const error = jest.spyOn(parserOptions.terminal, 'writeErrorLine');
    const warning = jest.spyOn(parserOptions.terminal, 'writeWarningLine');
    const doRushUpdateAsync = jest.fn();
    const originalExitCode = process.exitCode;
    try {
      await RushPnpmCommandLineParser._runForTestingAsync({ ...parserOptions, doRushUpdateAsync }, [
        'a@1.0.0'
      ]);
      expect(process.exitCode).toBe(1);
      expect(error).toHaveBeenCalledWith(expect.stringContaining('while "rush-pnpm" was running'));
      // No saved mapping refers to the file any more, but the command did not save its own, so Rush keeps it.
      expect(await FileSystem.readFileAsync(committed)).toBe('shared');
      expect(warning).toHaveBeenCalledWith(expect.stringContaining(`Rush restored "${committed}"`));
      expect(await FileSystem.existsAsync(`${temp}/rush-pnpm-rollback.json`)).toBe(false);
      expect(doRushUpdateAsync).not.toHaveBeenCalled();
    } finally {
      jest.restoreAllMocks();
      process.exitCode = originalExitCode;
    }
  });

  it('stops if the mapping of the same patch was saved while PNPM was running', async () => {
    await setPnpmVersionAsync('11.29.0');
    const { parserOptions, pnpmConfigFilename } = createParserForCommand(TEST_TEMP_FOLDER, 'patch-commit');
    const temp = parserOptions.subspace.getSubspaceTempFolderPath();
    const committed = `${TEST_TEMP_FOLDER}/common/pnpm-patches/a.patch`;
    const workspace = `${temp}/pnpm-workspace.yaml`;
    const original = await FileSystem.readFileAsync(workspace);
    let edited: unknown;
    const execute: jest.Mock = jest.fn(async () => {
      await FileSystem.writeFileAsync(`${temp}/patches/a.patch`, 'new', { ensureFolderExists: true });
      await FileSystem.writeFileAsync(
        workspace,
        `${original}\npatchedDependencies: { a@1.0.0: patches/a.patch }\n`
      );
      edited = {
        ...(await JsonFile.loadAsync(pnpmConfigFilename)),
        globalPatchedDependencies: { 'a@1.0.0': 'patches/manual.patch' }
      };
      await JsonFile.saveAsync(edited, pnpmConfigFilename);
      return { exitCode: 0, signal: null };
    });
    jest.spyOn(Utilities, 'executeCommandAsync').mockImplementation(execute);
    const error = jest.spyOn(parserOptions.terminal, 'writeErrorLine');
    const doRushUpdateAsync = jest.fn();
    const originalExitCode = process.exitCode;
    try {
      await RushPnpmCommandLineParser._runForTestingAsync({ ...parserOptions, doRushUpdateAsync }, ['edit']);
      expect(process.exitCode).toBe(1);
      expect(error).toHaveBeenCalledWith(expect.stringContaining('while "rush-pnpm" was running'));
      expect(await JsonFile.loadAsync(pnpmConfigFilename)).toEqual(edited);
      expect(await FileSystem.existsAsync(committed)).toBe(false);
      expect(doRushUpdateAsync).not.toHaveBeenCalled();
    } finally {
      jest.restoreAllMocks();
      process.exitCode = originalExitCode;
    }
  });

  it.each(['alt/a.patch', '../pnpm-patches/a.patch', 'patches/nested/a.patch'])(
    'refuses a new patch that PNPM saved to %s instead of the folder that Rush publishes',
    async (file) => {
      await setPnpmVersionAsync('11.29.0');
      const { parserOptions, pnpmConfigFilename } = createParserForCommand(TEST_TEMP_FOLDER, 'patch-commit');
      const temp = parserOptions.subspace.getSubspaceTempFolderPath();
      const workspace = `${temp}/pnpm-workspace.yaml`;
      const original = await FileSystem.readFileAsync(workspace);
      const config = await JsonFile.loadAsync(pnpmConfigFilename);
      // For example, PNPM read a "patchesDir" setting from the environment or the workspace settings.
      const execute: jest.Mock = jest.fn(async () => {
        await FileSystem.writeFileAsync(path.resolve(temp, file), 'new', { ensureFolderExists: true });
        await FileSystem.writeFileAsync(
          workspace,
          `${original}\npatchedDependencies: { a@1.0.0: ${file} }\n`
        );
        return { exitCode: 0, signal: null };
      });
      jest.spyOn(Utilities, 'executeCommandAsync').mockImplementation(execute);
      const error = jest.spyOn(parserOptions.terminal, 'writeErrorLine');
      const doRushUpdateAsync = jest.fn();
      const originalExitCode = process.exitCode;
      try {
        await RushPnpmCommandLineParser._runForTestingAsync({ ...parserOptions, doRushUpdateAsync }, [
          'edit'
        ]);
        expect(process.exitCode).toBe(1);
        expect(error).toHaveBeenCalledWith(expect.stringContaining('outside the folder that Rush publishes'));
        expect(await JsonFile.loadAsync(pnpmConfigFilename)).toEqual(config);
        expect(await FileSystem.readFileAsync(workspace)).toBe(original);
        expect(doRushUpdateAsync).not.toHaveBeenCalled();
        // An install copies only the files directly in these folders.
        expect(await FileSystem.existsAsync(`${TEST_TEMP_FOLDER}/common/pnpm-patches/nested`)).toBe(false);
        expect(await FileSystem.existsAsync(`${temp}/patches/nested`)).toBe(false);
      } finally {
        jest.restoreAllMocks();
        process.exitCode = originalExitCode;
      }
    }
  );

  it.each([
    { change: 'remapped', mappings: { 'a@1.0.0': 'patches/manual.patch' } },
    { change: 'removed', mappings: undefined }
  ])(
    'refuses a recommit of a patch that was $change in pnpm-config.json before the command started',
    async ({ mappings }) => {
      await setPnpmVersionAsync('11.29.0');
      const { parserOptions, pnpmConfigFilename } = createParserForCommand(TEST_TEMP_FOLDER, 'patch-commit');
      const temp = parserOptions.subspace.getSubspaceTempFolderPath();
      const committed = `${TEST_TEMP_FOLDER}/common/pnpm-patches/a.patch`;
      const generated = `${temp}/patches/a.patch`;
      const config: Record<string, unknown> = await JsonFile.loadAsync(pnpmConfigFilename);
      delete config.globalPatchedDependencies;
      const edited = mappings ? { ...config, globalPatchedDependencies: mappings } : config;
      // The generated workspace still has the mapping from before the configuration changed.
      await JsonFile.saveAsync(edited, pnpmConfigFilename);
      await FileSystem.appendToFileAsync(
        `${temp}/pnpm-workspace.yaml`,
        '\npatchedDependencies: { a@1.0.0: patches/a.patch }\n'
      );
      await FileSystem.writeFileAsync(committed, 'V1', { ensureFolderExists: true });
      await FileSystem.writeFileAsync(generated, 'V1', { ensureFolderExists: true });
      // PNPM rewrites the contents of the patch, but not its mapping.
      const execute: jest.Mock = jest.fn(async () => {
        await FileSystem.writeFileAsync(generated, 'V2');
        return { exitCode: 0, signal: null };
      });
      jest.spyOn(Utilities, 'executeCommandAsync').mockImplementation(execute);
      const error = jest.spyOn(parserOptions.terminal, 'writeErrorLine');
      const doRushUpdateAsync = jest.fn();
      const originalExitCode = process.exitCode;
      try {
        await RushPnpmCommandLineParser._runForTestingAsync({ ...parserOptions, doRushUpdateAsync }, [
          'edit'
        ]);
        expect(process.exitCode).toBe(1);
        expect(error).toHaveBeenCalledWith(
          // The terminal wraps long messages.
          expect.stringMatching(
            /patches of "a@1\.0\.0" in[\s\S]*are not the ones that PNPM changed[\s\S]*rush update/
          )
        );
        expect(await FileSystem.readFileAsync(committed)).toBe('V1');
        expect(await JsonFile.loadAsync(pnpmConfigFilename)).toEqual(edited);
        expect(doRushUpdateAsync).not.toHaveBeenCalled();
      } finally {
        jest.restoreAllMocks();
        process.exitCode = originalExitCode;
      }
    }
  );

  it.each([
    { where: 'only by unsupportedPackageJsonSettings', global: undefined },
    {
      where: 'by unsupportedPackageJsonSettings and to another patch by globalPatchedDependencies',
      global: { 'a@1.0.0': 'patches/global.patch' }
    }
  ])('publishes a PNPM 10 rewrite of a patch that is mapped $where', async ({ global }) => {
    await setPnpmVersionAsync('10.27.0');
    const { parserOptions, pnpmConfigFilename } = createParserForCommand(TEST_TEMP_FOLDER, 'patch-commit');
    const temp = parserOptions.subspace.getSubspaceTempFolderPath();
    const committed = `${TEST_TEMP_FOLDER}/common/pnpm-patches`;
    const mappings = { 'a@1.0.0': 'patches/a.patch' };
    const config: Record<string, unknown> = {
      ...(await JsonFile.loadAsync(pnpmConfigFilename)),
      unsupportedPackageJsonSettings: { pnpm: { patchedDependencies: mappings } },
      ...(global && { globalPatchedDependencies: global })
    };
    await JsonFile.saveAsync(config, pnpmConfigFilename);
    // PNPM 10 reads the mapping of unsupportedPackageJsonSettings from the merged manifest.
    await JsonFile.saveAsync({ pnpm: { patchedDependencies: mappings } }, `${temp}/package.json`);
    for (const folder of [committed, `${temp}/patches`]) {
      await FileSystem.writeFileAsync(`${folder}/a.patch`, 'V1', { ensureFolderExists: true });
      if (global) await FileSystem.writeFileAsync(`${folder}/global.patch`, 'G');
    }
    // PNPM rewrites the contents of the patch, but not its mapping.
    const execute: jest.Mock = jest.fn(async () => {
      await FileSystem.writeFileAsync(`${temp}/patches/a.patch`, 'V2');
      return { exitCode: 0, signal: null };
    });
    jest.spyOn(Utilities, 'executeCommandAsync').mockImplementation(execute);
    const doRushUpdateAsync = jest.fn();
    const originalExitCode = process.exitCode;
    try {
      await RushPnpmCommandLineParser._runForTestingAsync({ ...parserOptions, doRushUpdateAsync }, ['edit']);
      expect(process.exitCode).toBe(0);
      expect(await FileSystem.readFileAsync(`${committed}/a.patch`)).toBe('V2');
      expect(await JsonFile.loadAsync(pnpmConfigFilename)).toEqual(config);
      expect(doRushUpdateAsync).toHaveBeenCalledTimes(1);
    } finally {
      jest.restoreAllMocks();
      process.exitCode = originalExitCode;
    }
  });

  it.each([
    { change: 'remapped', mappings: { 'a@1.0.0': 'patches/manual.patch' }, edit: undefined },
    { change: 'removed', mappings: undefined, edit: undefined },
    { change: 'edited', mappings: { 'a@1.0.0': 'patches/a.patch' }, edit: 'USER' }
  ])(
    'stops a recommit of the same mapping if the patch was $change while PNPM was running',
    async ({ mappings, edit }) => {
      await setPnpmVersionAsync('11.29.0');
      const { parserOptions, pnpmConfigFilename } = createParserForCommand(TEST_TEMP_FOLDER, 'patch-commit');
      const temp = parserOptions.subspace.getSubspaceTempFolderPath();
      const committed = `${TEST_TEMP_FOLDER}/common/pnpm-patches/a.patch`;
      const generated = `${temp}/patches/a.patch`;
      const workspace = `${temp}/pnpm-workspace.yaml`;
      await JsonFile.saveAsync(
        {
          ...(await JsonFile.loadAsync(pnpmConfigFilename)),
          globalPatchedDependencies: { 'a@1.0.0': 'patches/a.patch' }
        },
        pnpmConfigFilename
      );
      await FileSystem.appendToFileAsync(workspace, '\npatchedDependencies: { a@1.0.0: patches/a.patch }\n');
      await FileSystem.writeFileAsync(committed, 'V1', { ensureFolderExists: true });
      await FileSystem.writeFileAsync(generated, 'V1', { ensureFolderExists: true });
      let config: unknown;
      // PNPM rewrites the contents of the patch, but not its mapping.
      const execute: jest.Mock = jest.fn(async () => {
        await FileSystem.writeFileAsync(generated, 'V2');
        const latest: Record<string, unknown> = await JsonFile.loadAsync(pnpmConfigFilename);
        delete latest.globalPatchedDependencies;
        config = mappings ? { ...latest, globalPatchedDependencies: mappings } : latest;
        await JsonFile.saveAsync(config, pnpmConfigFilename);
        if (edit) await FileSystem.writeFileAsync(committed, edit);
        return { exitCode: 0, signal: null };
      });
      jest.spyOn(Utilities, 'executeCommandAsync').mockImplementation(execute);
      const error = jest.spyOn(parserOptions.terminal, 'writeErrorLine');
      const doRushUpdateAsync = jest.fn();
      const originalExitCode = process.exitCode;
      try {
        await RushPnpmCommandLineParser._runForTestingAsync({ ...parserOptions, doRushUpdateAsync }, [
          'edit'
        ]);
        expect(process.exitCode).toBe(1);
        expect(error).toHaveBeenCalledWith(expect.stringContaining('while "rush-pnpm" was running'));
        expect(await FileSystem.readFileAsync(committed)).toBe(edit ?? 'V1');
        expect(await JsonFile.loadAsync(pnpmConfigFilename)).toEqual(config);
        expect(doRushUpdateAsync).not.toHaveBeenCalled();
        expect(await FileSystem.existsAsync(`${temp}/rush-pnpm-rollback.json`)).toBe(false);
      } finally {
        jest.restoreAllMocks();
        process.exitCode = originalExitCode;
      }
    }
  );

  it.each([
    ['edit', '--patches-dir=../pnpm-patches'],
    ['edit', '--patches-dir', '../pnpm-patches'],
    ['--patches=../pnpm-patches', 'edit'],
    ['edit', '--config.patches-dir=../pnpm-patches']
  ])(
    'refuses "patch-commit %s %s" before PNPM writes a patch where Rush does not manage it',
    async (...args) => {
      const { parserOptions } = createParserForCommand(TEST_TEMP_FOLDER, 'patch-commit');
      const execute: jest.Mock = jest.fn().mockResolvedValue({ exitCode: 0, signal: null });
      jest.spyOn(Utilities, 'executeCommandAsync').mockImplementation(execute);
      const originalExitCode = process.exitCode;
      try {
        // Validation errors are reported as in initializeAsync()
        await RushPnpmCommandLineParser._runForTestingAsync(parserOptions, args);
        expect(process.exitCode).toBe(1);
        expect(execute).not.toHaveBeenCalled();
      } finally {
        jest.restoreAllMocks();
        process.exitCode = originalExitCode;
      }
    }
  );

  it('refreshes the lockfile after PNPM rewrites a patch file that a mapping refers to directly', async () => {
    await setPnpmVersionAsync('11.29.0');
    const { parserOptions, pnpmConfigFilename } = createParserForCommand(TEST_TEMP_FOLDER, 'patch-commit');
    const temp = parserOptions.subspace.getSubspaceTempFolderPath();
    const committed = `${TEST_TEMP_FOLDER}/common/pnpm-patches/a.patch`;
    const workspace = `${temp}/pnpm-workspace.yaml`;
    const mappings = { 'a@1.0.0': '../pnpm-patches/a.patch' };
    const config = { ...(await JsonFile.loadAsync(pnpmConfigFilename)), globalPatchedDependencies: mappings };
    await JsonFile.saveAsync(config, pnpmConfigFilename);
    await FileSystem.appendToFileAsync(
      workspace,
      '\npatchedDependencies: { a@1.0.0: ../pnpm-patches/a.patch }\n'
    );
    await FileSystem.writeFileAsync(committed, 'V1', { ensureFolderExists: true });
    // For example, PNPM can read a "patches-dir" setting from a configuration file.
    const execute: jest.Mock = jest.fn(async () => {
      await FileSystem.writeFileAsync(committed, 'V2');
      return { exitCode: 0, signal: null };
    });
    jest.spyOn(Utilities, 'executeCommandAsync').mockImplementation(execute);
    const lockFolder = parserOptions.rushConfiguration.commonTempFolder;
    const previousOwner = process.env._RUSH_PNPM_LOCK_OWNER;
    const doRushUpdateAsync: jest.Mock = jest.fn(async () => {
      // Rush commands that the install's lifecycle scripts start must not wait for this lock.
      expect(isLockHeldForChild(process.env, lockFolder)).toBe(true);
      if (doRushUpdateAsync.mock.calls.length === 1) throw new Error('install failed');
    });
    const originalExitCode = process.exitCode;
    try {
      await RushPnpmCommandLineParser._runForTestingAsync({ ...parserOptions, doRushUpdateAsync }, ['edit']);
      expect(process.exitCode).toBe(1);
      expect(doRushUpdateAsync).toHaveBeenCalledTimes(1);
      expect(await FileSystem.readFileAsync(committed)).toBe('V2');
      expect(await JsonFile.loadAsync(pnpmConfigFilename)).toEqual(config);
      expect(await FileSystem.existsAsync(`${temp}/.pnpm-patch-refresh.flag`)).toBe(true);

      // A retry rewrites the same patch, so it finishes the refresh.
      await RushPnpmCommandLineParser._runForTestingAsync({ ...parserOptions, doRushUpdateAsync }, ['edit']);
      expect(process.exitCode).toBe(0);
      expect(doRushUpdateAsync).toHaveBeenCalledTimes(2);

      expect(process.env._RUSH_PNPM_LOCK_OWNER).toBe(previousOwner);

      // A command that does not write the patch does not refresh it.
      execute.mockImplementation(async () => ({ exitCode: 0, signal: null }));
      await RushPnpmCommandLineParser._runForTestingAsync({ ...parserOptions, doRushUpdateAsync }, [
        '--help'
      ]);
      expect(doRushUpdateAsync).toHaveBeenCalledTimes(2);
    } finally {
      jest.restoreAllMocks();
      process.exitCode = originalExitCode;
    }
  });

  it.each(['removed', 'remapped', 'unrelated'])(
    'checks a content-only direct patch commit against a concurrent %s mapping',
    async (edit) => {
      await setPnpmVersionAsync('11.29.0');
      const { parserOptions, pnpmConfigFilename } = createParserForCommand(TEST_TEMP_FOLDER, 'patch-commit');
      const temp = parserOptions.subspace.getSubspaceTempFolderPath();
      const file = `${TEST_TEMP_FOLDER}/common/pnpm-patches/a.patch`;
      const mappings = { 'a@1.0.0': '../pnpm-patches/a.patch', 'b@1.0.0': '../pnpm-patches/b.patch' };
      const config = await JsonFile.loadAsync(pnpmConfigFilename);
      await JsonFile.saveAsync({ ...config, globalPatchedDependencies: mappings }, pnpmConfigFilename);
      await FileSystem.appendToFileAsync(
        `${temp}/pnpm-workspace.yaml`,
        `\npatchedDependencies: ${JSON.stringify(mappings)}\n`
      );
      await FileSystem.writeFileAsync(file, 'old', { ensureFolderExists: true });
      await FileSystem.writeFileAsync(`${TEST_TEMP_FOLDER}/common/pnpm-patches/b.patch`, 'other');
      const saved = {
        ...config,
        globalPatchedDependencies:
          edit === 'removed'
            ? { 'b@1.0.0': mappings['b@1.0.0'] }
            : { ...mappings, [edit === 'unrelated' ? 'b@1.0.0' : 'a@1.0.0']: 'patches/new.patch' }
      };
      const execute: jest.Mock = jest.fn(async () => {
        await FileSystem.writeFileAsync(file, 'new');
        await JsonFile.saveAsync(saved, pnpmConfigFilename);
        return { exitCode: 0, signal: null };
      });
      jest.spyOn(Utilities, 'executeCommandAsync').mockImplementation(execute);
      const doRushUpdateAsync = jest.fn();
      const error = jest.spyOn(parserOptions.terminal, 'writeErrorLine');
      const originalExitCode = process.exitCode;
      try {
        await RushPnpmCommandLineParser._runForTestingAsync({ ...parserOptions, doRushUpdateAsync }, [
          'edit'
        ]);
        expect(process.exitCode).toBe(edit === 'unrelated' ? 0 : 1);
        if (edit !== 'unrelated')
          expect(error.mock.calls.flat().join(' ')).toContain('The patches of "a@1.0.0" changed');
        expect(doRushUpdateAsync).toHaveBeenCalledTimes(edit === 'unrelated' ? 1 : 0);
        expect(await JsonFile.loadAsync(pnpmConfigFilename)).toEqual(saved);
        expect(await FileSystem.readFileAsync(file)).toBe('new');
      } finally {
        jest.restoreAllMocks();
        process.exitCode = originalExitCode;
      }
    }
  );

  it('marks the lockfiles for a refresh when PNPM rewrites a direct patch and then fails', async () => {
    await setPnpmVersionAsync('11.29.0');
    const { parserOptions, pnpmConfigFilename } = createParserForCommand(TEST_TEMP_FOLDER, 'patch-commit');
    const temp = parserOptions.subspace.getSubspaceTempFolderPath();
    const committed = `${TEST_TEMP_FOLDER}/common/pnpm-patches/a.patch`;
    await JsonFile.saveAsync(
      {
        ...(await JsonFile.loadAsync(pnpmConfigFilename)),
        globalPatchedDependencies: { 'a@1.0.0': '../pnpm-patches/a.patch' }
      },
      pnpmConfigFilename
    );
    await FileSystem.appendToFileAsync(
      `${temp}/pnpm-workspace.yaml`,
      '\npatchedDependencies: { a@1.0.0: ../pnpm-patches/a.patch }\n'
    );
    await FileSystem.writeFileAsync(committed, 'V1', { ensureFolderExists: true });
    const execute: jest.Mock = jest.fn(async () => {
      await FileSystem.writeFileAsync(committed, 'V2');
      return { exitCode: 1, signal: null };
    });
    jest.spyOn(Utilities, 'executeCommandAsync').mockImplementation(execute);
    const doRushUpdateAsync: jest.Mock = jest.fn();
    const originalExitCode = process.exitCode;
    try {
      await RushPnpmCommandLineParser._runForTestingAsync({ ...parserOptions, doRushUpdateAsync }, ['edit']);
      expect(process.exitCode).toBe(1);
      expect(doRushUpdateAsync).not.toHaveBeenCalled();
      // Rush keeps the rewritten patch, so the lockfiles that record the previous one are stale.
      expect(await FileSystem.readFileAsync(committed)).toBe('V2');
      expect(await FileSystem.existsAsync(`${temp}/.pnpm-patch-refresh.flag`)).toBe(true);
      expect(await FileSystem.existsAsync(`${temp}/rush-pnpm-rollback.json`)).toBe(false);
    } finally {
      jest.restoreAllMocks();
      process.exitCode = originalExitCode;
    }
  });

  it.each([
    { commandName: 'patch-commit', when: 'once Rush recorded the publication' },
    { commandName: 'patch-remove', when: 'once Rush recorded the publication' },
    { commandName: 'patch-commit', when: 'while Rush stages the replacement' }
  ])(
    'never loses a patch file that an editor saves during $commandName $when',
    async ({ commandName, when }) => {
      await setPnpmVersionAsync('11.29.0');
      const { parserOptions, pnpmConfigFilename } = createParserForCommand(TEST_TEMP_FOLDER, commandName);
      const temp = parserOptions.subspace.getSubspaceTempFolderPath();
      const committed = `${TEST_TEMP_FOLDER}/common/pnpm-patches/a.patch`;
      const workspace = `${temp}/pnpm-workspace.yaml`;
      const config = {
        ...(await JsonFile.loadAsync(pnpmConfigFilename)),
        globalPatchedDependencies: { 'a@1.0.0': 'patches/a.patch' }
      };
      await JsonFile.saveAsync(config, pnpmConfigFilename);
      const original = await FileSystem.readFileAsync(workspace);
      await FileSystem.writeFileAsync(
        workspace,
        `${original}\npatchedDependencies: { a@1.0.0: patches/a.patch }\n`
      );
      await FileSystem.writeFileAsync(committed, 'old', { ensureFolderExists: true });
      await FileSystem.writeFileAsync(`${temp}/patches/a.patch`, 'old', { ensureFolderExists: true });
      const execute: jest.Mock = jest.fn(async () => {
        if (commandName === 'patch-commit') {
          await FileSystem.writeFileAsync(`${temp}/patches/a.patch`, 'new');
        } else {
          await FileSystem.deleteFileAsync(`${temp}/patches/a.patch`);
          await FileSystem.writeFileAsync(workspace, original);
        }
        return { exitCode: 0, signal: null };
      });
      jest.spyOn(Utilities, 'executeCommandAsync').mockImplementation(execute);
      let saved: boolean = false;
      const saveEdit = async (): Promise<void> => {
        if (saved) return;
        saved = true;
        await FileSystem.writeFileAsync(committed, 'USER');
      };
      if (when === 'while Rush stages the replacement') {
        const open: typeof fs.promises.open = fs.promises.open;
        jest
          .spyOn(fs.promises, 'open')
          .mockImplementation(async (...args: Parameters<typeof fs.promises.open>) => {
            const handle: fs.promises.FileHandle = await open(...args);
            if (isTemporaryFileOf(String(args[0]), committed)) await saveEdit();
            return handle;
          });
      } else {
        const saveAsync = JsonFile.saveAsync.bind(JsonFile);
        jest.spyOn(JsonFile, 'saveAsync').mockImplementation(async (json, file, options) => {
          const result: boolean = await saveAsync(json, file, options);
          if ((json as { publishingPatchFiles?: string[] }).publishingPatchFiles) await saveEdit();
          return result;
        });
      }
      const warning = jest.spyOn(parserOptions.terminal, 'writeWarningLine');
      const doRushUpdateAsync = jest.fn();
      const originalExitCode = process.exitCode;
      try {
        await RushPnpmCommandLineParser._runForTestingAsync({ ...parserOptions, doRushUpdateAsync }, [
          commandName === 'patch-commit' ? 'edit' : 'a@1.0.0'
        ]);
        expect(saved).toBe(true);
        expect(await FileSystem.readFileAsync(committed)).toBe('USER');
        expect(await getTemporaryFilesAsync(committed)).toEqual([]);
        expect(await FileSystem.existsAsync(`${temp}/rush-pnpm-rollback.json`)).toBe(false);
        if (commandName === 'patch-commit') {
          // Rush cannot publish its patch without replacing the edit.
          expect(process.exitCode).toBe(1);
          expect(doRushUpdateAsync).not.toHaveBeenCalled();
          expect(await JsonFile.loadAsync(pnpmConfigFilename)).toEqual(config);
        } else {
          // The removal does not need the file, so Rush finishes it and reports the file that it kept.
          expect(process.exitCode).toBe(0);
          expect(doRushUpdateAsync).toHaveBeenCalledTimes(1);
          expect((await JsonFile.loadAsync(pnpmConfigFilename)).globalPatchedDependencies).toBeUndefined();
          expect(warning).toHaveBeenCalledWith(
            expect.stringMatching(/Rush kept "a\.patch" .* which changed while "rush-pnpm" was running/)
          );
        }
      } finally {
        jest.restoreAllMocks();
        process.exitCode = originalExitCode;
      }
    }
  );

  it('keeps a direct mapping that PNPM rewrote as an absolute path while committing another patch', async () => {
    await setPnpmVersionAsync('11.29.0');
    const { parserOptions, pnpmConfigFilename } = createParserForCommand(TEST_TEMP_FOLDER, 'patch-commit');
    const temp = parserOptions.subspace.getSubspaceTempFolderPath();
    const direct = path.resolve(TEST_TEMP_FOLDER, 'common/pnpm-patches/a.patch');
    const workspace = `${temp}/pnpm-workspace.yaml`;
    await JsonFile.saveAsync(
      {
        ...(await JsonFile.loadAsync(pnpmConfigFilename)),
        globalPatchedDependencies: { 'a@1.0.0': '../pnpm-patches/a.patch' }
      },
      pnpmConfigFilename
    );
    const original = await FileSystem.readFileAsync(workspace);
    await FileSystem.writeFileAsync(
      workspace,
      `${original}\npatchedDependencies: { a@1.0.0: ../pnpm-patches/a.patch }\n`
    );
    await FileSystem.writeFileAsync(direct, 'A', { ensureFolderExists: true });
    const execute: jest.Mock = jest.fn(async () => {
      await FileSystem.writeFileAsync(`${temp}/patches/b.patch`, 'B', { ensureFolderExists: true });
      // PNPM rewrites the existing mappings with absolute paths.
      const mappings = { 'a@1.0.0': direct, 'b@1.0.0': 'patches/b.patch' };
      await FileSystem.writeFileAsync(
        workspace,
        `${original}\npatchedDependencies: ${JSON.stringify(mappings)}\n`
      );
      return { exitCode: 0, signal: null };
    });
    jest.spyOn(Utilities, 'executeCommandAsync').mockImplementation(execute);
    const doRushUpdateAsync = jest.fn();
    const originalExitCode = process.exitCode;
    try {
      await RushPnpmCommandLineParser._runForTestingAsync({ ...parserOptions, doRushUpdateAsync }, ['edit']);
      expect(process.exitCode).toBe(0);
      expect((await JsonFile.loadAsync(pnpmConfigFilename)).globalPatchedDependencies).toEqual({
        'a@1.0.0': '../pnpm-patches/a.patch',
        'b@1.0.0': 'patches/b.patch'
      });
      expect(await FileSystem.readFileAsync(`${TEST_TEMP_FOLDER}/common/pnpm-patches/b.patch`)).toBe('B');
      expect(await FileSystem.readFileAsync(direct)).toBe('A');
      expect(doRushUpdateAsync).toHaveBeenCalledTimes(1);
    } finally {
      jest.restoreAllMocks();
      process.exitCode = originalExitCode;
    }
  });

  it.each([
    ['9.15.9', ['a@1.0.0']],
    ['10.27.0', ['a@1.0.0', '--loglevel=warn']]
  ])(
    'restores a patch file of unsupportedPackageJsonSettings that PNPM %s removed before Rush refused',
    async (version, args) => {
      await setPnpmVersionAsync(version);
      const { parserOptions, pnpmConfigFilename } = createParserForCommand(TEST_TEMP_FOLDER, 'patch-remove');
      const temp = parserOptions.subspace.getSubspaceTempFolderPath();
      const generated = `${temp}/package.json`;
      const committed = `${TEST_TEMP_FOLDER}/common/pnpm-patches/a.patch`;
      const mappings = { 'a@1.0.0': '../pnpm-patches/a.patch' };
      const config = {
        ...(await JsonFile.loadAsync(pnpmConfigFilename)),
        unsupportedPackageJsonSettings: { pnpm: { patchedDependencies: mappings } }
      };
      await JsonFile.saveAsync(config, pnpmConfigFilename);
      await JsonFile.saveAsync({ pnpm: { patchedDependencies: mappings } }, generated);
      await FileSystem.writeFileAsync(committed, 'original', { ensureFolderExists: true });
      const execute: jest.Mock = jest.fn(async () => {
        await JsonFile.saveAsync({ pnpm: {} }, generated);
        await FileSystem.deleteFileAsync(committed);
        return { exitCode: 0, signal: null };
      });
      jest.spyOn(Utilities, 'executeCommandAsync').mockImplementation(execute);
      const error = jest.spyOn(parserOptions.terminal, 'writeErrorLine');
      const originalExitCode = process.exitCode;
      try {
        await RushPnpmCommandLineParser._runForTestingAsync(parserOptions, args);
        expect(process.exitCode).toBe(1);
        expect(execute).toHaveBeenCalledTimes(1);
        expect(error).toHaveBeenCalledWith(expect.stringContaining('"unsupportedPackageJsonSettings"'));
        expect(await FileSystem.readFileAsync(committed)).toBe('original');
        expect(await JsonFile.loadAsync(generated)).toEqual({ pnpm: { patchedDependencies: mappings } });
        expect(await JsonFile.loadAsync(pnpmConfigFilename)).toEqual(config);
        expect(await FileSystem.existsAsync(`${temp}/rush-pnpm-rollback.json`)).toBe(false);
      } finally {
        jest.restoreAllMocks();
        process.exitCode = originalExitCode;
      }
    }
  );

  it('restores a deleted direct patch before rebuilding its shared generated copy', async () => {
    await setPnpmVersionAsync('11.29.0');
    const { parserOptions, pnpmConfigFilename } = createParserForCommand(TEST_TEMP_FOLDER, 'list');
    const temp = parserOptions.subspace.getSubspaceTempFolderPath();
    const committed = path.resolve(TEST_TEMP_FOLDER, 'common/pnpm-patches/x.patch');
    const generated = `${temp}/patches/x.patch`;
    const mappings = { a: '../pnpm-patches/x.patch', b: 'patches/x.patch' };
    await JsonFile.saveAsync({ globalPatchedDependencies: mappings }, pnpmConfigFilename);
    await FileSystem.writeFileAsync(generated, 'shared', { ensureFolderExists: true });
    // PNPM removed the direct mapping and its file, but Rush never published the removal.
    await JsonFile.saveAsync(
      {
        files: { 'pnpm-workspace.yaml': JSON.stringify({ patchedDependencies: mappings }) },
        patchFiles: { 'x.patch': 'shared' },
        protectedPatchFiles: { [committed]: 'shared' }
      },
      `${temp}/rush-pnpm-rollback.json`
    );
    let filesOnRetry: string[] | undefined;
    const execute: jest.Mock = jest.fn(async () => {
      filesOnRetry = await Promise.all([
        FileSystem.readFileAsync(committed),
        FileSystem.readFileAsync(generated)
      ]);
      return { exitCode: 0, signal: null };
    });
    jest.spyOn(Utilities, 'executeCommandAsync').mockImplementation(execute);
    const originalExitCode = process.exitCode;
    try {
      await RushPnpmCommandLineParser._runForTestingAsync(parserOptions);
      expect(filesOnRetry).toEqual(['shared', 'shared']);
      expect(process.exitCode).toBe(0);
      expect(await FileSystem.existsAsync(`${temp}/rush-pnpm-rollback.json`)).toBe(false);
    } finally {
      jest.restoreAllMocks();
      process.exitCode = originalExitCode;
    }
  });

  it.each([
    ['rewrote', 'V2', true],
    ['did not change', 'V1', false]
  ])(
    'marks the lockfiles for a refresh when an interrupted command %s a direct patch',
    async (name, contents, refresh) => {
      await setPnpmVersionAsync('11.29.0');
      const { parserOptions, pnpmConfigFilename } = createParserForCommand(TEST_TEMP_FOLDER, 'list');
      const temp = parserOptions.subspace.getSubspaceTempFolderPath();
      const committed = path.resolve(TEST_TEMP_FOLDER, 'common/pnpm-patches/a.patch');
      const mappings = { a: '../pnpm-patches/a.patch' };
      await JsonFile.saveAsync({ globalPatchedDependencies: mappings }, pnpmConfigFilename);
      // PNPM rewrote the patch, but stopped before Rush marked the lockfiles.
      await FileSystem.writeFileAsync(committed, contents, { ensureFolderExists: true });
      await JsonFile.saveAsync(
        {
          files: { 'pnpm-workspace.yaml': JSON.stringify({ patchedDependencies: mappings }) },
          patchFiles: {},
          protectedPatchFiles: { [committed]: 'V1' }
        },
        `${temp}/rush-pnpm-rollback.json`
      );
      const execute: jest.Mock = jest.fn().mockResolvedValue({ exitCode: 0, signal: null });
      jest.spyOn(Utilities, 'executeCommandAsync').mockImplementation(execute);
      const originalExitCode = process.exitCode;
      try {
        await RushPnpmCommandLineParser._runForTestingAsync(parserOptions);
        expect(process.exitCode).toBe(0);
        // The retry keeps the newer patch, so it must not mistake it for one that is already applied.
        expect(await FileSystem.readFileAsync(committed)).toBe(contents);
        expect(await FileSystem.existsAsync(`${temp}/.pnpm-patch-refresh.flag`)).toBe(refresh);
      } finally {
        jest.restoreAllMocks();
        process.exitCode = originalExitCode;
      }
    }
  );

  it.each([
    { stage: 'new file before its mapping', before: undefined, mapped: false, kept: false },
    { stage: 'new file after its mapping', before: undefined, mapped: true, kept: true },
    { stage: 'new file after its direct mapping', before: undefined, mapped: true, kept: true, direct: true },
    { stage: 'removal after its mapping', before: 'old', mapped: false, kept: false },
    { stage: 'removal before its mapping', before: 'old', mapped: true, kept: true },
    // Recovery keeps a file that an editor changed after the interruption, or whose contents it cannot verify.
    { stage: 'new file edited later', before: undefined, mapped: false, kept: true, edit: 'USER' },
    { stage: 'new file without a record', before: undefined, mapped: false, kept: true, unrecorded: true },
    // PNPM 12 takes mappings from the environment, which Rush does not save, but the next install reads them.
    {
      stage: 'new file that the environment maps',
      before: undefined,
      mapped: false,
      kept: true,
      env: '{"a@1.0.0":"patches/a.patch"}',
      reported: false
    },
    {
      stage: 'new file that the environment may map',
      before: undefined,
      mapped: false,
      kept: true,
      env: '{"a@1.0.0":{"path":"patches/a.patch"}}'
    }
  ])(
    'recovers a patch commit interrupted while publishing a $stage',
    async ({ before, mapped, kept, direct, edit, unrecorded, env, reported }) => {
      await setPnpmVersionAsync(env ? '12.30.1' : '11.29.0');
      const { parserOptions, pnpmConfigFilename } = createParserForCommand(TEST_TEMP_FOLDER, 'list');
      const temp = parserOptions.subspace.getSubspaceTempFolderPath();
      const committed = `${TEST_TEMP_FOLDER}/common/pnpm-patches/a.patch`;
      // A mapping can also refer to the committed file itself.
      const mappings = { 'a@1.0.0': direct ? '../pnpm-patches/a.patch' : 'patches/a.patch' };
      await JsonFile.saveAsync(
        {
          files: { 'pnpm-workspace.yaml': 'packages: [demo]\n' },
          patchFiles: before ? { 'a.patch': before } : {},
          publishingPatchFiles: ['a.patch'],
          ...(unrecorded
            ? {}
            : { publishingPatchFileHashes: { 'a.patch': getPatchFileHash(before ?? 'new') } })
        },
        `${temp}/rush-pnpm-rollback.json`
      );
      await FileSystem.writeFileAsync(committed, edit ?? before ?? 'new', { ensureFolderExists: true });
      // An interrupted atomic write can leave its temporary file, but another file can have the same name.
      const interruptedWrite = `${committed}.0123456789abcdef.tmp`;
      await FileSystem.writeFileAsync(interruptedWrite, 'ne');
      // PNPM accepts any patch file name, including one that ends with ".tmp".
      await FileSystem.writeFileAsync(`${committed}.tmp`, 'other');
      if (mapped) {
        await JsonFile.saveAsync(
          { ...(await JsonFile.loadAsync(pnpmConfigFilename)), globalPatchedDependencies: mappings },
          pnpmConfigFilename
        );
      }
      const execute: jest.Mock = jest.fn().mockResolvedValue({ exitCode: 0, signal: null });
      jest.spyOn(Utilities, 'executeCommandAsync').mockImplementation(execute);
      const warning = jest.spyOn(parserOptions.terminal, 'writeWarningLine');
      const originalExitCode = process.exitCode;
      const originalPatches = process.env.PNPM_CONFIG_PATCHED_DEPENDENCIES;
      if (env) process.env.PNPM_CONFIG_PATCHED_DEPENDENCIES = env;
      try {
        await RushPnpmCommandLineParser._runForTestingAsync(parserOptions);
        expect(process.exitCode).toBe(0);
        // A saved mapping never refers to a missing file, and no file is left without its mapping.
        expect(await FileSystem.existsAsync(committed)).toBe(kept);
        if (edit) expect(await FileSystem.readFileAsync(committed)).toBe(edit);
        // One warning names the file, and another names its full path.
        const reportedPatch: boolean = warning.mock.calls.some(([line]) =>
          /"(?:[^"]*[\\/])?a\.patch"/.test(String(line))
        );
        expect(reportedPatch).toBe(reported ?? (kept && !mapped));
        const yaml = await import('js-yaml');
        const workspace = yaml.load(await FileSystem.readFileAsync(`${temp}/pnpm-workspace.yaml`)) as {
          patchedDependencies?: unknown;
        };
        expect(workspace.patchedDependencies).toEqual(mapped ? mappings : undefined);
        expect(await FileSystem.existsAsync(`${temp}/patches/a.patch`)).toBe(kept);
        // Rush leaves it rather than delete a file that it cannot prove it created.
        expect(await getTemporaryFilesAsync(committed)).toEqual([path.basename(interruptedWrite)]);
        expect(await FileSystem.readFileAsync(interruptedWrite)).toBe('ne');
        expect(await FileSystem.readFileAsync(`${committed}.tmp`)).toBe('other');
      } finally {
        jest.restoreAllMocks();
        process.exitCode = originalExitCode;
        if (originalPatches === undefined) delete process.env.PNPM_CONFIG_PATCHED_DEPENDENCIES;
        else process.env.PNPM_CONFIG_PATCHED_DEPENDENCIES = originalPatches;
      }
    }
  );

  it.each([
    ['10.27.0', 'add'],
    ['11.29.0', 'add'],
    ['11.29.0', 'remove']
  ])(
    'recovers the saved PNPM %s patch mapping and files after an interrupted %s',
    async (version, change) => {
      await setPnpmVersionAsync(version);
      const { parserOptions, pnpmConfigFilename } = createParserForCommand(TEST_TEMP_FOLDER, 'list');
      const temp = parserOptions.subspace.getSubspaceTempFolderPath();
      const added = change === 'add';
      const mappings = { 'a@1.0.0': 'patches/a.patch' };
      const patch = `${temp}/patches/a.patch`;
      const files = (present: boolean): Record<string, string> => {
        const settings = present ? { patchedDependencies: mappings } : {};
        return {
          'pnpm-workspace.yaml': JSON.stringify({
            packages: ['demo'],
            ...(version.startsWith('11') && settings)
          }),
          'package.json': JSON.stringify({
            name: 'rush-common',
            pnpm: version.startsWith('10') ? settings : {}
          })
        };
      };
      await JsonFile.saveAsync(
        { files: files(!added), patchFiles: added ? {} : { 'a.patch': 'old' } },
        `${temp}/rush-pnpm-rollback.json`
      );
      for (const [name, contents] of Object.entries(files(added))) {
        await FileSystem.writeFileAsync(`${temp}/${name}`, contents);
      }
      if (added) {
        await JsonFile.saveAsync({ globalPatchedDependencies: mappings }, pnpmConfigFilename);
        await FileSystem.writeFileAsync(patch, 'new', { ensureFolderExists: true });
        await FileSystem.writeFileAsync(`${TEST_TEMP_FOLDER}/common/pnpm-patches/a.patch`, 'new', {
          ensureFolderExists: true
        });
      }
      const execute: jest.Mock = jest.fn().mockResolvedValue({ exitCode: 0, signal: null });
      jest.spyOn(Utilities, 'executeCommandAsync').mockImplementation(execute);
      const originalExitCode = process.exitCode;
      try {
        await RushPnpmCommandLineParser._runForTestingAsync(parserOptions);
        expect(process.exitCode).toBe(0);
        const yaml = await import('js-yaml');
        expect(yaml.load(await FileSystem.readFileAsync(`${temp}/pnpm-workspace.yaml`))).toEqual(
          JSON.parse(files(added)['pnpm-workspace.yaml'])
        );
        expect(await JsonFile.loadAsync(`${temp}/package.json`)).toEqual(
          JSON.parse(files(added)['package.json'])
        );
        expect(await FileSystem.existsAsync(patch)).toBe(added);
        if (added) expect(await FileSystem.readFileAsync(patch)).toBe('new');
      } finally {
        jest.restoreAllMocks();
        process.exitCode = originalExitCode;
      }
    }
  );

  it.each(['before save', 'after save', 'corrupt journal', 'unpublished journal'])(
    'retries an interrupted patch commit against the persisted patch (%s)',
    async (stage) => {
      await setPnpmVersionAsync('11.29.0');
      const { parserOptions, pnpmConfigFilename } = createParserForCommand(TEST_TEMP_FOLDER, 'patch-commit');
      const temp = parserOptions.rushConfiguration.commonTempFolder;
      const rollback = `${temp}/rush-pnpm-rollback.json`;
      const patch = `${temp}/patches/a.patch`;
      const committed = `${TEST_TEMP_FOLDER}/common/pnpm-patches/a.patch`;
      const workspace = `${temp}/pnpm-workspace.yaml`;
      const mapping = 'patchedDependencies: { a@1.0.0: patches/a.patch }\n';
      await JsonFile.saveAsync(
        {
          ...(await JsonFile.loadAsync(pnpmConfigFilename)),
          globalPatchedDependencies: { 'a@1.0.0': 'patches/a.patch' }
        },
        pnpmConfigFilename
      );
      const saved = stage === 'after save' ? 'V2' : 'V1';
      const requested = stage === 'after save' ? 'V1' : 'V2';
      await FileSystem.writeFileAsync(committed, saved, { ensureFolderExists: true });
      await FileSystem.writeFileAsync(workspace, mapping);
      await FileSystem.writeFileAsync(`${temp}/.pnpm-patch-refresh.flag`, '');
      await FileSystem.writeFileAsync(patch, stage === 'unpublished journal' ? 'V1' : 'V2', {
        ensureFolderExists: true
      });
      if (stage === 'unpublished journal') {
        await FileSystem.writeFileAsync(`${rollback}.tmp`, '{"files":');
      } else if (stage === 'corrupt journal') {
        await FileSystem.writeFileAsync(rollback, '{"files":');
      } else {
        await JsonFile.saveAsync(
          { files: { 'pnpm-workspace.yaml': mapping }, patchFiles: { 'a.patch': 'V1' } },
          rollback
        );
      }
      const execute: jest.Mock = jest.fn(async () => {
        expect(await FileSystem.existsAsync(`${rollback}.tmp`)).toBe(false);
        expect((await JsonFile.loadAsync(rollback)).patchFiles).toEqual({ 'a.patch': saved });
        expect(await FileSystem.readFileAsync(patch)).toBe(saved);
        await FileSystem.writeFileAsync(patch, requested);
        return { exitCode: 0, signal: null };
      });
      jest.spyOn(Utilities, 'executeCommandAsync').mockImplementation(execute);
      const doRushUpdateAsync = jest.fn();
      const originalExitCode = process.exitCode;
      try {
        await RushPnpmCommandLineParser._runForTestingAsync({ ...parserOptions, doRushUpdateAsync }, [
          'edit'
        ]);
        if (stage === 'corrupt journal') {
          expect(process.exitCode).toBe(1);
          expect(execute).not.toHaveBeenCalled();
          expect(doRushUpdateAsync).not.toHaveBeenCalled();
          expect(await FileSystem.readFileAsync(rollback)).toBe('{"files":');
          expect(await FileSystem.readFileAsync(committed)).toBe('V1');
          return;
        }
        expect(process.exitCode).toBe(0);
        expect(execute).toHaveBeenCalledTimes(1);
        expect(doRushUpdateAsync).toHaveBeenCalledTimes(1);
        expect(await FileSystem.readFileAsync(committed)).toBe(requested);
        expect(await FileSystem.existsAsync(rollback)).toBe(false);
      } finally {
        jest.restoreAllMocks();
        process.exitCode = originalExitCode;
      }
    }
  );
  it.each([
    'list',
    'patch-commit edit',
    'patch-commit -rh',
    'patch-commit --h',
    'patch-commit --hel',
    'patch-commit -h=true',
    'patch-commit --v',
    'patch-commit edit ---version',
    'patch-commit edit ---help',
    'patch-commit edit --no-help=false',
    'patch-commit edit --?',
    'patch-commit edit --H',
    'patch-commit edit --rh',
    'patch-commit --silent --help',
    'patch-commit edit --help --color=always'
  ])(
    'retains a pending patch refresh across %s and a failed update without installing on a read',
    async (command) => {
      await setPnpmVersionAsync('11.29.0');
      const [commandName, ...operands] = command.split(' ');
      const { parserOptions } = createParserForCommand(TEST_TEMP_FOLDER, commandName);
      const temp = parserOptions.rushConfiguration.commonTempFolder;
      const patch = `${temp}/patches/a.patch`;
      const marker = `${temp}/.pnpm-patch-refresh.flag`;
      // Naming an existing folder is no evidence of a commit unless PNPM writes the patch.
      const edit = `${temp}/edit`;
      const args = operands.map((arg) => (arg === 'edit' ? edit : arg));
      await FileSystem.ensureFolderAsync(edit);
      await FileSystem.writeFileAsync(patch, 'unchanged', { ensureFolderExists: true });
      await FileSystem.updateTimesAsync(patch, {
        accessedTime: new Date(1e12),
        modifiedTime: new Date(1e12)
      });
      await FileSystem.writeFileAsync(marker, '');
      const execute: jest.Mock = jest.fn().mockResolvedValue({ exitCode: 0, signal: null });
      jest.spyOn(Utilities, 'executeCommandAsync').mockImplementation(execute);
      const doRushUpdateAsync = jest.fn().mockRejectedValueOnce(new Error('install failed'));
      const originalExitCode = process.exitCode;
      try {
        await RushPnpmCommandLineParser._runForTestingAsync({ ...parserOptions, doRushUpdateAsync }, args);
        expect(process.exitCode).toBe(0);
        expect(doRushUpdateAsync).not.toHaveBeenCalled();
        // Rush restores the time that it replaced to detect a write.
        expect((await FileSystem.getStatisticsAsync(patch)).mtimeMs).toBe(1e12);
        // An identical retry need not change the patch's timestamp, as on a coarse filesystem.
        execute.mockImplementation(async () => {
          await FileSystem.writeFileAsync(patch, 'unchanged');
          await FileSystem.updateTimesAsync(patch, { accessedTime: new Date(0), modifiedTime: new Date(0) });
          return { exitCode: 0, signal: null };
        });
        for (const exitCode of [1, 0]) {
          expect(await FileSystem.existsAsync(marker)).toBe(true);
          await FileSystem.updateTimesAsync(patch, { accessedTime: new Date(0), modifiedTime: new Date(0) });
          await RushPnpmCommandLineParser._runForTestingAsync(
            { ...parserOptions, commandName: 'patch-commit', doRushUpdateAsync },
            [edit]
          );
          expect(process.exitCode).toBe(exitCode);
        }
        expect(doRushUpdateAsync).toHaveBeenCalledTimes(2);
      } finally {
        jest.restoreAllMocks();
        process.exitCode = originalExitCode;
      }
    }
  );

  it.each([true, false])(
    'refreshes an identical patch-commit retry only if PNPM rewrote the patch (rewritten: %s)',
    async (rewritten) => {
      await setPnpmVersionAsync('11.29.0');
      const { parserOptions } = createParserForCommand(TEST_TEMP_FOLDER, 'patch-commit');
      const temp = parserOptions.rushConfiguration.commonTempFolder;
      const patch = `${temp}/patches/a.patch`;
      const edits = `${temp}/node_modules/.pnpm_patches`;
      await FileSystem.writeFileAsync(patch, 'unchanged', { ensureFolderExists: true });
      await FileSystem.writeFileAsync(`${temp}/.pnpm-patch-refresh.flag`, '');
      // A recorded edit session is no evidence either: PNPM rejects some operands without writing.
      await JsonFile.saveAsync(
        { [`${edits}/a@1.0.0`]: { patchedPkg: 'a@1.0.0', applyToAll: false } },
        `${edits}/state.json`,
        { ensureFolderExists: true }
      );
      await FileSystem.ensureFolderAsync(`${edits}/a@1.0.0`);
      const execute: jest.Mock = jest.fn(async () => {
        if (rewritten) await FileSystem.writeFileAsync(patch, 'unchanged');
        return { exitCode: 0, signal: null };
      });
      jest.spyOn(Utilities, 'executeCommandAsync').mockImplementation(execute);
      const doRushUpdateAsync = jest.fn().mockResolvedValue(undefined);
      const originalExitCode = process.exitCode;
      try {
        await RushPnpmCommandLineParser._runForTestingAsync({ ...parserOptions, doRushUpdateAsync }, [
          'a@1.0.0'
        ]);
        expect(process.exitCode).toBe(0);
        expect(doRushUpdateAsync).toHaveBeenCalledTimes(rewritten ? 1 : 0);
      } finally {
        jest.restoreAllMocks();
        process.exitCode = originalExitCode;
      }
    }
  );

  it.each([
    {
      form: 'a section',
      yaml: 'patchedDependencies:\n  unused: prune\n  rules:\n    a@1.0.0: a.patch\n',
      include: ['patchedDependencies']
    },
    {
      form: 'an entry',
      yaml: 'patchedDependencies:\n  rules:\n    a@1.0.0:\n      path: a.patch\n      unused: prune\n',
      include: ['patchedDependencies']
    },
    {
      form: 'a section of all settings',
      yaml: 'patchedDependencies:\n  unused: prune\n  rules:\n    a@1.0.0: a.patch\n',
      include: '*'
    },
    {
      form: 'a section selected by its own key',
      yaml: 'patchedDependencies:\n  unused: prune\n',
      include: ['patchedDependencies.unused']
    }
  ])('refuses commands that PNPM may prune patches of an include for: $form', async ({ yaml, include }) => {
    await setPnpmVersionAsync('12.31.0');
    const configFile = `${TEST_TEMP_FOLDER}/common/config/rush/pnpm-config.json`;
    await JsonFile.saveAsync(
      {
        ...(await JsonFile.loadAsync(configFile)),
        pnpmWorkspaceSettings: { include: { './shared/patches.yaml': include } }
      },
      configFile
    );
    const execute: jest.Mock = jest.fn(async () => ({ exitCode: 0, signal: null }));
    jest.spyOn(Utilities, 'executeCommandAsync').mockImplementation(execute);
    const originalExitCode = process.exitCode;
    try {
      for (const [commandName, args] of [
        ['update', []],
        // Options that contain "v" or "h" are not help requests.
        ['update', ['--recursive']],
        ['update', ['--dev']],
        ['patch-remove', ['a@1.0.0']]
      ] as const) {
        const { parserOptions } = createParserForCommand(TEST_TEMP_FOLDER, commandName);
        const temp = parserOptions.subspace.getSubspaceTempFolderPath();
        await FileSystem.writeFileAsync(`${temp}/shared/patches.yaml`, yaml, { ensureFolderExists: true });
        const error = jest.spyOn(parserOptions.terminal, 'writeErrorLine');
        process.exitCode = 0;

        await RushPnpmCommandLineParser._runForTestingAsync(parserOptions, [...args]);

        expect(process.exitCode).toBe(1);
        expect(error).toHaveBeenCalledWith(
          expect.stringContaining('delete patch files and edit the included file')
        );
        expect(execute).not.toHaveBeenCalled();
        expect(await FileSystem.existsAsync(`${temp}/rush-pnpm-rollback.json`)).toBe(false);
      }
    } finally {
      jest.restoreAllMocks();
      process.exitCode = originalExitCode;
    }
  });

  // PNPM 12.31 prunes when it resolves dependencies: remove and link, and the installation that scripts verify first.
  // Unlink installs again if there are overrides to remove, and "la" and "ll" are aliases of "list".
  it.each([
    { prunes: true, command: 'remove', args: ['a'] },
    { prunes: true, command: 'rm', args: ['a'] },
    { prunes: true, command: 'uninstall', args: ['a'] },
    { prunes: true, command: 'un', args: ['a'] },
    { prunes: true, command: 'uni', args: ['a'] },
    { prunes: true, command: 'recursive', args: ['remove', 'a'] },
    { prunes: true, command: 'link', args: ['../other'] },
    { prunes: true, command: 'ln', args: ['../other'] },
    { prunes: true, command: 'unlink', args: [] },
    { prunes: true, command: 'dislink', args: [] },
    { prunes: true, command: 'dedupe', args: [] },
    { prunes: true, command: 'prune', args: [] },
    { prunes: true, command: 'exec', args: ['node', '--help'] },
    { prunes: true, command: 'run', args: ['build'] },
    { prunes: true, command: 'run-script', args: ['build'] },
    { prunes: true, command: 'start', args: [] },
    { prunes: true, command: 'test', args: [] },
    { prunes: true, command: 'build', args: [] },
    { prunes: false, command: 'remove', args: ['--help'] },
    { prunes: false, command: 'list', args: [] },
    { prunes: false, command: 'la', args: [] },
    { prunes: false, command: 'll', args: [] },
    { prunes: false, command: 'why', args: ['a'] },
    { prunes: false, command: 'licenses', args: ['list'] },
    { prunes: false, command: 'publish', args: [] },
    { prunes: false, command: 'pack', args: [] }
  ])(
    'checks whether "$command $args" may prune the patches of an include: $prunes',
    async ({ prunes, command, args }) => {
      await setPnpmVersionAsync('12.31.0');
      const configFile = `${TEST_TEMP_FOLDER}/common/config/rush/pnpm-config.json`;
      await JsonFile.saveAsync(
        {
          ...(await JsonFile.loadAsync(configFile)),
          pnpmWorkspaceSettings: { include: { './shared/patches.yaml': ['patchedDependencies'] } }
        },
        configFile
      );
      const execute: jest.Mock = jest.fn(async () => ({ exitCode: 0, signal: null }));
      jest.spyOn(Utilities, 'executeCommandAsync').mockImplementation(execute);
      const { parserOptions } = createParserForCommand(TEST_TEMP_FOLDER, command);
      const temp = parserOptions.subspace.getSubspaceTempFolderPath();
      await FileSystem.writeFileAsync(
        `${temp}/shared/patches.yaml`,
        'patchedDependencies:\n  unused: prune\n  rules:\n    a@1.0.0: a.patch\n',
        { ensureFolderExists: true }
      );
      const error = jest.spyOn(parserOptions.terminal, 'writeErrorLine');
      const originalExitCode = process.exitCode;
      try {
        process.exitCode = 0;

        await RushPnpmCommandLineParser._runForTestingAsync(parserOptions, [...args]);

        if (prunes) {
          expect(process.exitCode).toBe(1);
          expect(error).toHaveBeenCalledWith(
            expect.stringContaining('delete patch files and edit the included file')
          );
          expect(execute).not.toHaveBeenCalled();
        } else {
          expect(process.exitCode).toBe(0);
          expect(execute).toHaveBeenCalledTimes(1);
        }
      } finally {
        jest.restoreAllMocks();
        process.exitCode = originalExitCode;
      }
    }
  );

  it('refuses to pack the generated workspace of another subspace', async () => {
    const config = `${TEST_TEMP_FOLDER}/common/config`;
    await JsonFile.saveAsync(
      { ...(await JsonFile.loadAsync(`${config}/rush/pnpm-config.json`)), useWorkspaces: true },
      `${config}/rush/pnpm-config.json`
    );
    await JsonFile.saveAsync(
      { subspacesEnabled: true, subspaceNames: ['other'] },
      `${config}/rush/subspaces.json`
    );
    await FileSystem.ensureFolderAsync(`${config}/subspaces/default`);
    await FileSystem.ensureFolderAsync(`${config}/subspaces/other`);
    const { parserOptions } = createParserForCommand(TEST_TEMP_FOLDER, 'pack');
    const other = parserOptions.rushConfiguration.getSubspace('other').getSubspaceTempFolderPath();
    await JsonFile.saveAsync({ name: 'other' }, `${other}/package.json`, { ensureFolderExists: true });
    const error = jest.spyOn(parserOptions.terminal, 'writeErrorLine');
    const execute: jest.Mock = jest.fn(async () => ({ exitCode: 0, signal: null }));
    jest.spyOn(Utilities, 'executeCommandAsync').mockImplementation(execute);
    const originalExitCode = process.exitCode;
    try {
      await RushPnpmCommandLineParser._runForTestingAsync(parserOptions, ['--dir', other]);

      expect(process.exitCode).toBe(1);
      expect(error).toHaveBeenLastCalledWith(
        expect.stringContaining('Cannot pack the generated Rush workspace')
      );
      expect(execute).not.toHaveBeenCalled();
    } finally {
      jest.restoreAllMocks();
      process.exitCode = originalExitCode;
    }
  });

  it('checks the includes of the generated workspace that PNPM runs, not only the current configuration', async () => {
    await setPnpmVersionAsync('12.31.0');
    const execute: jest.Mock = jest.fn(async () => ({ exitCode: 0, signal: null }));
    jest.spyOn(Utilities, 'executeCommandAsync').mockImplementation(execute);
    const originalExitCode = process.exitCode;
    try {
      const { parserOptions } = createParserForCommand(TEST_TEMP_FOLDER, 'update');
      const temp = parserOptions.subspace.getSubspaceTempFolderPath();
      // The configuration dropped this include after the last install, so the generated file keeps it.
      const generated = `${temp}/pnpm-workspace.yaml`;
      await FileSystem.writeFileAsync(
        generated,
        `${await FileSystem.readFileAsync(generated)}include:\n  ./shared/patches.yaml:\n    - patchedDependencies\n`
      );
      await FileSystem.writeFileAsync(
        `${temp}/shared/patches.yaml`,
        'patchedDependencies:\n  unused: prune\n',
        { ensureFolderExists: true }
      );
      const error = jest.spyOn(parserOptions.terminal, 'writeErrorLine');
      process.exitCode = 0;

      await RushPnpmCommandLineParser._runForTestingAsync(parserOptions, []);

      expect(process.exitCode).toBe(1);
      // The configuration no longer has the include, so regenerating the workspace resolves the refusal.
      expect(error).toHaveBeenCalledWith(
        expect.stringMatching(/delete patch files[\s\S]*generated[\s\S]*"rush update"/)
      );
      expect(execute).not.toHaveBeenCalled();
    } finally {
      jest.restoreAllMocks();
      process.exitCode = originalExitCode;
    }
  });

  it('does not refuse a help request for an include that prunes patches', async () => {
    await setPnpmVersionAsync('12.31.0');
    const configFile = `${TEST_TEMP_FOLDER}/common/config/rush/pnpm-config.json`;
    await JsonFile.saveAsync(
      {
        ...(await JsonFile.loadAsync(configFile)),
        pnpmWorkspaceSettings: { include: { './shared/patches.yaml': ['patchedDependencies'] } }
      },
      configFile
    );
    const execute: jest.Mock = jest.fn(async () => ({ exitCode: 0, signal: null }));
    jest.spyOn(Utilities, 'executeCommandAsync').mockImplementation(execute);
    const { parserOptions } = createParserForCommand(TEST_TEMP_FOLDER, 'update');
    await FileSystem.writeFileAsync(
      `${parserOptions.subspace.getSubspaceTempFolderPath()}/shared/patches.yaml`,
      'patchedDependencies:\n  unused: prune\n',
      { ensureFolderExists: true }
    );
    const originalExitCode = process.exitCode;
    try {
      await RushPnpmCommandLineParser._runForTestingAsync(parserOptions, ['--help']);

      expect(execute).toHaveBeenCalledTimes(1);
      expect(process.exitCode).toBe(0);
    } finally {
      jest.restoreAllMocks();
      process.exitCode = originalExitCode;
    }
  });

  it.each([
    { version: '12.31.0', yaml: 'patchedDependencies:\n  unused: warn\n', include: ['patchedDependencies'] },
    { version: '12.31.0', yaml: 'patchedDependencies:\n  unused: prune\n', include: ['minimumReleaseAge'] },
    { version: '12.14.0', yaml: 'patchedDependencies:\n  unused: prune\n', include: ['patchedDependencies'] }
  ])('runs PNPM for an include that does not prune patches: $version $include', async (scenario) => {
    await setPnpmVersionAsync(scenario.version);
    const configFile = `${TEST_TEMP_FOLDER}/common/config/rush/pnpm-config.json`;
    await JsonFile.saveAsync(
      {
        ...(await JsonFile.loadAsync(configFile)),
        pnpmWorkspaceSettings: { include: { './shared/patches.yaml': scenario.include } }
      },
      configFile
    );
    const execute: jest.Mock = jest.fn(async () => ({ exitCode: 0, signal: null }));
    jest.spyOn(Utilities, 'executeCommandAsync').mockImplementation(execute);
    const { parserOptions } = createParserForCommand(TEST_TEMP_FOLDER, 'update');
    await FileSystem.writeFileAsync(
      `${parserOptions.subspace.getSubspaceTempFolderPath()}/shared/patches.yaml`,
      scenario.yaml,
      { ensureFolderExists: true }
    );
    const originalExitCode = process.exitCode;
    try {
      await RushPnpmCommandLineParser._runForTestingAsync(parserOptions, []);

      expect(execute).toHaveBeenCalledTimes(1);
      expect(process.exitCode).toBe(0);
    } finally {
      jest.restoreAllMocks();
      process.exitCode = originalExitCode;
    }
  });

  it.each([
    { command: 'patch-commit', args: ['edit'], include: ['patchedDependencies'] },
    { command: 'patch-remove', args: ['a@1.0.0'], include: ['patchedDependencies'] },
    { command: 'patch-commit', args: ['edit'], include: '*' },
    { command: 'patch-remove', args: ['a@1.0.0'], include: '*' }
  ])(
    'refuses $command when a local include $include owns the patch mappings that PNPM would write',
    async ({ command, args, include }) => {
      await setPnpmVersionAsync('12.31.0');
      const configFile = `${TEST_TEMP_FOLDER}/common/config/rush/pnpm-config.json`;
      await JsonFile.saveAsync(
        {
          ...(await JsonFile.loadAsync(configFile)),
          pnpmWorkspaceSettings: { include: { './shared/patches.yaml': include } }
        },
        configFile
      );
      const execute: jest.Mock = jest.fn(async () => ({ exitCode: 0, signal: null }));
      jest.spyOn(Utilities, 'executeCommandAsync').mockImplementation(execute);
      const { parserOptions } = createParserForCommand(TEST_TEMP_FOLDER, command);
      const temp = parserOptions.subspace.getSubspaceTempFolderPath();
      await FileSystem.writeFileAsync(
        `${temp}/shared/patches.yaml`,
        'patchedDependencies:\n  a@1.0.0: ../patches/a@1.0.0.patch\n',
        { ensureFolderExists: true }
      );
      const error = jest.spyOn(parserOptions.terminal, 'writeErrorLine');
      const originalExitCode = process.exitCode;
      try {
        process.exitCode = 0;

        await RushPnpmCommandLineParser._runForTestingAsync(parserOptions, [...args]);

        expect(process.exitCode).toBe(1);
        expect(error).toHaveBeenCalledWith(
          expect.stringMatching(/would write[\s\S]*globalPatchedDependencies/)
        );
        expect(execute).not.toHaveBeenCalled();
        expect(await FileSystem.existsAsync(`${temp}/rush-pnpm-rollback.json`)).toBe(false);
      } finally {
        jest.restoreAllMocks();
        process.exitCode = originalExitCode;
      }
    }
  );

  it.each([
    {
      command: 'update',
      include: ['patchedDependencies'],
      yaml: 'patchedDependencies:\n  a@1.0.0: a.patch\n'
    },
    { command: 'patch-commit', include: '*', yaml: 'minimumReleaseAge: 1\n' },
    {
      command: 'patch-commit',
      include: ['minimumReleaseAge'],
      yaml: 'patchedDependencies:\n  a@1.0.0: a.patch\n'
    },
    {
      command: 'patch-remove',
      include: ['patchedDependencies.unused'],
      yaml: 'patchedDependencies:\n  unused: warn\n'
    },
    { command: 'patch-commit', include: ['some-config-dependency'], yaml: '' }
  ])(
    'runs PNPM for $command when no local include owns the patch mappings: $include',
    async ({ command, include, yaml }) => {
      await setPnpmVersionAsync('12.31.0');
      const configFile = `${TEST_TEMP_FOLDER}/common/config/rush/pnpm-config.json`;
      const source = include.includes('some-config-dependency')
        ? 'some-config-dependency'
        : './shared/patches.yaml';
      await JsonFile.saveAsync(
        {
          ...(await JsonFile.loadAsync(configFile)),
          pnpmWorkspaceSettings: { include: { [source]: include } }
        },
        configFile
      );
      const execute: jest.Mock = jest.fn(async () => ({ exitCode: 0, signal: null }));
      jest.spyOn(Utilities, 'executeCommandAsync').mockImplementation(execute);
      const { parserOptions } = createParserForCommand(TEST_TEMP_FOLDER, command);
      await FileSystem.writeFileAsync(
        `${parserOptions.subspace.getSubspaceTempFolderPath()}/shared/patches.yaml`,
        yaml,
        { ensureFolderExists: true }
      );
      const originalExitCode = process.exitCode;
      try {
        await RushPnpmCommandLineParser._runForTestingAsync(parserOptions, command === 'update' ? [] : ['a']);

        expect(execute).toHaveBeenCalledTimes(1);
        expect(process.exitCode).toBe(0);
      } finally {
        jest.restoreAllMocks();
        process.exitCode = originalExitCode;
      }
    }
  );
});
