// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';

import { FileSystem, JsonFile, LockFile } from '@rushstack/node-core-library';
import { StringBufferTerminalProvider, Terminal } from '@rushstack/terminal';

import { RushConfiguration } from '../../api/RushConfiguration';
import * as dotenv from '../../logic/dotenv';
import { InstallManagerFactory } from '../../logic/InstallManagerFactory';
import { WorkspaceInstallManager } from '../../logic/installManager/WorkspaceInstallManager';
import { PnpmOptionsConfiguration } from '../../logic/pnpm/PnpmOptionsConfiguration';
import { hooks, reset } from '../../logic/pnpm/SubspaceGlobalPnpmfileShim';
import { SubspacePnpmfileConfiguration } from '../../logic/pnpm/SubspacePnpmfileConfiguration';
import { Utilities } from '../../utilities/Utilities';
import { RushPnpmCommandLineParser } from '../RushPnpmCommandLineParser';

class PrepareOnlyInstallManager extends WorkspaceInstallManager {
  public override async doInstallAsync(): Promise<void> {
    const { subspace } = this.options;
    await this.prepareCommonTempAsync(subspace, undefined);
    await subspace.getRepoState().refreshStateAsync(this.rushConfiguration, subspace);
  }
}

// Like BaseRushAction, exit without releasing the lock so the next owner sees a native command.
function tryNativeCommand(commonTempFolder: string): boolean {
  const script =
    `const { LockFile } = require(${JSON.stringify(require.resolve('@rushstack/node-core-library'))});` +
    `const lock = LockFile.tryAcquire(${JSON.stringify(commonTempFolder)}, 'rush');` +
    `process.stdout.write(lock ? 'acquired' : 'busy');`;
  const result = execFileSync(process.execPath, ['-e', script], { encoding: 'utf8' });
  expect(['acquired', 'busy']).toContain(result);
  return result === 'acquired';
}

function expectLockReleased(commonTempFolder: string, dirty: boolean): void {
  // Unix identifies a native command by its PID file once the process exits. Check it before
  // reacquiring in this same process, which would overwrite that file.
  for (const filename of LockFile.getLockFilePaths(commonTempFolder, 'rush')) {
    expect(FileSystem.exists(filename)).toBe(dirty);
  }
  const next = LockFile.tryAcquire(commonTempFolder, 'rush');
  expect(next).toBeDefined();
  next?.release();
}

