// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

jest.mock('../externals', () => ({
  ...jest.requireActual('@rushstack/node-core-library'),
  ...jest.requireActual('@rushstack/rush-sdk/lib/logic/pnpm/PnpmShrinkwrapFile'),
  EnvironmentConfiguration: { enablePnpmGlobalVirtualStore: false },
  loadYaml: JSON.parse
}));

// Node.js 22 prints a warning when node:sqlite loads. The plugin hides it in a Rush process, but cannot hide
// it from inside of a Jest sandbox. These tests only need the store index to be unavailable, so they do not
// load the module where it prints the warning. The node:sqlite tests are in storeIndex.test.ts.
jest.mock('../pnpm/store/nodeSqlite', () => {
  const actual: typeof import('../pnpm/store/nodeSqlite') = jest.requireActual('../pnpm/store/nodeSqlite');
  return parseInt(process.versions.node, 10) >= 24
    ? actual
    : { ...actual, tryLoadNodeSqlite: () => undefined };
});

import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';

import type { ILogger, RushConfiguration, RushSession, Subspace } from '@rushstack/rush-sdk';
import {
  type IResolverCacheFile,
  type IResolverCacheFileV2,
  WorkspaceLayoutCache
} from '@rushstack/webpack-workspace-resolve-plugin';
import { FileSystem } from '@rushstack/node-core-library';
import { StringBufferTerminalProvider, Terminal } from '@rushstack/terminal';

import { afterInstallAsync } from '../afterInstallAsync';
import { getPnpmVersionHelpersAsync } from '../pnpm/pnpmVersionHelpers';

