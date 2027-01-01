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
    for (const command of ['m -w true pack', 'm -wr true pack', 'recursive -rw false pack']) {
      expect(() => guard(command)).toThrow('Cannot pack the generated Rush workspace');
    }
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
});
