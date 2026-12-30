// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

jest.mock('@rushstack/rush-sdk/lib/logic/pnpm/PnpmShrinkwrapFile', () =>
  jest.requireActual('@microsoft/rush-lib/lib/logic/pnpm/PnpmShrinkwrapFile')
);

import * as path from 'node:path';

import { LookupByPath } from '@rushstack/lookup-by-path';
import { PnpmShrinkwrapFile } from '@rushstack/rush-sdk/lib/logic/pnpm/PnpmShrinkwrapFile';
import { type IResolverCacheFile, WorkspaceLayoutCache } from '@rushstack/webpack-workspace-resolve-plugin';

import {
  computeResolverCacheFromLockfileAsync,
  type IComputeResolverCacheFromLockfileOptions,
  type IPartialRushProject,
  type IPlatformInfo,
  type PnpmMajorVersion
} from '../computeResolverCacheFromLockfileAsync';
import type { IResolverContext } from '../types';

interface ITestCase {
  workspaceRoot: string;
  commonPrefixToTrim: string;
  lockfileName: string;
  pnpmVersion: PnpmMajorVersion;
  afterExternalPackagesAsync?: IComputeResolverCacheFromLockfileOptions['afterExternalPackagesAsync'];
}

const TEST_CASES: readonly ITestCase[] = [
  {
    // Validate with POSIX-style path inputs
    workspaceRoot: '/$root/common/temp/build-tests',
    commonPrefixToTrim: '/$root/',
    lockfileName: 'build-tests-subspace.yaml',
    pnpmVersion: 8
  },
  {
    // Validate that it works with Windows-style path inputs
    workspaceRoot: '\\$root\\common\\temp\\default',
    commonPrefixToTrim: '\\$root\\',
    lockfileName: 'default-subspace.yaml',
    pnpmVersion: 8
  },
  {
    workspaceRoot: '/$root/common/temp/bundled-dependencies',
    commonPrefixToTrim: '/$root/',
    lockfileName: 'bundled-dependencies.yaml',
    pnpmVersion: 8,
    afterExternalPackagesAsync: async (contexts: Map<string, IResolverContext>) => {
      for (const context of contexts.values()) {
        context.nestedPackageDirs = [
          'node_modules/@baz/bar/node_modules/.ignored/@graphql-codegen/cli',
          'node_modules/@baz/bar/node_modules/.ignored/@graphql-codegen/typescript-react-apollo',
          'node_modules/@baz/bar/node_modules/.ignored/@typescript-eslint/parser',
          'node_modules/@baz/bar/node_modules/.ignored/eslint-config-prettier',
          'node_modules/@baz/bar/node_modules/.ignored/eslint-plugin-prettier',
          'node_modules/@baz/bar/node_modules/@graphql-codegen/cli',
          'node_modules/@baz/bar/node_modules/@graphql-codegen/typescript-react-apollo',
          'node_modules/@baz/bar/node_modules/@graphql-codegen/visitor-plugin-common',
          'node_modules/@baz/bar/node_modules/@graphql-tools/optimize',
          'node_modules/@baz/bar/node_modules/@graphql-tools/relay-operation-optimizer',
          'node_modules/@baz/bar/node_modules/@graphql-tools/url-loader',
          'node_modules/@baz/bar/node_modules/@graphql-tools/utils',
          'node_modules/@baz/bar/node_modules/@graphql-tools/wrap',
          'node_modules/@baz/bar/node_modules/@n1ru4l/graphql-live-query/esm',
          'node_modules/@baz/bar/node_modules/@n1ru4l/graphql-live-query',
          'node_modules/@baz/bar/node_modules/@typescript-eslint/parser',
          'node_modules/@baz/bar/node_modules/@typescript-eslint/typescript-estree/node_modules/globby',
          'node_modules/@baz/bar/node_modules/@typescript-eslint/typescript-estree',
          'node_modules/@baz/bar/node_modules/chokidar',
          'node_modules/@baz/bar/node_modules/dset',
          'node_modules/@baz/bar/node_modules/eslint-config-prettier',
          'node_modules/@baz/bar/node_modules/eslint-plugin-prettier',
          'node_modules/@baz/bar/node_modules/isomorphic-ws',
          'node_modules/@baz/bar/node_modules/minimatch',
          'node_modules/@baz/bar/node_modules/mkdirp',
          'node_modules/@baz/bar/node_modules/semver',
          'node_modules/@baz/bar/node_modules/string-width',
          'node_modules/@baz/bar/node_modules/strip-ansi',
          'node_modules/@baz/bar/node_modules/tslib/modules',
          'node_modules/@baz/bar/node_modules/tslib',
          'node_modules/@baz/bar/node_modules/ws',
          'node_modules/@baz/bar/node_modules/y18n',
          'node_modules/@baz/bar/node_modules/yargs-parser',
          'node_modules/@baz/bar/node_modules/yargs/helpers',
          'node_modules/@baz/bar/node_modules/yargs',
          'node_modules/@baz/bar'
        ];
      }
    }
  },
  {
    // v9 lockfile with pnpm 9 helpers (v9 key format, MD5 base32 hash, v3 store)
    workspaceRoot: '/$root/common/temp/build-tests',
    commonPrefixToTrim: '/$root/',
    lockfileName: 'build-tests-subspace-v9.yaml',
    pnpmVersion: 9
  },
  {
    // Same v9 lockfile with pnpm 10 helpers (v9 key format, SHA-256 hash, v10 store)
    workspaceRoot: '/$root/common/temp/build-tests',
    commonPrefixToTrim: '/$root/',
    lockfileName: 'build-tests-subspace-v9.yaml',
    pnpmVersion: 10
  }
];

