// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import * as path from 'node:path';

import { FileSystem, JsonFile } from '@rushstack/node-core-library';

import { getPnpmCommandIndex } from '../RushPnpmCommandLineArguments';
import { excludeRushWorkspaceFromPack } from '../RushPnpmWorkspaceArguments';

describe(getPnpmCommandIndex.name, () => {
  const TEST_TEMP_FOLDER: string = path.resolve(
    __dirname,
    '../../../temp/rush-pnpm-command-line-arguments-test'
  );
  const folder: string = path.join(TEST_TEMP_FOLDER, 'common/temp');

  beforeEach(() => {
    FileSystem.ensureEmptyFolder(TEST_TEMP_FOLDER);
    JsonFile.save({ name: 'generated' }, `${folder}/package.json`, { ensureFolderExists: true });
  });

  afterEach(() => {
    FileSystem.deleteFolder(TEST_TEMP_FOLDER);
  });

  // JS PNPM reads "true" and "false" after a boolean option as its value, and a cluster takes the value of
  // its last flag: -p, -r, -w and --yes are booleans, but -s, -d and -q expand to "--loglevel <level>".
  it.each(['9.15.9', '10.34.10', '11.29.1'])(
    'does not mistake the boolean value of a flag before "pack" for the command on PNPM %s',
    (version) => {
      for (const command of [
        'm -w true pack',
        'm -r false pack',
        'm -wr true pack',
        'm -sr false pack',
        'recursive -rw false pack',
        'recursive -p true pack',
        'multi --yes true pack',
        'm -r false -w true pack -C x'
      ]) {
        const args: string[] = command.split(' ');
        expect(getPnpmCommandIndex(args, version)).toBe(args.indexOf('pack'));
      }
      for (const command of ['m -s true pack', 'm -rq false pack', 'recursive -sd true pack']) {
        expect(getPnpmCommandIndex(command.split(' '), version)).toBe(2);
      }
    }
  );

  it.each(['9.15.9', '10.34.10', '11.29.1'])('guards pack after a boolean value on PNPM %s', (version) => {
    const guard = (command: string): string[] => {
      const args: string[] = command.split(' ').map((arg) => (arg === '<temp>' ? folder : arg));
      excludeRushWorkspaceFromPack(args, getPnpmCommandIndex(args, version), folder, parseInt(version, 10));
      return args;
    };
    for (const command of ['m -w true pack', 'm -wr true pack', 'recursive -wr false pack']) {
      expect(() => guard(command)).toThrow('Cannot pack the generated Rush workspace');
    }
    // "-rw false" turns only -w off, so the workspace is excluded instead.
    expect(guard('recursive -rw false pack')).toEqual([
      'recursive',
      '-rw',
      'false',
      'pack',
      '--filter=!generated'
    ]);
    expect(guard('m -r false pack')).toEqual(['m', '-r', 'false', 'pack', '--filter=!generated']);
    expect(guard('recursive -p true pack')).toEqual([
      'recursive',
      '-p',
      'true',
      'pack',
      '--filter=!generated'
    ]);
    expect(guard('m -r false pack -C <temp>')).toEqual([
      'm',
      '-r',
      'false',
      'pack',
      '-C',
      folder,
      '--filter=!generated'
    ]);
    if (version.startsWith('11.')) {
      // "pm" selects a directory without recursing on PNPM 11.
      expect(() => guard('pm -r false pack -C <temp>')).toThrow('Cannot pack the generated Rush workspace');
    }
  });

  // PNPM 11.0.0-alpha.8 added -y. Before, PNPM reads a cluster with "y" as one unknown boolean option that also
  // takes a following "true" or "false", so Rush can't tell which command follows.
  it.each(['9.15.9', '10.34.10'])('refuses clusters with "y" before "pack" on PNPM %s', (version) => {
    for (const command of [
      'm -ys true pack',
      'm -yq false pack',
      'm -yd true pack',
      'recursive -wys true pack',
      'm -yrs true pack',
      'm --ys true pack',
      'm -yC x pack'
    ]) {
      expect(() => getPnpmCommandIndex(command.split(' '), version)).toThrow(
        'Cannot determine how to check "pack"'
      );
    }
    // A lone -y is also a boolean that reads "true", not a shorthand.
    expect(getPnpmCommandIndex('m -y true pack'.split(' '), version)).toBe(3);
  });

  it.each(['11.0.0', '11.29.1'])('treats "y" as a shorthand before "pack" on PNPM %s', (version) => {
    for (const command of ['m -yw true pack', 'm -yr false pack', 'm -yC x pack', 'm -y true pack']) {
      const args: string[] = command.split(' ');
      expect(getPnpmCommandIndex(args, version)).toBe(args.indexOf('pack'));
    }
    // A cluster that ends in -s, -d or -q takes a log level, so "true" or "false" is the command.
    for (const command of [
      'm -ys true pack',
      'm -yq false pack',
      'm -yd true pack',
      'recursive -wys true pack',
      'm -yrs true pack',
      'm --ys true pack'
    ]) {
      expect(getPnpmCommandIndex(command.split(' '), version)).toBe(2);
    }
  });

  it('leaves "true" as the command after a flag on PNPM 12, which treats it as a script name', () => {
    for (const command of ['m -w true pack', 'm -r false pack', 'm -wr true pack']) {
      expect(getPnpmCommandIndex(command.split(' '), '12.30.1')).toBe(2);
    }
  });

  // nopt splits "-r=false" into "-r" and "false" before it reads either, so a value attached with "=" acts
  // like the following word. PNPM 12 rejects "-r=true" instead.
  it.each(['9.15.9', '10.34.10', '11.29.1'])(
    'resolves "pack" after a flag with an attached value on PNPM %s',
    (version) => {
      for (const command of ['m -r=true pack', 'm -w=false pack', 'm -rw=false pack', 'm -sr=false pack']) {
        const args: string[] = command.split(' ');
        expect(getPnpmCommandIndex(args, version)).toBe(args.indexOf('pack'));
      }
      // The attached value is the flag's value, so the next word is the command.
      expect(getPnpmCommandIndex('m -r=true true pack'.split(' '), version)).toBe(2);
    }
  );

  // A synchronized command is only ambiguous where it could be the dispatched command. Here it is a value or
  // an operand of "pack", so the verb is still "pack" and the generated workspace must still be guarded.
  it.each(['10.34.10', '11.29.1', '12.30.1'])(
    'resolves "pack" when a synchronized command name is only its argument on PNPM %s',
    (version) => {
      for (const command of [
        'm --prefix=recursive pack --pack-destination update',
        'm --prefix=x pack --pack-destination=up',
        'm --prefix=x pack --out upgrade',
        'm --prefix=x pack patch-commit',
        'm --filter update pack',
        'm --prefix=x --filter approve-builds pack'
      ]) {
        const args: string[] = command.split(' ');
        expect(getPnpmCommandIndex(args, version)).toBe(args.indexOf('pack'));
      }
      if (!version.startsWith('10.')) {
        const args: string[] = 'pm --prefix=recursive pack --pack-destination update'.split(' ');
        expect(getPnpmCommandIndex(args, version)).toBe(2);
      }
    }
  );

  it.each(['10.34.10', '11.29.1', '12.30.1'])(
    'still refuses a synchronized command that the options of "pack" could consume on PNPM %s',
    (version) => {
      // "-C" in a cluster takes the next word, so "update" is either its value or the dispatched command.
      for (const command of ['m -rC update pack', 'm -rF update pack', 'm -rC patch-remove pack']) {
        expect(() => getPnpmCommandIndex(command.split(' '), version)).toThrow(
          'Cannot determine how to check "'
        );
      }
      // Another command reads the word that such a cluster takes as the verb, for example "pack", and "update"
      // as its argument.
      for (const command of ['m -rF pack update', 'm -rC x update pack', 'm -rF pack -r update']) {
        expect(() => getPnpmCommandIndex(command.split(' '), version)).toThrow(
          'Cannot determine how to check "update"'
        );
      }
      // An option that every command reads the same way consumes its value for the verb too.
      const args: string[] = 'm --prefix update pack'.split(' ');
      expect(getPnpmCommandIndex(args, version)).toBe(3);
    }
  );

  // PNPM 12 packs a directory operand, which older versions ignore, so the guard for the configured version can't
  // tell what another version would pack.
  it.each([
    ['11.29.1', '12.30.1'],
    ['12.30.1', '11.29.1']
  ])('refuses "pack" with another PNPM version than the configured %s', (configured, other) => {
    for (const command of [
      `with ${other} pack <temp>`,
      `with ${other} recursive pack`,
      `recursive with ${other} pack -C <temp>`
    ]) {
      const args: string[] = command.split(' ').map((arg) => (arg === '<temp>' ? folder : arg));
      expect(() => getPnpmCommandIndex(args, configured)).toThrow(
        `Rush checks "pack" only for PNPM ${configured}; remove "with ${other}".`
      );
    }
    // The configured version is the one that the guard checks, and other versions can still run queries.
    for (const command of [`with ${configured} pack`, 'with current pack', `with ${other} list`]) {
      expect(getPnpmCommandIndex(command.split(' '), configured)).toBe(2);
    }
  });

  describe('pack guard flags on JS PNPM', () => {
    const guard = (command: string, version: string): string[] => {
      const args: string[] = command.split(' ');
      excludeRushWorkspaceFromPack(args, getPnpmCommandIndex(args, version), folder, parseInt(version, 10));
      return args;
    };
    const excluded: string = '--filter=!generated';

    // Verified natively on PNPM 10.34.10 and 11.29.1: the value applies to the last flag of a cluster,
    // except -s, -d and -q, which take a log level, so "false" after them is only a word.
    it.each(['10.34.10', '11.29.1'])(
      'packs recursively, so it excludes the workspace, on PNPM %s',
      (version) => {
        for (const command of [
          'pack -r=true',
          'pack -rw=false',
          'pack -rw false',
          'pack -sr=true',
          'pack -sr true',
          'pack -rs false',
          'pack -rs=false',
          'pack -rq false',
          'pack -r=x',
          'pack -r=-w false',
          'pack -r -w false'
        ]) {
          expect(guard(command, version)).toEqual([...command.split(' '), excluded]);
        }
      }
    );

    it.each(['10.34.10', '11.29.1'])('does not recurse after a false value on PNPM %s', (version) => {
      for (const command of ['pack -r=false', 'pack -sr=false', 'pack -sr false', 'pack -r=--no-recursive']) {
        expect(guard(command, version)).toEqual(command.split(' '));
      }
    });

    it.each(['9.15.9', '10.34.10', '11.29.1'])('refuses to pack the workspace root on PNPM %s', (version) => {
      for (const command of [
        'pack -w=true',
        'pack -w=x',
        'pack -wr false',
        'pack -ws false',
        'pack -ws=false'
      ]) {
        expect(() => guard(command, version)).toThrow('Cannot pack the generated Rush workspace');
      }
      if (version !== '9.15.9') {
        expect(() => guard('pack -r=-w', version)).toThrow('Cannot pack the generated Rush workspace');
      }
    });

    it.each(['9.15.9', '10.34.10', '11.29.1'])(
      'packs the project after "-w" is false on PNPM %s',
      (version) => {
        for (const command of ['pack -w=false', 'pack -w false', 'pack -sw false']) {
          expect(guard(command, version)).toEqual(command.split(' '));
        }
      }
    );

    // Verified natively on PNPM 10.27.0, 10.34.10 and 11.29.1: an attached value of "--recursive" and
    // "--workspace-root", or of their unique prefixes, enables the flag unless it is exactly "false", and the
    // next word is not its value.
    it.each(['10.34.10', '11.29.1'])('reads the long form of --recursive on PNPM %s', (version) => {
      for (const command of [
        'pack --recursive=x',
        'pack --recursive=',
        'pack --recursive=False',
        'pack --recursive=0',
        'pack --recursive=true false',
        'pack --recursive=-w false',
        'pack --rec',
        'pack --recurs=x'
      ]) {
        expect(guard(command, version)).toEqual([...command.split(' '), excluded]);
      }
      for (const command of [
        'pack --recursive=false',
        'pack --recursive=false true',
        'pack --recursive false',
        'pack --recur=false'
      ]) {
        expect(guard(command, version)).toEqual(command.split(' '));
      }
    });

    it.each(['9.15.9', '10.34.10', '11.29.1'])(
      'reads the long form of --workspace-root on PNPM %s',
      (version) => {
        for (const command of [
          'pack --workspace-root=x',
          'pack --workspace-root=',
          'pack --workspace-root=False',
          'pack --workspace-root=0',
          'pack --workspace-root=true false',
          'pack --workspace-r=x',
          'pack --workspace-ro'
        ]) {
          expect(() => guard(command, version)).toThrow('Cannot pack the generated Rush workspace');
        }
        for (const command of [
          'pack --workspace-root=false',
          'pack --workspace-root=false true',
          'pack --workspace-root false',
          'pack --workspace-r=false'
        ]) {
          expect(guard(command, version)).toEqual(command.split(' '));
        }
      }
    );

    it.each(['9.15.9', '10.34.10', '11.29.1'])('resolves "pack" after a long flag on PNPM %s', (version) => {
      for (const command of ['m --recursive=x pack', 'm --workspace-root=false pack', 'm --rec pack']) {
        const args: string[] = command.split(' ');
        expect(getPnpmCommandIndex(args, version)).toBe(args.indexOf('pack'));
      }
    });

    // Verified natively on PNPM 9.15.9, 10.34.10 and 11.29.1: nopt counts every "no-" prefix, so an odd number
    // negates the flag. A following or attached "false" then enables it, and any other word leaves it off.
    it.each(['10.34.10', '11.29.1'])('reads the negated form of --recursive on PNPM %s', (version) => {
      for (const command of [
        'pack --no-recursive=false',
        'pack --no-recursive false',
        'pack --no-rec=false',
        'pack --no-no-recursive',
        'pack --no-no-recursive=true',
        'pack -r --no-recursive=false',
        'pack --no-recursive=true --no-recursive=false'
      ]) {
        expect(guard(command, version)).toEqual([...command.split(' '), excluded]);
      }
      for (const command of [
        'pack --no-recursive',
        'pack --no-recursive=true',
        'pack --no-recursive=x',
        'pack --no-recursive true',
        'pack --no-no-recursive=false',
        'pack -r --no-recursive=true',
        'pack --no-recursive=false --no-recursive'
      ]) {
        expect(guard(command, version)).toEqual(command.split(' '));
      }
    });

    it.each(['9.15.9', '10.34.10', '11.29.1'])(
      'reads the negated form of --workspace-root on PNPM %s',
      (version) => {
        for (const command of [
          'pack --no-workspace-root=false',
          'pack --no-workspace-root false',
          'pack --no-workspace-r=false',
          'pack --no-no-workspace-root',
          'pack --no-workspace-root=true --no-workspace-root=false'
        ]) {
          expect(() => guard(command, version)).toThrow('Cannot pack the generated Rush workspace');
        }
        for (const command of [
          'pack --no-workspace-root',
          'pack --no-workspace-root=true',
          'pack --no-workspace-root=x',
          'pack --no-no-workspace-root=false',
          'pack -w --no-workspace-root=true'
        ]) {
          expect(guard(command, version)).toEqual(command.split(' '));
        }
      }
    );

    // Verified natively on PNPM 10.34.10 and 11.29.1: nopt splits the value of a cluster, and reads a flag
    // that follows like any other, after the flags of the cluster.
    it.each(['10.34.10', '11.29.1'])(
      'reads a negated flag that is chained to a cluster on PNPM %s',
      (version) => {
        expect(guard('pack -r=--no-recursive=false', version)).toEqual([
          'pack',
          '-r=--no-recursive=false',
          excluded
        ]);
        for (const command of [
          'pack -r=--no-recursive',
          'pack -r=--no-recursive=true',
          'pack -w=--no-workspace-root'
        ]) {
          expect(guard(command, version)).toEqual(command.split(' '));
        }
        for (const command of [
          'pack -w=--no-recursive',
          'pack -r=--no-workspace-root=false',
          'pack -w=--no-workspace-root=false'
        ]) {
          expect(() => guard(command, version)).toThrow('Cannot pack the generated Rush workspace');
        }
      }
    );
  });

  // PNPM 12 reads only an attached true, false, 1 or 0 in any case, and a following word is an operand, so
  // "-w false ." packs the workspace root and the package "false" from the registry.
  describe('pack guard flags on PNPM 12', () => {
    const guard = (command: string): string[] => {
      const args: string[] = command.split(' ');
      excludeRushWorkspaceFromPack(args, getPnpmCommandIndex(args, '12.30.1'), folder, 12);
      return args;
    };

    it('keeps --workspace-root after a following word', () => {
      for (const command of [
        'pack -w false .',
        'pack --workspace-root false .',
        'pack --workspace-root=true false .',
        'pack --workspace-root=1',
        'pack --workspace-root=True',
        'pack --workspace-root=TRUE'
      ]) {
        expect(() => guard(command)).toThrow('Cannot pack the generated Rush workspace');
      }
      for (const command of ['pack --workspace-root=0', 'pack --workspace-root=False']) {
        expect(guard(command)).toEqual(command.split(' '));
      }
    });

    it('reads the attached values of --recursive', () => {
      for (const command of ['pack --recursive=1', 'pack --recursive=True']) {
        expect(guard(command)).toEqual([...command.split(' '), '--filter=!generated']);
      }
      for (const command of ['pack --recursive=0', 'pack --recursive=FALSE']) {
        expect(guard(command)).toEqual(command.split(' '));
      }
    });

    // Verified natively on PNPM 12.31.0: a value on a negated flag is resolved to the flag or its negation, so
    // "--no-NAME=false" means "--NAME". The following word is an operand, and PNPM rejects any other value.
    it('reads the attached values of the negated flags', () => {
      for (const command of [
        'pack --no-workspace-root=false',
        'pack --no-workspace-root=0',
        'pack --no-workspace-root=False',
        'pack --no-workspace-root=true --no-workspace-root=false'
      ]) {
        expect(() => guard(command)).toThrow('Cannot pack the generated Rush workspace');
      }
      for (const command of [
        'pack --no-recursive=false',
        'pack --no-recursive=0',
        'pack --no-recursive=FALSE',
        'pack --no-recursive=true --no-recursive=false'
      ]) {
        expect(guard(command)).toEqual([...command.split(' '), '--filter=!generated']);
      }
      for (const command of [
        'pack --no-workspace-root',
        'pack --no-workspace-root=true',
        'pack --no-workspace-root=1',
        'pack --no-recursive',
        'pack --no-recursive=true',
        'pack --no-recursive=1',
        'pack -r --no-recursive=true',
        'pack --no-recursive=x'
      ]) {
        expect(guard(command)).toEqual(command.split(' '));
      }
    });
  });
});
