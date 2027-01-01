// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import { realpathSync } from 'node:fs';
import { symlink } from 'node:fs/promises';
import * as path from 'node:path';

import { FileSystem, JsonFile } from '@rushstack/node-core-library';

import { excludeRushWorkspaceFromPack } from '../RushPnpmWorkspaceArguments';

describe(excludeRushWorkspaceFromPack.name, () => {
  const TEST_TEMP_FOLDER: string = path.resolve(
    __dirname,
    '../../../temp/rush-pnpm-workspace-arguments-test'
  );

  beforeEach(async () => {
    await FileSystem.ensureEmptyFolderAsync(TEST_TEMP_FOLDER);
  });

  afterEach(async () => {
    await FileSystem.deleteFolderAsync(TEST_TEMP_FOLDER);
  });

  it.each([10, 11])('distinguishes PNPM %i flags from option values that start with a dash', (major) => {
    const folder = path.join(TEST_TEMP_FOLDER, 'common/temp');
    JsonFile.save({ name: 'generated' }, `${folder}/package.json`, { ensureFolderExists: true });
    const recursive = ['--dir -r', '-C -r', '-C=-r', '-sC=-r', '--dir --filter one', '--reporter -r'];
    if (major === 11) recursive.push('-yF one', '--config.dir=-r');
    for (const command of recursive) {
      const args = ['pack', ...command.split(' ')];
      const expected = [...args, '--filter=!generated'];
      excludeRushWorkspaceFromPack(args, 0, folder, major);
      expect(args).toEqual(expected);
    }
    for (const command of ['--dir -- -r', '--loglevel=-r', '--loglevel -r', '--pack-gzip-level -r']) {
      const args = ['pack', ...command.split(' ')];
      const expected = [...args];
      excludeRushWorkspaceFromPack(args, 0, folder, major);
      expect(args).toEqual(expected);
    }
  });

  // PNPM 12 expands "~/" in a local operand, with or without file: or link:, from its home directory:
  // USERPROFILE on Windows, HOME elsewhere. Windows doesn't expand "~\".
  it('expands home-relative pack operands like PNPM 12', () => {
    const home = path.join(TEST_TEMP_FOLDER, 'home');
    const folder = path.join(home, 'repo', 'common', 'temp');
    JsonFile.save({ name: 'generated' }, `${folder}/package.json`, { ensureFolderExists: true });
    const environment = { HOME: home, USERPROFILE: home };
    const pack =
      (major: number, ...args: string[]): (() => void) =>
      (): void =>
        excludeRushWorkspaceFromPack(['pack', ...args], 0, folder, major, environment);
    for (const spec of ['file:~/repo/common/temp', 'link:~/repo/common/temp', '~/repo/common/temp']) {
      expect(pack(12, spec)).toThrow('Cannot pack the generated Rush workspace');
      expect(pack(12, '--dir', TEST_TEMP_FOLDER, `${spec}/../temp/`)).toThrow('Cannot pack the generated');
      // Only PNPM 12 reads operands.
      expect(pack(11, spec)).not.toThrow();
    }
    expect(pack(12, '~/repo/common')).not.toThrow();
    expect(pack(12, 'file:~/repo/common/../other')).not.toThrow();
    // A home-relative path ignores the --dir, but other operands do not.
    expect(pack(12, '--dir', path.join(home, 'repo'), '~/repo/common')).not.toThrow();
    expect(pack(12, '--dir', path.join(home, 'repo', 'common'), 'file:./temp')).toThrow('Cannot pack');
    if (process.platform === 'win32') {
      expect(pack(12, 'file:~\\repo\\common\\temp')).not.toThrow();
    }
  });

  // Every subspace has a generated workspace with the private inputs and locks, not only the selected one.
  describe('another subspace', () => {
    const a = path.join(TEST_TEMP_FOLDER, 'common/temp/a');
    const b = path.join(TEST_TEMP_FOLDER, 'common/temp/b');

    beforeEach(() => {
      for (const folder of [a, b]) {
        JsonFile.save({ name: 'generated' }, `${folder}/package.json`, { ensureFolderExists: true });
      }
      JsonFile.save({ name: 'project' }, `${b}/project/package.json`, { ensureFolderExists: true });
    });

    it.each([
      { major: 12, form: 'a file: operand', args: () => [`file:${b}`] },
      { major: 12, form: 'a link: operand', args: () => [`link:${b}/`] },
      { major: 12, form: 'another spelling', args: () => [`${b}/../b`] },
      { major: 12, form: 'the last of several operands', args: () => [path.join(a, 'x'), `file:${b}`] },
      { major: 12, form: '--dir', args: () => ['--dir', b] },
      { major: 11, form: '--dir', args: () => ['--dir', b] },
      { major: 10, form: '-C', args: () => ['-C', b] }
    ])('refuses to pack its generated workspace: PNPM $major $form', ({ major, args }) => {
      const pack =
        (...otherFolders: string[]): (() => void) =>
        (): void =>
          excludeRushWorkspaceFromPack(['pack', ...args()], 0, a, major, process.env, otherFolders);
      expect(pack(b)).toThrow('Cannot pack the generated Rush workspace');
      expect(pack(a, b)).toThrow('Cannot pack the generated Rush workspace');
      // Another folder that is not a generated workspace is not refused.
      expect(pack(path.join(TEST_TEMP_FOLDER, 'common/temp/c'))).not.toThrow();
    });

    it('allows a project inside it', () => {
      expect(() =>
        excludeRushWorkspaceFromPack(['pack', `file:${b}/project`], 0, a, 12, process.env, [a, b])
      ).not.toThrow();
    });
  });

  it.each(['EACCES', 'EPERM', 'UNKNOWN'])('explains why a pack directory cannot be checked on %s', (code) => {
    const target = path.resolve(TEST_TEMP_FOLDER, 'restricted');
    const native = realpathSync.native;
    const spy = jest.spyOn(realpathSync, 'native').mockImplementation((file) => {
      if (file === target) throw Object.assign(new Error(code), { code });
      return native(file);
    });
    try {
      expect(() => excludeRushWorkspaceFromPack(['pack', '-C', target], 0, TEST_TEMP_FOLDER, 12)).toThrow(
        `Cannot check the pack directory "${target}"${code === 'UNKNOWN' ? ': ' : '. Check its permissions'}`
      );
      // A recursive pack doesn't depend on that directory, so let PNPM report any problem with it.
      expect(() =>
        excludeRushWorkspaceFromPack(['pack', '-r', '-C', target], 0, TEST_TEMP_FOLDER, 12)
      ).not.toThrow();
    } finally {
      spy.mockRestore();
    }
  });

  // PNPM reads "/X:/rest" and "X:rest" as drive-relative paths. Windows resolves these from the process
  // cwd if it is on that drive, also with --dir. PNPM doesn't receive the current directories of other
  // drives, so it starts from their root.
  (process.platform === 'win32' ? it : it.skip)('resolves drive-relative pack paths like PNPM', () => {
    const folder = path.join(TEST_TEMP_FOLDER, 'common', 'temp');
    JsonFile.save({ name: 'generated' }, `${folder}/package.json`, { ensureFolderExists: true });
    const drive = folder.slice(0, 2);
    const other = drive.toUpperCase() === 'C:' ? 'D:' : 'C:';
    const fromRoot = folder.slice(3).replace(/\\/g, '/');
    const fromCwd = path.relative(process.cwd(), folder).replace(/\\/g, '/');
    const pack =
      (...args: string[]): (() => void) =>
      (): void =>
        excludeRushWorkspaceFromPack(['pack', ...args], 0, folder, 12);
    const elsewhere = path.join(TEST_TEMP_FOLDER, 'elsewhere');
    for (const spec of [`${drive}${fromCwd}`, `file:${drive}${fromCwd}`, `/${drive}/${fromCwd}`]) {
      expect(pack('--dir', elsewhere, spec)).toThrow('Cannot pack the generated Rush workspace');
    }
    expect(pack(`file:///${other}/${fromCwd}`)).not.toThrow();
    expect(pack('--dir', `${other}${fromCwd}`)).not.toThrow();
    // A UNC path with a drive for its server can't exist. Don't look it up.
    const realpath = jest.spyOn(realpathSync, 'native');
    expect(pack(`file://${drive}/${fromRoot}`)).not.toThrow();
    expect(realpath).not.toHaveBeenCalledWith(expect.stringMatching(/^\\\\[a-z]:/i));
    realpath.mockRestore();
    // For example, "subst R: <repo>" can alias the workspace from another drive.
    const cwd = jest.spyOn(process, 'cwd').mockReturnValue(`${other}\\`);
    try {
      for (const spec of [
        `file:///${drive}/${fromRoot}`,
        `${drive}${fromRoot}`,
        `link:/${drive}//${fromRoot}`
      ]) {
        expect(pack(spec)).toThrow('Cannot pack the generated Rush workspace');
      }
      for (const major of [10, 12]) {
        expect(() =>
          excludeRushWorkspaceFromPack(['pack', '-C', `${drive}${fromRoot}`], 0, folder, major)
        ).toThrow('Cannot pack the generated Rush workspace');
      }
    } finally {
      cwd.mockRestore();
    }
  });

  // PNPM 12 uses Windows paths: --dir drops a period that ends a folder name, and all periods and spaces
  // that end the path. Local package paths drop all of them from each name. JS PNPM keeps them, like Node.
  (process.platform === 'win32' ? it : it.skip)(
    'resolves trailing periods in pack paths like PNPM on Windows',
    async () => {
      const folder = path.join(TEST_TEMP_FOLDER, 'common', 'temp');
      JsonFile.save({ name: 'generated' }, `${folder}/package.json`, { ensureFolderExists: true });
      const common = path.dirname(folder);
      const parent = path.dirname(common);
      await symlink(common, `${parent}\\j`, 'junction');
      // Node can create a name that ends with a period, which only JS PNPM can then open.
      await symlink(common, `${parent}\\k.`, 'junction');
      const cases: [number, string[], boolean][] = [
        [12, ['--dir', `${folder}.`], true],
        [12, ['--dir', `${common}\\temp. .`], true],
        [12, ['--dir', `${folder}\\...`], true],
        [12, ['--dir', `${common}\\temp.\\x\\..`], true],
        [12, ['--dir', folder, '...'], true],
        [12, ['--dir', folder, '.. '], true],
        [12, ['--dir', common, './temp./'], true],
        [12, ['--dir', `${folder}\\x`, '.../..'], true],
        [12, ['--dir', parent, '.\\common..\\temp'], true],
        [12, ['--dir', parent, '.\\common .\\temp'], true],
        [12, ['--dir', parent, '.\\common. \\temp'], true],
        [12, ['--dir', parent, '.\\j..\\temp'], true],
        [12, ['--dir', parent, '.\\missing..\\..\\common\\temp'], true],
        [12, [`\\\\?\\${common}..\\temp`], true],
        [12, ['--dir', `${common}..\\temp`], false],
        [12, ['-C', `${parent}\\k.\\temp`], false],
        [10, [`--config.prefix=${parent}\\k.\\temp`], true]
      ];
      for (const major of [9, 10, 11]) {
        cases.push(
          [major, ['--dir', `${folder}.`], false],
          [major, ['--dir', `${common}\\temp. .`], false],
          [major, ['-C', `${parent}\\k.\\temp`], true],
          [major, ['--prefix', `${parent}\\k.\\temp`], true]
        );
      }
      const refused = ([major, args]: [number, string[], boolean]): boolean => {
        try {
          excludeRushWorkspaceFromPack(['pack', ...args], 0, folder, major);
          return false;
        } catch (error) {
          expect((error as Error).message).toContain('Cannot pack the generated Rush workspace');
          return true;
        }
      };
      expect(cases.map((testCase) => [testCase[0], ...testCase[1], refused(testCase)])).toEqual(
        cases.map(([major, args, expected]) => [major, ...args, expected])
      );
    }
  );

  it.each([9, 10, 11, 12])(
    'follows a symlink before ".." in the pack directory like PNPM %i',
    async (major) => {
      const folder = path.join(TEST_TEMP_FOLDER, 'real', 'temp');
      JsonFile.save({ name: 'generated' }, `${folder}/package.json`, { ensureFolderExists: true });
      await FileSystem.ensureFolderAsync(`${TEST_TEMP_FOLDER}/real/target`);
      const alias = path.join(TEST_TEMP_FOLDER, 'alias');
      await symlink(
        `${TEST_TEMP_FOLDER}/real/target`,
        alias,
        process.platform === 'win32' ? 'junction' : 'dir'
      );
      const spec = `${alias}/../temp`;
      // Windows normalizes ".." in the directory first. On POSIX, PNPM follows the symlink, except in
      // JS PNPM's --prefix.
      const posix = process.platform !== 'win32';
      const cases: [string[], boolean][] = [
        [['--dir', spec], posix],
        [[`-C=${spec}`], posix],
        [['--prefix', spec], posix && major >= 12]
      ];
      if (major === 10) cases.push([[`--config.prefix=${spec}`], false]);
      for (const [args, physical] of cases) {
        const pack = (): void => excludeRushWorkspaceFromPack(['pack', ...args], 0, folder, major);
        if (physical) {
          expect(pack).toThrow('Cannot pack the generated Rush workspace');
        } else {
          expect(pack).not.toThrow();
        }
      }
    }
  );

  it.each([9, 10, 11, 12])('checks the directory that PNPM %i selects from --dir and --prefix', (major) => {
    const folder = path.join(TEST_TEMP_FOLDER, 'common', 'temp');
    JsonFile.save({ name: 'generated' }, `${folder}/package.json`, { ensureFolderExists: true });
    // PNPM 12 and recent JS versions prefer --dir, but older ones, e.g. PNPM 10.27, prefer --prefix.
    for (const args of [
      ['--dir', '.', '--prefix', folder],
      ['--prefix', folder, '--dir', '.']
    ]) {
      const pack = (): void => excludeRushWorkspaceFromPack(['pack', ...args], 0, folder, major);
      if (major >= 12) {
        expect(pack).not.toThrow();
      } else {
        expect(pack).toThrow('Cannot pack the generated Rush workspace');
      }
    }
    expect(() =>
      excludeRushWorkspaceFromPack(['pack', '--prefix', '.', '--dir', folder], 0, folder, major)
    ).toThrow('Cannot pack the generated Rush workspace');
  });

  it.each([9, 10, 11, 12])('reads pack directory values like PNPM %i', (major) => {
    const home = path.resolve(TEST_TEMP_FOLDER);
    const folder = path.join(home, 'common', 'temp');
    JsonFile.save({ name: 'generated' }, `${folder}/package.json`, { ensureFolderExists: true });
    const win32 = process.platform === 'win32';
    const js = major < 12;
    // JS PNPM trims values and resolves "~/" in --prefix from the home folder of its environment. PNPM 9
    // and 10 also read a JSON string and environment variables in --config.prefix. PNPM 12 does neither.
    const cases: [string[], boolean][] = [
      [['--dir', ' common/temp'], js],
      [['--dir= common/temp'], js],
      [['--prefix', ' common/temp'], js],
      [['-C', 'common/temp '], js || win32],
      [['--prefix=~/common/temp'], js],
      [['--prefix', '~/common/temp'], js],
      [['--prefix=~\\common\\temp'], js && win32],
      [['--dir=~/common/temp'], false],
      [['-C', '~/common/temp'], false],
      [['--config.prefix=${PACK_ROOT}/common/temp'], major <= 10]
    ];
    if (js) {
      cases.push(
        [['-C', 'common/temp\t'], true],
        [['--config.dir= common/temp'], true],
        [['--pre= ~/common/temp'], true]
      );
    }
    if (major <= 10) {
      cases.push(
        [['--config.prefix=~/common/temp'], true],
        [['--config.prefix=${MISSING:-.}/common/temp'], true],
        [['--config.prefix=${EMPTY:-.}/common/temp'], true],
        [['--config.prefix=${EMPTY-.}/common/temp'], false],
        [['--config.prefix="common/tem\\u0070"'], true],
        [['--config.prefix=\\${PACK_ROOT}/common/temp'], false],
        [['--config.prefix=${pack_root}/common/temp'], win32]
      );
    }
    const environment: NodeJS.ProcessEnv = { HOME: home, USERPROFILE: home, PACK_ROOT: home, EMPTY: '' };
    const refused = (args: string[], env: NodeJS.ProcessEnv = environment): boolean => {
      try {
        excludeRushWorkspaceFromPack(['pack', ...args], 0, folder, major, env);
        return false;
      } catch (error) {
        expect((error as Error).message).toContain('Cannot pack the generated Rush workspace');
        return true;
      }
    };
    const cwd = jest.spyOn(process, 'cwd').mockReturnValue(home);
    try {
      expect(cases.map(([args]) => [...args, refused(args)])).toEqual(
        cases.map(([args, expected]) => [...args, expected])
      );
      // On Windows, the home folder is USERPROFILE, which PNPM 9 and 10 also use for ${HOME}.
      const other: NodeJS.ProcessEnv = { HOME: path.join(home, 'other'), USERPROFILE: home };
      expect(refused(['--prefix=~/common/temp'], other)).toBe(js && win32);
      expect(refused(['--config.prefix=${HOME}/common/temp'], other)).toBe(major <= 10 && win32);
      if (win32 && js) {
        // Like Node, start a drive-relative path on another drive from that drive instead of the home folder.
        const drive = home.slice(0, 2);
        const otherDrive = drive.toUpperCase() === 'C:' ? 'D:' : 'C:';
        const spec = `--prefix=~/${drive}${folder.slice(3)}`;
        cwd.mockReturnValue(`${otherDrive}\\`);
        expect(refused([spec], { USERPROFILE: `${otherDrive}\\home` })).toBe(true);
        expect(refused([spec], { USERPROFILE: `${drive}\\home` })).toBe(false);
      }
    } finally {
      cwd.mockRestore();
    }
  });

  // Unless an option sets it, PNPM 11.0.6 and later read the directory to pack from PNPM_CONFIG_DIR or
  // pnpm_config_dir as is: they don't trim or expand it, or follow a symlink before "..". Other spellings
  // and versions don't select it.
  it.each([9, 10, 11, 12])('checks the pack directory from the environment of PNPM %i', async (major) => {
    const home = path.resolve(TEST_TEMP_FOLDER);
    const folder = path.join(home, 'common', 'temp');
    JsonFile.save({ name: 'generated' }, `${folder}/package.json`, { ensureFolderExists: true });
    const alias = path.join(home, 'alias');
    await symlink(folder, alias, process.platform === 'win32' ? 'junction' : 'dir');
    const reads = major === 11;
    const cases: [NodeJS.ProcessEnv, string[], boolean][] = [
      [{ PNPM_CONFIG_DIR: folder }, [], reads],
      [{ ['pnpm_config_dir']: 'common/temp' }, [], reads],
      [{ PNPM_CONFIG_DIR: alias }, [], reads],
      [{ PNPM_CONFIG_DIR: 'common/temp' }, ['--config.prefix=.'], reads],
      [{ PNPM_CONFIG_DIR: '.' }, ['--prefix', folder], true],
      [{ PNPM_CONFIG_DIR: `${alias}/../temp` }, [], false],
      [{ PNPM_CONFIG_DIR: ' common/temp' }, [], false],
      [{ PNPM_CONFIG_DIR: '~/common/temp', HOME: home, USERPROFILE: home }, [], false],
      [{ ['Pnpm_Config_Dir']: folder, ['PNPM_CONFIG_Dir']: folder, ['pnpm_config_DIR']: folder }, [], false],
      [{ NPM_CONFIG_DIR: folder, ['npm_config_dir']: folder, PNPM_CONFIG_PREFIX: folder }, [], false]
    ];
    for (const args of [['--dir', '.'], ['-C', '.'], ['--dir='], ['--prefix', '.'], ['--config.dir=.']]) {
      cases.push([{ PNPM_CONFIG_DIR: folder }, args, false]);
    }
    if (major < 12) cases.push([{ PNPM_CONFIG_DIR: folder }, ['--pre', '.'], false]);
    const refused = (env: NodeJS.ProcessEnv, args: string[]): boolean => {
      try {
        excludeRushWorkspaceFromPack(['pack', ...args], 0, folder, major, env);
        return false;
      } catch (error) {
        expect((error as Error).message).toContain('Cannot pack the generated Rush workspace');
        return true;
      }
    };
    const cwd = jest.spyOn(process, 'cwd').mockReturnValue(home);
    try {
      expect(cases.map(([env, args]) => [env, ...args, refused(env, args)])).toEqual(
        cases.map(([env, args, expected]) => [env, ...args, expected])
      );
      // PNPM 11 before 11.0.6 reads only pnpm_config_dir, which Rush passes as PNPM_CONFIG_DIR.
      cwd.mockReturnValue(folder);
      expect(refused({ PNPM_CONFIG_DIR: home }, [])).toBe(true);
    } finally {
      cwd.mockRestore();
    }
  });
});
