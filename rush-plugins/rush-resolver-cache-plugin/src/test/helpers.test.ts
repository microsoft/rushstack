// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import { createBase32Hash, createShortSha256Hash } from '../pnpm/depPath/hash';
import { depPathToFilename as depPathToFilenameV8 } from '../pnpm/depPath/v8';
import { createDepPathToFilenameV9 } from '../pnpm/depPath/v9';
import { createDepPathToFilenameV10 } from '../pnpm/depPath/v10';
import { createDepPathToFilenameCandidatesV11, createDepPathToFilenameV11 } from '../pnpm/depPath/v11';
import { createDepPathToFilenameCandidatesV12, createDepPathToFilenameV12 } from '../pnpm/depPath/v12';
import {
  getDescriptionFileRootFromKey,
  extractNameAndVersionFromKey,
  resolveDependencyKey
} from '../helpers';
import { helpers as v8Helpers } from '../pnpm/v8';
import { createHelpers as createV9Helpers } from '../pnpm/v9';
import { createHelpers as createV10Helpers } from '../pnpm/v10';
import {
  getPnpmVersionHelpersAsync,
  type IPnpmVersionHelpers,
  withVirtualStoreFolderNames
} from '../pnpm/pnpmVersionHelpers';
import { getStoreIndexPath as getV3StoreIndexPath } from '../pnpm/store/v3';
import { getStoreIndexPath as getV10StoreIndexPath } from '../pnpm/store/v10';
import type { IResolverContext } from '../types';

const depPathToFilenameV9: (depPath: string) => string = createDepPathToFilenameV9(120);
const depPathToFilenameV10: (depPath: string) => string = createDepPathToFilenameV10(120);
const v9Helpers: IPnpmVersionHelpers = createV9Helpers(120);
const v10Helpers: IPnpmVersionHelpers = createV10Helpers(120);

describe(createBase32Hash.name, () => {
  it('hashes', () => {
    for (const input of ['a', 'abracadabra', '(eslint@8.57.0)(typescript@5.4.5)']) {
      expect(createBase32Hash(input)).toMatchSnapshot(input);
    }
  });
});

describe(createShortSha256Hash.name, () => {
  it('hashes', () => {
    for (const input of ['a', 'abracadabra', '(eslint@8.57.0)(typescript@5.4.5)']) {
      expect(createShortSha256Hash(input)).toMatchSnapshot(input);
    }
  });
});