describe(afterInstallAsync.name, () => {
  const { EnvironmentConfiguration } = jest.requireMock<{
    EnvironmentConfiguration: { enablePnpmGlobalVirtualStore: boolean | undefined };
  }>('../externals');
  let root: string;
  let workspace: string;
  let rushConfiguration: RushConfiguration;
  let subspace: Subspace;
  let logger: ILogger;

  beforeEach(async () => {
    root = (await fs.mkdtemp(path.join(os.tmpdir(), 'resolver-cache-install-'))).replace(/\\/g, '/');
    workspace = `${root}/common/temp`;
    rushConfiguration = {
      rushJsonFolder: root,
      packageManagerToolVersion: '12.24.0',
      pnpmOptions: { pnpmStorePath: '', useWorkspaces: true },
      getProjectLookupForRoot: () => ({
        findChildPath: (importer: string) => {
          const name: string = path.basename(importer);
          return { projectFolder: `${root}/${name}`, packageJson: { name } };
        }
      })
    } as unknown as RushConfiguration;
    subspace = {
      getCommittedShrinkwrapFilePath: () => `${root}/pnpm-lock.yaml`,
      getTempShrinkwrapFilename: () => `${root}/pnpm-lock.yaml`,
      getSubspaceTempFolderPath: () => workspace,
      getProjects: () => [1]
    } as unknown as Subspace;
    logger = { terminal: new Terminal(new StringBufferTerminalProvider()) } as ILogger;
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    EnvironmentConfiguration.enablePnpmGlobalVirtualStore = false;
    await fs.rm(root, { recursive: true, force: true });
  });

  async function writeLockfileAsync(key: string, optional: boolean, integrity?: string): Promise<void> {
    const packageKey: string = key.replace(/\(patch_hash=.*$/, '');
    await FileSystem.writeFileAsync(
      `${root}/pnpm-lock.yaml`,
      JSON.stringify({
        lockfileVersion: '9.0',
        importers: {
          '../../project': {
            [optional ? 'optionalDependencies' : 'dependencies']: {
              foo: { specifier: key.slice(4), version: key.slice(4) }
            }
          }
        },
        packages: { [packageKey]: { resolution: { integrity }, optional } },
        snapshots: { [key]: { optional } }
      })
    );
  }

  async function writeModulesAsync(maxLength: number, virtualStoreDir: string = '.pnpm'): Promise<void> {
    await FileSystem.writeFileAsync(
      `${workspace}/node_modules/.modules.yaml`,
      JSON.stringify({ virtualStoreDirMaxLength: maxLength, virtualStoreDir }),
      { ensureFolderExists: true }
    );
  }

  async function installRawAsync(): Promise<IResolverCacheFile | IResolverCacheFileV2> {
    await afterInstallAsync({} as RushSession, rushConfiguration, subspace, undefined, logger);
    return JSON.parse(await FileSystem.readFileAsync(`${workspace}/resolver-cache.json`));
  }

  async function installAsync(): Promise<IResolverCacheFile> {
    const cache: IResolverCacheFile | IResolverCacheFileV2 = await installRawAsync();
    return {
      ...cache,
      contexts: Array.isArray(cache.contexts) ? cache.contexts : cache.contexts.entries
    };
  }

  async function createPackageAsync(key: string, maxLength: number, store: string): Promise<string> {
    const helpers = await getPnpmVersionHelpersAsync(12, { virtualStoreDirMaxLength: maxLength });
    const packageRoot: string = `${store}/${helpers.depPathToFilename(key)}/node_modules/foo`;
    await fs.mkdir(packageRoot, { recursive: true });
    await FileSystem.writeFileAsync(`${packageRoot}/package.json`, '{"name":"foo"}');
    return packageRoot;
  }

  it('resolves an injected workspace copy when the committed lockfile still links to source', async () => {
    const key: string = 'foo@file:../../foo';
    const importers = (version: string): object => ({
      '../../project': { dependencies: { foo: { specifier: 'workspace:*', version } } },
      '../../foo': {}
    });
    await writeModulesAsync(120);
    await FileSystem.writeFileAsync(
      subspace.getCommittedShrinkwrapFilePath(undefined),
      JSON.stringify({ lockfileVersion: '9.0', importers: importers('link:../foo') })
    );
    jest.spyOn(subspace, 'getTempShrinkwrapFilename').mockReturnValue(`${workspace}/pnpm-lock.yaml`);
    await FileSystem.writeFileAsync(
      subspace.getTempShrinkwrapFilename(),
      JSON.stringify({
        lockfileVersion: '9.0',
        importers: importers('file:../../foo'),
        packages: { [key]: { resolution: { directory: '../../foo', type: 'directory' } } },
        snapshots: { [key]: {} }
      })
    );
    const packageRoot: string = await createPackageAsync(key, 120, `${workspace}/node_modules/.pnpm`);
    const projectModules: string = `${root}/project/node_modules`;
    await fs.mkdir(projectModules, { recursive: true });
    await fs.symlink(packageRoot, `${projectModules}/foo`, process.platform === 'win32' ? 'junction' : 'dir');
    const layout: WorkspaceLayoutCache = new WorkspaceLayoutCache({
      cacheData: await installRawAsync(),
      resolverPathSeparator: '/'
    });
    const project = layout.contextLookup.findLongestPrefixMatch(`${root}/project`);
    const cached: string = project!.value.findDependency('foo')!.value.descriptionFileRoot;
    expect(await fs.realpath(cached)).toBe(await fs.realpath(`${projectModules}/foo`));
  });

  it('regenerates paths for layout changes without a lockfile change', async () => {
    const key: string = `foo@1.0.0(peer-with-a-very-long-name-that-requires-the-folder-to-be-shortened@1.0.0)`;
    await writeLockfileAsync(key, false);
    await writeModulesAsync(120);
    await createPackageAsync(key, 120, `${workspace}/node_modules/.pnpm`);
    expect(Array.isArray((await installRawAsync()).contexts)).toBe(true);
    const first: IResolverCacheFile = await installAsync();
    const customStore: string = `${workspace}/custom-store`;
    await writeModulesAsync(60, '../custom-store');
    const packageRoot: string = await createPackageAsync(key, 60, customStore);
    const second: IResolverCacheFile = await installAsync();
    expect(second.contexts[0].root).toBe(packageRoot.slice(root.length + 1));
    expect(second.contexts[0].root).not.toBe(first.contexts[0].root);
    expect(second.contexts[1].deps?.foo).toBe(0);
  });

  it.each([undefined, 'sha512-YWJj'])(
    'trims an optional package removed after its file list was cached (integrity %s)',
    async (integrity) => {
      const key: string = 'foo@1.0.0';
      await writeLockfileAsync(key, true, integrity);
      await writeModulesAsync(120);
      const packageRoot: string = await createPackageAsync(key, 120, `${workspace}/node_modules/.pnpm`);
      expect((await installAsync()).contexts).toHaveLength(2);
      await fs.rm(packageRoot, { recursive: true });
      const cache: IResolverCacheFile = await installAsync();
      expect(cache.contexts).toHaveLength(1);
      expect(cache.contexts[0].deps?.foo).toBeUndefined();
    }
  );

  it.each(['EACCES', 'EIO'])(
    'does not conceal an underlying %s stat failure when reusing an optional package file list',
    async (code) => {
      const key: string = 'foo@1.0.0';
      await writeLockfileAsync(key, true, 'sha512-YWJj');
      await writeModulesAsync(120);
      const packageRoot: string = await createPackageAsync(key, 120, `${workspace}/node_modules/.pnpm`);
      expect((await installAsync()).contexts).toHaveLength(2);
      const fsExtra: { stat: typeof FileSystem.getStatisticsAsync } = jest.requireActual(
        require.resolve('fs-extra', {
          paths: [path.dirname(require.resolve('@rushstack/node-core-library'))]
        })
      );
      const realStat = fsExtra.stat.bind(fsExtra);
      jest.spyOn(fsExtra, 'stat').mockImplementation(async (filePath) => {
        if (filePath === packageRoot) {
          throw Object.assign(new Error('package stat failure'), { code });
        }
        return realStat(filePath);
      });
      await expect(installAsync()).rejects.toThrow('package stat failure');
    }
  );

  it('excludes uninstalled nonoptional packages from a filtered installation', async () => {
    await writeLockfileAsync('foo@1.0.0', false, 'sha512-YWJj');
    await writeModulesAsync(120);
    const cache: IResolverCacheFile = await installAsync();
    expect(cache.contexts).toHaveLength(1);
    expect(cache.contexts[0].deps?.foo).toBeUndefined();
  });

  it('rescans patched packages when the patch changes but the tarball integrity does not', async () => {
    const integrity: string = 'sha512-YWJj';
    const firstKey: string = 'foo@1.0.0(patch_hash=first)';
    await writeLockfileAsync(firstKey, false, integrity);
    await writeModulesAsync(120);
    const firstRoot: string = await createPackageAsync(firstKey, 120, `${workspace}/node_modules/.pnpm`);
    await FileSystem.writeFileAsync(`${firstRoot}/old/package.json`, '{}', { ensureFolderExists: true });
    expect((await installAsync()).contexts[0].dirInfoFiles).toEqual(['old']);

    const secondKey: string = 'foo@1.0.0(patch_hash=second)';
    await writeLockfileAsync(secondKey, false, integrity);
    const secondRoot: string = await createPackageAsync(secondKey, 120, `${workspace}/node_modules/.pnpm`);
    await FileSystem.writeFileAsync(`${secondRoot}/new/package.json`, '{}', { ensureFolderExists: true });
    expect((await installAsync()).contexts[0].dirInfoFiles).toEqual(['new']);
  });

  it('does not cache an installed file scan by tarball integrity', async () => {
    const key: string = 'foo@1.0.0';
    await writeLockfileAsync(key, false, 'sha512-YWJj');
    await writeModulesAsync(120);
    const packageRoot: string = await createPackageAsync(key, 120, `${workspace}/node_modules/.pnpm`);
    await FileSystem.writeFileAsync(`${packageRoot}/old/package.json`, '{}', { ensureFolderExists: true });
    expect((await installAsync()).contexts[0].dirInfoFiles).toEqual(['old']);
    await fs.rm(`${packageRoot}/old/package.json`);
    await FileSystem.writeFileAsync(`${packageRoot}/new/package.json`, '{}', { ensureFolderExists: true });
    expect((await installAsync()).contexts[0].dirInfoFiles).toEqual(['new']);
  });

  it('scans patched packages instead of reading the unpatched store index', async () => {
    rushConfiguration = { ...rushConfiguration, packageManagerToolVersion: '10.0.0' } as RushConfiguration;
    const key: string = 'foo@1.0.0(patch_hash=first)';
    await writeLockfileAsync(key, false, 'sha512-YWJj');
    const storeDir: string = `${root}/store/v10`;
    await FileSystem.writeFileAsync(
      `${workspace}/node_modules/.modules.yaml`,
      JSON.stringify({ storeDir, virtualStoreDirMaxLength: 120 }),
      { ensureFolderExists: true }
    );
    await FileSystem.writeFileAsync(
      `${storeDir}/index/61/6263-foo@1.0.0.json`,
      '{"files":{"unpatched/package.json":{}}}',
      { ensureFolderExists: true }
    );
    const packageRoot: string = await createPackageAsync(key, 120, `${workspace}/node_modules/.pnpm`);
    await FileSystem.writeFileAsync(`${packageRoot}/patched/package.json`, '{}', {
      ensureFolderExists: true
    });
    expect((await installAsync()).contexts[0].dirInfoFiles).toEqual(['patched']);
  });

  it.each(['hoisted', 'pnp'])(
    'rejects a %s installation instead of silently omitting packages',
    async (nodeLinker) => {
      await writeLockfileAsync('foo@1.0.0', false);
      await FileSystem.writeFileAsync(
        `${workspace}/node_modules/.modules.yaml`,
        JSON.stringify({ nodeLinker }),
        { ensureFolderExists: true }
      );
      await expect(installAsync()).rejects.toThrow(`does not support pnpm nodeLinker: ${nodeLinker}`);
    }
  );

  it('rejects a global virtual store identified by the installed store path', async () => {
    await writeLockfileAsync('foo@1.0.0', false);
    const storeDir: string = `${root}/store/v11`;
    await FileSystem.writeFileAsync(
      `${workspace}/node_modules/.modules.yaml`,
      JSON.stringify({ storeDir, virtualStoreDir: `${storeDir}/links` }),
      { ensureFolderExists: true }
    );
    await expect(installAsync()).rejects.toThrow('does not support the pnpm global virtual store');
  });

  it.each([{ virtualStoreType: 'global' }, { enableGlobalVirtualStore: true }])(
    'rejects a global virtual store configured with %s, including a custom path',
    async (settings) => {
      await writeLockfileAsync('foo@1.0.0', false);
      await writeModulesAsync(120, `${root}/custom-global-store`);
      Object.assign(rushConfiguration.pnpmOptions, { pnpmWorkspaceSettings: settings });
      await expect(installAsync()).rejects.toThrow('does not support the pnpm global virtual store');
    }
  );

  it('rejects a global store at a custom path detected from its on-disk layout', async () => {
    await writeLockfileAsync('foo@1.0.0', false);
    const globalStore: string = `${root}/custom-global-store`;
    await writeModulesAsync(120, globalStore);
    await fs.mkdir(`${globalStore}/@/foo/1.0.0/hash/node_modules/foo`, { recursive: true });
    await expect(installAsync()).rejects.toThrow('does not support the pnpm global virtual store');
  });

  async function writeWorkspaceStateAsync(settings: object): Promise<void> {
    await FileSystem.writeFileAsync(
      `${workspace}/node_modules/.pnpm-workspace-state-v1.json`,
      JSON.stringify({ settings }),
      { ensureFolderExists: true }
    );
  }

  describe('global virtual store that is not recognizable from its layout', () => {
    const key: string = 'foo@1.0.0';

    // The folders have the names of an isolated virtual store, so only the recorded settings identify it.
    async function prepareCustomPathAsync(): Promise<void> {
      await writeLockfileAsync(key, false);
      await writeModulesAsync(120, '../custom-store');
      await createPackageAsync(key, 120, `${workspace}/custom-store`);
    }

    it.each([{ enableGlobalVirtualStore: true }, { virtualStoreType: 'global' }])(
      'rejects PNPM 12 workspace state %j',
      async (settings) => {
        await prepareCustomPathAsync();
        await writeWorkspaceStateAsync(settings);
        await expect(installAsync()).rejects.toThrow('does not support the pnpm global virtual store');
      }
    );

    it('rejects the Rush global virtual store environment setting', async () => {
      await prepareCustomPathAsync();
      EnvironmentConfiguration.enablePnpmGlobalVirtualStore = true;
      await expect(installAsync()).rejects.toThrow('RUSH_PNPM_ENABLE_GLOBAL_VIRTUAL_STORE');
    });

    it('rejects a global virtual store enabled in the generated workspace file', async () => {
      await prepareCustomPathAsync();
      await FileSystem.writeFileAsync(
        `${workspace}/pnpm-workspace.yaml`,
        JSON.stringify({ packages: [], enableGlobalVirtualStore: true })
      );
      await expect(installAsync()).rejects.toThrow('does not support the pnpm global virtual store');
    });

    it.each([
      [{ enableGlobalVirtualStore: false }, false],
      // Older Rush releases do not define the environment setting, and virtualStoreType takes precedence.
      [{ virtualStoreType: 'project', enableGlobalVirtualStore: true }, undefined]
    ])(
      'supports an isolated external virtual store next to a shared content-addressable store (%j)',
      async (settings, environmentSetting) => {
        await writeLockfileAsync(key, false);
        const storeDir: string = `${root}/shared-store/v11`;
        const externalStore: string = `${root}/external-virtual-store`;
        await FileSystem.writeFileAsync(
          `${workspace}/node_modules/.modules.yaml`,
          JSON.stringify({ storeDir, virtualStoreDir: externalStore, virtualStoreDirMaxLength: 120 }),
          { ensureFolderExists: true }
        );
        await writeWorkspaceStateAsync(settings);
        EnvironmentConfiguration.enablePnpmGlobalVirtualStore = environmentSetting;
        const packageRoot: string = await createPackageAsync(key, 120, externalStore);

        expect((await installAsync()).contexts[0].root).toBe(packageRoot.slice(root.length + 1));
      }
    );
  });

  it('resolves a package-root link to its actual package and preserves the parent scope', async () => {
    const key: string = 'foo@1.0.0';
    await FileSystem.writeFileAsync(
      `${root}/pnpm-lock.yaml`,
      JSON.stringify({
        lockfileVersion: '9.0',
        importers: { '../../project': { dependencies: { foo: { specifier: '1.0.0', version: '1.0.0' } } } },
        packages: { [key]: { resolution: {} } },
        snapshots: { [key]: { dependencies: { alias: 'link:<root>/typings/child' } } }
      })
    );
    await writeModulesAsync(120);
    const packageRoot: string = await createPackageAsync(key, 120, `${workspace}/node_modules/.pnpm`);
    const targetRoot: string = `${packageRoot}/typings/child`;
    await FileSystem.writeFileAsync(`${targetRoot}/package.json`, '{"name":"actual-name"}', {
      ensureFolderExists: true
    });
    await FileSystem.writeFileAsync(`${targetRoot}/esm/package.json`, '{"type":"module"}', {
      ensureFolderExists: true
    });

    const cache: IResolverCacheFile | IResolverCacheFileV2 = await installRawAsync();
    expect(cache.contexts).toEqual(expect.objectContaining({ version: 2 }));
    // Older consumers iterate contexts directly and must fail rather than misinterpret a root link.
    const legacyCache: IResolverCacheFile = JSON.parse(JSON.stringify(cache));
    expect(() => {
      for (const context of legacyCache.contexts) {
        expect(context.root).toBeDefined();
      }
    }).toThrow(TypeError);
    const layout: WorkspaceLayoutCache = new WorkspaceLayoutCache({
      cacheData: cache,
      resolverPathSeparator: '/'
    });
    const parent = layout.contextLookup.findLongestPrefixMatch(packageRoot);
    const child = parent?.value.findDependency('alias');
    expect(child?.value.descriptionFileRoot).toBe(targetRoot);
    expect(child?.value.findDependency('actual-name')?.value).toBe(child?.value);
    const nested = layout.contextLookup.findLongestPrefixMatch(`${targetRoot}/esm`);
    expect(nested?.value).toBe(child?.value);
    expect(nested?.lastMatch?.lastMatch?.value).toBe(parent?.value);
  });

  it.each([
    [false, false, false],
    [false, false, true],
    [false, true, false],
    [false, true, true],
    [true, false, false],
    [true, false, true],
    [true, true, false],
    [true, true, true]
  ])(
    'preserves nested link scopes (inner first: %s, outer named: %s, inner named: %s)',
    async (innerFirst, outerNamed, innerNamed) => {
      const dependencies: Record<string, string> = innerFirst
        ? { inner: 'link:<root>/outer/inner', outer: 'link:<root>/outer' }
        : { outer: 'link:<root>/outer', inner: 'link:<root>/outer/inner' };
      const key: string = 'foo@1.0.0';
      await FileSystem.writeFileAsync(
        `${root}/pnpm-lock.yaml`,
        JSON.stringify({
          lockfileVersion: '9.0',
          importers: { '../../project': { dependencies: { foo: { specifier: '1.0.0', version: '1.0.0' } } } },
          packages: { [key]: { resolution: {} } },
          snapshots: { [key]: { dependencies } }
        })
      );
      await writeModulesAsync(120);
      const packageRoot: string = await createPackageAsync(key, 120, `${workspace}/node_modules/.pnpm`);
      const outerRoot: string = `${packageRoot}/outer`;
      const innerRoot: string = `${outerRoot}/inner`;
      await FileSystem.writeFileAsync(
        `${outerRoot}/package.json`,
        outerNamed ? '{"name":"outer-name"}' : '{}',
        {
          ensureFolderExists: true
        }
      );
      await FileSystem.writeFileAsync(
        `${innerRoot}/package.json`,
        innerNamed ? '{"name":"inner-name"}' : '{}',
        {
          ensureFolderExists: true
        }
      );
      await FileSystem.writeFileAsync(`${innerRoot}/nested/package.json`, '{"type":"module"}', {
        ensureFolderExists: true
      });

      const layout: WorkspaceLayoutCache = new WorkspaceLayoutCache({
        cacheData: await installRawAsync(),
        resolverPathSeparator: '/'
      });
      const parent = layout.contextLookup.findLongestPrefixMatch(packageRoot);
      const outer = parent?.value.findDependency('outer')?.value;
      const inner = parent?.value.findDependency('inner')?.value;
      const match = layout.contextLookup.findLongestPrefixMatch(innerRoot);
      expect(match?.value).toBe(inner);
      expect(match?.lastMatch?.value).toBe(outer);
      expect(match?.lastMatch?.lastMatch?.value).toBe(parent?.value);
      expect(layout.contextLookup.findLongestPrefixMatch(`${innerRoot}/nested`)?.value).toBe(inner);
      expect(inner?.findDependency('inner-name')?.value).toBe(innerNamed ? inner : undefined);
      expect(outer?.findDependency('outer-name')?.value).toBe(outerNamed ? outer : undefined);
    }
  );

  it.each([
    ['9.15.9', false],
    ['9.15.9', true],
    ['10.0.0', false],
    ['10.0.0', true],
    ['11.0.0', false],
    ['11.0.0', true],
    ['12.24.0', false],
    ['12.24.0', true]
  ])('supports a package-root link with pnpm %s (manifest: %s)', async (version, hasManifest) => {
    rushConfiguration = { ...rushConfiguration, packageManagerToolVersion: version } as RushConfiguration;
    const key: string = 'foo@1.0.0';
    await FileSystem.writeFileAsync(
      `${root}/pnpm-lock.yaml`,
      JSON.stringify({
        lockfileVersion: '9.0',
        importers: { '../../project': { dependencies: { foo: { specifier: '1.0.0', version: '1.0.0' } } } },
        packages: { [key]: { resolution: {} } },
        snapshots: { [key]: { dependencies: { alias: 'link:<root>/typings/child' } } }
      })
    );
    await writeModulesAsync(120);
    const packageRoot: string = await createPackageAsync(key, 120, `${workspace}/node_modules/.pnpm`);
    const targetRoot: string = `${packageRoot}/typings/child`;
    await fs.mkdir(targetRoot, { recursive: true });
    if (hasManifest) {
      await FileSystem.writeFileAsync(`${targetRoot}/package.json`, '{"main":"index.js"}');
    }
    await FileSystem.writeFileAsync(`${targetRoot}/nested/package.json`, '{"type":"module"}', {
      ensureFolderExists: true
    });

    const cache: IResolverCacheFile | IResolverCacheFileV2 = await installRawAsync();
    const layout: WorkspaceLayoutCache = new WorkspaceLayoutCache({
      cacheData: cache,
      resolverPathSeparator: '/'
    });
    const parent = layout.contextLookup.findLongestPrefixMatch(packageRoot);
    const child = parent?.value.findDependency('alias')?.value;
    expect(child?.descriptionFileRoot).toBe(targetRoot);
    expect(child?.findDependency('alias')).toBeUndefined();
    expect(layout.contextLookup.findLongestPrefixMatch(targetRoot)?.value).toBe(
      hasManifest ? child : parent?.value
    );
    expect(layout.contextLookup.findLongestPrefixMatch(`${targetRoot}/nested`)?.value).toBe(
      hasManifest ? child : parent?.value
    );
  });

  it('reports an invalid package-root link manifest', async () => {
    const key: string = 'foo@1.0.0';
    await FileSystem.writeFileAsync(
      `${root}/pnpm-lock.yaml`,
      JSON.stringify({
        lockfileVersion: '9.0',
        importers: { '../../project': { dependencies: { foo: { specifier: '1.0.0', version: '1.0.0' } } } },
        packages: { [key]: { resolution: {} } },
        snapshots: { [key]: { dependencies: { alias: 'link:<root>/target' } } }
      })
    );
    await writeModulesAsync(120);
    const packageRoot: string = await createPackageAsync(key, 120, `${workspace}/node_modules/.pnpm`);
    await FileSystem.writeFileAsync(`${packageRoot}/target/package.json`, '{', { ensureFolderExists: true });
    await expect(installAsync()).rejects.toThrow('Unable to read package-root link target');
  });

  it('omits a missing optional package-root link', async () => {
    const key: string = 'foo@1.0.0';
    await FileSystem.writeFileAsync(
      `${root}/pnpm-lock.yaml`,
      JSON.stringify({
        lockfileVersion: '9.0',
        importers: { '../../project': { dependencies: { foo: { specifier: '1.0.0', version: '1.0.0' } } } },
        packages: { [key]: { resolution: {} } },
        snapshots: { [key]: { optionalDependencies: { alias: 'link:<root>/missing' } } }
      })
    );
    await writeModulesAsync(120);
    await createPackageAsync(key, 120, `${workspace}/node_modules/.pnpm`);
    const cache: IResolverCacheFile = await installAsync();
    expect(cache.contexts[0].deps?.alias).toBeUndefined();
  });

  it.each([
    [false, false],
    [false, true],
    [true, false],
    [true, true]
  ])(
    'includes an optional package-root link only when installed (installed: %s, manifest: %s)',
    async (installed, hasManifest) => {
      const key: string = 'foo@1.0.0';
      await FileSystem.writeFileAsync(
        `${root}/pnpm-lock.yaml`,
        JSON.stringify({
          lockfileVersion: '9.0',
          importers: { '../../project': { dependencies: { foo: { specifier: '1.0.0', version: '1.0.0' } } } },
          packages: { [key]: { resolution: {} } },
          snapshots: { [key]: { optionalDependencies: { alias: 'link:<root>/target' } } }
        })
      );
      await writeModulesAsync(120);
      const packageRoot: string = await createPackageAsync(key, 120, `${workspace}/node_modules/.pnpm`);
      const targetRoot: string = `${packageRoot}/target`;
      await fs.mkdir(targetRoot, { recursive: true });
      if (hasManifest) {
        await FileSystem.writeFileAsync(`${targetRoot}/package.json`, '{"name":"target"}');
      }
      if (installed) {
        await fs.symlink(
          targetRoot,
          `${path.dirname(packageRoot)}/alias`,
          process.platform === 'win32' ? 'junction' : 'dir'
        );
      }
      const cache: IResolverCacheFile = await installAsync();
      expect(cache.contexts[0].deps?.alias !== undefined).toBe(installed);
    }
  );

  it.each([
    ['alias', false],
    ['alias', true],
    ['@other/alias', false],
    ['@other/alias', true]
  ])('handles scoped parent optional link %s (installed: %s)', async (dependencyName, installed) => {
    const key: string = '@scope/foo@1.0.0';
    await FileSystem.writeFileAsync(
      `${root}/pnpm-lock.yaml`,
      JSON.stringify({
        lockfileVersion: '9.0',
        importers: {
          '../../project': { dependencies: { '@scope/foo': { specifier: '1.0.0', version: '1.0.0' } } }
        },
        packages: { [key]: { resolution: {} } },
        snapshots: { [key]: { optionalDependencies: { [dependencyName]: 'link:<root>/target' } } }
      })
    );
    await writeModulesAsync(120);
    const helpers = await getPnpmVersionHelpersAsync(12, { virtualStoreDirMaxLength: 120 });
    const nodeModules: string = `${workspace}/node_modules/.pnpm/${helpers.depPathToFilename(key)}/node_modules`;
    const packageRoot: string = `${nodeModules}/@scope/foo`;
    const targetRoot: string = `${packageRoot}/target`;
    await FileSystem.writeFileAsync(`${packageRoot}/package.json`, '{"name":"@scope/foo"}', {
      ensureFolderExists: true
    });
    await FileSystem.writeFileAsync(`${targetRoot}/package.json`, '{"name":"target"}', {
      ensureFolderExists: true
    });
    if (installed) {
      const link: string = `${nodeModules}/${dependencyName}`;
      await fs.mkdir(path.dirname(link), { recursive: true });
      await fs.symlink(targetRoot, link, process.platform === 'win32' ? 'junction' : 'dir');
    }
    const cache: IResolverCacheFile = await installAsync();
    expect(cache.contexts[0].deps?.[dependencyName] !== undefined).toBe(installed);
  });
});
