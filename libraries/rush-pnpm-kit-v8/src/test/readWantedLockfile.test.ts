// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import { readWantedLockfile } from '../lockfile/readWantedLockfile';

const LOCKFILE_V6: string = `lockfileVersion: '6.0'

dependencies:
  foo:
    specifier: ^1.0.0
    version: 1.0.0
  '@scope/bar':
    specifier: ^2.0.0
    version: 2.0.0(foo@1.0.0)

devDependencies:
  baz:
    specifier: ^3.0.0
    version: link:../baz

packages:

  /foo@1.0.0:
    resolution: {integrity: sha512-abc}
    dev: false

  /@scope/bar@2.0.0(foo@1.0.0):
    resolution: {integrity: sha512-def}
    dependencies:
      foo: 1.0.0
    dev: false
`;

const LOCKFILE_V6_WITH_MERGE_CONFLICT: string = `lockfileVersion: '6.0'

importers:

  .:
    dependencies:
<<<<<<< HEAD
      foo:
        specifier: ^1.0.0
        version: 1.0.0
=======
      foo:
        specifier: ^1.1.0
        version: 1.1.0
>>>>>>> branch

packages:

<<<<<<< HEAD
  /foo@1.0.0:
    resolution: {integrity: sha512-abc}
    dev: false
=======
  /foo@1.1.0:
    resolution: {integrity: sha512-xyz}
    dev: false
>>>>>>> branch
`;

describe(readWantedLockfile.name, () => {
  let tempFolder: string;

  beforeEach(() => {
    tempFolder = fs.mkdtempSync(path.join(os.tmpdir(), 'rush-pnpm-kit-v8-'));
  });

  afterEach(() => {
    fs.rmSync(tempFolder, { recursive: true, force: true });
  });

  function writeLockfile(content: string): void {
    fs.writeFileSync(path.join(tempFolder, 'pnpm-lock.yaml'), content);
  }

  it('reads a v6 lockfile and reverts the inline specifiers format', async () => {
    writeLockfile(LOCKFILE_V6);
    expect(await readWantedLockfile(tempFolder, { ignoreIncompatible: false })).toEqual({
      lockfileVersion: '6.0',
      importers: {
        '.': {
          specifiers: { foo: '^1.0.0', '@scope/bar': '^2.0.0', baz: '^3.0.0' },
          dependencies: { foo: '1.0.0', '@scope/bar': '2.0.0(foo@1.0.0)' },
          devDependencies: { baz: 'link:../baz' }
        }
      },
      packages: {
        '/foo/1.0.0': { resolution: { integrity: 'sha512-abc' }, dev: false },
        '/@scope/bar/2.0.0(foo@1.0.0)': {
          resolution: { integrity: 'sha512-def' },
          dependencies: { foo: '1.0.0' },
          dev: false
        }
      }
    });
  });

  it('ignores a byte order mark', async () => {
    writeLockfile(`\ufeff${LOCKFILE_V6}`);
    expect((await readWantedLockfile(tempFolder, { ignoreIncompatible: false }))?.lockfileVersion).toEqual(
      '6.0'
    );
  });

  it('merges both sides of a Git merge conflict', async () => {
    writeLockfile(LOCKFILE_V6_WITH_MERGE_CONFLICT);
    expect(await readWantedLockfile(tempFolder, { ignoreIncompatible: false })).toEqual({
      lockfileVersion: '6.0',
      importers: {
        '.': {
          specifiers: { foo: '^1.1.0' },
          dependencies: { foo: '1.1.0' }
        }
      },
      packages: {
        '/foo/1.0.0': { resolution: { integrity: 'sha512-abc' }, dev: false },
        '/foo/1.1.0': { resolution: { integrity: 'sha512-xyz' }, dev: false }
      }
    });
  });

  it('returns null if the lockfile does not exist', async () => {
    expect(await readWantedLockfile(tempFolder, { ignoreIncompatible: false })).toBeNull();
  });

  it('handles a lockfile with an incompatible version', async () => {
    writeLockfile(LOCKFILE_V6);
    expect(
      await readWantedLockfile(tempFolder, { ignoreIncompatible: true, wantedVersions: ['9.0'] })
    ).toBeNull();
    await expect(
      readWantedLockfile(tempFolder, { ignoreIncompatible: false, wantedVersions: ['9.0'] })
    ).rejects.toMatchObject({ code: 'ERR_PNPM_LOCKFILE_BREAKING_CHANGE' });
  });

  it('reports a broken lockfile', async () => {
    writeLockfile("lockfileVersion: '6.0'\n  bad: [\n");
    await expect(readWantedLockfile(tempFolder, { ignoreIncompatible: false })).rejects.toMatchObject({
      code: 'ERR_PNPM_BROKEN_LOCKFILE'
    });
  });
});
