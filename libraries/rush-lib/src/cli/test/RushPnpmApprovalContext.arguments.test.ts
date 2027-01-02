// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import * as path from 'node:path';

import { FileSystem, JsonFile } from '@rushstack/node-core-library';

import {
  type IApprovalLifecycle,
  registerApprovalFixture,
  setupApprovalLifecycle
} from './RushPnpmApprovalContextTestUtilities';

describe('rush-pnpm approve-builds repository inputs', () => {
  const folder = path.resolve(__dirname, '../../../temp/rush-pnpm-approval-arguments-test');
  const rushFile = `${folder}/rush.json`;

  registerApprovalFixture(folder);

  describe('approval lifecycle', () => {
    const name = 'consumer-subspace';

    function setup(pnpmVersion: string = '12.24.0', duringPrompt?: () => void): IApprovalLifecycle {
      return setupApprovalLifecycle(rushFile, name, pnpmVersion, duringPrompt);
    }

    it.each([
      'update',
      'rebuild',
      'm rebuild',
      'recursive update',
      'multi -F app rb',
      'pm m --filter=app upgrade',
      'with current m -- rb',
      'dedupe',
      'fetch',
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
      'dedupe --check',
      'fetch --help',
      'pack --help',
      'publish --help',
      'pack',
      'm --filter app publish --dry-run'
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
      ['11.29.1', 'rebuild -H', true],
      ['11.29.1', 'approve-builds probe -y -?', true],
      ['11.29.1', 'rebuild --usage', true],
      ['12.24.0', 'm --parallel --help run task', true],
      ['12.24.0', 'm --if-present run-script --help', true],
      ['12.24.0', 'rebuild -H', false],
      ['12.24.0', 'rebuild -?', false],
      ['12.30.1', 'rebuild --usage', false],
      ['12.30.1', 'rebuild --version', false],
      // A leading help flag prints help without running the command, even a script.
      ['10.27.0', '--help add dep', true],
      ['10.27.0', '-? task', true],
      ['11.29.1', '-h install', true],
      ['11.29.1', '--usage add dep', true],
      ['11.29.1', '-vh task', true],
      ['12.24.0', '--help add dep', true],
      ['12.30.1', '-h --filter app install', true],
      ['12.30.1', '-hv task', true],
      // JS PNPM can turn a flag off again (`--help false`), Rust PNPM 12 cannot. Before PNPM 12, Rush only
      // trusts a help flag that plain words or known safe flags follow, and checks the command otherwise.
      ['10.27.0', '--help install --frozen-lockfile -r', true],
      ['11.29.1', '-h add --save-dev dep', true],
      ['11.29.1', '--help add -D -E dep', true],
      ['11.29.1', 'm --report-summary -h exec node -v', false],
      ['11.29.1', 'm --no-bail --help exec node -v', false],
      ['11.29.1', 'm --help false rebuild', false],
      ['11.29.1', 'm -v false rebuild', false],
      ['12.24.0', '-h false install', true],
      ['12.24.0', '--help --reporter=--no-help approve-builds probe', true],
      ['12.30.1', '--help --no-help install', true]
    ] as const)('checks whether PNPM %s treats "%s" as help', async (version, command, help) => {
      const { initializeAsync, owner, runPnpm, errors } = setup(version);
      // PNPM 12.23+ enforces the denial itself, but not an explicit opt-out that the environment overrides.
      const optOut = { pnpmWorkspaceSettings: { dangerouslyAllowAllBuilds: false } };
      JsonFile.save({ ...JsonFile.load(owner), globalAllowBuilds: { probe: false }, ...optOut }, owner);
      process.env.npm_config_dangerously_allow_all_builds = 'true';
      const args = command.split(' ');
      process.argv.splice(4, 1, ...args);
      runPnpm.mockResolvedValueOnce({ exitCode: 0, signal: null });
      await (await initializeAsync()).executeAsync();
      expect(runPnpm).toHaveBeenCalledTimes(help ? 1 : 0);
      if (help) expect(runPnpm).toHaveBeenCalledWith(expect.objectContaining({ args }));
      if (!help) expect(errors()).toContain('PNPM_CONFIG_DANGEROUSLY_ALLOW_ALL_BUILDS');
    });

    it.each([
      // A leading version flag is not help: JS PNPM 9-10 runs the script for "-v task".
      ['10.27.0', '-v task'],
      ['10.27.0', '--version=true task'],
      ['11.29.1', '--version add dep'],
      // PNPM 12 rejects these flags.
      ['12.24.0', '-? add dep'],
      ['12.30.1', '--usage add dep'],
      // JS PNPM turns help off again here, and PNPM 9-10 then run the script in "-h false task".
      ['10.27.0', '-h false task'],
      ['10.27.0', '-vh false task'],
      ['10.27.0', '--help false -v task'],
      ['10.27.0', '-h false install'],
      ['10.27.0', '--help false rebuild'],
      ['11.29.1', '--help --no-help install'],
      ['11.29.1', '-h --help=false add dep'],
      // Rush does not model how an option value such as "--reporter=--no-help" affects help
      ['10.27.0', '-h -- --no-help install'],
      ['10.27.0', '--help --reporter=--no-help approve-builds probe'],
      ['11.29.1', '--help --reporter=--no-help approve-builds probe'],
      ['11.29.1', '-h add --save-dev --no-help dep'],
      ['11.29.1', '-h add --save-dev false dep']
    ] as const)('still requires a verb before PNPM %s "%s"', async (version, command) => {
      const { initializeAsync, runPnpm, errors } = setup(version);
      process.argv.splice(4, 1, ...command.split(' '));
      await expect(initializeAsync()).rejects.toThrow('exit 1');
      expect(errors()).toContain(`expects a command verb before "${command.split(' ')[0]}"`);
      expect(runPnpm).not.toHaveBeenCalled();
    });

    it('checks the command after a JS PNPM help flag is turned off', async () => {
      const { initializeAsync, runPnpm, errors } = setup('11.29.1');
      process.argv.splice(4, 1, 'm', '--help', 'false', 'install');
      await expect(initializeAsync()).rejects.toThrow('exit 1');
      expect(errors()).toContain('"pnpm install" command is incompatible');
      expect(runPnpm).not.toHaveBeenCalled();
    });

    it.each([
      ['10.27.0', '--rush-skip-checks approve-builds'],
      ['11.29.1', 'approve-builds --rush-skip-checks'],
      ['11.29.1', '--rush-skip-checks with 12.30.1 approve probe'],
      ['11.29.1', '--rush-skip-checks with --help false 12.30.1 approve probe'],
      ['11.29.1', '--rush-skip-checks with --help false >=11 approve probe'],
      ['11.29.1', '--rush-skip-checks with -h false 12.30.1 permissions approve probe'],
      ['12.30.1', '--rush-skip-checks with 11.29.1 --help false approve-builds probe'],
      ['11.29.1', 'with --rush-skip-checks 12.30.1 permissions approve probe'],
      ['11.29.1', '--rush-skip-checks with 12.30.1 -rFapp permissions approve probe'],
      ['11.29.1', '--rush-skip-checks with 12 -Fapp approve probe'],
      ['11.29.1', '--rush-skip-checks with ^12 -rFapp permissions approve probe'],
      ['11.29.1', '--rush-skip-checks with 12 approve -- --help'],
      ['11.29.1', '--rush-skip-checks with >=11 permissions approve -- --help'],
      ['11.29.1', '--rush-skip-checks with >=11 permissions approve probe'],
      ['12.8.0', '--rush-skip-checks with 12.30.1 approve probe'],
      ['12.8.0', '--rush-skip-checks with 12.30.1 permissions approve probe'],
      ['11.29.1', '--rush-skip-checks with latest approve probe'],
      ['12.30.1', '--rush-skip-checks with 11 --color auto approve-builds probe'],
      ['12.30.1', '--rush-skip-checks with 11 -r true approve-builds probe'],
      ['12.30.1', '--rush-skip-checks with current -rFapp approve-builds probe --yes'],
      ['12.30.1', 'm --rush-skip-checks --filter app approve-builds'],
      ['12.30.1', 'approve --rush-skip-checks probe'],
      ['12.30.1', '--rush-skip-checks permissions approve probe']
    ])('refuses unsynchronized PNPM %s approvals via "%s"', async (version, command) => {
      const { initializeAsync, runPnpm, update, owner, before, errors } = setup(version);
      process.argv.splice(4, 1, ...command.split(' '));
      await expect(initializeAsync()).rejects.toThrow('exit 1');
      expect(errors()).toContain('--rush-skip-checks');
      expect(runPnpm).not.toHaveBeenCalled();
      expect(update).not.toHaveBeenCalled();
      expect(FileSystem.readFile(owner)).toBe(before);
    });

    it.each([
      ['9.15.9', '--rush-skip-checks approve-builds'],
      ['9.15.9', '--rush-skip-checks --config.foo=bar --filter app exec node app.js approve-builds'],
      ['10.27.0', 'run --rush-skip-checks approve-builds'],
      ['10.27.0', '--rush-skip-checks with 12.30.1 approve probe'],
      ['10.27.0', '--rush-skip-checks --config.foo=bar --filter app exec node app.js approve'],
      ['11.29.1', '--rush-skip-checks why approve-builds'],
      ['11.29.1', '--rush-skip-checks with current approve probe'],
      ['11.29.1', '--rush-skip-checks with --help 12.30.1 approve probe'],
      ['11.29.1', '--rush-skip-checks with 12.30.1 --help false approve probe'],
      ['11.29.1', '--rush-skip-checks with 12.30.1 run task --help false approve'],
      ['12.30.1', '--rush-skip-checks with --help 11.29.1 approve-builds false'],
      ['11.29.1', '--rush-skip-checks with 12.30.1 approve --help'],
      ['11.29.1', '--rush-skip-checks with 12 approve --help'],
      ['11.29.1', '--rush-skip-checks with ^12 permissions approve --help'],
      ['11.29.1', '--rush-skip-checks with >=11 approve -h'],
      ['12.30.1', '--rush-skip-checks with 12.8.0 permissions approve -- --help'],
      ['11.29.1', '--rush-skip-checks with 12.30.1 run approve-builds'],
      ['11.29.1', '--rush-skip-checks with 12.30.1 -rFapp exec node app.js approve'],
      ['11.29.1', '--rush-skip-checks with 12 -Fapp exec node app.js approve'],
      ['11.29.1', '--rush-skip-checks with ^12 -rFapp exec node app.js approve'],
      ['11.29.1', '--rush-skip-checks with 12.x -rFapp run task approve-builds'],
      ['12.30.1', '--rush-skip-checks with ~12.8 approve probe'],
      ['12.8.0', '--rush-skip-checks with 12.30.1 exec node app.js permissions approve'],
      ['12.30.1', '--rush-skip-checks with 12.8.0 approve probe'],
      ['12.30.1', '--rush-skip-checks with latest run task approve'],
      ['12.30.1', '--rush-skip-checks approve-builds --help'],
      ['12.30.1', '--rush-skip-checks exec node app.js approve-builds']
    ])('preserves skipped PNPM %s non-approval arguments in "%s"', async (version, command) => {
      const { initializeAsync, runPnpm, update } = setup(version);
      const args = command.split(' ');
      process.argv.splice(4, 1, ...args);
      runPnpm.mockResolvedValueOnce({ exitCode: 0, signal: null });
      await (await initializeAsync()).executeAsync();
      expect(runPnpm).toHaveBeenCalledWith(
        expect.objectContaining({ args: args.filter((arg) => arg !== '--rush-skip-checks') })
      );
      expect(update).not.toHaveBeenCalled();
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

    it.each(['9.15.9', '10.27.0', '11.29.1'])(
      'does not treat short flag clusters as attached filters on JS PNPM %s',
      async (version) => {
        const { initializeAsync, runPnpm, errors } = setup(version);
        process.argv.splice(4, 1, 'm', '-yFapp', 'exec', 'node', '--env-file=app.env');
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
      ['11.29.1', 'recursive --shell-mode exec git -C other status'],
      ['10.27.0', 'm -c exec git -C other status'],
      ['12.30.1', 'recursive -c exec git -C other status'],
      ['12.30.1', 'exec node --env-file=app.env app.js'],
      ['12.24.0', 'with current -rFapp exec node --env-file=app.env app.js'],
      ['12.30.1', 'm -yFapp exec node --env-file=app.env app.js'],
      ['12.30.1', 'run task -- --env-file=app.env'],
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
      ['12.24.0', 'rebuild --env-file=grant.env'],
      ['12.30.1', 'update --env-file grant.env'],
      ['12.30.1', 'with current -rFapp exec --env-file=grant.env node'],
      ['12.30.1', 'exec --env-file=grant.env node']
    ])('blocks the PNPM %s option "--env-file" in "%s"', async (version, command) => {
      const { initializeAsync, runPnpm, errors } = setup(version);
      process.argv.splice(4, 1, ...command.split(' '));
      await (await initializeAsync()).executeAsync();
      expect(errors()).toContain('The "--env-file" option can set PNPM_CONFIG_* variables');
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
  });
});
