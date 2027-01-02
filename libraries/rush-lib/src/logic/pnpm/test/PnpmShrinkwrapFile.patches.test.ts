// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import { PnpmShrinkwrapFile } from '../PnpmShrinkwrapFile';
import { PnpmOptionsConfiguration } from '../PnpmOptionsConfiguration';
import { getPatchFileHash, getPnpm9PatchHash } from '../RushPnpmSyncState';

describe(PnpmShrinkwrapFile.name, () => {
  describe('hasOutdatedPatches', () => {
    it('cannot check patches that PNPM may take from included settings or hooks', async () => {
      const lockfile: PnpmShrinkwrapFile = await PnpmShrinkwrapFile.loadFromStringAsync(
        "lockfileVersion: '9.0'\nimporters:\n  .: {}\npatchedDependencies:\n  a@1.0.0: abc\n",
        { subspaceHasNoProjects: true }
      );
      const check = (
        pnpmMajor: number,
        include?: unknown,
        settingsMayChange?: boolean
      ): boolean | undefined =>
        lockfile.hasOutdatedPatches(
          os.tmpdir(),
          pnpmMajor,
          PnpmOptionsConfiguration.loadFromJsonObject(
            { pnpmWorkspaceSettings: include ? { include } : undefined },
            os.tmpdir()
          ),
          settingsMayChange === undefined ? undefined : { unknown: settingsMayChange }
        );
      expect(check(12)).toBe(true);
      expect(check(12, { '@scope/config': ['patchedDependencies'] })).toBeUndefined();
      expect(check(12, { './shared.yaml': '*' })).toBeUndefined();
      expect(check(12, { './shared.yaml': ['catalog'] })).toBe(true);
      // Earlier versions ignore the setting.
      expect(check(11, { './shared.yaml': '*' })).toBe(true);
      // For example, an updateConfig hook can add patches.
      expect(check(11, undefined, true)).toBeUndefined();
    });

    describe('lockfile entries', () => {
      let tempFolder: string;

      beforeEach(() => {
        tempFolder = fs.mkdtempSync(path.join(os.tmpdir(), 'rush-lock-patches-'));
        fs.mkdirSync(path.join(tempFolder, 'patches'));
        fs.writeFileSync(path.join(tempFolder, 'patches', 'a.patch'), 'changed\r\n');
      });

      afterEach(() => {
        fs.rmSync(tempFolder, { recursive: true, force: true });
      });

      const check = async (pnpmMajor: number, entry: string): Promise<boolean | undefined> => {
        const lockfile: PnpmShrinkwrapFile = await PnpmShrinkwrapFile.loadFromStringAsync(
          `lockfileVersion: '9.0'\nimporters:\n  .: {}\npatchedDependencies:\n  a@1.0.0:${entry}\n`,
          { subspaceHasNoProjects: true }
        );
        return lockfile.hasOutdatedPatches(
          tempFolder,
          pnpmMajor,
          PnpmOptionsConfiguration.loadFromJsonObject(
            { globalPatchedDependencies: { 'a@1.0.0': 'patches/a.patch' } },
            tempFolder
          )
        );
      };

      const hash: string = getPatchFileHash('changed\n');
      const current: string = `\n    hash: ${hash}\n    path: patches/a.patch`;

      it.each([9, 10])('compares the hash and path that PNPM %s records', async (pnpmMajor) => {
        expect(
          await check(
            pnpmMajor,
            pnpmMajor === 9 ? current.replace(hash, getPnpm9PatchHash('changed\n')) : current
          )
        ).toBe(false);
        expect(await check(pnpmMajor, current.replace(hash, 'f'.repeat(64)))).toBe(true);
        expect(await check(pnpmMajor, current.replace('patches/a.patch', 'patches/b.patch'))).toBe(true);
        expect(await check(pnpmMajor, ` ${hash}`)).toBe(true);
      });

      it.each([11, 12])('accepts the hash alone and the entries of PNPM 10 on PNPM %s', async (pnpmMajor) => {
        expect(await check(pnpmMajor, ` ${hash}`)).toBe(false);
        // PNPM 11 and 12 install from a lockfile that PNPM 10 wrote, and ignore its path.
        expect(await check(pnpmMajor, current)).toBe(false);
        expect(await check(pnpmMajor, current.replace('patches/a.patch', 'old/a.patch'))).toBe(false);
        expect(await check(pnpmMajor, current.replace(hash, 'f'.repeat(64)))).toBe(true);
        expect(await check(pnpmMajor, ` ${'f'.repeat(64)}`)).toBe(true);
      });

      it('names the dependency and the file of a configured patch that does not exist', async () => {
        const file: string = path.join(tempFolder, 'patches', 'a.patch');
        fs.rmSync(file);
        await expect(check(11, ` ${hash}`)).rejects.toThrow(
          `The patch file "${file}" that is configured for "a@1.0.0" does not exist.`
        );
      });
    });
  });
});