describe('depPathToFilename', () => {
  it('formats v6 keys (leading /) with pnpm 8 hashing', () => {
    for (const input of [
      '/autoprefixer@9.8.8',
      '/autoprefixer@10.4.18(postcss@8.4.36)',
      '/react-transition-group@4.4.5(react-dom@17.0.2)(react@17.0.2)',
      '/@some/package@1.2.3(@azure/msal-browser@2.28.1)(@azure/msal-common@6.4.0)(@fluentui/merge-styles@8.6.2)(@fluentui/react@8.117.5)(@fluentui/theme@2.6.45)(@fluentui/utilities@8.15.2)(chart.js@2.9.4)(lodash@4.17.21)(moment@2.29.4)(prop-types@15.8.1)(react-dnd-html5-backend@14.1.0)(react-dnd@14.0.5)(react-dom@17.0.1)(react-intersection-observer@8.34.0)(react@17.0.1)',
      '/@storybook/core@6.5.15(@storybook/builder-webpack5@6.5.15)(@storybook/manager-webpack5@6.5.15)(eslint@8.57.0)(react-dom@17.0.1)(react@17.0.1)(typescript@5.3.3)(webpack@5.88.1)',
      '/@typescript-eslint/utils@6.19.1(eslint@7.7.0)(typescript@5.4.2)',
      'file:../../../rigs/local-node-rig',
      'file:../../../libraries/ts-command-line(@types/node@18.17.15)'
    ]) {
      expect(depPathToFilenameV8(input)).toMatchSnapshot(input);
    }
  });

  it('formats v9 keys (no leading /) with pnpm 10 hashing', () => {
    for (const input of [
      'autoprefixer@9.8.8',
      'autoprefixer@10.4.18(postcss@8.4.36)',
      '@some/package@1.2.3(@azure/msal-browser@2.28.1)(@azure/msal-common@6.4.0)',
      '@typescript-eslint/utils@6.19.1(eslint@7.7.0)(typescript@5.4.2)',
      '@fluentui/react-migration-v8-v9@9.9.7(@types/react-dom@17.0.17)(@types/react@17.0.45)(react-dom@17.0.1)(react@17.0.1)'
    ]) {
      expect(depPathToFilenameV10(input)).toMatchSnapshot(input);
    }
  });

  it('formats v9 keys (no leading /) with pnpm 9 hashing (same as v8)', () => {
    for (const input of [
      'autoprefixer@9.8.8',
      'autoprefixer@10.4.18(postcss@8.4.36)',
      '@some/package@1.2.3(@azure/msal-browser@2.28.1)(@azure/msal-common@6.4.0)',
      '@typescript-eslint/utils@6.19.1(eslint@7.7.0)(typescript@5.4.2)'
    ]) {
      // pnpm 9 uses identical dep-path hashing and filename logic as pnpm 8 (MD5 base32)
      expect(depPathToFilenameV9(input)).toMatchSnapshot(input);
    }
  });

  it('matches the depPathToFilename tests of pnpm 11', () => {
    // From https://github.com/pnpm/pnpm/blob/v11.29.0/pnpm11/deps/path/test/index.ts
    const depPathToFilenameV11: (depPath: string) => string = createDepPathToFilenameV11(120);
    expect(depPathToFilenameV11('/foo@1.0.0')).toBe('foo@1.0.0');
    expect(depPathToFilenameV11('/@foo/bar@1.0.0')).toBe('@foo+bar@1.0.0');
    expect(depPathToFilenameV11('github.com/something/foo/0000?v=1')).toBe(
      'github.com+something+foo+0000+v=1'
    );
    expect(depPathToFilenameV11('\\//:*?"<>|')).toBe('++++++++++');
    expect(depPathToFilenameV11('/foo@1.0.0(react@16.0.0)(react-dom@16.0.0)')).toBe(
      'foo@1.0.0_react@16.0.0_react-dom@16.0.0'
    );
    expect(depPathToFilenameV11('/foo@1.0.0(react@16.0.0(react-dom@1.0.0))(react-dom@16.0.0)')).toBe(
      'foo@1.0.0_react@16.0.0_react-dom@1.0.0__react-dom@16.0.0'
    );
    expect(depPathToFilenameV11('file:test/foo-1.0.0.tgz_foo@2.0.0')).toBe(
      'file+test+foo-1.0.0.tgz_foo@2.0.0'
    );
    expect(depPathToFilenameV11('abcd/'.repeat(200))).toBe(
      'abcd+abcd+abcd+abcd+abcd+abcd+abcd+abcd+abcd+abcd+abcd+abcd+abcd+abcd+abcd+abcd+abcd+ab_e7c10c3598ebbc0ca640b6524c68e602'
    );
    expect(depPathToFilenameV11('/JSONSteam@1.0.0')).toBe('JSONSteam@1.0.0_533d3b11e9111b7a24f914844c021ddf');
    expect(depPathToFilenameV11('foo@git+https://github.com/something/foo')).toBe(
      'foo@git+https+++github.com+something+foo'
    );
    expect(depPathToFilenameV11('foo@git+https://github.com/something/foo#1234')).toBe(
      'foo@git+https+++github.com+something+foo+1234_b1a78add6ab51a177ff8780d0f64b41d'
    );
    expect(
      depPathToFilenameV11('foo@https://codeload.github.com/something/foo/tar.gz/1234#path:packages/foo')
    ).toBe(
      'foo@https+++codeload.github.com+something+foo+tar.gz+1234+path+packages+foo_160b2e15ba002509e0f467796aa2dfd1'
    );
    // Trailing dots and spaces
    expect(depPathToFilenameV11('parent-pkg@file:..')).toBe(
      'parent-pkg@file+++_3cf6176c884f1541b42906b711973e2d'
    );
    expect(depPathToFilenameV11('pkg@file:../project-2')).toBe('pkg@file+..+project-2');
  });

  it('matches the dep_path_to_filename tests of pnpm 12', () => {
    // From https://github.com/pnpm/pnpm/blob/6eac10121b/pnpm/crates/deps-path/src/dep_path_to_filename/tests.rs
    const depPathToFilenameV12: (depPath: string) => string = createDepPathToFilenameV12(120);
    for (const [depPath, expected] of [
      ['foo@1.0.0', 'foo@1.0.0'],
      ['@scope/foo@1.0.0', '@scope+foo@1.0.0'],
      ['foo@1.0.0(bar@2.0.0)(baz@3.0.0)', 'foo@1.0.0_bar@2.0.0_baz@3.0.0'],
      ['file:packages/foo', 'file+packages+foo'],
      ['file:Pkg', 'file+Pkg'],
      [
        'eslint-plugin-testing-library@7.7.0(eslint@9.35.0(jiti@2.6.1))(typescript@6.0.3)',
        'eslint-plugin-testing-library@7.7.0_eslint@9.35.0_jiti@2.6.1__typescript@6.0.3'
      ],
      ['parent-pkg@file:..', 'parent-pkg@file+++_3cf6176c884f1541b42906b711973e2d'],
      ['pkg@file:.', 'pkg@file++_f8a4bd4027dd0dda71549ddff4eb2bbb'],
      ['pkg@file:../dir ', 'pkg@file+..+dir+_58ccd8dce4811ac686d72920d5724090'],
      ['foo@1.0.0(pkg@file:..)', 'foo@1.0.0_pkg@file+++_532b5e0801878347427004a15da818ef'],
      ['pkg@file:../project-2', 'pkg@file+..+project-2'],
      ['parent-pkg@file:++', 'parent-pkg@file+++_533e2d775a8ebec1166dcc5f3df4de30'],
      [
        'pkg@https://registry.example.com/objects/trusted/package.tgz',
        'pkg@https+++registry.example.com+objects+trusted+package.tgz'
      ],
      [
        'pkg@https://registry.example.com/objects/trusted+package.tgz',
        'pkg@https+++registry.example.com+objects+trusted+package.tgz_5b1382866f68e516badc06db3d605b81'
      ],
      [
        'pkg@https://registry.example.com/objects/trusted:package.tgz',
        'pkg@https+++registry.example.com+objects+trusted+package.tgz_1536617e57923d7a634ea5063d52d423'
      ],
      [
        'pkg@https://registry.example.com/objects/trusted#package.tgz',
        'pkg@https+++registry.example.com+objects+trusted+package.tgz_30421c24d7ece624b64805feea2d87f4'
      ],
      ['foo@git+https://github.com/something/foo', 'foo@git+https+++github.com+something+foo'],
      [
        'foo@git+https://github.com/something/foo#1234',
        'foo@git+https+++github.com+something+foo+1234_b1a78add6ab51a177ff8780d0f64b41d'
      ],
      ['foo@1.0.0+build.5', 'foo@1.0.0+build.5'],
      ['esbuild@0.0.0-dev+abc(foo@1.0.0)', 'esbuild@0.0.0-dev+abc_foo@1.0.0'],
      ['foo@work:1.0.0+build', 'foo@work+1.0.0+build'],
      ['ä@1.0.0', 'ä@1.0.0'],
      ['@ä/ü@1.0.0', '@ä+ü@1.0.0'],
      [
        'ä@https://example.invalid/a+b.tgz',
        'ä@https+++example.invalid+a+b.tgz_1e2b5d665e065394578a5d949b14cddc'
      ],
      ['pkg@https://example.com/a_b.tgz', 'pkg@https+++example.com+a_b.tgz'],
      ['foo@file:packages/foo(react@18.0.0)', 'foo@file+packages+foo_react@18.0.0']
    ]) {
      expect(depPathToFilenameV12(depPath)).toBe(expected);
    }

    const uppercase: string = depPathToFilenameV12('FOO@1.0.0');
    expect(uppercase).toMatch(/^FOO@1\.0\.0_[0-9a-f]{32}$/);

    // A URL whose escaped name looks like a hash suffix, or that has a peer suffix, is hashed
    expect(depPathToFilenameV12('pkg@https://example.com/a(b.tgz')).not.toBe(
      depPathToFilenameV12('pkg@https://example.com/a_b.tgz')
    );
    expect(depPathToFilenameV12('pkg@https://example.com/a.tgz(peer@1.0.0)')).not.toBe(
      depPathToFilenameV12('pkg@https://example.com/a.tgz_peer@1.0.0')
    );

    const depPathToFilenameV12Short: (depPath: string) => string = createDepPathToFilenameV12(40);
    expect(depPathToFilenameV12Short('pkg@https://registry.example.com/objects/trusted+package.tgz')).toBe(
      'pkg@htt_5b1382866f68e516badc06db3d605b81'
    );
    expect(depPathToFilenameV12Short('pkg@https://registry.example.com/objects/trusted/package.tgz')).toBe(
      'pkg@htt_db0178b93a3dc73ecc84ba68ab60a4ab'
    );
  });

  it('names the folders of registry packages the same way in pnpm 10, 11, and 12', () => {
    for (const virtualStoreDirMaxLength of [120, 60]) {
      const v10: (depPath: string) => string = createDepPathToFilenameV10(virtualStoreDirMaxLength);
      const v11: (depPath: string) => string = createDepPathToFilenameV11(virtualStoreDirMaxLength);
      const v12: (depPath: string) => string = createDepPathToFilenameV12(virtualStoreDirMaxLength);
      for (const depPath of [
        'autoprefixer@10.4.18(postcss@8.4.36)',
        '@typescript-eslint/utils@6.19.1(eslint@7.7.0)(typescript@5.4.2)',
        '@fluentui/react-migration-v8-v9@9.9.7(@types/react-dom@17.0.17)(@types/react@17.0.45)(react-dom@17.0.1)(react@17.0.1)',
        'JSONStream@1.3.5',
        'file:../../../libraries/ts-command-line(@types/node@18.17.15)'
      ]) {
        expect(v11(depPath)).toBe(v10(depPath));
        expect(v12(depPath)).toBe(v10(depPath));
      }
    }
  });
});