describe('rush-pnpm approve-builds repository inputs', () => {
  const fixture = path.resolve(__dirname, '../../logic/pnpm/test/repoWithInjectedSubspaceCatalogs');
  const folder = path.resolve(__dirname, '../../../temp/rush-pnpm-approval-context-test');
  const rushFile = `${folder}/rush.json`;
  const subspacesFile = `${folder}/common/config/rush/subspaces.json`;
  const originalExitCode = process.exitCode;

  beforeEach(async () => {
    // Another test file in the same Jest worker may leave process.exitCode set.
    process.exitCode = undefined;
    jest.replaceProperty(process, 'env', {
      ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^p?npm_config_/i.test(key))),
      HOME: `${folder}/home`,
      USERPROFILE: `${folder}/home`,
      XDG_CONFIG_HOME: `${folder}/config`,
      PREFIX: `${folder}/prefix`
    });
    await FileSystem.deleteFolderAsync(folder);
    await FileSystem.copyFilesAsync({ sourcePath: fixture, destinationPath: folder });
    await FileSystem.ensureFolderAsync(`${folder}/home`);
    JsonFile.save({ ...JsonFile.load(rushFile), rushVersion: '5.183.0', pnpmVersion: '10.25.0' }, rushFile);
  });

  afterEach(async () => {
    process.exitCode = originalExitCode;
    reset();
    jest.restoreAllMocks();
    await FileSystem.deleteFolderAsync(folder);
  });

  describe('approval lifecycle', () => {
    const name = 'consumer-subspace';
    const providerFile = `${folder}/catalog-provider/package.json`;

    function setup(
      pnpmVersion: string = '12.24.0',
      duringPrompt?: () => void
    ): {
      config: RushConfiguration;
      owner: string;
      temp: string;
      before: string;
      runPnpm: jest.Mock;
      update: jest.SpiedFunction<typeof InstallManagerFactory.getInstallManagerAsync>;
      initializeAsync: () => Promise<RushPnpmCommandLineParser>;
      errors: () => string;
      warnings: () => string;
    } {
      JsonFile.save({ ...JsonFile.load(rushFile), pnpmVersion }, rushFile);
      const config = RushConfiguration.loadFromConfigurationFile(rushFile);
      const subspace = config.getSubspace(name);
      const owner = subspace.getPnpmConfigFilePath();
      const before = FileSystem.readFile(owner);
      const temp = subspace.getSubspaceTempFolderPath();
      const workspace = `${temp}/pnpm-workspace.yaml`;
      const terminalProvider = new StringBufferTerminalProvider();
      FileSystem.writeFile(config.packageManagerToolFilename, '', { ensureFolderExists: true });
      JsonFile.save({ packages: [] }, workspace, { ensureFolderExists: true });
      jest.replaceProperty(process, 'argv', ['node', 'rush-pnpm', '--subspace', name, 'approve-builds']);
      jest.spyOn(process, 'cwd').mockReturnValue(temp);
      jest.spyOn(dotenv, 'initializeDotEnv').mockImplementation(() => {});
      jest.spyOn(RushConfiguration, 'tryFindRushJsonLocation').mockReturnValue(rushFile);
      jest.spyOn(process, 'exit').mockImplementation((code) => {
        throw new Error(`exit ${code}`);
      });
      const update = jest
        .spyOn(InstallManagerFactory, 'getInstallManagerAsync')
        .mockImplementation(async (...args) => new PrepareOnlyInstallManager(...args));
      const runPnpm: jest.Mock = jest.fn(async () => {
        duringPrompt?.();
        if (pnpmVersion === '10.25.0') {
          const pnpm = { onlyBuiltDependencies: ['allowed'], ignoredBuiltDependencies: ['declined'] };
          JsonFile.save({ name: 'rush-common', pnpm }, `${temp}/package.json`);
        } else {
          const settings = JsonFile.load(workspace);
          JsonFile.save({ ...settings, allowBuilds: { ...settings.allowBuilds, allowed: true } }, workspace);
        }
        return { exitCode: 0, signal: null };
      });
      jest.spyOn(Utilities, 'executeCommandAsync').mockImplementation(runPnpm);
      // The fixture has no PNPM executable to answer the update's "pnpm config list --json" query.
      jest
        .spyOn(Utilities, 'executeCommandAndCaptureOutputAsync')
        .mockResolvedValue({ stdout: '{}', stderr: '', exitCode: 0, signal: null });
      const errors = (): string =>
        terminalProvider.getErrorOutput({ normalizeSpecialCharacters: false }).replace(/\s+/g, ' ');
      const warnings = (): string =>
        terminalProvider.getWarningOutput({ normalizeSpecialCharacters: false }).replace(/\s+/g, ' ');
      const initializeAsync = (): Promise<RushPnpmCommandLineParser> =>
        RushPnpmCommandLineParser.initializeAsync({ terminalProvider });
      return { config, owner, temp, before, runPnpm, update, initializeAsync, errors, warnings };
    }

    it.each(['10.25.0', '12.24.0'])(
      'rejects a redirected approval target even with identical contents on PNPM %s',
      async (version) => {
        const { initializeAsync, owner, before, errors, update } = setup(version);
        const parser = await initializeAsync();
        const shared = `${folder}/common/config/rush/pnpm-config.json`;
        FileSystem.writeFile(shared, before);
        const directory = path.dirname(owner);
        const realpath = fs.promises.realpath;
        let redirected = false;
        jest.spyOn(fs.promises, 'realpath').mockImplementation(async (file) => {
          if (!redirected && file === owner) {
            fs.renameSync(directory, `${directory}-original`);
            fs.symlinkSync(path.dirname(shared), directory, 'junction');
            redirected = true;
          }
          return realpath(file);
        });
        try {
          await parser.executeAsync();
          expect(redirected).toBe(true);
          expect(process.exitCode).toBe(1);
          expect(errors()).toMatch(/pnpm-config\.json.*changed/);
          expect(update).not.toHaveBeenCalled();
          expect(FileSystem.readFile(shared)).toBe(before);
        } finally {
          if (redirected) fs.unlinkSync(directory);
        }
      }
    );

    it('refuses an identical replacement at the checked path during staging', async () => {
      const { initializeAsync, owner, before, errors, update } = setup();
      const parser = await initializeAsync();
      const copy = fs.promises.copyFile;
      jest.spyOn(fs.promises, 'copyFile').mockImplementationOnce(async (...args) => {
        await copy(...args);
        fs.renameSync(owner, `${owner}.original`);
        FileSystem.writeFile(owner, before);
      });
      await parser.executeAsync();
      expect(process.exitCode).toBe(1);
      expect(errors()).toMatch(/pnpm-config\.json.*changed/);
      expect(update).not.toHaveBeenCalled();
      expect(FileSystem.readFile(owner)).toBe(before);
    });

    it('rejects a PNPM downgrade during initial project enumeration', async () => {
      const { initializeAsync, runPnpm, owner, before, errors, update } = setup();
      const read = FileSystem.readFile;
      let changed = false;
      jest.spyOn(FileSystem, 'readFile').mockImplementation((filename, options) => {
        const contents = read(filename, options);
        if (
          !changed &&
          path.basename(filename) === 'package.json' &&
          path.dirname(filename).startsWith(folder)
        ) {
          changed = true;
          JsonFile.save({ ...JsonFile.load(rushFile), pnpmVersion: '10.25.0' }, rushFile);
        }
        return contents;
      });
      await expect(initializeAsync()).rejects.toThrow('exit 1');
      expect(changed).toBe(true);
      expect(errors()).toContain('rush.json changed before PNPM could start');
      expect(runPnpm).not.toHaveBeenCalled();
      expect(update).not.toHaveBeenCalled();
      expect(FileSystem.readFile(owner)).toBe(before);
    });

    it('checks for edits after reading the generated policy and before spawning PNPM', async () => {
      const { config, initializeAsync, runPnpm, owner, before, errors } = setup();
      const parser = await initializeAsync();
      const read = FileSystem.readFileAsync;
      jest.spyOn(FileSystem, 'readFileAsync').mockImplementation(async (filename, options) => {
        const result = await read(filename, options);
        if (filename.endsWith('pnpm-workspace.yaml')) {
          fs.appendFileSync(subspacesFile, '\n');
        }
        return result;
      });
      await parser.executeAsync();
      expect(runPnpm).not.toHaveBeenCalled();
      expect(process.exitCode).toBe(1);
      expect(errors()).toContain('subspaces.json changed before PNPM could start');
      expect(FileSystem.readFile(owner)).toBe(before);
      expectLockReleased(config.commonTempFolder, false);
    });

    it.each([false, true])(
      'rejects stale blanket approval in the generated policy (masked by environment: %s)',
      async (masked) => {
        const { config, initializeAsync, runPnpm, errors } = setup();
        const workspace = `${config.getSubspace(name).getSubspaceTempFolderPath()}/pnpm-workspace.yaml`;
        JsonFile.save({ packages: [], dangerouslyAllowAllBuilds: true }, workspace);
        if (masked) process.env.PNPM_CONFIG_DANGEROUSLY_ALLOW_ALL_BUILDS = 'false';
        const parser = await initializeAsync();
        await parser.executeAsync();
        expect(process.exitCode).toBe(1);
        expect(runPnpm).not.toHaveBeenCalled();
        expect(errors()).toMatch(/dangerouslyAllowAllBuilds.*rush update/);
        expectLockReleased(config.commonTempFolder, false);
      }
    );

    it.each([
      ['package.json', ['old-denial']],
      ['pnpm-workspace.yaml', []]
    ] as const)(
      'rejects a stale PNPM 10 denylist in %s after switching to an allowlist',
      async (file, list) => {
        const { config, initializeAsync, owner, temp, runPnpm, errors } = setup('10.27.0');
        JsonFile.save({ ...JsonFile.load(owner), globalOnlyBuiltDependencies: ['allowed'] }, owner);
        const policy = { neverBuiltDependencies: list };
        JsonFile.save(file === 'package.json' ? { pnpm: policy } : policy, `${temp}/${file}`);
        const parser = await initializeAsync();
        await parser.executeAsync();
        expect(errors()).toMatch(/neverBuiltDependencies.*rush update/);
        expect(process.exitCode).toBe(1);
        expect(runPnpm).not.toHaveBeenCalled();
        expectLockReleased(config.commonTempFolder, false);
      }
    );

    it.each([true, false])(
      'checks whether a local PNPM 12 wildcard include supplies build policy (delegated: %s)',
      async (delegated) => {
        const { config, initializeAsync, owner, runPnpm, errors } = setup();
        const temp = config.getSubspace(name).getSubspaceTempFolderPath();
        const include = { './settings.yaml': '*' };
        JsonFile.save({ ...JsonFile.load(owner), pnpmWorkspaceSettings: { include } }, owner);
        JsonFile.save({ packages: [], include }, `${temp}/pnpm-workspace.yaml`);
        JsonFile.save(
          delegated ? { allowBuilds: { probe: false } } : { hoist: false },
          `${temp}/settings.yaml`
        );
        runPnpm.mockResolvedValueOnce({ exitCode: 0, signal: null });
        const parser = await initializeAsync();
        await parser.executeAsync();
        expect(process.exitCode).toBe(delegated ? 1 : 0);
        expect(runPnpm).toHaveBeenCalledTimes(delegated ? 0 : 1);
        if (delegated) expect(errors()).toMatch(/include.*pnpm-config\.json/);
      }
    );

    it.each([
      ['11.29.0', 'probe', ['probe']],
      ['11.29.0', 'probe', ['--yes=probe']],
      ['11.29.0', 'probe', ['--loglevel', '-h', 'probe']],
      ['11.29.0', 'probe', ['--loglevel', '--reporter', 'probe']],
      ['12.17.0', '@scope/probe@1.0.0 || 2.0.0', ['@scope/probe@lab:2.0.0', '--yes']],
      ['12.25.1', 'probe@1.0.0', ['probe@aqua:1.0.0', '--yes']],
      ['12.30.1', 'probe@1.0.0', ['probe@AQUA:1.0.0', '--yes']],
      ['12.24.0', 'probe@file:../../probe.tgz', ['other', 'probe@file:../../probe.tgz', '--yes']],
      ['12.29.0', '@scope/probe@1.0.0 || 2.0.0', ['!other', '@scope/probe@2.0.0']],
      ['12.29.0', 'probe@2.0.0', ['--', 'probe', '--help']]
    ] as const)(
      'stops a named approval overlapping an inherited PNPM %s denial of %s',
      async (version, denied, args) => {
        const { config, initializeAsync, owner, runPnpm, errors, update } = setup(version);
        const allowBuilds = { [denied]: false };
        JsonFile.save({ globalAllowBuilds: allowBuilds }, path.resolve(path.dirname(owner), '../base.json'));
        JsonFile.save({ ...JsonFile.load(owner), extends: '../base.json' }, owner);
        const workspace = `${config.getSubspace(name).getSubspaceTempFolderPath()}/pnpm-workspace.yaml`;
        JsonFile.save({ packages: [], allowBuilds }, workspace);
        process.argv.push(...args);
        const parser = await initializeAsync();
        await parser.executeAsync();
        expect(process.exitCode).toBe(1);
        expect(errors()).toContain(`denies "${denied}"`);
        expect(runPnpm).not.toHaveBeenCalled();
        expect(update).not.toHaveBeenCalled();
        expectLockReleased(config.commonTempFolder, false);
      }
    );

    it.each([
      ['10.34.9', 'probe', 'probe@file:../../probe.tgz', ['--all']],
      ['11.0.6', 'probe', 'probe@file:../../probe.tgz', []],
      ['12.8.0', 'probe@file:../../probe.tgz', 'probe@file:../../probe.tgz', ['--all']],
      ['10.27.0', 'probe@1.0.0', 'probe@2.0.0', []],
      ['10.34.9', '@scope/probe@1.0.0', '@scope/probe@2.0.0(peer@3.0.0)', ['other']],
      ['10.34.1', 'probe@1.0.0', 'probe@file:../../probe.tgz', []],
      ['11.5.2', 'probe@1.0.0', 'probe@file:../../probe.tgz', ['--all']],
      ['11.29.0', 'probe@1.0.0', 'probe@2.0.0', ['--all']],
      ['11.29.0', 'probe@1.0.0', 'probe@2.0.0', ['--test-pattern', 'unused', '--all']],
      ['12.8.0', 'probe@1.0.0', 'probe@tool:1.0.0', ['--all']],
      ['12.17.0', 'probe@1.0.0', 'probe@lab:1.0.0(peer@2.0.0)', ['--all']],
      ['12.29.0', 'probe@1.0.0', 'probe@2.0.0', []]
    ] as const)(
      'stops PNPM %s from offering a build that covers denied %s with only %s pending',
      async (version, denied, pending, args) => {
        const { config, initializeAsync, owner, temp, runPnpm, errors } = setup(version);
        const allowBuilds = { [denied]: false };
        JsonFile.save({ ...JsonFile.load(owner), globalAllowBuilds: allowBuilds }, owner);
        JsonFile.save({ packages: [], allowBuilds }, `${temp}/pnpm-workspace.yaml`);
        JsonFile.save({ ignoredBuilds: [pending] }, `${temp}/node_modules/.modules.yaml`, {
          ensureFolderExists: true
        });
        process.argv.push(...args);
        const parser = await initializeAsync();
        await parser.executeAsync();
        expect(process.exitCode).toBe(1);
        expect(errors()).toContain(`denies "${denied}"`);
        expect(errors()).toMatch(/rush install --purge|manually/);
        expect(runPnpm).not.toHaveBeenCalled();
        expectLockReleased(config.commonTempFolder, false);
      }
    );

    it.each([
      ['10.34.2', 'file:../../probe.tgz'],
      ['11.5.3', 'file:../../probe.tgz'],
      ['12.29.0', 'file:../../probe.tgz'],
      ['12.26.0', 'aqua:1.0.0'],
      ['12.27.0', 'gh-release:1.0.0'],
      ['12.29.0', 'crate:1.0.0']
    ])('allows PNPM %s to offer a distinct, exact pending selector with %s', async (version, selector) => {
      const { initializeAsync, owner, temp, runPnpm, errors } = setup(version);
      const allowBuilds = { '@scope/probe@1.0.0': false };
      JsonFile.save({ ...JsonFile.load(owner), globalAllowBuilds: allowBuilds }, owner);
      JsonFile.save({ packages: [], allowBuilds }, `${temp}/pnpm-workspace.yaml`);
      JsonFile.save(
        { ignoredBuilds: [`@scope/probe@${selector}(peer@1.0.0)`] },
        `${temp}/node_modules/.modules.yaml`,
        { ensureFolderExists: true }
      );
      process.argv.push('--all');
      runPnpm.mockResolvedValueOnce({ exitCode: 0, signal: null });
      const parser = await initializeAsync();
      await parser.executeAsync();
      expect(errors()).toBe('');
      expect(runPnpm).toHaveBeenCalledTimes(1);
    });

    it.each([
      '--global',
      '-C',
      '--env-file',
      '--config.ignore-scripts=false',
      '--config.allow-builds={}',
      '--config.pnpmfile=./hook.cjs',
      '--global-pnpmfile',
      '--no-ignore-pnpmfile',
      '--config.config-dependencies'
    ])('refuses to change the checked approval context via %s', async (option) => {
      const { initializeAsync, runPnpm, errors } = setup();
      process.argv.push(option, 'probe');
      const parser = await initializeAsync();
      await parser.executeAsync();
      expect(process.exitCode).toBe(1);
      expect(errors()).toContain('workspace or its build policy');
      expect(runPnpm).not.toHaveBeenCalled();
    });

    it.each([
      ['10.27.0', '--di=../other'],
      ['10.27.0', '--lockfile-directory=../other'],
      ['10.27.0', '--shrinkwrap-directory=../other'],
      ['10.27.0', '--lockfile-dire'],
      ['10.27.0', '--config.shrinkwrap-dir=../other'],
      ['10.27.0', '--prefix=../other'],
      ['10.27.0', '-pre'],
      ['10.27.0', '---config.prefix=../other'],
      ['10.27.0', '--sC'],
      ['10.27.0', '--workspace-r'],
      ['10.27.0', '--glo'],
      ['10.27.0', '--silent=--pref=../other'],
      ['11.29.1', '--config.d=../other'],
      ['11.29.1', '--config.di'],
      ['11.29.0', '--config.location=global'],
      ['11.29.0', '--config.settings-dir=../other'],
      ['11.29.0', '--config.settings.dir=../other'],
      ['11.29.0', '--yes=--config.settings-dir=../other'],
      ['12.8.0', '-C../other'],
      ['12.8.0', '-yC../other'],
      ['12.24.0', '-yrC../other'],
      ['12.30.1', '-rCC:\\other'],
      ['12.29.0', '--config.shared-workspace-lockfile=false']
    ])('rejects PNPM %s approval redirects through %s before launch', async (version, option) => {
      const { initializeAsync, runPnpm, errors } = setup(version);
      process.argv.push(option, 'probe');
      const parser = await initializeAsync();
      await parser.executeAsync();
      expect(process.exitCode).toBe(1);
      expect(errors()).toContain('workspace or its build policy');
      expect(runPnpm).not.toHaveBeenCalled();
    });

    it('does not mistake PNPM logging abbreviations for directory options', async () => {
      const { initializeAsync, runPnpm, errors } = setup('11.29.1');
      process.argv.push('-d', '--lo=warn');
      runPnpm.mockResolvedValueOnce({ exitCode: 0, signal: null });
      const parser = await initializeAsync();
      await parser.executeAsync();
      expect(errors()).toBe('');
      expect(runPnpm).toHaveBeenCalledTimes(1);
    });

    it('passes denials, option values and disjoint named versions through unchanged', async () => {
      const { config, initializeAsync, owner, runPnpm, errors } = setup();
      const allowBuilds = { 'probe@1.0.0': false, 'probe@file:../../pkg(test).tgz': false, silent: false };
      JsonFile.save({ ...JsonFile.load(owner), globalAllowBuilds: allowBuilds }, owner);
      const workspace = `${config.getSubspace(name).getSubspaceTempFolderPath()}/pnpm-workspace.yaml`;
      JsonFile.save({ packages: [], allowBuilds }, workspace);
      JsonFile.save(
        { ignoredBuilds: ['probe@2.0.0'] },
        `${path.dirname(workspace)}/node_modules/.modules.yaml`,
        { ensureFolderExists: true }
      );
      const args = [
        '--reporter',
        'silent',
        '!probe',
        'probe@2.0.0',
        'probe@file:../../pkg(other).tgz',
        '--yes'
      ];
      process.argv.push(...args);
      runPnpm.mockResolvedValueOnce({ exitCode: 0, signal: null });
      const parser = await initializeAsync();
      await parser.executeAsync();
      expect(errors()).toBe('');
      expect(runPnpm).toHaveBeenCalledWith(expect.objectContaining({ args: ['approve-builds', ...args] }));
    });

    it.each(['11.29.1', '12.30.1'])(
      'keeps PNPM %s approvals and the following update in the selected subspace',
      async (version) => {
        const { initializeAsync, runPnpm, update, owner, temp, errors } = setup(version);
        process.env.PNPM_CONFIG_WORKSPACE_DIR = path.join(folder, 'parent');
        const common = `${folder}/common/config/rush/pnpm-config.json`;
        const override = { value: path.join(folder, 'other'), override: true };
        const environmentVariables = {
          NPM_CONFIG_WORKSPACE_DIR: override,
          ['pnpm_config_workspace_dir']: override
        };
        JsonFile.save({ ...JsonFile.load(common), environmentVariables }, common);
        await (await initializeAsync()).executeAsync();
        expect(errors()).toBe('');
        expect(process.exitCode).toBe(0);
        expect(runPnpm.mock.calls[0][0].environment).toMatchObject({
          NPM_CONFIG_WORKSPACE_DIR: temp,
          PNPM_CONFIG_WORKSPACE_DIR: temp
        });
        expect(update).toHaveBeenCalledTimes(1);
        expect(JsonFile.load(owner).globalAllowBuilds).toEqual({ allowed: true });
      }
    );

    it.each(['process', 'configuration', 'before launch', 'during approval'])(
      'rejects PNPM 12 allowBuilds environment overrides from %s before the next command',
      async (source) => {
        const override = '{"probe":true}';
        const configure = (): void => {
          const common = `${folder}/common/config/rush/pnpm-config.json`;
          JsonFile.save(
            {
              ...JsonFile.load(common),
              environmentVariables: { PNPM_CONFIG_ALLOW_BUILDS: { value: override, override: true } }
            },
            common
          );
        };
        const { config, initializeAsync, owner, runPnpm, errors, update } = setup('12.24.0', () => {
          if (source === 'during approval') configure();
        });
        const workspace = `${config.getSubspace(name).getSubspaceTempFolderPath()}/pnpm-workspace.yaml`;
        JsonFile.save({ packages: [], allowBuilds: { probe: false } }, workspace);
        JsonFile.save({ ...JsonFile.load(owner), globalAllowBuilds: { probe: false } }, owner);
        const before = FileSystem.readFile(owner);
        if (source === 'process') process.env.npm_config_allow_builds = override;
        if (source === 'configuration') configure();
        const parser = await initializeAsync();
        if (source === 'before launch') configure();
        await parser.executeAsync();
        expect(process.exitCode).toBe(1);
        const output = errors();
        expect(output).toContain(
          source === 'before launch' ? 'environmentVariables changed' : 'PNPM_CONFIG_ALLOW_BUILDS'
        );
        expect(output).not.toContain(override);
        expect(output).not.toContain('"allowed": true');
        expect(runPnpm).toHaveBeenCalledTimes(source === 'during approval' ? 1 : 0);
        expect(update).not.toHaveBeenCalled();
        expect(Utilities.executeCommandAndCaptureOutputAsync).not.toHaveBeenCalled();
        expect(FileSystem.readFile(owner)).toBe(before);
      }
    );

    it.each([
      ['11.29.1', 'generated', '${INIT_CWD:-unrelated}', 'allowBuilds', { probe: false }],
      ['11.29.1', 'configured', '${INIT_CWD:-allowBuilds}', 'unrelated', { probe: false }],
      ['10.27.0', 'generated', 'ignored${INIT_CWD}', 'BuiltDependencies', ['probe']],
      ['10.27.0', 'configured', 'onlyBuilt${INIT_CWD:-DependenciesFile}', 'unrelated', './list.json']
    ] as const)(
      'rejects PNPM %s interpolated build decisions in the %s workspace before dispatch',
      async (version, source, key, value, policy) => {
        const { initializeAsync, runPnpm, update, owner, temp, errors } = setup(version);
        // The approval inherits INIT_CWD, whereas Rush removes it from the install environment.
        process.env.INIT_CWD = value;
        const settings = { [key]: policy };
        if (source === 'generated') {
          JsonFile.save({ packages: [], ...settings }, `${temp}/pnpm-workspace.yaml`);
        } else {
          JsonFile.save({ ...JsonFile.load(owner), pnpmWorkspaceSettings: settings }, owner);
        }
        const before = FileSystem.readFile(owner);
        process.argv.push('probe', '--yes');
        const parser = await initializeAsync();
        await parser.executeAsync();
        expect(process.exitCode).toBe(1);
        expect(errors()).toMatch(/interpolated build.*pnpm-config\.json.*rush update/i);
        expect(runPnpm).not.toHaveBeenCalled();
        expect(Utilities.executeCommandAndCaptureOutputAsync).not.toHaveBeenCalled();
        expect(update).not.toHaveBeenCalled();
        expect(FileSystem.readFile(owner)).toBe(before);
      }
    );

    it.each([
      ['11.29.1', '${SETTING}', 'hoist'],
      ['11.29.1', '\\${SETTING}', 'allowBuilds'],
      ['12.30.1', '${SETTING}', 'allowBuilds']
    ])(
      'allows PNPM %s keys that do not expand to a policy: %s with SETTING=%s',
      async (version, key, setting) => {
        const { initializeAsync, runPnpm, owner, temp, errors } = setup(version);
        process.env.SETTING = setting;
        const pnpmWorkspaceSettings = { [key]: false };
        JsonFile.save({ ...JsonFile.load(owner), pnpmWorkspaceSettings }, owner);
        JsonFile.save({ packages: [], ...pnpmWorkspaceSettings }, `${temp}/pnpm-workspace.yaml`);
        runPnpm.mockResolvedValueOnce({ exitCode: 0, signal: null });
        const parser = await initializeAsync();
        await parser.executeAsync();
        expect(errors()).toBe('');
        expect(runPnpm).toHaveBeenCalledTimes(1);
      }
    );

    it.each([
      ['10.25.0', 'enabled'],
      ['10.27.0', 'enabled'],
      ['11.29.1', 'enabled'],
      ['12.24.0', 'enabled'],
      ['12.24.0', 'disabled'],
      ['12.30.1', 'invalid']
    ])(
      'does not save PNPM %s decisions when global script suppression becomes %s during a successful prompt',
      async (version, change) => {
        const globalFile = `${folder}/config/pnpm/config.yaml`;
        if (change === 'disabled') {
          JsonFile.save({ ignoreScripts: true }, globalFile, { ensureFolderExists: true });
        }
        const { initializeAsync, runPnpm, errors, update, owner, before } = setup(version, () => {
          if (version.startsWith('10.')) {
            FileSystem.writeFile(`${folder}/home/.npmrc`, 'ignore-scripts=true\n');
          } else if (change === 'disabled') {
            FileSystem.deleteFile(globalFile);
          } else {
            JsonFile.save({ ignoreScripts: change === 'invalid' ? 'invalid' : true }, globalFile, {
              ensureFolderExists: true
            });
          }
        });
        const parser = await initializeAsync();
        await parser.executeAsync();
        expect(runPnpm).toHaveBeenCalledTimes(1);
        expect(process.exitCode).toBe(1);
        expect(update).not.toHaveBeenCalled();
        expect(Utilities.executeCommandAndCaptureOutputAsync).not.toHaveBeenCalled();
        expect(FileSystem.readFile(owner)).toBe(before);
        const message = errors();
        expect(message).toContain('ignoreScripts');
        expect(message).not.toMatch(/Rush saved|"allowed"/);
        if (version === '10.25.0') expect(message).toContain('"declined"');
      }
    );

    it('rechecks the common environment after reading the global policy before saving', async () => {
      const globalFile = path.join(folder, 'config/pnpm/config.yaml');
      JsonFile.save({}, globalFile, { ensureFolderExists: true });
      const { initializeAsync, owner, before, update, errors } = setup('12.24.0', () => {
        const read = FileSystem.readFileAsync;
        jest.spyOn(FileSystem, 'readFileAsync').mockImplementation(async (filename, options) => {
          const contents = await read(filename, options);
          if (filename === globalFile) {
            const common = `${folder}/common/config/rush/pnpm-config.json`;
            const environmentVariables = { PNPM_CONFIG_IGNORE_SCRIPTS: { value: 'true', override: true } };
            JsonFile.save({ ...JsonFile.load(common), environmentVariables }, common);
          }
          return contents;
        });
      });
      const parser = await initializeAsync();
      await parser.executeAsync();
      expect(process.exitCode).toBe(1);
      expect(errors()).toContain('environmentVariables changed');
      expect(FileSystem.readFile(owner)).toBe(before);
      expect(update).not.toHaveBeenCalled();
    });

    it.each(['12.24.0', '11.29.0'])(
      'keeps interpolated suppression for PNPM %s and npm aliases',
      async (version) => {
        const { initializeAsync, runPnpm, owner, temp, errors } = setup(version);
        const common = `${folder}/common/config/rush/pnpm-config.json`;
        const environmentVariables = { BLOCK_BUILDS: { value: 'true', override: true } };
        JsonFile.save({ ...JsonFile.load(common), environmentVariables }, common);
        const pnpmWorkspaceSettings = { ignoreScripts: '${BLOCK_BUILDS}' };
        JsonFile.save({ ...JsonFile.load(owner), pnpmWorkspaceSettings }, owner);
        JsonFile.save({ packages: [], ...pnpmWorkspaceSettings }, `${temp}/pnpm-workspace.yaml`);
        process.env.npm_config_ignore_scripts = 'false';
        const parser = await initializeAsync();
        await parser.executeAsync();
        if (version === '11.29.0') {
          expect(errors()).toMatch(/ignoreScripts/);
          expect(runPnpm).not.toHaveBeenCalled();
        } else {
          expect(errors()).toBe('');
          expect(runPnpm.mock.calls[0][0].environment).toMatchObject({
            PNPM_CONFIG_IGNORE_SCRIPTS: 'true',
            ['npm_config_ignore_scripts']: 'true'
          });
          expect(JsonFile.load(owner).globalAllowBuilds).toEqual({ allowed: true });
        }
      }
    );

    it('rejects a stale placeholder even when the environment overrides it', async () => {
      const { initializeAsync, runPnpm, temp, errors } = setup();
      JsonFile.save({ packages: [], ignoreScripts: '${BLOCK_BUILDS}' }, `${temp}/pnpm-workspace.yaml`);
      process.env.BLOCK_BUILDS = 'true';
      process.env.PNPM_CONFIG_IGNORE_SCRIPTS = 'false';
      const parser = await initializeAsync();
      await parser.executeAsync();
      expect(errors()).toMatch(/ignoreScripts.*rush update/);
      expect(runPnpm).not.toHaveBeenCalled();
    });

    it('rejects a blanket setting even on the first approval', async () => {
      const { initializeAsync, runPnpm, errors } = setup();
      process.env.PNPM_CONFIG_DANGEROUSLY_ALLOW_ALL_BUILDS = 'true';
      const parser = await initializeAsync();
      await parser.executeAsync();
      expect(errors()).toMatch(/dangerouslyAllowAllBuilds/);
      expect(runPnpm).not.toHaveBeenCalled();
    });

    it.each([
      ['approve', '--capability=build', 'probe'],
      ['approve', '--', '--help'],
      ['recursive', 'approve', 'probe'],
      ['pm', 'm', 'permissions', 'approve', 'probe'],
      ['permissions', 'approve', 'probe'],
      ['permissions', '--yes', 'approve', 'probe']
    ])('refuses the unsynchronized PNPM 12 approval command %s %s %s', async (...args) => {
      const { initializeAsync, runPnpm, errors } = setup('12.30.1');
      process.argv.splice(4, 1, ...args);
      await expect(initializeAsync()).rejects.toThrow('exit 1');
      expect(errors()).toContain('rush-pnpm approve-builds');
      expect(runPnpm).not.toHaveBeenCalled();
    });

    it.each([
      ['permissions'],
      ['permissions', 'list'],
      ['permissions', 'help', 'approve'],
      ['multi', 'permissions', 'help', 'approve'],
      ['ignored-builds'],
      ['approve', '--help']
    ])('allows the PNPM 12 permission query %s', async (...args) => {
      const { initializeAsync, owner, runPnpm, errors } = setup();
      JsonFile.save({ ...JsonFile.load(owner), globalAllowBuilds: { probe: false } }, owner);
      process.env.PNPM_CONFIG_DANGEROUSLY_ALLOW_ALL_BUILDS = 'true';
      process.argv.splice(4, 1, ...args);
      runPnpm.mockResolvedValueOnce({ exitCode: 0, signal: null });
      const parser = await initializeAsync();
      await parser.executeAsync();
      expect(errors()).toBe('');
      expect(runPnpm).toHaveBeenCalledWith(expect.objectContaining({ args }));
    });

    it.each([
      ['12.8.0', 'rebuild', []],
      ['12.8.0', 'rb', ['--config.dangerously-allow-all-builds=true', '--', '--help']],
      ['12.8.0', 'rb', ['--config.dangerously.allow.all.builds=true']],
      ['12.8.0', 'update', ['--config.dangerouslyAllowAllBuilds=true']],
      ['12.8.0', 'up', ['--dangerously-allow-all-builds']],
      ['12.8.0', 'upgrade', ['--config.dangerously_allow_all_builds=1']],
      ['10.34.10', 'up', ['-da']],
      ['10.27.0', 'up', ['--no-no-dangerously-allow-all-builds']],
      ['11.29.1', 'update', ['--dangerously']],
      ['11.29.1', 'up', ['--config.dangerously=true']],
      ['11.29.1', 'update', ['--no-dangerously-allow-all-builds=false']],
      ['11.29.1', 'up', ['--reporter=--config.dangerously-allow-all-builds=true']],
      ['11.29.1', 'm', ['--config.dangerously-allow-all-builds=true', 'run', 'task']],
      ['11.29.1', 'pm', ['--config.dangerously-allow-all-builds=true', 'test']],
      [
        '11.29.1',
        'run',
        ['--workspace-concurrency', '2', '--config.dangerously-allow-all-builds=true', 'task']
      ],
      [
        '11.29.1',
        'run',
        ['--config.node-linker', 'isolated', '--config.dangerously-allow-all-builds=true', 'task']
      ],
      ['11.29.1', 'run', ['--sort', 'false', '--config.dangerously-allow-all-builds=true', 'task']],
      ['11.29.1', 'run', ['--color', 'auto', '--config.dangerously-allow-all-builds=true', 'task']],
      ['11.29.1', 'update', ['--dangerously-allow-all-builds', '--reporter=--loglevel', '-h']],
      ['11.29.1', 'rebuild', ['--config.dangerously-allow-all-builds=true', '--log', '--help']],
      ['11.29.1', 'update', ['--config.dangerously-allow-all-builds=true', '--loglevel', '-h']],
      [
        '11.29.1',
        'rb',
        ['-r', '--config.dangerously-allow-all-builds=false', '--config.dangerously-allow-all-builds=false']
      ],
      [
        '10.27.0',
        'update',
        ['--config.dangerously-allow-all-builds=false', '--config.dangerously-allow-all-builds=false']
      ],
      ['10.27.0', 'up', ['--config.dangerously-allow-all-builds=0']]
    ] as const)(
      'checks the effective PNPM %s blanket setting before %s can build dependencies (%j)',
      async (version, command, flags) => {
        const { initializeAsync, owner, temp, runPnpm, errors } = setup(version);
        process.argv[4] = command;
        const allowBuilds = { probe: false };
        const settings = version.startsWith('10.') ? { ignoredBuiltDependencies: ['probe'] } : undefined;
        const policy = settings ? { pnpmWorkspaceSettings: settings } : { globalAllowBuilds: allowBuilds };
        JsonFile.save({ ...JsonFile.load(owner), ...policy }, owner);
        JsonFile.save({ packages: [], ...(settings ?? { allowBuilds }) }, `${temp}/pnpm-workspace.yaml`);
        if (flags.length) {
          process.argv.push(...flags);
        } else {
          JsonFile.save({ dangerouslyAllowAllBuilds: true }, `${folder}/config/pnpm/config.yaml`, {
            ensureFolderExists: true
          });
        }
        const parser = await initializeAsync();
        await parser.executeAsync();
        expect(process.exitCode).toBe(1);
        expect(errors()).toContain('dangerouslyAllowAllBuilds');
        expect(runPnpm).not.toHaveBeenCalled();
      }
    );

    it.each([
      'update',
      'rebuild',
      'm rebuild',
      'recursive update',
      'multi -F app rb',
      'pm m --filter=app upgrade',
      'with current m -- rb',
      'dedupe',
      'remove dep',
      'ln ../pkg',
      'prune',
      'run task --help',
      'm --parallel run task --help',
      'm --if-present run-script task --help',
      'm --no-bail exec node --help',
      'm --sort exec node --help',
      'm -- run --help',
      'approve --help',
      'permissions --help',
      'exec node --help',
      'test -h',
      'task --help'
    ])('checks the environment before PNPM can install or rebuild via "%s"', async (command) => {
      const { initializeAsync, owner, runPnpm, errors } = setup('11.29.1');
      JsonFile.save({ ...JsonFile.load(owner), globalAllowBuilds: { probe: false } }, owner);
      process.env.PNPM_CONFIG_DANGEROUSLY_ALLOW_ALL_BUILDS = 'true';
      process.argv.splice(4, 1, ...command.split(' '));
      const parser = await initializeAsync();
      await parser.executeAsync();
      expect(process.exitCode).toBe(1);
      expect(errors()).toContain('PNPM_CONFIG_DANGEROUSLY_ALLOW_ALL_BUILDS');
      expect(runPnpm).not.toHaveBeenCalled();
    });

    it.each([
      'm --filter update list',
      'recursive why probe',
      'pm --help update',
      'run --help',
      'approve-builds probe --help',
      'approve-builds probe --yes --help',
      'pm --version',
      'm -v rebuild',
      'multi approve-builds --help',
      'recursive --filter app update -h',
      'dedupe --check'
    ])('leaves the query "%s" unchanged even with a conflicting environment', async (command) => {
      const { initializeAsync, owner, runPnpm, update } = setup();
      JsonFile.save({ ...JsonFile.load(owner), globalAllowBuilds: { probe: false } }, owner);
      process.env.PNPM_CONFIG_DANGEROUSLY_ALLOW_ALL_BUILDS = 'true';
      const args = command.split(' ');
      process.argv.splice(4, 1, ...args);
      runPnpm.mockResolvedValueOnce({ exitCode: 0, signal: null });
      const parser = await initializeAsync();
      await parser.executeAsync();
      expect(process.exitCode).toBe(0);
      expect(runPnpm).toHaveBeenCalledWith(expect.objectContaining({ args }));
      expect(update).not.toHaveBeenCalled();
    });

    it.each([
      ['10.27.0', 'approve-builds probe --yes --help', true],
      ['11.28.6', 'rebuild --workspace-concurrency 2 --help', true],
      ['11.29.1', 'm --report-summary -h exec node -v', true],
      ['11.29.1', 'm --no-bail --help exec node -v', true],
      ['11.29.1', 'rebuild -H', true],
      ['11.29.1', 'approve-builds probe -y -?', true],
      ['11.29.1', 'rebuild --usage', true],
      ['12.24.0', 'm --parallel --help run task', true],
      ['12.24.0', 'm --if-present run-script --help', true],
      ['12.24.0', 'rebuild -H', false],
      ['12.24.0', 'rebuild -?', false],
      ['12.30.1', 'rebuild --usage', false],
      ['12.30.1', 'rebuild --version', false]
    ] as const)('checks whether PNPM %s treats "%s" as help', async (version, command, help) => {
      const { initializeAsync, owner, runPnpm, errors } = setup(version);
      // PNPM 12.23+ enforces the denial itself, but not an explicit opt-out that the environment overrides.
      const optOut = { pnpmWorkspaceSettings: { dangerouslyAllowAllBuilds: false } };
      JsonFile.save({ ...JsonFile.load(owner), globalAllowBuilds: { probe: false }, ...optOut }, owner);
      process.env.npm_config_dangerously_allow_all_builds = 'true';
      process.argv.splice(4, 1, ...command.split(' '));
      runPnpm.mockResolvedValueOnce({ exitCode: 0, signal: null });
      await (await initializeAsync()).executeAsync();
      expect(runPnpm).toHaveBeenCalledTimes(help ? 1 : 0);
      if (!help) expect(errors()).toContain('PNPM_CONFIG_DANGEROUSLY_ALLOW_ALL_BUILDS');
    });

    it.each([
      ['m --dir other approve-builds probe', 'workspace or its build policy'],
      ['m --filter allowed approve-builds probe', 'denies "probe"'],
      ['approve-builds probe --usage', 'denies "probe"'],
      ['multi approve-builds -- probe --help', 'denies "probe"'],
      ['pm -- approve-builds probe --help', 'denies "probe"']
    ])('checks policy options and denied operands in "%s"', async (command, reason) => {
      const { initializeAsync, owner, temp, runPnpm, errors } = setup();
      const allowBuilds = { probe: false };
      JsonFile.save({ ...JsonFile.load(owner), globalAllowBuilds: allowBuilds }, owner);
      JsonFile.save({ packages: [], allowBuilds }, `${temp}/pnpm-workspace.yaml`);
      process.argv.splice(4, 1, ...command.split(' '));
      const parser = await initializeAsync();
      await parser.executeAsync();
      expect(process.exitCode).toBe(1);
      expect(errors()).toContain(reason);
      expect(runPnpm).not.toHaveBeenCalled();
    });

    it.each([
      'recursive add dep',
      'multi import',
      'm --unknown value approve-builds',
      'm --unknown value exec git -C other',
      'm -yC../other approve-builds',
      'pm --reporter=--loglevel -h rebuild',
      'with 11.29.1 m update'
    ])('does not dispatch incompatible or ambiguous "%s"', async (command) => {
      const { initializeAsync, runPnpm, errors } = setup();
      process.argv.splice(4, 1, ...command.split(' '));
      await expect(initializeAsync()).rejects.toThrow('exit 1');
      expect(errors()).toMatch(/incompatible|put the command first|remove "with 11\.29\.1"/);
      expect(runPnpm).not.toHaveBeenCalled();
    });

    it.each(['10.27.0', '11.28.6'])(
      'does not assume PNPM %s consumes a separate concurrency value before run',
      async (version) => {
        const { initializeAsync, runPnpm, errors } = setup(version);
        process.argv.splice(4, 1, 'm', '--workspace-concurrency', '2', 'run', 'task', '-C', 'other');
        await expect(initializeAsync()).rejects.toThrow('exit 1');
        expect(errors()).toContain('put the command first');
        expect(runPnpm).not.toHaveBeenCalled();
      }
    );

    it.each([
      ['11.0.6', 'rebuild', 'PNPM_CONFIG_DIR'],
      ['11.29.1', 'update', 'pnpm_config_dir'],
      ['11.29.1', 'run task', 'npm_config_dir'],
      ['11.29.1', 'm --filter . exec node -v', 'pnpm-config.json']
    ])('rejects a PNPM %s project redirect for "%s" from %s', async (version, command, source) => {
      const { initializeAsync, owner, temp, runPnpm, errors } = setup(version);
      const allowBuilds = { probe: false };
      if (source === 'pnpm-config.json') {
        JsonFile.save({ packages: [], allowBuilds }, `${temp}/pnpm-workspace.yaml`);
        process.env.PNPM_CONFIG_DIR = temp;
        const common = `${folder}/common/config/rush/pnpm-config.json`;
        // PNPM 11.29.1 uses the raw "." as a filter prefix and silently matches no projects.
        const environmentVariables = { ['npm_config_dir']: { value: '.', override: true } };
        JsonFile.save({ ...JsonFile.load(common), environmentVariables }, common);
      } else {
        JsonFile.save({ ...JsonFile.load(owner), globalAllowBuilds: allowBuilds }, owner);
        process.env[source] = path.join(folder, 'other');
      }
      process.argv.splice(4, 1, ...command.split(' '));
      await (await initializeAsync()).executeAsync();
      expect(process.exitCode).toBe(1);
      expect(errors()).toMatch(/PNPM_CONFIG_DIR.*npm_config_dir.*build policy/);
      expect(runPnpm).not.toHaveBeenCalled();
    });

    it.each([
      ['10.34.10', 'run task', '../other'],
      ['11.0.5', 'rebuild', '../other'],
      ['11.28.6', 'approve-builds', '../other'],
      ['11.29.1', 'm --filter . run task', '<cwd>'],
      ['11.29.1', 'list', '../other'],
      ['11.29.1', 'approve-builds', '<cwd>'],
      ['12.30.1', 'rebuild', '../other']
    ])('allows PNPM %s "%s" with a harmless PNPM_CONFIG_DIR=%s', async (version, command, dir) => {
      const { initializeAsync, owner, temp, runPnpm, errors } = setup(version);
      const allowBuilds = { probe: false };
      JsonFile.save({ ...JsonFile.load(owner), globalAllowBuilds: allowBuilds }, owner);
      JsonFile.save({ packages: [], allowBuilds }, `${temp}/pnpm-workspace.yaml`);
      process.env.PNPM_CONFIG_DIR = dir === '<cwd>' ? temp : dir;
      process.argv.splice(4, 1, ...command.split(' '));
      runPnpm.mockResolvedValueOnce({ exitCode: 0, signal: null });
      await (await initializeAsync()).executeAsync();
      expect(errors()).toBe('');
      expect(process.exitCode).toBe(0);
      expect(runPnpm).toHaveBeenCalledTimes(1);
    });

    it.each([
      ['11.29.0', 'PNPM_CONFIG_FILTER', '.'],
      ['11.29.1', 'PNPM_CONFIG_RECURSIVE_INSTALL', 'false']
    ])('prevents PNPM %s from redirecting the approval filter set by %s', async (version, key, value) => {
      const { initializeAsync, owner, before, runPnpm, errors, update } = setup(version);
      process.env.npm_config_dir = path.join(folder, 'other');
      process.env[key] = value;
      process.argv.push('probe', '--yes');
      await (await initializeAsync()).executeAsync();
      expect(process.exitCode).toBe(1);
      expect(errors()).toContain('PNPM_CONFIG_DIR');
      expect(runPnpm).not.toHaveBeenCalled();
      expect(update).not.toHaveBeenCalled();
      expect(FileSystem.readFile(owner)).toBe(before);
    });

    it.each([
      ['10.27.0', 'up --reporter=-C=../other'],
      ['10.27.0', 'run --color always -C other task'],
      ['11.29.1', 'rebuild --reporter=--dir=../other'],
      ['11.29.1', 'run --no-silent false -C other task'],
      ['11.29.1', 'm --sort -C other exec git status'],
      ['11.29.1', 'm --color never -C other exec git status'],
      ['12.24.0', 'm --no-bail -C other run task --ci'],
      ['12.30.1', 'up -C../other'],
      ['12.30.1', 'm rb -yrC../other'],
      ['12.30.1', 'rebuild --dir=../other']
    ])(
      'rejects a PNPM %s directory change outside the build policy checked by "%s"',
      async (version, command) => {
        const { initializeAsync, owner, runPnpm, errors } = setup(version);
        JsonFile.save({ ...JsonFile.load(owner), globalAllowBuilds: { probe: false } }, owner);
        process.argv.splice(4, 1, ...command.split(' '));
        const parser = await initializeAsync();
        await parser.executeAsync();
        expect(process.exitCode).toBe(1);
        expect(errors()).toMatch(/--dir.*build policy/);
        expect(runPnpm).not.toHaveBeenCalled();
      }
    );

    it.each([
      ['12.8.0', 'approve-builds -FCustomer --yes'],
      ['12.8.0', 'multi -FCustomer rebuild'],
      ['12.8.0', 'exec git -C../other status'],
      ['12.24.0', 'm --parallel run task -C other'],
      ['10.27.0', 'recursive --no-bail run test -- --coverage'],
      ['12.24.0', 'm --if-present run build -- --watch'],
      ['11.29.1', 'm --aggregate-output run build --if-present'],
      ['11.29.1', 'm --no-bail exec jest --ci'],
      ['12.24.0', 'm --no-bail exec jest --ci'],
      ['12.30.1', 'm --color run test --ci'],
      ['11.29.1', 'multi --sequential --use-stderr --json run-script build -C other'],
      ['10.27.0', 'm --no-bail false --color always exec git -C other status'],
      ['11.29.1', 'm --if-present true --color auto run task -C other'],
      ['10.27.0', 'm run -s true -C other'],
      ['11.29.1', 'run --silent false -C other'],
      ['12.24.0', 'm --bail=false --no-if-present run task --ci'],
      ['12.24.0', 'run --if-present false -C other'],
      ['11.29.1', 'm --sort exec git -C other status'],
      ['10.27.0', 'm --no-sort --report-summary run task -C other'],
      ['10.27.0', 'm --workspace-concurrency=2 exec git -C other status'],
      ['12.8.0', 'run task --dangerously-allow-all-builds'],
      ['12.8.0', 'rebuild -- -C../other'],
      ['11.29.1', 'run --if-present task --config.dangerously-allow-all-builds=true'],
      ['11.29.1', 'm --workspace-concurrency 2 run task --config.dangerously-allow-all-builds=true']
    ])(
      'does not treat filter or program arguments in PNPM %s "%s" as policy overrides',
      async (version, command) => {
        const { initializeAsync, owner, temp, runPnpm, errors } = setup(version);
        const allowBuilds = { probe: false };
        JsonFile.save({ ...JsonFile.load(owner), globalAllowBuilds: allowBuilds }, owner);
        JsonFile.save({ packages: [], allowBuilds }, `${temp}/pnpm-workspace.yaml`);
        const args = command.split(' ');
        process.argv.splice(4, 1, ...args);
        runPnpm.mockResolvedValueOnce({ exitCode: 0, signal: null });
        await (await initializeAsync()).executeAsync();
        expect(errors()).toBe('');
        expect(runPnpm).toHaveBeenCalledWith(expect.objectContaining({ args }));
      }
    );

    it.each([
      ['12.8.0', 'rebuild', '--config.allow-builds={"probe":true}'],
      ['12.8.0', 'rebuild', '--config.allow-builds', '{"probe":true}'],
      ['12.24.0', 'update', '--config.allowBuilds={}'],
      ['12.24.0', 'update', '--config.allowBuilds', '{}'],
      ['12.31.0', 'm rb', '--config.ALLOW_BUILDS={"probe":true}'],
      ['12.31.0', 'run', '--config.allow.builds={"probe":true}', 'task'],
      ['12.31.0', 'exec', '--config.allow:builds={"probe":true}', 'task'],
      ['12.31.0', 'exec', '--config.allow-builds', '{"probe":true}', 'task']
    ])('blocks PNPM %s map replacements before %s (%s)', async (version, command, ...args) => {
      const { initializeAsync, owner, temp, runPnpm, errors } = setup(version);
      const allowBuilds = { probe: false };
      JsonFile.save({ ...JsonFile.load(owner), globalAllowBuilds: allowBuilds }, owner);
      JsonFile.save({ allowBuilds }, `${temp}/pnpm-workspace.yaml`);
      process.argv.splice(4, 1, ...command.split(' '), ...args);
      await (await initializeAsync()).executeAsync();
      expect(errors()).toContain('--config.allow-builds');
      expect(process.exitCode).toBe(1);
      expect(runPnpm).not.toHaveBeenCalled();
    });

    it.each([
      ['10.27.0', 'rebuild'],
      ['11.29.1', 'update'],
      ['12.31.0', 'run task'],
      ['12.31.0', 'exec node'],
      ['12.31.0', 'rebuild --'],
      ['12.31.0', 'list']
    ])('passes through an inactive PNPM %s map argument after %s', async (version, command) => {
      const { initializeAsync, runPnpm, errors } = setup(version);
      const args = [...command.split(' '), '--config.allow-builds={"probe":true}'];
      process.argv.splice(4, 1, ...args);
      runPnpm.mockResolvedValueOnce({ exitCode: 0, signal: null });
      await (await initializeAsync()).executeAsync();
      expect(errors()).toBe('');
      expect(runPnpm).toHaveBeenCalledWith(expect.objectContaining({ args }));
    });

    it('checks stale PNPM 12 permissions against configured denials before rebuild', async () => {
      const { initializeAsync, owner, temp, runPnpm, errors } = setup();
      JsonFile.save({ ...JsonFile.load(owner), globalAllowBuilds: { probe: false } }, owner);
      JsonFile.save({ permissions: { rules: { probe: { build: true } } } }, `${temp}/pnpm-workspace.yaml`);
      process.argv.splice(4, 1, 'rebuild');
      await (await initializeAsync()).executeAsync();
      expect(process.exitCode).toBe(1);
      expect(errors()).toMatch(/probe.*denial.*stale workspace.*rush update/);
      expect(runPnpm).not.toHaveBeenCalled();
    });

    it('checks a generated versioned denial against a PNPM 12.17 global grant before recursive rebuild', async () => {
      const { initializeAsync, temp, runPnpm, errors } = setup('12.17.0');
      JsonFile.save({ allowBuilds: { 'probe@1.0.0': false } }, `${temp}/pnpm-workspace.yaml`);
      JsonFile.save({ dangerouslyAllowAllBuilds: true }, `${folder}/config/pnpm/config.yaml`, {
        ensureFolderExists: true
      });
      process.argv.splice(4, 1, 'm', 'rebuild');
      const parser = await initializeAsync();
      await parser.executeAsync();
      expect(process.exitCode).toBe(1);
      expect(errors()).toContain('dangerouslyAllowAllBuilds');
      expect(runPnpm).not.toHaveBeenCalled();
    });

    it('does not let a masked blanket grant hide an unknown registry approval in the generated workspace', async () => {
      const { initializeAsync, owner, temp, runPnpm, errors } = setup('12.17.0');
      JsonFile.save({ ...JsonFile.load(owner), globalAllowBuilds: { 'probe@1.0.0': false } }, owner);
      JsonFile.save(
        {
          configDependencies: { 'shared-config': '1.0.0+sha512-YQ==' },
          include: { 'shared-config': ['allowBuilds', 'dangerouslyAllowAllBuilds'] }
        },
        `${temp}/pnpm-workspace.yaml`
      );
      process.env.PNPM_CONFIG_DANGEROUSLY_ALLOW_ALL_BUILDS = 'false';
      process.argv.splice(4, 1, 'exec', 'node', '-v');
      await (await initializeAsync()).executeAsync();
      expect(process.exitCode).toBe(1);
      expect(errors()).toMatch(/allowBuilds.*include.*version-specific/);
      expect(runPnpm).not.toHaveBeenCalled();
    });

    it.each([
      ['--dangerously-allow-all-builds', 'false'],
      ['--config.dangerously-allow-all-builds=0'],
      ['--config.dangerously-allow-all-builds=false', '--config.dangerously-allow-all-builds=false'],
      ['--no-dangerously-allow-all-builds'],
      ['--', '--dangerously-allow-all-builds']
    ])('does not mistake %s for a blanket grant on PNPM 12.8', async (...args) => {
      const { initializeAsync, owner, temp, runPnpm, errors } = setup('12.8.0');
      process.argv.splice(4, 1, 'rebuild', 'probe', ...args);
      const allowBuilds = { probe: false };
      JsonFile.save({ ...JsonFile.load(owner), globalAllowBuilds: allowBuilds }, owner);
      JsonFile.save({ packages: [], allowBuilds }, `${temp}/pnpm-workspace.yaml`);
      runPnpm.mockResolvedValueOnce({ exitCode: 0, signal: null });
      const parser = await initializeAsync();
      await parser.executeAsync();
      expect(errors()).toBe('');
      expect(runPnpm).toHaveBeenCalledWith(expect.objectContaining({ args: ['rebuild', 'probe', ...args] }));
    });

    it.each([
      ['10.27.0', 'npmrc'],
      ['10.34.9', 'manifest plugin'],
      ['11.29.0', '.pnpmfile.mjs'],
      ['12.8.0', '.pnpmfile.cjs'],
      ['12.24.0', 'global-pnpmfile.cjs'],
      ['12.24.0', 'workspace plugin'],
      ['12.29.0', 'environment'],
      ['12.29.0', 'project relative'],
      ['12.29.0', 'global'],
      ['12.29.0', 'included']
    ])('rejects a possible PNPM %s updateConfig hook via %s without loading it', async (version, source) => {
      const { initializeAsync, runPnpm, update, temp, errors, owner, before } = setup(version);
      const configDependencies = { '@scope/pnpm-plugin-test': '1.0.0+sha512-YQ==' };
      if (source === 'manifest plugin') {
        JsonFile.save({ pnpm: { configDependencies } }, `${temp}/package.json`);
      } else if (source === 'workspace plugin') {
        JsonFile.save({ configDependencies }, `${temp}/pnpm-workspace.yaml`);
      } else if (source === 'npmrc') {
        FileSystem.writeFile(`${temp}/.npmrc`, 'pnpmfile[]=./hook.cjs\n');
      } else if (source.endsWith('js')) {
        FileSystem.writeFile(`${temp}/${source}`, 'throw new Error("not loaded");');
        if (source === 'global-pnpmfile.cjs') {
          JsonFile.save({ globalPnpmfile: `${temp}/${source}` }, `${temp}/pnpm-workspace.yaml`);
        }
      } else if (source === 'project relative') {
        jest.spyOn(process, 'cwd').mockReturnValue(folder);
        process.env.PNPM_CONFIG_PNPMFILE = './.pnpmfile.cjs';
      } else if (source === 'global') {
        JsonFile.save(
          { globalPnpmfile: './hook.cjs', ignorePnpmfile: true },
          `${folder}/config/pnpm/config.yaml`,
          {
            ensureFolderExists: true
          }
        );
      } else if (source === 'included') {
        JsonFile.save({ include: { './settings.yaml': '*' } }, `${temp}/pnpm-workspace.yaml`);
        JsonFile.save({ pnpmfile: './hook.cjs' }, `${temp}/settings.yaml`);
      } else {
        process.env.PNPM_CONFIG_PNPMFILE = './hook.cjs';
        process.env.PNPM_CONFIG_IGNORE_PNPMFILE = 'false';
        JsonFile.save({ ignorePnpmfile: true }, `${temp}/pnpm-workspace.yaml`);
      }
      const parser = await initializeAsync();
      await parser.executeAsync();
      expect(process.exitCode).toBe(1);
      expect(errors()).toMatch(/updateConfig|delegated via "include"/);
      expect(runPnpm).not.toHaveBeenCalled();
      expect(update).not.toHaveBeenCalled();
      expect(Utilities.executeCommandAndCaptureOutputAsync).not.toHaveBeenCalled();
      expect(FileSystem.readFile(owner)).toBe(before);
    });

    it.each([false, true])(
      'permits Rush shims and inactive plugins (ignorePnpmfile: %s)',
      async (ignorePnpmfile) => {
        const { config, initializeAsync, runPnpm, temp, owner, errors } = setup();
        await SubspacePnpmfileConfiguration.writeCommonTempSubspaceGlobalPnpmfileAsync(
          config,
          config.getSubspace(name),
          undefined
        );
        const plugin = ignorePnpmfile ? 'pnpm-plugin-test' : 'ordinary-config';
        const pnpmWorkspaceSettings = {
          ignorePnpmfile,
          configDependencies: { [plugin]: '1.0.0+sha512-YQ==' }
        };
        JsonFile.save({ ...JsonFile.load(owner), pnpmWorkspaceSettings }, owner);
        JsonFile.save(
          { ...pnpmWorkspaceSettings, globalPnpmfile: `${temp}/global-pnpmfile.cjs` },
          `${temp}/pnpm-workspace.yaml`
        );
        runPnpm.mockResolvedValueOnce({ exitCode: 0, signal: null });
        const parser = await initializeAsync();
        await parser.executeAsync();
        expect(errors()).toBe('');
        expect(runPnpm).toHaveBeenCalledTimes(1);
      }
    );

    it('stops before saving when a hook appears during approval', async () => {
      const { initializeAsync, runPnpm, update, errors, owner, before } = setup('12.29.0', () => {
        process.env.PNPM_CONFIG_PNPMFILE = './hook.cjs';
      });
      const parser = await initializeAsync();
      await parser.executeAsync();
      expect(process.exitCode).toBe(1);
      expect(errors()).toContain('updateConfig');
      expect(FileSystem.readFile(owner)).toBe(before);
      expect(runPnpm).toHaveBeenCalledTimes(1);
      expect(update).not.toHaveBeenCalled();
    });

    it.each(['project', 'environment', 'user', 'workspace', 'install'])(
      'checks PNPM 10 lockfile-dir from %s before approving in another installation',
      async (source) => {
        const { initializeAsync, runPnpm, update, temp, owner, before, errors } = setup('10.34.9');
        jest.spyOn(process, 'cwd').mockReturnValue(folder);
        JsonFile.save({ name: 'app' }, `${folder}/package.json`);
        JsonFile.save({ lockfileDir: source === 'workspace' ? '.' : temp }, `${temp}/pnpm-workspace.yaml`);
        if (source === 'environment') {
          process.env.NPM_CONFIG_LOCKFILE_DIR = `${folder}/alternate`;
        } else if (source !== 'workspace') {
          const cwd =
            source === 'user' ? `${folder}/home` : source === 'install' ? path.dirname(owner) : folder;
          FileSystem.writeFile(`${cwd}/.npmrc`, 'lockfile-dir=./alternate\n');
        }
        const parser = await initializeAsync();
        await parser.executeAsync();
        expect(process.exitCode).toBe(1);
        expect(errors()).toMatch(/lockfile-?dir.*workspace/i);
        expect(runPnpm).not.toHaveBeenCalled();
        expect(update).not.toHaveBeenCalled();
        expect(FileSystem.readFile(owner)).toBe(before);
      }
    );

    it('accepts a PNPM 10 project lockfile-dir resolving to the selected subspace', async () => {
      const { initializeAsync, runPnpm, temp, errors } = setup('10.27.0');
      jest.spyOn(process, 'cwd').mockReturnValue(folder);
      JsonFile.save({ name: 'app' }, `${folder}/package.json`);
      FileSystem.writeFile(`${folder}/.npmrc`, `lockfile-dir=${path.relative(folder, temp)}\n`);
      runPnpm.mockResolvedValueOnce({ exitCode: 0, signal: null });
      const parser = await initializeAsync();
      await parser.executeAsync();
      expect(errors()).toBe('');
      expect(runPnpm.mock.calls[0][0].environment.NPM_CONFIG_LOCKFILE_DIR).toBe(temp);
    });

    it.each([
      ['10.27.0', 'modules-dir', 'npmrc'],
      ['11.0.5', 'settingsDir', 'owner'],
      ['11.29.0', 'PNPM_CONFIG_DIR', 'environment'],
      ['11.29.0', 'settingsDir', 'generated'],
      ['11.29.0', 'lockfileDir', 'generated'],
      ['11.29.0', 'PNPM_CONFIG_MODULES_DIR', 'environment'],
      ['12.29.0', 'modulesDir', 'generated'],
      ['12.29.0', 'PNPM_CONFIG_LOCKFILE_DIR', 'environment']
    ])(
      'rejects PNPM %s redirects of pending builds or answers via %s in %s',
      async (version, key, source) => {
        const { initializeAsync, runPnpm, temp, owner, errors } = setup(version);
        const other = path.join(folder, 'other');
        if (source === 'environment') {
          process.env[key] = other;
        } else if (source === 'npmrc') {
          FileSystem.writeFile(`${temp}/.npmrc`, `${key}=../other\n`);
        } else if (source === 'owner') {
          JsonFile.save({ ...JsonFile.load(owner), pnpmWorkspaceSettings: { [key]: other } }, owner);
        } else {
          process.env.POLICY_DIR = other;
          JsonFile.save({ [key]: '${POLICY_DIR}' }, `${temp}/pnpm-workspace.yaml`);
        }
        const parser = await initializeAsync();
        await parser.executeAsync();
        expect(process.exitCode).toBe(1);
        expect(errors()).toContain(key);
        expect(runPnpm).not.toHaveBeenCalled();
        expect(Utilities.executeCommandAndCaptureOutputAsync).not.toHaveBeenCalled();
      }
    );

    it.each([
      ['11.0.5', 'generated'],
      ['11.29.0', 'environment'],
      ['12.29.0', 'environment']
    ])('refuses PNPM %s with sharedWorkspaceLockfile disabled in %s', async (version, source) => {
      const { initializeAsync, runPnpm, temp, errors } = setup(version);
      jest.spyOn(process, 'cwd').mockReturnValue(folder);
      if (source === 'environment') {
        process.env.PNPM_CONFIG_SHARED_WORKSPACE_LOCKFILE = 'false';
      } else {
        JsonFile.save({ sharedWorkspaceLockfile: false }, `${temp}/pnpm-workspace.yaml`);
      }
      const parser = await initializeAsync();
      await parser.executeAsync();
      expect(process.exitCode).toBe(1);
      expect(errors()).toContain('sharedWorkspaceLockfile');
      expect(runPnpm).not.toHaveBeenCalled();
    });

    it.each([
      ['11.28.6', 'lockfileDir', '.', false],
      ['11.28.7', 'lockfileDir', '.', true],
      ['11.29.0', 'modulesDir', 'node_modules', false],
      ['12.29.0', 'modulesDir', 'node_modules', true],
      ['12.29.0', 'PNPM_CONFIG_LOCKFILE_DIR', '.', false],
      ['12.29.0', 'PNPM_CONFIG_MODULES_DIR', 'node_modules', false]
    ] as const)('checks where PNPM %s resolves %s=%s', async (version, key, value, safe) => {
      const { initializeAsync, runPnpm, temp, errors } = setup(version);
      jest.spyOn(process, 'cwd').mockReturnValue(folder);
      if (key.startsWith('PNPM_CONFIG_')) {
        process.env[key] = value;
      } else {
        JsonFile.save({ [key]: value }, `${temp}/pnpm-workspace.yaml`);
      }
      runPnpm.mockResolvedValueOnce({ exitCode: 0, signal: null });
      const parser = await initializeAsync();
      await parser.executeAsync();
      expect(process.exitCode).toBe(safe ? 0 : 1);
      expect(runPnpm).toHaveBeenCalledTimes(safe ? 1 : 0);
      if (!safe) expect(errors()).toContain(key);
    });

    it.each(['installed', 'configured'])(
      'rejects an unmanaged PNPM 10 package.json policy (%s)',
      async (source) => {
        const { initializeAsync, runPnpm, owner, temp, errors } = setup('10.27.0');
        const pnpm = { allowBuilds: { probe: true } };
        if (source === 'installed') JsonFile.save({ pnpm }, `${temp}/package.json`);
        else JsonFile.save({ ...JsonFile.load(owner), unsupportedPackageJsonSettings: { pnpm } }, owner);
        const parser = await initializeAsync();
        await parser.executeAsync();
        expect(errors()).toMatch(/allowBuilds.*rush update/);
        expect(runPnpm).not.toHaveBeenCalled();
      }
    );

    it.each(['onlyBuiltDependencies', 'ignoredBuiltDependencies'])(
      'explains how to migrate %s when PNPM 10 package.json was generated from unmanaged settings',
      async (setting) => {
        const { initializeAsync, runPnpm, owner, temp, errors } = setup('10.27.0');
        const pnpm = { [setting]: ['probe'] };
        JsonFile.save({ ...JsonFile.load(owner), unsupportedPackageJsonSettings: { pnpm } }, owner);
        JsonFile.save({ pnpm }, `${temp}/package.json`);
        const parser = await initializeAsync();
        await parser.executeAsync();
        expect(process.exitCode).toBe(1);
        expect(errors()).toContain(`unsupportedPackageJsonSettings.pnpm.${setting}`);
        expect(errors()).toMatch(/Move the decisions.*pnpm-config\.json.*rush update/);
        expect(runPnpm).not.toHaveBeenCalled();
      }
    );

    it.each([
      ['10.27.0', 'cwd'],
      ['10.34.9', 'parent project'],
      ['10.34.9', 'dependency scripts'],
      ['10.27.0', 'generated'],
      ['10.34.9', 'user'],
      ['10.34.9', 'common'],
      ['10.34.9', 'subspace'],
      ['10.34.9', 'environment'],
      ['11.0.0', 'environment'],
      ['11.0.5', 'lowercase'],
      ['11.0.6', 'lowercase'],
      ['11.29.0', 'global YAML'],
      ['11.29.0', 'environment']
    ])('does not run PNPM %s despite ignoreScripts from %s', async (version, source) => {
      const { config, initializeAsync, owner, runPnpm, errors } = setup(version);
      const temp = config.getSubspace(name).getSubspaceTempFolderPath();
      JsonFile.save({ name: 'example' }, `${folder}/package.json`);
      jest.spyOn(process, 'cwd').mockReturnValue(source === 'parent project' ? `${folder}/src` : folder);
      if (source === 'environment') {
        process.env.npm_config_ignore_scripts = 'true';
      } else if (source === 'lowercase') {
        process.env.pnpm_config_ignore_scripts = 'true';
      } else if (source === 'dependency scripts') {
        FileSystem.writeFile(`${temp}/.npmrc`, 'ignore-dep-scripts=true\n');
      } else if (source === 'global YAML') {
        FileSystem.writeFile(`${folder}/config/pnpm/config.yaml`, 'ignoreScripts: true\n', {
          ensureFolderExists: true
        });
      } else {
        const locations: Record<string, string> = {
          cwd: folder,
          'parent project': folder,
          generated: temp,
          common: config.commonRushConfigFolder,
          subspace: path.dirname(owner),
          user: `${folder}/home`
        };
        FileSystem.writeFile(`${locations[source]}/.npmrc`, 'ignore-scripts=true\n', {
          ensureFolderExists: true
        });
      }
      const parser = await initializeAsync();
      await parser.executeAsync();
      expect(process.exitCode).toBe(1);
      expect(errors()).toContain('ignoreScripts');
      expect(runPnpm).not.toHaveBeenCalled();
      expect(Utilities.executeCommandAndCaptureOutputAsync).not.toHaveBeenCalled();
    });

    it('does not import unrelated PNPM 10 approvals from .npmrc with a new decision', async () => {
      const { config, initializeAsync, runPnpm, errors } = setup('10.34.9');
      const temp = config.getSubspace(name).getSubspaceTempFolderPath();
      FileSystem.writeFile(`${temp}/.npmrc`, 'only-built-dependencies[]=other\n');
      const parser = await initializeAsync();
      await parser.executeAsync();
      expect(process.exitCode).toBe(1);
      expect(errors()).toMatch(/only-built-dependencies.*pnpm-config\.json/);
      expect(runPnpm).not.toHaveBeenCalled();
    });

    it('does not reject a PNPM 10 .npmrc list that does not contribute approvals', async () => {
      const { config, initializeAsync, runPnpm, errors } = setup('10.34.9');
      const temp = config.getSubspace(name).getSubspaceTempFolderPath();
      FileSystem.writeFile(`${temp}/.npmrc`, 'ignored-built-dependencies[]=other\n');
      runPnpm.mockResolvedValueOnce({ exitCode: 0, signal: null });
      const parser = await initializeAsync();
      await parser.executeAsync();
      expect(errors()).toBe('');
      expect(runPnpm).toHaveBeenCalledTimes(1);
    });

    it('honors PNPM 10 workspace settings that supersede lower-priority npmrc defaults', async () => {
      const { config, initializeAsync, owner, runPnpm, errors } = setup('10.34.9');
      const temp = config.getSubspace(name).getSubspaceTempFolderPath();
      JsonFile.save(
        {
          ...JsonFile.load(owner),
          globalAllowBuilds: {},
          pnpmWorkspaceSettings: { ignoreScripts: false }
        },
        owner
      );
      JsonFile.save({ allowBuilds: {}, ignoreScripts: false }, `${temp}/pnpm-workspace.yaml`);
      FileSystem.writeFile(`${folder}/home/.npmrc`, 'ignore-scripts=true\nonly-built-dependencies[]=other\n');
      runPnpm.mockResolvedValueOnce({ exitCode: 0, signal: null });
      const parser = await initializeAsync();
      await parser.executeAsync();
      expect(errors()).toBe('');
      expect(runPnpm).toHaveBeenCalledTimes(1);
    });

    it('does not treat ignored PNPM 11 settings as effective overrides', async () => {
      const { initializeAsync, runPnpm, errors } = setup('11.29.0');
      jest.spyOn(process, 'cwd').mockReturnValue(folder);
      FileSystem.writeFile(`${folder}/.npmrc`, 'ignore-scripts=true\n');
      process.env.PNPM_CONFIG_ALLOW_BUILDS = '{"ignored":true}';
      runPnpm.mockResolvedValueOnce({ exitCode: 0, signal: null });
      const parser = await initializeAsync();
      await parser.executeAsync();
      expect(errors()).toBe('');
      expect(runPnpm).toHaveBeenCalledTimes(1);
    });

    it.each([
      [0, { ignoreScripts: true }, 'true'],
      [0, { ignoreScripts: '${BLOCK_BUILDS}' }, 'false'],
      [0, { ignoreScripts: true, dangerouslyAllowAllBuilds: '${ALLOW_ALL}' }, 'true'],
      [7, { ignoreScripts: true }, 'true'],
      [7, { ignoreScripts: '${BLOCK_BUILDS}' }, 'true']
    ] as const)(
      'reports unsaved PNPM 12 approvals after exit %s with unchanged settings %j (%s)',
      async (exitCode, pnpmWorkspaceSettings, value) => {
        const { initializeAsync, owner, temp, runPnpm, update, warnings, errors } = setup();
        process.env.BLOCK_BUILDS = value;
        process.env.ALLOW_ALL = 'false';
        JsonFile.save({ ...JsonFile.load(owner), pnpmWorkspaceSettings }, owner);
        const workspace = `${temp}/pnpm-workspace.yaml`;
        JsonFile.save(pnpmWorkspaceSettings, workspace);
        runPnpm.mockImplementationOnce(async () => {
          JsonFile.save(
            { ...pnpmWorkspaceSettings, allowBuilds: { allowed: true, declined: false } },
            workspace
          );
          return { exitCode, signal: null };
        });
        jest
          .spyOn(PnpmOptionsConfiguration.prototype, 'updateGlobalAllowBuildsAsync')
          .mockRejectedValue(new Error('save failed'));
        const parser = await initializeAsync();
        await parser.executeAsync();
        expect(process.exitCode).toBe(exitCode || 1);
        const advice = exitCode ? warnings() : errors();
        expect(advice).toContain(exitCode ? 'PNPM failed' : 'save failed');
        expect(advice).toContain('"allowed": true');
        expect(advice).toContain('"declined": false');
        expect(update).not.toHaveBeenCalled();
        expect(JsonFile.load(owner).globalAllowBuilds).toBeUndefined();
      }
    );

    it.each(['enabled', 'disabled', 'invalid'])(
      'keeps only denial advice when global suppression becomes %s during approval',
      async (change) => {
        const { initializeAsync, runPnpm, temp, warnings } = setup();
        const globalFile = `${folder}/config/pnpm/config.yaml`;
        JsonFile.save({ ignoreScripts: change === 'disabled' }, globalFile, { ensureFolderExists: true });
        runPnpm.mockImplementationOnce(async () => {
          JsonFile.save(
            { ignoreScripts: change === 'invalid' ? 'invalid' : change === 'enabled' },
            globalFile
          );
          JsonFile.save({ allowBuilds: { allowed: true, declined: false } }, `${temp}/pnpm-workspace.yaml`);
          return { exitCode: 7, signal: null };
        });
        const parser = await initializeAsync();
        await parser.executeAsync();
        expect(process.exitCode).toBe(7);
        expect(warnings()).not.toContain('"allowed": true');
        expect(warnings()).toContain('"declined": false');
        if (change === 'invalid') expect(warnings()).toContain('could not check');
      }
    );

    it.each([0, 7])(
      'does not recommend a denied registry approval after a PNPM downgrade and exit %s',
      async (exitCode) => {
        const { initializeAsync, owner, temp, runPnpm, warnings, errors } = setup('12.26.0');
        const allowBuilds = { 'probe@1.0.0': false };
        JsonFile.save({ ...JsonFile.load(owner), globalAllowBuilds: allowBuilds }, owner);
        JsonFile.save({ allowBuilds }, `${temp}/pnpm-workspace.yaml`);
        runPnpm.mockImplementationOnce(async () => {
          JsonFile.save({ ...JsonFile.load(rushFile), pnpmVersion: '12.17.0' }, rushFile);
          JsonFile.save(
            { allowBuilds: { ...allowBuilds, 'probe@aqua:1.0.0': true, declined: false } },
            `${temp}/pnpm-workspace.yaml`
          );
          return { exitCode, signal: null };
        });
        await (await initializeAsync()).executeAsync();
        expect(process.exitCode).toBe(exitCode || 1);
        const advice = exitCode ? warnings() : errors();
        expect(advice).not.toContain('"probe@aqua:1.0.0": true');
        expect(advice).toContain('"declined": false');
        expect(JsonFile.load(owner).globalAllowBuilds).toEqual(allowBuilds);
      }
    );

    it.each([
      ['before', true],
      ['during', true],
      ['during', '${BLOCK_BUILDS}']
    ] as const)('rechecks inherited ignoreScripts %s approval (%s)', async (when, ignoreScripts) => {
      process.env.BLOCK_BUILDS = 'true';
      const { config, initializeAsync, runPnpm, owner, errors, update } = setup('12.24.0', () => {
        if (when === 'during') disableScripts();
      });
      const parent = path.resolve(path.dirname(owner), '../base.json');
      function disableScripts(): void {
        JsonFile.save({ pnpmWorkspaceSettings: { ignoreScripts } }, parent);
      }
      JsonFile.save({}, parent);
      JsonFile.save({ ...JsonFile.load(owner), extends: '../base.json' }, owner);
      const parser = await initializeAsync();
      if (when === 'before') disableScripts();
      await parser.executeAsync();
      expect(process.exitCode).toBe(1);
      expect(runPnpm).toHaveBeenCalledTimes(when === 'before' ? 0 : 1);
      expect(update).not.toHaveBeenCalled();
      expect(errors()).toMatch(/ignoreScripts.*changed/);
      expect(errors()).not.toContain('"allowed": true');
      expect(JsonFile.load(owner).globalAllowBuilds).toBeUndefined();
      expectLockReleased(config.commonTempFolder, when === 'during');
    });

    it.each(['before', 'during'])('preserves an interpolated denial added %s approval', async (when) => {
      process.env.POLICY_NAME = 'allowBuilds';
      const { initializeAsync, runPnpm, owner, update, errors } = setup('11.29.1', () => {
        if (when === 'during') denyBuild();
      });
      function denyBuild(): void {
        const pnpmWorkspaceSettings = { '${POLICY_NAME}': { allowed: false } };
        JsonFile.save({ ...JsonFile.load(owner), pnpmWorkspaceSettings }, owner);
      }
      const parser = await initializeAsync();
      if (when === 'before') denyBuild();
      await parser.executeAsync();
      expect(process.exitCode).toBe(1);
      expect(errors()).toMatch(/pnpmWorkspaceSettings.*changed/);
      expect(errors()).not.toContain('"allowed": true');
      expect(runPnpm).toHaveBeenCalledTimes(when === 'during' ? 1 : 0);
      expect(update).not.toHaveBeenCalled();
      expect(JsonFile.load(owner).globalAllowBuilds).toBeUndefined();
    });

    it('rechecks inherited build policy after initialization and before spawning PNPM', async () => {
      const { config, initializeAsync, runPnpm, owner, errors, update } = setup();
      const parent = path.resolve(path.dirname(owner), '../base.json');
      JsonFile.save({ globalAllowBuilds: { allowed: true } }, parent);
      JsonFile.save({ ...JsonFile.load(owner), extends: '../base.json' }, owner);
      const parser = await initializeAsync();
      JsonFile.save({ globalAllowBuilds: { allowed: false } }, parent);

      await parser.executeAsync();
      expect(process.exitCode).toBe(1);
      expect(runPnpm).not.toHaveBeenCalled();
      expect(update).not.toHaveBeenCalled();
      expect(errors()).toMatch(/globalAllowBuilds.*changed before PNPM could start/);
      expectLockReleased(config.commonTempFolder, false);
    });

    it('rechecks that no other subspace inherits the approvals after initialization and before spawning PNPM', async () => {
      const { config, initializeAsync, runPnpm, owner, before, errors, update } = setup();
      const parser = await initializeAsync();
      const other = config.getSubspace('unrelated-subspace').getPnpmConfigFilePath();
      JsonFile.save({ ...JsonFile.load(other), extends: '../consumer-subspace/pnpm-config.json' }, other);

      await parser.executeAsync();
      expect(process.exitCode).toBe(1);
      expect(runPnpm).not.toHaveBeenCalled();
      expect(update).not.toHaveBeenCalled();
      expect(errors()).toMatch(/shares .*pnpm-config\.json with the "unrelated-subspace" subspace/);
      expect(FileSystem.readFile(owner)).toBe(before);
      expectLockReleased(config.commonTempFolder, false);
    });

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
        expect(couldInstall).toEqual([false, false]);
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

    it('does not start PNPM if an install holds the repository lock', async () => {
      const { initializeAsync, config, runPnpm, errors } = setup();
      const parser = await initializeAsync();
      const acquire = LockFile.tryAcquire.bind(LockFile);
      jest
        .spyOn(LockFile, 'tryAcquire')
        .mockImplementation((directory, resource) =>
          directory === config.commonTempFolder && resource === 'rush'
            ? undefined
            : acquire(directory, resource)
        );
      await parser.executeAsync();
      expect(runPnpm).not.toHaveBeenCalled();
      expect(process.exitCode).toBe(1);
      expect(errors()).toContain('Another Rush command');
    });

    it.each(['catalog', 'manifest'])('runs the update with the current injected %s', async (change) => {
      const { initializeAsync, update, errors, owner } = setup('12.24.0', () => {
        if (change === 'catalog') {
          const common = `${folder}/common/config/rush/pnpm-config.json`;
          const json = JsonFile.load(common);
          json.globalCatalogs.default.lodash = '^2.4.2';
          JsonFile.save(json, common);
        } else {
          const provider = JsonFile.load(providerFile);
          provider.dependencies.unrelated = 'workspace:*';
          JsonFile.save(provider, providerFile);
        }
      });
      const parser = await initializeAsync();
      await parser.executeAsync();
      expect(errors()).toBe('');
      expect(process.exitCode).toBe(0);
      expect(JsonFile.load(owner).globalAllowBuilds).toEqual({ allowed: true });
      const [config, , , { subspace, selectedProjects }] = update.mock.calls[0];
      const context = {
        log: () => {},
        splitWorkspacePnpmfileShimSettings: SubspacePnpmfileConfiguration.getSubspacePnpmfileShimSettings(
          config,
          subspace,
          undefined
        )
      };
      const { dependencies } = await hooks.readPackage!(JsonFile.load(providerFile), context);
      const fresh = RushConfiguration.loadFromConfigurationFile(rushFile).getSubspace(name);
      expect({ dependencies, hash: fresh.getRepoState().packageJsonInjectedDependenciesHash }).toMatchObject({
        dependencies: change === 'catalog' ? { lodash: '^2.4.2' } : { unrelated: 'file:../unrelated' },
        hash: fresh.getPackageJsonInjectedDependenciesHash()
      });
      expect(subspace).toBe(config.getSubspace(name));
      for (const project of config.projects) {
        expect(selectedProjects.has(project)).toBe(true);
      }
    });
  });

  async function approveAsync(
    change: () => void,
    approveFirst: boolean = false
  ): Promise<{ owner: string; before: string; error: string; doRushUpdateAsync: jest.Mock }> {
    const rushConfiguration = RushConfiguration.loadFromConfigurationFile(rushFile);
    const subspace = rushConfiguration.subspacesFeatureEnabled
      ? rushConfiguration.getSubspace('consumer-subspace')
      : rushConfiguration.defaultSubspace;
    const terminalProvider = new StringBufferTerminalProvider();
    const doRushUpdateAsync = jest.fn();
    const options = {
      commandName: 'approve-builds',
      rushConfiguration,
      subspace,
      terminal: new Terminal(terminalProvider),
      doRushUpdateAsync
    };
    const owner = subspace.getPnpmConfigFilePath();
    const before = FileSystem.readFile(owner);
    await RushPnpmCommandLineParser._validatePnpmUsageForTestingAsync(['approve-builds'], options);
    const executeCommandAsync: jest.Mock = jest.fn(async () => {
      change();
      const pnpm = {
        ...(approveFirst && { onlyBuiltDependencies: ['allowed'] }),
        ignoredBuiltDependencies: ['declined']
      };
      JsonFile.save({ name: 'rush-common', pnpm }, `${subspace.getSubspaceTempFolderPath()}/package.json`, {
        ensureFolderExists: true
      });
      return { exitCode: 0, signal: null };
    });
    jest.spyOn(Utilities, 'executeCommandAsync').mockImplementation(executeCommandAsync);
    await RushPnpmCommandLineParser._runForTestingAsync(options);
    const error = terminalProvider.getErrorOutput({ normalizeSpecialCharacters: false }).replace(/\s+/g, ' ');
    return { owner, before, error, doRushUpdateAsync };
  }

  it.each(['Rush downgrade', 'injected provider move', 'injected provider relocation', 'comment'])(
    'stops after a change to rush.json during approval: %s',
    async (change) => {
      const { owner, before, error, doRushUpdateAsync } = await approveAsync(() => {
        const rush = JsonFile.load(rushFile);
        // The consumer injects catalog-provider, which depends on transitive-provider in another subspace.
        const provider = rush.projects.find(
          (project: { packageName: string }) => project.packageName === 'transitive-provider'
        );
        if (change === 'Rush downgrade') {
          rush.rushVersion = '5.182.2';
        } else if (change === 'injected provider move') {
          provider.subspaceName = 'unrelated-subspace';
        } else if (change === 'injected provider relocation') {
          fs.renameSync(`${folder}/transitive-provider`, `${folder}/moved`);
          provider.projectFolder = 'moved';
        } else {
          fs.appendFileSync(rushFile, '\n// Editing rush.json\n');
          return;
        }
        JsonFile.save(rush, rushFile);
      });
      expect(process.exitCode).toBe(1);
      expect(error).toMatch(
        /rush\.json changed while PNPM was running.*"declined".*ignoredBuiltDependencies/
      );
      expect(doRushUpdateAsync).not.toHaveBeenCalled();
      expect(FileSystem.readFile(owner)).toBe(before);
    }
  );

  it.each([true, false])(
    'does not save to an identical copy redirected during PNPM (subspaces: %s)',
    async (subspaces) => {
      if (!subspaces) FileSystem.deleteFile(subspacesFile);
      const directory = `${folder}/common/config/${subspaces ? 'subspaces/consumer-subspace' : 'rush'}`;
      const copy = `${folder}/elsewhere`;
      try {
        const { before, error, doRushUpdateAsync } = await approveAsync(() => {
          FileSystem.copyFiles({ sourcePath: directory, destinationPath: copy });
          fs.renameSync(directory, `${directory}-original`);
          fs.symlinkSync(copy, directory, 'junction');
        });
        expect(process.exitCode).toBe(1);
        expect(error).toMatch(
          /approvals are blocked because .*pnpm-config\.json was replaced or redirected.*"declined"/
        );
        expect(doRushUpdateAsync).not.toHaveBeenCalled();
        expect(FileSystem.readFile(`${copy}/pnpm-config.json`)).toBe(before);
        expect(FileSystem.readFile(`${directory}-original/pnpm-config.json`)).toBe(before);
      } finally {
        if (fs.lstatSync(directory).isSymbolicLink()) fs.unlinkSync(directory);
      }
    }
  );

  it('accepts a byte-identical rewrite of both files', async () => {
    const { owner, doRushUpdateAsync } = await approveAsync(() => {
      for (const filename of [rushFile, subspacesFile]) {
        FileSystem.writeFile(filename, FileSystem.readFileToBuffer(filename));
      }
    });
    expect(process.exitCode).toBe(0);
    expect(doRushUpdateAsync).toHaveBeenCalledTimes(1);
    expect(JsonFile.load(owner).pnpmWorkspaceSettings.ignoredBuiltDependencies).toEqual(['declined']);
  });

  it('also checks for changed suppression when PNPM 10 records only a denial', async () => {
    const { owner, before, error, doRushUpdateAsync } = await approveAsync(() => {
      FileSystem.writeFile(`${folder}/home/.npmrc`, 'ignore-scripts=true\n');
    });
    expect(process.exitCode).toBe(1);
    expect(error).toMatch(/ignoreScripts.*"declined".*ignoredBuiltDependencies/);
    expect(FileSystem.readFile(owner)).toBe(before);
    expect(doRushUpdateAsync).not.toHaveBeenCalled();
  });

  it.each(['created', 'edited', 'removed'])(
    'stops if subspaces.json is %s during approval',
    async (change) => {
      if (change === 'created') {
        FileSystem.deleteFile(subspacesFile);
      }
      const { owner, before, error, doRushUpdateAsync } = await approveAsync(() => {
        if (change === 'removed') {
          FileSystem.deleteFile(subspacesFile);
        } else if (change === 'created') {
          JsonFile.save({ subspacesEnabled: false, subspaceNames: [] }, subspacesFile);
        } else {
          fs.appendFileSync(subspacesFile, '\n');
        }
      });
      expect(process.exitCode).toBe(1);
      expect(error).toMatch(
        /subspaces\.json changed while PNPM was running.*"declined".*ignoredBuiltDependencies/
      );
      expect(doRushUpdateAsync).not.toHaveBeenCalled();
      expect(FileSystem.readFile(owner)).toBe(before);
    }
  );

  it('never exposes a PNPM 10 approval without the denial from the same prompt', async () => {
    const rename = fs.promises.rename;
    const writes: unknown[] = [];
    const { owner, error, doRushUpdateAsync } = await approveAsync(() => {
      jest.spyOn(fs.promises, 'rename').mockImplementation(async (from, to) => {
        await rename(from, to);
        if (path.basename(String(to)) === 'pnpm-config.json') writes.push(JsonFile.load(String(to)));
      });
    }, true);
    expect(error).toBe('');
    expect(process.exitCode).toBe(0);
    expect(doRushUpdateAsync).toHaveBeenCalledTimes(1);
    expect(writes).toEqual([JsonFile.load(owner)]);
    expect(writes[0]).toMatchObject({
      globalOnlyBuiltDependencies: ['allowed'],
      pnpmWorkspaceSettings: { ignoredBuiltDependencies: ['declined'] }
    });
  });
});
