// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import fs from 'node:fs';
import * as path from 'node:path';

import { FileSystem, JsonFile } from '@rushstack/node-core-library';
import { NonProjectConfigurationFile } from '@rushstack/heft-config-file';

import { PnpmOptionsConfiguration } from '../PnpmOptionsConfiguration';
import { checkPnpmFilePublication } from '../PnpmFilePublication';

const folder: string = `${__dirname}/temp/PnpmFilePublication`;
const filename: string = path.resolve(folder, 'pnpm-config.json');

describe('PNPM configuration publication', () => {
  beforeEach(() => FileSystem.ensureEmptyFolder(folder));
  afterEach(() => {
    jest.restoreAllMocks();
    FileSystem.deleteFolder(folder);
  });

  it.each(['catalog', 'approval'])(
    'preserves an in-place save through an open handle during %s publication',
    async (kind) => {
      FileSystem.writeFile(filename, '{}');
      const options = PnpmOptionsConfiguration.loadFromJsonFileOrThrow(filename, folder);
      const edited = '{"globalOverrides":{"ms":"2.1.3"}}';
      const backup = path.join(folder, '.pnpm-config.json.rush-pnpm-backup');
      const original = path.join(backup, 'original');
      const published =
        kind === 'catalog'
          ? { globalCatalogs: { added: { ms: '1.0.0' } } }
          : { globalAllowBuilds: { added: true } };
      const fd = fs.openSync(filename, 'r+');
      const link = fs.linkSync;
      const spy = jest.spyOn(fs, 'linkSync').mockImplementation((from, to) => {
        if (to === filename) {
          fs.writeSync(fd, edited, 0);
          fs.fsyncSync(fd);
        }
        link(from, to);
      });
      try {
        await expect(
          kind === 'catalog'
            ? options.updateGlobalCatalogsAsync({ added: { ms: '1.0.0' } })
            : options.updateGlobalAllowBuildsAsync({ added: true })
        ).rejects.toThrow(/changed.*rush-pnpm-backup.*original.*restore.*remove.*retry/i);
      } finally {
        spy.mockRestore();
        fs.closeSync(fd);
      }
      expect(JsonFile.load(filename)).toEqual(published);
      expect(FileSystem.readFile(original)).toBe(edited);
      // The published file is valid, but the edit that the backup holds is unresolved. No command may
      // apply the published file before it is reconciled, for example to ignore a denial.
      const unresolved = /interrupted.*pnpm-config.json.rush-pnpm-backup.*original.*remove/i;
      expect(() => PnpmOptionsConfiguration.loadFromJsonFileOrThrow(filename, folder)).toThrow(unresolved);
      const save = (): Promise<void> =>
        PnpmOptionsConfiguration.loadFromJsonFileOrThrow(filename, folder).updateGlobalAllowBuildsAsync({
          added: true,
          next: false
        });
      expect(save).toThrow(unresolved);
      expect(JsonFile.load(filename)).toEqual(published);
      expect(FileSystem.readFile(original)).toBe(edited);
      JsonFile.save({ ...published, ...JsonFile.load(original) }, filename);
      FileSystem.deleteFolder(backup);
      await save();
      expect(JsonFile.load(filename)).toEqual({
        ...published,
        globalOverrides: { ms: '2.1.3' },
        globalAllowBuilds: { added: true, next: false }
      });
    }
  );

  it('refuses to replace a hard-linked configuration, which would leave its other links unchanged', async () => {
    const other = path.resolve(folder, 'other/pnpm-config.json');
    JsonFile.save({ globalCatalogs: { existing: { ms: '1.0.0' } } }, filename);
    FileSystem.ensureFolder(path.dirname(other));
    fs.linkSync(filename, other);
    const before = FileSystem.readFile(filename);
    const options = PnpmOptionsConfiguration.loadFromJsonFileOrThrow(filename, folder);
    await expect(
      options.updateGlobalCatalogsAsync({ existing: { ms: '1.0.0' }, added: { ms: '1.0.0' } })
    ).rejects.toThrow(/hard link/i);
    const staged = path.join(folder, 'staged.json');
    FileSystem.writeFile(staged, '{}');
    expect(() => checkPnpmFilePublication(filename, staged)).toThrow(/hard link/i);
    // Build approvals check which subspaces share the file by identity, and the replacement is unlinked.
    expect(() => checkPnpmFilePublication(filename, staged, true)).not.toThrow();
    expect(FileSystem.readFile(filename)).toBe(before);
    expect(FileSystem.readFile(other)).toBe(before);
    expect(FileSystem.exists(path.join(folder, '.pnpm-config.json.rush-pnpm-backup'))).toBe(false);
  });

  it('does not make a load of the unchanged configuration report an unfinished save during the check', () => {
    JsonFile.save({}, filename);
    const staged = path.join(folder, 'staged.json');
    FileSystem.writeFile(staged, '{}');
    const link = fs.linkSync;
    const spy = jest.spyOn(fs, 'linkSync').mockImplementation((from, to) => {
      // For example an automatic install in another process, while the check exercises the hard link.
      expect(() => PnpmOptionsConfiguration.loadFromJsonFileOrThrow(filename, folder)).not.toThrow();
      link(from, to);
    });
    checkPnpmFilePublication(filename, staged, true);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(FileSystem.readFolderItemNames(folder).sort()).toEqual(['pnpm-config.json', 'staged.json']);
  });

  it('checks for an unresolved backup next to the target of a linked configuration', () => {
    const target = path.resolve(folder, 'shared/pnpm-config.json');
    JsonFile.save({}, target, { ensureFolderExists: true });
    JsonFile.save({}, filename);
    const backup = path.join(folder, 'shared/.pnpm-config.json.rush-pnpm-backup/original');
    JsonFile.save({ globalAllowBuilds: { denied: false } }, backup, { ensureFolderExists: true });
    // A link, unlike a junction of the folder, puts the backup next to the target instead of the link.
    const realpath = fs.realpathSync.native;
    jest
      .spyOn(fs.realpathSync, 'native')
      .mockImplementation((file, options) =>
        path.resolve(file.toString()) === filename ? target : realpath(file, options)
      );
    expect(() => PnpmOptionsConfiguration.loadFromJsonFileOrThrow(filename, folder)).toThrow(
      /interrupted.*shared.*pnpm-config.json.rush-pnpm-backup.*original.*remove/i
    );
  });

  it.each([1, 2])(
    'refuses to load a configuration that extends a file with an unresolved backup (%s levels up)',
    (levels) => {
      const shared = path.resolve(folder, 'a/pnpm-config.json');
      JsonFile.save({ globalAllowBuilds: { x: true } }, shared, { ensureFolderExists: true });
      JsonFile.save(
        { globalAllowBuilds: { x: false } },
        path.join(folder, 'a/.pnpm-config.json.rush-pnpm-backup/original'),
        {
          ensureFolderExists: true
        }
      );
      const middle = path.resolve(folder, 'b/pnpm-config.json');
      JsonFile.save({ extends: '../a/pnpm-config.json' }, middle, { ensureFolderExists: true });
      JsonFile.save({ extends: levels === 1 ? './a/pnpm-config.json' : './b/pnpm-config.json' }, filename);
      expect(() => PnpmOptionsConfiguration.loadFromJsonFileOrThrow(filename, folder)).toThrow(
        /interrupted.*[\\/]a[\\/]\.pnpm-config\.json\.rush-pnpm-backup[\\/]original.*remove/i
      );
    }
  );

  it.each(['pnpm-config.json', 'a/pnpm-config.json'])(
    'refuses a configuration if a save leaves a backup of %s while the files are read',
    (saved) => {
      JsonFile.save({ globalAllowBuilds: { x: true } }, path.resolve(folder, 'a/pnpm-config.json'), {
        ensureFolderExists: true
      });
      JsonFile.save({ extends: './a/pnpm-config.json' }, filename);
      const backup = path.resolve(folder, path.dirname(saved), '.pnpm-config.json.rush-pnpm-backup/original');
      const load = NonProjectConfigurationFile.prototype.loadConfigurationFile;
      jest.spyOn(NonProjectConfigurationFile.prototype, 'loadConfigurationFile').mockImplementation(function (
        this: NonProjectConfigurationFile<object>,
        ...args: Parameters<typeof load>
      ) {
        const result = load.apply(this, args);
        // A save that conflicts with an edit publishes its file and keeps the edit in the backup.
        JsonFile.save({ globalAllowBuilds: { x: false } }, backup, { ensureFolderExists: true });
        return result;
      });
      expect(() => PnpmOptionsConfiguration.loadFromJsonFileOrThrow(filename, folder)).toThrow(
        /interrupted.*rush-pnpm-backup.*original.*remove/i
      );
    }
  );

  it('still reports a parent that cannot be loaded as the load error', () => {
    JsonFile.save({ extends: './missing.json' }, filename);
    expect(() => PnpmOptionsConfiguration.loadFromJsonFileOrThrow(filename, folder)).toThrow(
      /extends.*cannot be resolved/i
    );
    FileSystem.writeFile(path.join(folder, 'broken.json'), '{');
    JsonFile.save({ extends: './broken.json' }, filename);
    expect(() => PnpmOptionsConfiguration.loadFromJsonFileOrThrow(filename, folder)).toThrow(/broken\.json/);
    JsonFile.save({ extends: './pnpm-config.json' }, filename);
    expect(() => PnpmOptionsConfiguration.loadFromJsonFileOrThrow(filename, folder)).toThrow(/loop/i);
  });

  it.each([
    ['empty', undefined],
    ['holding only a probe', 'probe']
  ])('does not point at a missing displaced file for a backup folder that is %s', (name, file) => {
    JsonFile.save({}, filename);
    const backup = path.join(folder, '.pnpm-config.json.rush-pnpm-backup');
    FileSystem.ensureFolder(backup);
    if (file) FileSystem.writeFile(path.join(backup, file), '');
    expect(() => PnpmOptionsConfiguration.loadFromJsonFileOrThrow(filename, folder)).toThrow(
      /contains no displaced file.*no other.*saving.*remove/i
    );
    expect(FileSystem.exists(backup)).toBe(true);
  });

  it.each(['catalog', 'patch'])(
    'does not pin an inherited %s that changed during an unrelated addition',
    async (kind) => {
      const base = path.resolve(folder, 'base.json');
      const setting = (version: string): object =>
        kind === 'catalog'
          ? { globalCatalogs: { existing: { ms: version } } }
          : { globalPatchedDependencies: { ms: `${version}.patch` } };
      JsonFile.save(setting('2.1.2'), base);
      JsonFile.save({ extends: './base.json' }, filename);
      const options = PnpmOptionsConfiguration.loadFromJsonFileOrThrow(filename, folder);
      const read = FileSystem.readFile.bind(FileSystem);
      let reads = 0;
      jest.spyOn(FileSystem, 'readFile').mockImplementation((file, readOptions) => {
        if (path.resolve(file) === base && ++reads === 2) JsonFile.save(setting('2.1.3'), base);
        return read(file, readOptions);
      });
      const save = async (): Promise<void> => {
        if (kind === 'catalog') {
          await options.updateGlobalCatalogsAsync({ ...options.globalCatalogs, added: { ms: '1.0.0' } });
        } else {
          options.updateGlobalPatchedDependencies({
            ...options.globalPatchedDependencies,
            added: 'new.patch'
          });
        }
      };
      await expect(save()).rejects.toThrow(/changed/);
      expect(JsonFile.load(filename)).toEqual({ extends: './base.json' });
      expect(JsonFile.load(base)).toEqual(setting('2.1.3'));
    }
  );
});