describe('virtualStoreDirMaxLength', () => {
  const depPath: string =
    '@typescript-eslint/eslint-plugin@8.46.0(@typescript-eslint/parser@8.46.0(eslint@9.37.0)(typescript@5.8.2))(eslint@9.37.0)(typescript@5.8.2)';

  it('shortens long names to the maximum length', () => {
    expect(createDepPathToFilenameV9(60)(depPath)).toHaveLength(60);
    expect(createDepPathToFilenameV10(60)(depPath)).toHaveLength(60);
    expect(createDepPathToFilenameV11(60)(depPath)).toHaveLength(60);
    expect(createDepPathToFilenameV12(60)(depPath)).toHaveLength(60);
    expect(createDepPathToFilenameV10(120)(depPath)).toHaveLength(120);
  });

  it('does not change short names', () => {
    expect(createDepPathToFilenameV9(60)('autoprefixer@9.8.8')).toBe('autoprefixer@9.8.8');
    expect(createDepPathToFilenameV10(60)('autoprefixer@9.8.8')).toBe('autoprefixer@9.8.8');
    expect(createDepPathToFilenameV12(60)('autoprefixer@9.8.8')).toBe('autoprefixer@9.8.8');
  });
});

describe(withVirtualStoreFolderNames.name, () => {
  it('uses the installed PNPM 8 spelling for hosted tarball filenames containing @', async () => {
    const helpers: IPnpmVersionHelpers = await getPnpmVersionHelpersAsync(8, { pnpmVersion: '8.14.0' });
    const key: string = '@host/pkg/foo@1.tgz(react@18.3.1)';
    const fresh: string = '@host+pkg@foo@1.tgz_react@18.3.1';
    const frozen: string = '@host+pkg+foo@1.tgz_react@18.3.1';
    for (const folder of [fresh, frozen]) {
      expect(withVirtualStoreFolderNames(helpers, new Set([folder])).depPathToFilename(key)).toBe(folder);
    }
    expect(withVirtualStoreFolderNames(helpers, new Set([fresh, frozen])).depPathToFilename(key)).toBe(
      frozen
    );
  });

  it('does not replace the exact release name with a colliding historical candidate', async () => {
    const helpers: IPnpmVersionHelpers = await getPnpmVersionHelpersAsync(12, { pnpmVersion: '12.25.0' });
    const depPath: string = 'foo@https://example.test/a+b.tgz';
    const collidingFolder: string = 'foo@https+++example.test+a+b.tgz';
    expect(helpers.getDepPathToFilenameCandidates).toBeUndefined();
    expect(withVirtualStoreFolderNames(helpers, new Set([collidingFolder])).depPathToFilename(depPath)).toBe(
      'foo@https+++example.test+a+b.tgz_363dbe2ba4ec87ee6db09a3b21c56927'
    );
  });

  it('picks the folder name that a different release of the pnpm major version used', async () => {
    const helpers: IPnpmVersionHelpers = await getPnpmVersionHelpersAsync(12);
    const depPath: string = 'foo@git+https://github.com/something/foo#1234';
    // Older pnpm 12 releases did not hash this name
    const unhashed: string = 'foo@git+https+++github.com+something+foo+1234';
    expect(helpers.depPathToFilename(depPath)).not.toBe(unhashed);
    expect(createDepPathToFilenameCandidatesV12(120)(depPath)).toContain(unhashed);

    const withFolders: IPnpmVersionHelpers = withVirtualStoreFolderNames(helpers, new Set([unhashed]));
    expect(withFolders.depPathToFilename(depPath)).toBe(unhashed);
    expect(withFolders.depPathToFilename('autoprefixer@9.8.8')).toBe('autoprefixer@9.8.8');
  });

  it('prefers the name used by the latest release', async () => {
    const helpers: IPnpmVersionHelpers = await getPnpmVersionHelpersAsync(11);
    const depPath: string = 'foo@git+https://github.com/something/foo#1234';
    const hashed: string = helpers.depPathToFilename(depPath);
    const candidates: string[] = createDepPathToFilenameCandidatesV11(120)(depPath);
    expect(candidates).toContain(hashed);

    const withFolders: IPnpmVersionHelpers = withVirtualStoreFolderNames(helpers, new Set(candidates));
    expect(withFolders.depPathToFilename(depPath)).toBe(hashed);
    // Uses the expected name if no folder matches
    expect(withVirtualStoreFolderNames(helpers, new Set()).depPathToFilename(depPath)).toBe(hashed);
  });

  it('does not change the helpers of pnpm versions whose releases agree', async () => {
    const helpers: IPnpmVersionHelpers = await getPnpmVersionHelpersAsync(10);
    expect(withVirtualStoreFolderNames(helpers, new Set())).toBe(helpers);
  });
});

