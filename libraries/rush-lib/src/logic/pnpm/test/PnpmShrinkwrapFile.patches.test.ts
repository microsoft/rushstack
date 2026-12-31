// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import * as os from 'node:os';

import { PnpmShrinkwrapFile } from '../PnpmShrinkwrapFile';
import { PnpmOptionsConfiguration } from '../PnpmOptionsConfiguration';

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
  });
});
