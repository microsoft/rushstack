// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import * as path from 'node:path';

import { FileSystem, JsonFile, LockFile } from '@rushstack/node-core-library';

import {
  expectLockReleased,
  type IApprovalLifecycle,
  PrepareOnlyInstallManager,
  registerApprovalFixture,
  setupApprovalLifecycle,
  tryNativeCommand
} from './RushPnpmApprovalContextTestUtilities';

// The daemon state, repository lock and environment of rush-pnpm commands, moved from
// RushPnpmApprovalContext.test.ts with the same test names.
describe('rush-pnpm approve-builds repository inputs', () => {
  const folder = path.resolve(__dirname, '../../../temp/rush-pnpm-write-back-test');
  const rushFile = `${folder}/rush.json`;
  registerApprovalFixture(folder);

  describe('approval lifecycle', () => {
    const name = 'consumer-subspace';

    function setup(pnpmVersion: string = '12.24.0', duringPrompt?: () => void): IApprovalLifecycle {
      return setupApprovalLifecycle(rushFile, name, pnpmVersion, duringPrompt);
    }

    it.each([false, true])(
      'invalidates daemon state even if PNPM rebuilds without changing policy (dirty: %s)',
      async (dirty) => {
        const { config, initializeAsync, runPnpm, update } = setup();
        const parser = await initializeAsync();
        if (dirty) {
          expect(tryNativeCommand(config.commonTempFolder)).toBe(true);
        }
        runPnpm.mockResolvedValueOnce({ exitCode: 0, signal: null });
        await parser.executeAsync();
        expect(process.exitCode).toBe(0);
        expect(runPnpm).toHaveBeenCalledTimes(1);
        expect(update).not.toHaveBeenCalled();
        expectLockReleased(config.commonTempFolder, true);
      }
    );

    it.each([
      ['12.8.0', 'approve-builds --usage', false],
      ['12.24.0', 'approve-builds probe -H', false],
      ['12.30.1', 'm approve-builds -?', false],
      ['12.24.0', 'approve-builds --usage', true]
    ] as const)(
      'preserves the daemon state on PNPM %s usage error "%s" (dirty: %s)',
      async (version, command, dirty) => {
        const { config, initializeAsync, runPnpm, update, owner, before } = setup(version);
        process.argv.splice(4, 1, ...command.split(' '));
        const parser = await initializeAsync();
        if (dirty) expect(tryNativeCommand(config.commonTempFolder)).toBe(true);
        runPnpm.mockResolvedValueOnce({ exitCode: 2, signal: null });
        await parser.executeAsync();
        expect(process.exitCode).toBe(2);
        expect(runPnpm).toHaveBeenCalledTimes(1);
        expect(update).not.toHaveBeenCalled();
        expect(FileSystem.readFile(owner)).toBe(before);
        expectLockReleased(config.commonTempFolder, dirty);
      }
    );

    it.each([
      ['11.29.1', 2],
      ['12.24.0', 1]
    ] as const)(
      'invalidates daemon state when PNPM %s fails rebuilding an existing approval',
      async (version, exitCode) => {
        const { config, initializeAsync, runPnpm, owner, temp } = setup(version);
        const allowBuilds = { probe: true };
        JsonFile.save({ ...JsonFile.load(owner), globalAllowBuilds: allowBuilds }, owner);
        JsonFile.save({ packages: [], allowBuilds }, `${temp}/pnpm-workspace.yaml`);
        process.argv.push('probe', '--yes');
        runPnpm.mockResolvedValueOnce({ exitCode, signal: null });
        await (await initializeAsync()).executeAsync();
        expect(process.exitCode).toBe(exitCode);
        expect(runPnpm).toHaveBeenCalledTimes(1);
        expectLockReleased(config.commonTempFolder, true);
      }
    );

    it('invalidates daemon state if PNPM fails after recording an approval', async () => {
      const { config, initializeAsync, runPnpm, update } = setup();
      const parser = await initializeAsync();
      const approve = runPnpm.getMockImplementation()!;
      runPnpm.mockImplementationOnce(async () => {
        await approve();
        return { exitCode: 2, signal: null };
      });
      await parser.executeAsync();
      expect(process.exitCode).toBe(2);
      expect(update).not.toHaveBeenCalled();
      expectLockReleased(config.commonTempFolder, true);
    });

    it.each([
      ['12.24.0', 'approve-builds'],
      ['12.24.0', 'multi approve-builds allowed --yes'],
      ['10.25.0', 'approve-builds']
    ])(
      'prevents check-only workspace preparation from erasing PNPM %s decisions from "%s"',
      async (version, command) => {
        const { config, initializeAsync, owner, runPnpm, update, errors } = setup(version);
        const args = command.split(' ');
        process.argv.splice(4, 1, ...args);
        const parser = await initializeAsync();
        const read = FileSystem.readFileAsync;
        const couldInstall: boolean[] = [];
        jest.spyOn(FileSystem, 'readFileAsync').mockImplementation(async (filename, options) => {
          // A check-only install can overwrite both the baseline and the generated answers.
          if (filename.endsWith('pnpm-workspace.yaml') && !update.mock.calls.length) {
            couldInstall.push(tryNativeCommand(config.commonTempFolder));
          }
          return await read(filename, options);
        });
        await parser.executeAsync();
        expect(errors()).toBe('');
        expect(process.exitCode).toBe(0);
        expect(runPnpm).toHaveBeenCalledTimes(1);
        expect(runPnpm).toHaveBeenCalledWith(expect.objectContaining({ args }));
        // The baseline, the rollback journal and the decisions all read it while Rush holds the lock.
        expect(couldInstall).toEqual([false, false, false]);
        expect(JsonFile.load(owner)).toMatchObject(
          version === '10.25.0'
            ? {
                globalOnlyBuiltDependencies: ['allowed'],
                pnpmWorkspaceSettings: { ignoredBuiltDependencies: ['declined'] }
              }
            : { globalAllowBuilds: { allowed: true } }
        );
        expect(update).toHaveBeenCalledTimes(1);
        expectLockReleased(config.commonTempFolder, true);
      }
    );

    it('keeps the lock through the update and releases it if the update fails', async () => {
      const { initializeAsync, config, errors } = setup();
      const parser = await initializeAsync();
      let couldInstall: boolean | undefined;
      jest.spyOn(PrepareOnlyInstallManager.prototype, 'doInstallAsync').mockImplementationOnce(async () => {
        couldInstall = tryNativeCommand(config.commonTempFolder);
        throw new Error('install failed');
      });
      await parser.executeAsync();
      expect(process.exitCode).toBe(1);
      expect(errors()).toContain('install failed');
      expect(couldInstall).toBe(false);
      expectLockReleased(config.commonTempFolder, true);
    });

    // A concurrent write-back, Rush update or change to the installation would regenerate the file in which PNPM
    // records its answers, or race the update that applies them. Every other command reads or runs in the same
    // installation, so only a bare version or help request, which just prints, runs while another command holds it.
    it.each([
      ['approve-builds', false],
      ['up', false],
      ['update --latest', false],
      ['patch-commit ../patch', false],
      ['patch-remove left-pad', false],
      ['remove left-pad', false],
      ['uninstall left-pad', false],
      ['prune', false],
      ['fetch', false],
      ['rebuild', false],
      ['rb probe', false],
      ['list', false],
      ['exec node -v', false],
      ['--version', true]
    ] as const)(
      'checks the repository lock before PNPM "%s" (runs while an install holds it: %s)',
      async (command, runs) => {
        const { initializeAsync, config, runPnpm, errors } = setup();
        process.argv.splice(4, 1, ...command.split(' '));
        const parser = await initializeAsync();
        const acquire = LockFile.tryAcquire.bind(LockFile);
        jest
          .spyOn(LockFile, 'tryAcquire')
          .mockImplementation((directory, resource) =>
            directory === config.commonTempFolder && resource === 'rush'
              ? undefined
              : acquire(directory, resource)
          );
        runPnpm.mockResolvedValueOnce({ exitCode: 0, signal: null });
        await parser.executeAsync();
        expect(runPnpm).toHaveBeenCalledTimes(runs ? 1 : 0);
        expect(process.exitCode).toBe(runs ? 0 : 1);
        expect(errors().includes('Another Rush command')).toBe(!runs);
      }
    );

    it.each(['ci', 'clean-install', 'install-clean', 'ic'])(
      'rejects "%s", which PNPM 11 and newer run as a new installation',
      async (command) => {
        const { initializeAsync, runPnpm, errors } = setup();
        process.argv.splice(4, 1, command);
        await expect(initializeAsync()).rejects.toThrow('exit 1');
        expect(runPnpm).not.toHaveBeenCalled();
        expect(errors()).toContain(`"pnpm ${command}" command is incompatible`);
      }
    );

    it('keeps the lock while "up" runs PNPM and applies its catalog update', async () => {
      const { initializeAsync, config, owner, temp, runPnpm, errors } = setup();
      process.argv.splice(4, 1, 'up', 'lodash', '--latest');
      // Rush generated the workspace catalogs from pnpm-config.json, which is what PNPM starts from.
      JsonFile.save(
        { packages: [], catalogs: JsonFile.load(owner).globalCatalogs },
        `${temp}/pnpm-workspace.yaml`
      );
      const locked: boolean[] = [];
      const catalog = { lodash: '^4.17.21', semver: '^6.0.0' };
      runPnpm.mockImplementationOnce(async () => {
        locked.push(!tryNativeCommand(config.commonTempFolder));
        JsonFile.save({ packages: [], catalog }, `${temp}/pnpm-workspace.yaml`);
        return { exitCode: 0, signal: null };
      });
      jest.spyOn(PrepareOnlyInstallManager.prototype, 'doInstallAsync').mockImplementationOnce(async () => {
        locked.push(!tryNativeCommand(config.commonTempFolder));
      });
      await (await initializeAsync()).executeAsync();
      expect(errors()).toBe('');
      expect(process.exitCode).toBe(0);
      expect(JsonFile.load(owner).globalCatalogs).toEqual({ default: catalog });
      expect(locked).toEqual([true, true]);
      expectLockReleased(config.commonTempFolder, true);
    });

    it.each([
      ['11.0.5', 'remove dep', { ignoreScripts: true }, 'pnpm_config_ignore_scripts', 'true'],
      ['11.29.1', 'rebuild', { ignoreScripts: true }, 'PNPM_CONFIG_IGNORE_SCRIPTS', 'true'],
      // PNPM 11 resolves duplicate expanded keys in file order, so the later key suppresses scripts.
      [
        '11.29.1',
        'rebuild',
        { ignoreScripts: false, '${SCRIPT_FLAG}': true },
        'PNPM_CONFIG_IGNORE_SCRIPTS',
        'true'
      ],
      [
        '11.29.1',
        'rebuild',
        { '${SCRIPT_FLAG}': true, ignoreScripts: false },
        'PNPM_CONFIG_IGNORE_SCRIPTS',
        'false'
      ],
      ['12.24.0', 'exec node -v', { ignoreScripts: true }, 'PNPM_CONFIG_IGNORE_SCRIPTS', 'true'],
      [
        '12.30.1',
        'up',
        { include: { './suppress.yaml': ['ignoreScripts'] } },
        'PNPM_CONFIG_IGNORE_SCRIPTS',
        'true'
      ],
      ['12.24.0', 'remove dep', {}, 'PNPM_CONFIG_IGNORE_SCRIPTS', 'false']
    ])(
      'keeps ignoreScripts for PNPM %s "%s" like "rush install" despite an inherited false (%j)',
      async (version, command, settings, key, expected) => {
        const { initializeAsync, temp, runPnpm, errors } = setup(version);
        JsonFile.save({ ignoreScripts: true }, `${temp}/suppress.yaml`);
        JsonFile.save({ packages: [], ...settings }, `${temp}/pnpm-workspace.yaml`);
        process.env.PNPM_CONFIG_IGNORE_SCRIPTS = 'false';
        process.env.SCRIPT_FLAG = 'ignoreScripts';
        process.argv.splice(4, 1, ...command.split(' '));
        runPnpm.mockResolvedValueOnce({ exitCode: 0, signal: null });
        await (await initializeAsync()).executeAsync();
        expect(errors()).toBe('');
        expect(runPnpm.mock.calls[0][0].environment[key]).toBe(expected);
      }
    );

    it.each([
      ['11.29.1', 'exec node -v', {}, undefined, 'PNPM_CONFIG_VERIFY_DEPS_BEFORE_RUN', 'warn'],
      [
        '12.30.1',
        'run build',
        { verifyDepsBeforeRun: 'install' },
        undefined,
        'PNPM_CONFIG_VERIFY_DEPS_BEFORE_RUN',
        'warn'
      ],
      [
        '12.30.1',
        'test',
        { verifyDepsBeforeRun: 'prompt' },
        undefined,
        'PNPM_CONFIG_VERIFY_DEPS_BEFORE_RUN',
        'warn'
      ],
      ['11.0.5', 'exec node -v', {}, undefined, 'pnpm_config_verify_deps_before_run', 'warn'],
      [
        '10.27.0',
        'exec node -v',
        { verifyDepsBeforeRun: 'install' },
        undefined,
        'pnpm_config_verify_deps_before_run',
        'warn'
      ],
      ['10.27.0', 'exec node -v', {}, undefined, 'pnpm_config_verify_deps_before_run', 'false'],
      [
        '12.30.1',
        'exec node -v',
        { verifyDepsBeforeRun: 'error' },
        undefined,
        'PNPM_CONFIG_VERIFY_DEPS_BEFORE_RUN',
        'error'
      ],
      // PNPM 10-12 let this argument override the file, but not the environment
      [
        '12.30.1',
        'run --config.verify-deps-before-run=install build',
        { verifyDepsBeforeRun: false },
        undefined,
        'PNPM_CONFIG_VERIFY_DEPS_BEFORE_RUN',
        'false'
      ],
      [
        '10.27.0',
        'run --config.verify-deps-before-run=install build',
        { verifyDepsBeforeRun: 'warn' },
        undefined,
        'pnpm_config_verify_deps_before_run',
        'warn'
      ],
      [
        '11.29.1',
        'run build',
        { verifyDepsBeforeRun: 'install' },
        'false',
        'PNPM_CONFIG_VERIFY_DEPS_BEFORE_RUN',
        'false'
      ],
      ['12.30.1', 'exec node -v', {}, 'install', 'PNPM_CONFIG_VERIFY_DEPS_BEFORE_RUN', 'warn'],
      // PNPM runs a script for "start" as well, but doesn't run one for the commands that follow.
      ['11.29.1', 'run build', {}, undefined, 'PNPM_CONFIG_VERIFY_DEPS_BEFORE_RUN', 'warn'],
      ['11.29.1', 'start', {}, undefined, 'PNPM_CONFIG_VERIFY_DEPS_BEFORE_RUN', 'warn'],
      ['11.29.1', 'remove dep', {}, undefined, 'PNPM_CONFIG_VERIFY_DEPS_BEFORE_RUN', undefined],
      ['12.30.1', 'rebuild', {}, undefined, 'PNPM_CONFIG_VERIFY_DEPS_BEFORE_RUN', undefined]
    ])(
      'keeps PNPM %s "%s" from installing outside Rush (%j, inherited %s)',
      async (version, command, settings, inherited, key, expected) => {
        const { initializeAsync, temp, runPnpm, errors } = setup(version);
        JsonFile.save({ packages: [], ...settings }, `${temp}/pnpm-workspace.yaml`);
        if (inherited) process.env.PNPM_CONFIG_VERIFY_DEPS_BEFORE_RUN = inherited;
        process.argv.splice(4, 1, ...command.split(' '));
        runPnpm.mockResolvedValueOnce({ exitCode: 0, signal: null });
        await (await initializeAsync()).executeAsync();
        expect(errors()).toBe('');
        expect(runPnpm.mock.calls[0][0].environment[key]).toBe(expected);
      }
    );
  });
});