describe(getDescriptionFileRootFromKey.name, () => {
  it('parses v6 keys (leading /)', () => {
    const lockfileRoot: string = '/$';
    for (const { key, name } of [
      { key: '/autoprefixer@9.8.8' },
      { key: '/autoprefixer@10.4.18(postcss@8.4.36)' },
      { key: '/react-transition-group@4.4.5(react-dom@17.0.2)(react@17.0.2)' },
      {
        key: '/@some/package@1.2.3(@azure/msal-browser@2.28.1)(@azure/msal-common@6.4.0)(@fluentui/merge-styles@8.6.2)(@fluentui/react@8.117.5)(@fluentui/theme@2.6.45)(@fluentui/utilities@8.15.2)(chart.js@2.9.4)(lodash@4.17.21)(moment@2.29.4)(prop-types@15.8.1)(react-dnd-html5-backend@14.1.0)(react-dnd@14.0.5)(react-dom@17.0.1)(react-intersection-observer@8.34.0)(react@17.0.1)'
      },
      {
        key: '/@storybook/core@6.5.15(@storybook/builder-webpack5@6.5.15)(@storybook/manager-webpack5@6.5.15)(eslint@8.57.0)(react-dom@17.0.1)(react@17.0.1)(typescript@5.3.3)(webpack@5.88.1)'
      },
      { key: '/@typescript-eslint/utils@6.19.1(eslint@7.7.0)(typescript@5.4.2)' },
      { key: 'file:../../../rigs/local-node-rig', name: 'local-node-rig' },
      {
        key: 'file:../../../libraries/ts-command-line(@types/node@18.17.15)',
        name: '@rushstack/ts-command-line'
      }
    ]) {
      expect(getDescriptionFileRootFromKey(lockfileRoot, key, depPathToFilenameV8, name)).toMatchSnapshot(
        `"${key}",${name || ''}`
      );
    }
  });

  it('parses v9 keys (no leading /)', () => {
    const lockfileRoot: string = '/$';
    for (const { key, name } of [
      { key: 'autoprefixer@9.8.8' },
      { key: 'autoprefixer@10.4.18(postcss@8.4.36)' },
      { key: 'react-transition-group@4.4.5(react-dom@17.0.2)(react@17.0.2)' },
      {
        key: '@some/package@1.2.3(@azure/msal-browser@2.28.1)(@azure/msal-common@6.4.0)'
      },
      { key: '@typescript-eslint/utils@6.19.1(eslint@7.7.0)(typescript@5.4.2)' },
      { key: 'file:../../../rigs/local-node-rig', name: 'local-node-rig' },
      {
        key: 'file:../../../libraries/ts-command-line(@types/node@18.17.15)',
        name: '@rushstack/ts-command-line'
      }
    ]) {
      expect(getDescriptionFileRootFromKey(lockfileRoot, key, depPathToFilenameV10, name)).toMatchSnapshot(
        `"${key}",${name || ''}`
      );
    }
  });
});

