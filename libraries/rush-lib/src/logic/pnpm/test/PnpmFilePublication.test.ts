// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import fs from 'node:fs';
import * as path from 'node:path';

import { FileSystem, JsonFile } from '@rushstack/node-core-library';

import { PnpmOptionsConfiguration } from '../PnpmOptionsConfiguration';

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
      const edited = '{"minimumReleaseAgeMinutes":5}';
      const fd = fs.openSync(filename, 'r+');
      const link = fs.linkSync;
      jest.spyOn(fs, 'linkSync').mockImplementation((from, to) => {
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
        ).rejects.toThrow(/changed.*rush-pnpm-backup/);
        expect(FileSystem.readFile(`${folder}/.pnpm-config.json.rush-pnpm-backup/original`)).toBe(edited);
      } finally {
        fs.closeSync(fd);
      }
    }
  );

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