describe(computeResolverCacheFromLockfileAsync.name, () => {
  const collateralFolder: string = path.resolve(__dirname, '../../test-collateral');

  const platformInfo: IPlatformInfo = {
    os: 'linux',
    cpu: 'x64',
    libc: 'glibc'
  };

  async function loadLockfileAsync(lockfileName: string): Promise<PnpmShrinkwrapFile> {
    const lockfile: PnpmShrinkwrapFile | undefined = await PnpmShrinkwrapFile.loadFromFileAsync(
      `${collateralFolder}/${lockfileName}`,
      { subspaceHasNoProjects: false }
    );
    if (lockfile === undefined) {
      throw new Error(`Failed to load lockfile: ${lockfileName}`);
    }
    return lockfile;
  }

  function createProjectLookup(
    lockfile: PnpmShrinkwrapFile,
    commonPrefixToTrim: string
  ): LookupByPath<IPartialRushProject> {
    const projectByImporterPath: LookupByPath<IPartialRushProject> = new LookupByPath();
    for (const importerPath of lockfile.importers.keys()) {
      const remainder: string = importerPath.slice(importerPath.lastIndexOf('../') + 3);
      projectByImporterPath.setItem(importerPath, {
        // Normalization is the responsibility of the implementation
        projectFolder: `${commonPrefixToTrim}${remainder}`,
        packageJson: {
          name: `@local/${remainder.replace(/\//g, '+')}`
        }
      });
    }
    return projectByImporterPath;
  }

  it('matches snapshot behavior', async () => {
    for (const testCase of TEST_CASES) {
      const { workspaceRoot, commonPrefixToTrim, lockfileName, pnpmVersion, afterExternalPackagesAsync } =
        testCase;

      const lockfile: PnpmShrinkwrapFile = await loadLockfileAsync(lockfileName);

      const snapshotName: string = `${lockfileName} (pnpm ${pnpmVersion})`;

      const resolverCacheFile = await computeResolverCacheFromLockfileAsync({
        workspaceRoot,
        commonPrefixToTrim,
        lockfile,
        platformInfo,
        projectByImporterPath: createProjectLookup(lockfile, commonPrefixToTrim),
        pnpmVersion,
        afterExternalPackagesAsync
      });

      // Trim undefined properties
      expect(JSON.parse(JSON.stringify(resolverCacheFile))).toMatchSnapshot(snapshotName);
    }
  });

  async function computeForV9LockfileAsync(
    pnpmVersion: PnpmMajorVersion,
    virtualStoreDirMaxLength?: number
  ): Promise<IResolverCacheFile> {
    const commonPrefixToTrim: string = '/$root/';
    const lockfile: PnpmShrinkwrapFile = await loadLockfileAsync('build-tests-subspace-v9.yaml');
    return await computeResolverCacheFromLockfileAsync({
      workspaceRoot: '/$root/common/temp/build-tests',
      commonPrefixToTrim,
      lockfile,
      platformInfo,
      projectByImporterPath: createProjectLookup(lockfile, commonPrefixToTrim),
      pnpmVersion,
      virtualStoreDirMaxLength
    });
  }

  it('produces the same layout for pnpm 10, 11, and 12', async () => {
    const pnpm10Cache: IResolverCacheFile = await computeForV9LockfileAsync(10);
    expect(await computeForV9LockfileAsync(11)).toEqual(pnpm10Cache);
    expect(await computeForV9LockfileAsync(12)).toEqual(pnpm10Cache);
  });

  it('marks packages that are copies of local folders', async () => {
    const commonPrefixToTrim: string = '/$root/';
    const lockfile: PnpmShrinkwrapFile = await loadLockfileAsync('build-tests-subspace.yaml');
    const localDirectoryRoots: string[] = [];
    let otherCount: number = 0;
    await computeResolverCacheFromLockfileAsync({
      workspaceRoot: '/$root/common/temp/build-tests',
      commonPrefixToTrim,
      lockfile,
      platformInfo,
      projectByImporterPath: createProjectLookup(lockfile, commonPrefixToTrim),
      pnpmVersion: 8,
      afterExternalPackagesAsync: async (contexts: Map<string, IResolverContext>) => {
        for (const context of contexts.values()) {
          if (context.isLocalDirectory) {
            localDirectoryRoots.push(context.descriptionFileRoot);
          } else {
            otherCount++;
          }
        }
      }
    });
    expect(localDirectoryRoots.length).toBeGreaterThan(0);
    expect(otherCount).toBeGreaterThan(0);
    for (const root of localDirectoryRoots) {
      expect(root).toMatch(/\/node_modules\/\.pnpm\/file\+/);
    }
  });

  it('identifies patches on the package, not on a peer', async () => {
    const lockfile: PnpmShrinkwrapFile = await PnpmShrinkwrapFile.loadFromStringAsync(
      JSON.stringify({
        lockfileVersion: '9.0',
        importers: {},
        packages: {
          'foo@1.0.0': { resolution: {} },
          'bar@1.0.0': { resolution: {} }
        },
        snapshots: {
          'foo@1.0.0(patch_hash=abc)(peer@2.0.0)': {},
          'bar@1.0.0(peer@2.0.0(patch_hash=abc))': {}
        }
      }),
      { subspaceHasNoProjects: false }
    );
    const patched: Map<string, boolean | undefined> = new Map();
    await computeResolverCacheFromLockfileAsync({
      workspaceRoot: '/$root/common/temp',
      commonPrefixToTrim: '/$root/',
      lockfile,
      platformInfo,
      projectByImporterPath: new LookupByPath(),
      pnpmVersion: 12,
      afterExternalPackagesAsync: async (contexts) => {
        for (const context of contexts.values()) {
          patched.set(context.name, context.isPatched);
        }
      }
    });
    expect(patched.get('foo')).toBe(true);
    expect(patched.get('bar')).toBe(false);
  });

  it('respects virtualStoreDirMaxLength', async () => {
    for (const pnpmVersion of [9, 10, 11, 12] as const) {
      const defaultCache: IResolverCacheFile = await computeForV9LockfileAsync(pnpmVersion);
      const windowsCache: IResolverCacheFile = await computeForV9LockfileAsync(pnpmVersion, 60);

      let shortenedCount: number = 0;
      for (let i: number = 0; i < windowsCache.contexts.length; i++) {
        const { root } = windowsCache.contexts[i];
        const match: RegExpMatchArray | null = root.match(/node_modules\/\.pnpm\/([^/]+)\//);
        if (match) {
          expect(match[1].length).toBeLessThanOrEqual(60);
          if (root !== defaultCache.contexts[i].root) {
            shortenedCount++;
          }
        }
      }
      expect(shortenedCount).toBeGreaterThan(0);
    }
  });

  it.each(['/external/store', 'D:\\external\\store'])(
    'represents an external virtual store without corrupting paths (%s)',
    async (virtualStoreDir: string) => {
      const lockfile: PnpmShrinkwrapFile = await loadLockfileAsync('build-tests-subspace-v9.yaml');
      const commonPrefixToTrim: string = '/$root/';
      const cache: IResolverCacheFile = await computeResolverCacheFromLockfileAsync({
        workspaceRoot: '/$root/common/temp/build-tests',
        commonPrefixToTrim,
        lockfile,
        platformInfo,
        projectByImporterPath: createProjectLookup(lockfile, commonPrefixToTrim),
        pnpmVersion: 12,
        pnpmToolVersion: '12.24.0',
        virtualStoreDir
      });
      expect(cache.basePath).toBe('');
      const expectedRoot: string = `${virtualStoreDir.replace(/\\/g, '/')}/`;
      expect(cache.contexts[0].root.startsWith(expectedRoot)).toBe(true);
      const layout: WorkspaceLayoutCache = new WorkspaceLayoutCache({
        cacheData: cache,
        resolverPathSeparator: '/'
      });
      expect(layout.contextLookup.findChildPath(cache.contexts[0].root)?.descriptionFileRoot).toBe(
        cache.contexts[0].root
      );
    }
  );
});