describe(extractNameAndVersionFromKey.name, () => {
  it('extracts name and version from v6 keys (leading /)', () => {
    expect(extractNameAndVersionFromKey('/autoprefixer@9.8.8')).toEqual({
      name: 'autoprefixer',
      version: '9.8.8'
    });
    expect(extractNameAndVersionFromKey('/autoprefixer@10.4.18(postcss@8.4.36)')).toEqual({
      name: 'autoprefixer',
      version: '10.4.18'
    });
    expect(extractNameAndVersionFromKey('/@some/package@1.2.3(@azure/msal-browser@2.28.1)')).toEqual({
      name: '@some/package',
      version: '1.2.3'
    });
    expect(
      extractNameAndVersionFromKey('/@typescript-eslint/utils@6.19.1(eslint@7.7.0)(typescript@5.4.2)')
    ).toEqual({
      name: '@typescript-eslint/utils',
      version: '6.19.1'
    });
  });

  it('extracts name and version from v9 keys (no leading /)', () => {
    expect(extractNameAndVersionFromKey('autoprefixer@9.8.8')).toEqual({
      name: 'autoprefixer',
      version: '9.8.8'
    });
    expect(extractNameAndVersionFromKey('autoprefixer@10.4.18(postcss@8.4.36)')).toEqual({
      name: 'autoprefixer',
      version: '10.4.18'
    });
    expect(extractNameAndVersionFromKey('@some/package@1.2.3(@azure/msal-browser@2.28.1)')).toEqual({
      name: '@some/package',
      version: '1.2.3'
    });
    expect(
      extractNameAndVersionFromKey('@typescript-eslint/utils@6.19.1(eslint@7.7.0)(typescript@5.4.2)')
    ).toEqual({
      name: '@typescript-eslint/utils',
      version: '6.19.1'
    });
  });

  it('preserves parentheses in file locators when removing peer and patch suffixes', () => {
    for (const version of ['file:../../pkg(test).tgz', 'file:../../lib(test)/']) {
      for (const suffix of ['', '(patch_hash=abc)(react-dom@18.3.0(react@18.3.0))(react@18.3.0)']) {
        expect(extractNameAndVersionFromKey(`example@${version}${suffix}`)).toEqual({
          name: 'example',
          version
        });
      }
    }
  });

  it('returns undefined for file: keys', () => {
    expect(extractNameAndVersionFromKey('file:../../../rigs/local-node-rig')).toBeUndefined();
    expect(
      extractNameAndVersionFromKey('file:../../../libraries/ts-command-line(@types/node@18.17.15)')
    ).toBeUndefined();
  });
});

describe('buildDependencyKey', () => {
  it('pnpm 8 prefixes with /', () => {
    expect(v8Helpers.buildDependencyKey('autoprefixer', '9.8.8')).toBe('/autoprefixer@9.8.8');
    expect(v8Helpers.buildDependencyKey('@scope/pkg', '1.0.0')).toBe('/@scope/pkg@1.0.0');
  });

  it('pnpm 9 does not prefix with /', () => {
    expect(v9Helpers.buildDependencyKey('autoprefixer', '9.8.8')).toBe('autoprefixer@9.8.8');
    expect(v9Helpers.buildDependencyKey('@scope/pkg', '1.0.0')).toBe('@scope/pkg@1.0.0');
  });

  it('pnpm 10 does not prefix with /', () => {
    expect(v10Helpers.buildDependencyKey('autoprefixer', '9.8.8')).toBe('autoprefixer@9.8.8');
    expect(v10Helpers.buildDependencyKey('@scope/pkg', '1.0.0')).toBe('@scope/pkg@1.0.0');
  });
});

describe('getStoreIndexPath', () => {
  const makeContext: (name: string, version?: string) => IResolverContext = (name, version) => ({
    descriptionFileRoot: '/test',
    descriptionFileHash: undefined,
    name,
    version,
    deps: new Map(),
    isProject: false,
    ordinal: 0
  });

  it('pnpm 8 and 9 use the files/ layout of the v3 store', () => {
    expect(v8Helpers.storeVersionFolderName).toBe('v3');
    expect(v9Helpers.storeVersionFolderName).toBe('v3');
    const result: string = getV3StoreIndexPath('/store/v3', 'abcdef1234567890');
    expect(result).toBe('/store/v3/files/ab/cdef1234567890-index.json');
  });

  it('pnpm 10 uses the index/ layout of the v10 store with name@version suffix', () => {
    expect(v10Helpers.storeVersionFolderName).toBe('v10');
    const result: string = getV10StoreIndexPath(
      '/store/v10',
      makeContext('autoprefixer', '9.8.8'),
      'abcdef1234567890abcdef1234567890abcdef1234567890abcdef1234567890abcdef1234567890'
    );
    // hash is truncated to 64 chars, then split at 2 chars
    expect(result).toBe(
      '/store/v10/index/ab/cdef1234567890abcdef1234567890abcdef1234567890abcdef1234567890-autoprefixer@9.8.8.json'
    );
  });

  it('pnpm 10 replaces / with + in scoped package names', () => {
    const result: string = getV10StoreIndexPath(
      '/store/v10',
      makeContext('@scope/pkg', '1.0.0'),
      'aabbccddeeff00112233445566778899aabbccddeeff00112233445566778899'
    );
    expect(result).toBe(
      '/store/v10/index/aa/bbccddeeff00112233445566778899aabbccddeeff00112233445566778899-@scope+pkg@1.0.0.json'
    );
  });
});

describe(getPnpmVersionHelpersAsync.name, () => {
  it('uses the folder naming rules of the exact pnpm release', async () => {
    // See the tagged pnpm dependency-path implementations at each release boundary.
    for (const [pnpmVersion, depPath, expected] of [
      ['11.27.1', 'parent-pkg@file:..', 'parent-pkg@file+..'],
      ['11.28.0', 'parent-pkg@file:..', 'parent-pkg@file+++_3cf6176c884f1541b42906b711973e2d'],
      ['11.28.4', 'foo@https://example.test/a+b.tgz', 'foo@https+++example.test+a+b.tgz'],
      [
        '11.28.5',
        'foo@https://example.test/a+b.tgz',
        'foo@https+++example.test+a+b.tgz_363dbe2ba4ec87ee6db09a3b21c56927'
      ],
      ['12.6.0', 'parent-pkg@file:..', 'parent-pkg@file+..'],
      ['12.7.0', 'parent-pkg@file:..', 'parent-pkg@file+++_3cf6176c884f1541b42906b711973e2d'],
      ['12.8.2', 'parent-pkg@file:..', 'parent-pkg@file+++_3cf6176c884f1541b42906b711973e2d'],
      ['12.9.1', 'foo@https://example.test/a+b.tgz', 'foo@https+++example.test+a+b.tgz'],
      [
        '12.10.0',
        'foo@https://example.test/a+b.tgz',
        'foo@https+++example.test+a+b.tgz_363dbe2ba4ec87ee6db09a3b21c56927'
      ],
      ['12.23.0', 'pkg@file:dir(foo)/pkg', 'pkg@file+dir_foo_+pkg'],
      ['12.24.0', 'pkg@file:dir(foo)/pkg', 'pkg@file+dir_foo_+pkg_7fa6f55a45b30ac4fe51393e090bd5ba'],
      ['12.24.0', 'pkg@https://example.com/a.tgz(peer@1.0.0)', 'pkg@https+++example.com+a.tgz_peer@1.0.0'],
      [
        '12.25.0',
        'pkg@https://example.com/a.tgz(peer@1.0.0)',
        'pkg@https+++example.com+a.tgz_peer@1.0.0_23c6dbe6b11a70e2fa60c0cba4807fef'
      ]
    ]) {
      const major: 11 | 12 = pnpmVersion.startsWith('11.') ? 11 : 12;
      const helpers: IPnpmVersionHelpers = await getPnpmVersionHelpersAsync(major, { pnpmVersion });
      expect(helpers.depPathToFilename(depPath)).toBe(expected);
    }
  });

  it('uses the registry-prefix rules and semver parser of each release', async () => {
    for (const [pnpmVersion, depPath, expected] of [
      ['11.29.0', 'pkg@pkg:1.0.0+build', 'pkg@pkg+1.0.0+build'],
      ['11.29.0', 'pkg@work:v1.0.0+build', 'pkg@work+v1.0.0+build'],
      ['11.29.0', 'pkg@work:=1.0.0+build', 'pkg@work+=1.0.0+build_b0a06f013081f26f257bfa988d8b0337'],
      [
        '11.29.0',
        'pkg@work:9007199254740992.0.0+build',
        'pkg@work+9007199254740992.0.0+build_1db9a95b2a258128a8c20f87755d0979'
      ],
      ['12.12.0', 'pkg@tool:1.0.0+build', 'pkg@tool+1.0.0+build'],
      ['12.12.1', 'pkg@tool:1.0.0+build', 'pkg@tool+1.0.0+build_1c06184b9f5fd977e725cd337f618f4d'],
      ['12.25.1', 'pkg@aqua:1.0.0+build', 'pkg@aqua+1.0.0+build'],
      ['12.26.0', 'pkg@aqua:1.0.0+build', 'pkg@aqua+1.0.0+build_e5cbec8b691b3ef847ac805b9ea5149c'],
      ['12.26.0', 'pkg@gh-release:1.0.0+build', 'pkg@gh-release+1.0.0+build'],
      [
        '12.27.0',
        'pkg@gh-release:1.0.0+build',
        'pkg@gh-release+1.0.0+build_3251b0f29c39be92a9be7e77874e4815'
      ],
      ['12.25.0', 'pkg@work:v1.0.0+build', 'pkg@work+v1.0.0+build_ddb1bd315d4b45c7db30fc0a17367f0f'],
      [
        '12.25.0',
        'pkg@work:18446744073709551616.0.0+build',
        'pkg@work+18446744073709551616.0.0+build_7549b8b1343f6e636fd5c3043389c1c1'
      ]
    ]) {
      const major: 11 | 12 = pnpmVersion.startsWith('11.') ? 11 : 12;
      const helpers: IPnpmVersionHelpers = await getPnpmVersionHelpersAsync(major, { pnpmVersion });
      expect(helpers.depPathToFilename(depPath)).toBe(expected);
    }
  });

  it('uses UTF-8 byte lengths for pnpm 12 and UTF-16 lengths for pnpm 11', async () => {
    const depPath: string = `foo@https://example.test/${'路径'.repeat(5)}.tgz`;
    const pnpm11: IPnpmVersionHelpers = await getPnpmVersionHelpersAsync(11, {
      pnpmVersion: '11.19.0',
      virtualStoreDirMaxLength: 50
    });
    expect(pnpm11.depPathToFilename(depPath)).toBe(`foo@https+++example.test+${'路径'.repeat(5)}.tgz`);
    for (const pnpmVersion of ['12.8.2', '12.24.0']) {
      const helpers: IPnpmVersionHelpers = await getPnpmVersionHelpersAsync(12, {
        pnpmVersion,
        virtualStoreDirMaxLength: 50
      });
      expect(helpers.depPathToFilename(depPath)).toBe('foo@https+++examp_8fbd48705d80bccfe451192b3ee5e80f');
    }
  });

  it('rejects invalid, mismatched and prerelease full versions', async () => {
    await expect(getPnpmVersionHelpersAsync(12, { pnpmVersion: '11.29.0' })).rejects.toThrow(
      'Invalid pnpm version'
    );
    await expect(getPnpmVersionHelpersAsync(12, { pnpmVersion: '12.25' })).rejects.toThrow(
      'Invalid pnpm version'
    );
    await expect(getPnpmVersionHelpersAsync(12, { pnpmVersion: '12.25.0-rc.1' })).rejects.toThrow(
      'Unsupported pnpm prerelease'
    );
  });

  it('returns helpers for pnpm 8 through 12', async () => {
    const h8: IPnpmVersionHelpers = await getPnpmVersionHelpersAsync(8);
    const h9: IPnpmVersionHelpers = await getPnpmVersionHelpersAsync(9);
    const h10: IPnpmVersionHelpers = await getPnpmVersionHelpersAsync(10);
    const h11: IPnpmVersionHelpers = await getPnpmVersionHelpersAsync(11);
    const h12: IPnpmVersionHelpers = await getPnpmVersionHelpersAsync(12);
    // v8 keys have leading /
    expect(h8.buildDependencyKey('foo', '1.0.0')).toBe('/foo@1.0.0');
    // v9 keys have no leading /
    for (const helpers of [h9, h10, h11, h12]) {
      expect(helpers.buildDependencyKey('foo', '1.0.0')).toBe('foo@1.0.0');
    }
    expect([h8, h9, h10, h11, h12].map((helpers) => helpers.storeVersionFolderName)).toEqual([
      'v3',
      'v3',
      'v10',
      'v11',
      'v11'
    ]);
  });

  it('uses virtualStoreDirMaxLength', async () => {
    const depPath: string = '@typescript-eslint/utils@6.19.1(eslint@7.7.0)(typescript@5.4.2)';
    const h10: IPnpmVersionHelpers = await getPnpmVersionHelpersAsync(10, { virtualStoreDirMaxLength: 60 });
    expect(h10.depPathToFilename(depPath)).toBe(createDepPathToFilenameV10(60)(depPath));
    // pnpm 8 always uses 120
    const h8: IPnpmVersionHelpers = await getPnpmVersionHelpersAsync(8, { virtualStoreDirMaxLength: 60 });
    expect(h8.depPathToFilename(`/${depPath}`)).toBe(depPathToFilenameV8(`/${depPath}`));
  });

  it('throws for unsupported version', async () => {
    await expect(getPnpmVersionHelpersAsync(7 as never)).rejects.toThrow('Unsupported pnpm major version');
    await expect(getPnpmVersionHelpersAsync(13 as never)).rejects.toThrow('Unsupported pnpm major version');
  });
});

describe(resolveDependencyKey.name, () => {
  const lockfileFolder: string = '/$root';

  const makeProjectContext: () => IResolverContext = () => ({
    descriptionFileRoot: '/$root/../../../projects/my-app',
    descriptionFileHash: undefined,
    name: 'my-app',
    isProject: true,
    deps: new Map(),
    ordinal: 0
  });

  const makePackageContext: () => IResolverContext = () => ({
    descriptionFileRoot: '/$root/node_modules/.pnpm/foo@1.0.0/node_modules/foo',
    descriptionFileHash: undefined,
    name: 'foo',
    isProject: false,
    deps: new Map(),
    ordinal: 0
  });

  it('resolves link: specifier for project context', () => {
    const specifier: string = 'link:../bar';
    const result: string = resolveDependencyKey(
      lockfileFolder,
      'bar',
      specifier,
      makeProjectContext(),
      v9Helpers
    );
    // path.posix.join resolves the relative segments
    expect(result).toBe('/projects/bar');
  });

  it('resolves link: specifier for non-project context', () => {
    const specifier: string = 'link:../bar';
    const result: string = resolveDependencyKey(
      lockfileFolder,
      'bar',
      specifier,
      makePackageContext(),
      v9Helpers
    );
    // path.posix.join resolves the relative path
    expect(result).toBe('/bar');
  });

  it('resolves a package-root link relative to the declaring package', () => {
    const context: IResolverContext = makePackageContext();
    expect(
      resolveDependencyKey(lockfileFolder, 'child', 'link:<root>/typings/child', context, v9Helpers)
    ).toBe(`${context.descriptionFileRoot}/typings/child`);
  });

  it.each(['../outside', '/absolute', 'foo/../outside', 'foo\\bar', 'C:/outside', ''])(
    'rejects an invalid package-root link target %s',
    (target) => {
      expect(() =>
        resolveDependencyKey(
          lockfileFolder,
          'child',
          `link:<root>/${target}`,
          makePackageContext(),
          v9Helpers
        )
      ).toThrow('Invalid package-root link');
    }
  );

  it('resolves file: specifier', () => {
    const specifier: string = 'file:../../../rigs/local-node-rig';
    const result: string = resolveDependencyKey(
      lockfileFolder,
      'my-rig',
      specifier,
      makeProjectContext(),
      v9Helpers
    );
    expect(result).toContain('node_modules/.pnpm/');
    expect(result).toContain('/node_modules/my-rig');
  });

  it('resolves file: specifier using canonical dependency key shape', () => {
    const specifier: string =
      'file:../../a/b/c/my-local-package-1.0.0.tgz(react-dom@17.0.1(react@17.0.1))(react@17.0.1)';
    const result: string = resolveDependencyKey(
      lockfileFolder,
      'my-local-package',
      specifier,
      makeProjectContext(),
      v9Helpers
    );
    const expected: string = getDescriptionFileRootFromKey(
      lockfileFolder,
      v9Helpers.buildDependencyKey('my-local-package', specifier),
      v9Helpers.depPathToFilename,
      'my-local-package'
    );
    expect(result).toBe(expected);
  });

  it('resolves file: specifier using canonical dependency key shape (v8)', () => {
    const specifier: string = 'file:../../../rigs/local-node-rig';
    const result: string = resolveDependencyKey(
      lockfileFolder,
      'my-rig',
      specifier,
      makeProjectContext(),
      v8Helpers
    );
    const expected: string = getDescriptionFileRootFromKey(
      lockfileFolder,
      v8Helpers.buildDependencyKey('my-rig', specifier),
      v8Helpers.depPathToFilename,
      'my-rig'
    );
    expect(result).toBe(expected);
  });

  it('uses file: specifier directly when the lockfile already contains it', () => {
    const specifier: string = 'file:../../../rigs/local-node-rig';
    const result: string = resolveDependencyKey(
      lockfileFolder,
      'my-rig',
      specifier,
      makeProjectContext(),
      v9Helpers,
      new Map([[specifier, {}]])
    );
    const expected: string = getDescriptionFileRootFromKey(
      lockfileFolder,
      specifier,
      v9Helpers.depPathToFilename,
      'my-rig'
    );
    expect(result).toBe(expected);
  });

  it.each([
    ['@host+28765/vendor/foo.tgz', '@host+28765+vendor@foo.tgz'],
    ['@host+28765/foo.tgz(@scope/peer@1.0.0)', '@host+28765@foo.tgz_@scope+peer@1.0.0'],
    ['file:../../vendor/foo.tgz', 'file+..+..+vendor+foo.tgz']
  ])('resolves a PNPM 8 tarball alias using its installed name: %s', (specifier, folder) => {
    const result: string = resolveDependencyKey(
      lockfileFolder,
      'alias',
      specifier,
      makeProjectContext(),
      v8Helpers,
      new Map([[specifier, { name: 'foo' }]])
    );
    expect(result).toBe(`${lockfileFolder}/node_modules/.pnpm/${folder}/node_modules/foo`);
  });

  it('resolves a specifier found in the lockfile (v6)', () => {
    const specifier: string = '/autoprefixer@9.8.8';
    const result: string = resolveDependencyKey(
      lockfileFolder,
      'autoprefixer',
      specifier,
      makeProjectContext(),
      v8Helpers,
      new Map([[specifier, {}]])
    );
    expect(result).toContain('/node_modules/.pnpm/');
    expect(result).toContain('/node_modules/autoprefixer');
  });

  it('resolves a specifier found in the lockfile (v9)', () => {
    const specifier: string = 'autoprefixer@9.8.8';
    const result: string = resolveDependencyKey(
      lockfileFolder,
      'autoprefixer',
      specifier,
      makeProjectContext(),
      v9Helpers,
      new Map([[specifier, {}]])
    );
    expect(result).toContain('/node_modules/.pnpm/');
    expect(result).toContain('/node_modules/autoprefixer');
  });

  it('builds dependency key for plain version specifiers (v9)', () => {
    const specifier: string = '9.8.8';
    const result: string = resolveDependencyKey(
      lockfileFolder,
      'autoprefixer',
      specifier,
      makeProjectContext(),
      v9Helpers
    );
    expect(result).toContain('/node_modules/.pnpm/');
    expect(result).toContain('/node_modules/autoprefixer');
  });

  it('builds dependency key for plain version specifiers (v8)', () => {
    const specifier: string = '9.8.8';
    const result: string = resolveDependencyKey(
      lockfileFolder,
      'autoprefixer',
      specifier,
      makeProjectContext(),
      v8Helpers
    );
    expect(result).toContain('/node_modules/.pnpm/');
    expect(result).toContain('/node_modules/autoprefixer');
  });
});
