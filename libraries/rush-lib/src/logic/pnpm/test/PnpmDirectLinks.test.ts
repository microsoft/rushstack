// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import * as fs from 'node:fs';
import * as path from 'node:path';

import { FileSystem, JsonFile } from '@rushstack/node-core-library';

import { LastInstallFlag } from '../../../api/LastInstallFlag';
import {
  captureLinkIdentitiesAsync,
  getRealFoldersAsync,
  PnpmDirectLinks,
  removeUndeclaredProjectLinksAsync
} from '../PnpmDirectLinks';
import { PnpmShrinkwrapFile } from '../PnpmShrinkwrapFile';

describe(PnpmDirectLinks.name, () => {
  const root: string = path.resolve(__dirname, '../../../../temp/test/pnpm-direct-links');
  const workspace: string = path.join(root, 'common/temp');
  const app: string = path.join(root, 'app');
  const modules: string = path.join(app, 'node_modules');
  const library: string = path.join(root, 'library');
  const projects: { packageName: string; projectFolder: string }[] = [
    { packageName: 'app', projectFolder: app },
    { packageName: 'library', projectFolder: library }
  ];
  const store: string = path.join(root, 'external/.pnpm');
  const installed: string = path.join(store, 'lock.yaml');
  const manifest: string = path.join(workspace, 'node_modules/.modules.yaml');
  const workspaceState: string = path.join(workspace, 'node_modules/.pnpm-workspace-state-v1.json');
  const workspaceRef: { specifier: string; version: string } = {
    specifier: 'workspace:*',
    version: 'link:../library'
  };

  function lock(importer: object): string {
    return JSON.stringify({
      lockfileVersion: '9.0',
      importers: { '.': {}, '../../app': importer, '../../library': {} }
    });
  }

  async function wanted(importer: object): Promise<PnpmShrinkwrapFile> {
    return await PnpmShrinkwrapFile.loadFromStringAsync(lock(importer), { subspaceHasNoProjects: false });
  }

  function link(name: string, target: string = library): void {
    const file: string = path.join(modules, name);
    FileSystem.ensureFolder(path.dirname(file));
    FileSystem.ensureFolder(target);
    FileSystem.createSymbolicLinkJunction({ newLinkPath: file, linkTargetPath: target });
  }

  function isLinked(name: string): boolean {
    return !!fs.lstatSync(path.join(modules, name), { throwIfNoEntry: false })?.isSymbolicLink();
  }

  async function captureAsync(projectFolders: string[]): Promise<Set<string>> {
    return await captureLinkIdentitiesAsync(projectFolders, await getRealFoldersAsync([app, library]));
  }

  beforeEach(async () => {
    FileSystem.ensureFolder(store);
    JsonFile.save(
      {
        packageManager: 'pnpm@12.24.0',
        nodeLinker: 'isolated',
        virtualStoreDir: store,
        virtualStoreDirMaxLength: 60
      },
      manifest,
      { ensureFolderExists: true }
    );
    await new LastInstallFlag(workspace, {
      packageManager: 'pnpm',
      packageManagerVersion: '12.24.0'
    }).createAsync();
  });

  afterEach(async () => {
    await FileSystem.deleteFolderAsync(root);
  });

  it('diffs all dependency groups against the previously installed graph, including dangling aliases', async () => {
    link('@scope/dev');
    link('keep');
    link('alias', path.join(store, 'real@1.0.0/node_modules/real'));
    FileSystem.writeFile(
      installed,
      lock({
        dependencies: { keep: workspaceRef },
        devDependencies: { '@scope/dev': workspaceRef },
        optionalDependencies: { alias: { specifier: 'npm:real@1', version: 'real@1.0.0' } }
      })
    );
    const links: PnpmDirectLinks = new PnpmDirectLinks(workspace);
    await links.capturePreviousInstallAsync(projects);
    await FileSystem.deleteFolderAsync(store);
    const retry: PnpmDirectLinks = new PnpmDirectLinks(workspace);
    await retry.capturePreviousInstallAsync(projects);
    await retry.reconcileAsync(root, [app], await wanted({ devDependencies: { keep: workspaceRef } }));
    expect(isLinked('@scope/dev')).toBe(false);
    expect(isLinked('alias')).toBe(false);
    expect(isLinked('keep')).toBe(true);
    expect(FileSystem.exists(library)).toBe(true);
  });

  it('recovers PNPM 8 links from v6 even after a filtered migration recycles the old store', async () => {
    await new LastInstallFlag(workspace, {
      packageManager: 'pnpm',
      packageManagerVersion: '8.14.0'
    }).createAsync();
    JsonFile.save(
      { packageManager: 'pnpm@8.14.0', nodeLinker: 'isolated', virtualStoreDir: store },
      manifest
    );
    const alias: string = '/@scope/pkg@1.0.0(peer@2.0.0)';
    const tarball: string = 'file:../../example.tgz';
    const hosted: string = '@host/path/example@1.0.0.tgz(react@18.0.0)';
    JsonFile.save(
      {
        lockfileVersion: '6.0',
        importers: {
          '../../app': {
            dependencies: {
              alias: { specifier: 'npm:@scope/pkg@1', version: alias },
              repointed: { specifier: 'npm:@scope/pkg@1', version: alias },
              fresh: { specifier: 'https://host/path/example@1.0.0.tgz', version: hosted },
              frozen: { specifier: 'https://host/path/example@1.0.0.tgz', version: hosted }
            },
            devDependencies: { '@scope/dev': workspaceRef },
            optionalDependencies: { file: { specifier: 'file:../example.tgz', version: tarball } }
          }
        },
        packages: { [alias]: {}, [tarball]: { name: 'example' }, [hosted]: { name: 'example' } }
      },
      installed
    );
    link('@scope/dev');
    link('alias', path.join(store, '@scope+pkg@1.0.0_peer@2.0.0/node_modules/@scope/pkg'));
    link('repointed', path.join(store, '@scope+pkg@1.0.0_peer@3.0.0/node_modules/@scope/pkg'));
    link('file', path.join(store, 'file+..+..+example.tgz/node_modules/example'));
    link('fresh', path.join(store, '@host+path@example@1.0.0.tgz_react@18.0.0/node_modules/example'));
    link('frozen', path.join(store, '@host+path+example@1.0.0.tgz_react@18.0.0/node_modules/example'));

    const links: PnpmDirectLinks = new PnpmDirectLinks(workspace);
    await links.capturePreviousInstallAsync(projects);
    await FileSystem.deleteFolderAsync(store);
    JsonFile.save(
      {
        packageManager: 'pnpm@12.24.0',
        nodeLinker: 'isolated',
        virtualStoreDir: '.pnpm',
        virtualStoreDirMaxLength: 60
      },
      manifest
    );
    await links.reconcileAsync(root, [library], await wanted({}));
    expect(isLinked('@scope/dev')).toBe(true);
    const retry: PnpmDirectLinks = new PnpmDirectLinks(workspace);
    await retry.capturePreviousInstallAsync(projects);
    await retry.reconcileAsync(root, [app], await wanted({}));
    for (const name of ['@scope/dev', 'alias', 'file', 'fresh', 'frozen']) {
      expect(isLinked(name)).toBe(false);
    }
    expect(isLinked('repointed')).toBe(true);
  });

  it('uses the previous PNPM 9 length and base32 hash, not a stale PNPM 12 receipt', async () => {
    const links: PnpmDirectLinks = new PnpmDirectLinks(workspace);
    await links.reconcileAsync(root, [app], await wanted({}));
    JsonFile.save(
      {
        packageManager: 'pnpm@9.15.9',
        nodeLinker: 'isolated',
        virtualStoreDir: store,
        virtualStoreDirMaxLength: 36
      },
      manifest
    );
    FileSystem.writeFile(
      installed,
      lock({ dependencies: { SomePackage: { specifier: '1', version: '1.0.0' } } })
    );
    link('SomePackage', path.join(store, 'SomePacka_qzximwrbggpdi5hqpvpblqaxym/node_modules/SomePackage'));
    await new LastInstallFlag(workspace, {
      packageManager: 'pnpm',
      packageManagerVersion: '9.15.9'
    }).createAsync();
    await links.capturePreviousInstallAsync(projects);
    await links.reconcileAsync(root, [app], await wanted({}));
    expect(isLinked('SomePackage')).toBe(false);
  });

  it('preserves the PNPM 12 receipt for a project skipped by a filtered legacy install', async () => {
    const links: PnpmDirectLinks = new PnpmDirectLinks(workspace);
    link('dev');
    link('foo', path.join(store, 'foo@1.0.0/node_modules/foo'));
    await links.reconcileAsync(
      root,
      [app],
      await wanted({
        devDependencies: { dev: workspaceRef },
        dependencies: { foo: { specifier: '1', version: '1.0.0' } }
      })
    );
    JsonFile.save(
      {
        packageManager: 'pnpm@9.15.9',
        nodeLinker: 'isolated',
        virtualStoreDir: store,
        virtualStoreDirMaxLength: 120
      },
      manifest
    );
    FileSystem.writeFile(installed, lock({ dependencies: { foo: { specifier: '2', version: '2.0.0' } } }));
    const flag: LastInstallFlag = new LastInstallFlag(workspace, {
      packageManager: 'pnpm',
      packageManagerVersion: '9.15.9',
      selectedProjectNames: ['library']
    });
    await flag.createAsync();
    await links.capturePreviousInstallAsync(projects);
    // A failed attempt clears last-install.flag before the package manager runs.
    await flag.clearAsync();
    await links.capturePreviousInstallAsync(projects);
    await links.reconcileAsync(root, [app], await wanted({}));
    expect(isLinked('foo')).toBe(false);
    expect(isLinked('dev')).toBe(false);
  });

  it('does not claim unselected manual links on first capture and tracks successive legacy selections', async () => {
    const links: PnpmDirectLinks = new PnpmDirectLinks(workspace);
    JsonFile.save(
      {
        packageManager: 'pnpm@9.15.9',
        nodeLinker: 'isolated',
        virtualStoreDir: store,
        virtualStoreDirMaxLength: 120
      },
      manifest
    );
    await new LastInstallFlag(workspace, {
      packageManager: 'pnpm',
      packageManagerVersion: '9.15.9',
      selectedProjectNames: ['library']
    }).createAsync();
    link('manual');
    FileSystem.writeFile(installed, lock({ dependencies: { manual: workspaceRef } }));
    await links.capturePreviousInstallAsync(projects);
    link('foo', path.join(store, 'foo@2.0.0/node_modules/foo'));
    await links.reconcileAsync(
      root,
      [app],
      await wanted({ dependencies: { foo: { specifier: '2', version: '2.0.0' } } })
    );
    await links.reconcileAsync(root, [library], await wanted({}));
    await links.capturePreviousInstallAsync(projects);
    await links.reconcileAsync(root, [app], await wanted({}));
    expect(isLinked('foo')).toBe(false);
    expect(isLinked('manual')).toBe(true);
  });

  it('retains unselected importers across filtered installs, then removes their last link and only its shims', async () => {
    link('lib');
    const bin: string = path.join(modules, '.bin');
    FileSystem.ensureFolder(bin);
    FileSystem.writeFile(path.join(bin, 'tool'), `#!/bin/sh\n# cmd-shim-target=${modules}/lib/index.js\n`);
    FileSystem.writeFile(path.join(bin, 'tool.cmd'), '@SETLOCAL\r\nnode "%~dp0\\..\\lib\\index.js" %*\r\n');
    FileSystem.writeFile(
      path.join(bin, 'legacy.CMD'),
      '@SETLOCAL\r\nnode  "%~dp0\\..\\lib\\index.js" %*\r\n'
    );
    FileSystem.writeFile(path.join(bin, 'tool.ps1'), '#!/usr/bin/env pwsh\n& "$basedir/../lib/index.js"');
    FileSystem.writeFile(
      path.join(bin, 'unicode.ps1'),
      '\uFEFF#!/usr/bin/env pwsh\n$new_node_path="C:\\\u00e9t\u00e9\\node_modules"\n& "$basedir/../lib/index.js"'
    );
    const legacy: string =
      '#!/bin/sh\n  exec "$basedir/node"  "$basedir/../lib/index.js" "$@"\n' +
      '  exec node  "$basedir/../lib/index.js" "$@"\n';
    FileSystem.writeFile(path.join(bin, 'legacy'), legacy);
    FileSystem.writeFile(path.join(bin, 'custom'), legacy.replace('exec node', 'echo'));
    FileSystem.writeFile(path.join(bin, 'other'), `#!/bin/sh\n# cmd-shim-target=${modules}/lib2/index.js\n`);
    FileSystem.writeFile(path.join(bin, 'manual'), 'node ../lib/index.js');

    const first: PnpmDirectLinks = new PnpmDirectLinks(workspace);
    await first.reconcileAsync(root, [app], await wanted({ dependencies: { lib: workspaceRef } }));
    const filtered: PnpmDirectLinks = new PnpmDirectLinks(workspace);
    await filtered.reconcileAsync(root, [library], await wanted({}));
    expect(isLinked('lib')).toBe(true);
    const full: PnpmDirectLinks = new PnpmDirectLinks(workspace);
    await full.reconcileAsync(root, [app, library], await wanted({}));
    expect(isLinked('lib')).toBe(false);
    expect(FileSystem.readFolderItemNames(bin).sort()).toEqual(['custom', 'manual', 'other']);
  });

  it('removes a differently cased obsolete link only if it is a separate file system entry', async () => {
    link('OldTool');
    const links: PnpmDirectLinks = new PnpmDirectLinks(workspace);
    await links.reconcileAsync(root, [app], await wanted({ dependencies: { OldTool: workspaceRef } }));
    // PNPM creates a second link on a case-sensitive file system and reuses the first one otherwise.
    const caseSensitive: boolean = !FileSystem.exists(path.join(modules, 'oldtool'));
    if (caseSensitive) {
      link('oldtool');
    }
    await links.reconcileAsync(root, [app], await wanted({ dependencies: { oldtool: workspaceRef } }));
    expect(fs.readdirSync(modules)).toEqual([caseSensitive ? 'oldtool' : 'OldTool']);
    expect(isLinked('oldtool')).toBe(true);
  });

  it('does not claim existing links from a wanted graph without a successful installation marker', async () => {
    link('unknown');
    FileSystem.writeFile(installed, lock({ dependencies: { unknown: workspaceRef } }));
    await new LastInstallFlag(workspace).clearAsync();
    const links: PnpmDirectLinks = new PnpmDirectLinks(workspace);
    await links.capturePreviousInstallAsync(projects);
    await links.reconcileAsync(root, [app], await wanted({}));
    expect(isLinked('unknown')).toBe(true);
  });

  it('keeps the previous installed graph until a repair succeeds after a hook rejects the new graph', async () => {
    link('previous');
    link('manual');
    const links: PnpmDirectLinks = new PnpmDirectLinks(workspace);
    await links.reconcileAsync(root, [app], await wanted({ dependencies: { previous: workspaceRef } }));
    const before = await captureAsync([app]);
    link('rejected');
    const added = await captureAsync([app]);
    for (const identity of before) {
      added.delete(identity);
    }
    links.recordRejectedLink(app, 'rejected', library);
    await links.reconcileAsync(
      root,
      [app],
      await wanted({ dependencies: { manual: workspaceRef, rejected: workspaceRef } }),
      false,
      added
    );
    expect(isLinked('previous')).toBe(true);
    await new PnpmDirectLinks(workspace).reconcileAsync(root, [app], await wanted({}));
    expect(isLinked('previous')).toBe(false);
    expect(isLinked('rejected')).toBe(false);
    expect(isLinked('manual')).toBe(true);
  });

  it('remembers only materialized, selected hook links and leaves later replacements alone', async () => {
    const manual: string = path.join(root, 'manual');
    const sameCommand: string = path.join(modules, '.bin', 'same.cmd');
    link('@scope/one');
    link('two');
    link('replaced');
    link('same');
    link('wrong', manual);
    link('unselected');
    const first: PnpmDirectLinks = new PnpmDirectLinks(workspace);
    for (const name of ['@scope/one', 'two', 'replaced', 'same', 'wrong', 'missing']) {
      first.recordRejectedLink(app, name, library);
    }
    first.recordRejectedLink(app, 'two', manual);
    await first.reconcileAsync(root, [app], await wanted({}));
    const filtered: PnpmDirectLinks = new PnpmDirectLinks(workspace);
    filtered.recordRejectedLink(app, 'unselected', library);
    await filtered.reconcileAsync(root, [library], await wanted({}));
    FileSystem.deleteFile(path.join(modules, 'replaced'));
    link('replaced', manual);
    // Keep the original entry so that the replacement can't reuse its inode.
    fs.renameSync(path.join(modules, 'same'), path.join(root, 'same-original'));
    link('same');
    FileSystem.writeFile(sameCommand, '@SETLOCAL\r\n"%~dp0\\..\\same\\bin\\cli.js" %*\r\n', {
      ensureFolderExists: true
    });
    link('missing');

    await new PnpmDirectLinks(workspace).reconcileAsync(root, [app], await wanted({}));
    expect(isLinked('@scope/one')).toBe(false);
    expect(isLinked('two')).toBe(false);
    expect(isLinked('replaced')).toBe(true);
    // A developer's replacement that links to the same project is not the rejected link.
    expect(isLinked('same')).toBe(true);
    expect(FileSystem.exists(sameCommand)).toBe(true);
    expect(isLinked('wrong')).toBe(true);
    expect(isLinked('missing')).toBe(true);
    expect(isLinked('unselected')).toBe(true);
  });

  it('recognizes native PNPM 12 file links with non-ASCII capitals or hashed literal parentheses', async () => {
    link('unicode', path.join(store, 'example@file+..+..+\u00c9t\u00e9.tgz/node_modules/example'));
    link(
      'literal',
      path.join(store, 'example@file+..+..+pkg_test_a17bdfa1a481a7175dc535a69248b272/node_modules/example')
    );
    const first: PnpmDirectLinks = new PnpmDirectLinks(workspace);
    await first.reconcileAsync(
      root,
      [app],
      await wanted({
        dependencies: {
          unicode: {
            specifier: 'file:../\u00c9t\u00e9.tgz',
            version: 'example@file:../../\u00c9t\u00e9.tgz'
          },
          literal: { specifier: 'file:../pkg(test).tgz', version: 'example@file:../../pkg(test).tgz' }
        }
      })
    );
    await first.reconcileAsync(root, [app], await wanted({}));
    expect(isLinked('unicode')).toBe(false);
    expect(isLinked('literal')).toBe(false);
  });

  it('removes rejected project links but not store links with the global virtual store', async () => {
    const shared: string = path.join(root, 'cas/links');
    JsonFile.save(
      {
        packageManager: 'pnpm@12.24.0',
        nodeLinker: 'isolated',
        storeDir: path.join(root, 'cas'),
        virtualStoreDir: shared,
        virtualStoreDirMaxLength: 60
      },
      manifest
    );
    link('rejected');
    link('stored', path.join(shared, 'stored@1.0.0/node_modules/stored'));
    const first: PnpmDirectLinks = new PnpmDirectLinks(workspace, true);
    first.recordRejectedLink(app, 'rejected', library);
    await first.reconcileAsync(
      root,
      [app],
      await wanted({ dependencies: { stored: { specifier: '1.0.0', version: '1.0.0' } } })
    );

    await new PnpmDirectLinks(workspace, true).reconcileAsync(root, [app], await wanted({}));
    expect(isLinked('rejected')).toBe(false);
    expect(isLinked('stored')).toBe(true);
  });

  it('does not claim records from an installation that used the global virtual store', async () => {
    const cas: string = path.join(root, 'cas');
    const shared: string = path.join(cas, 'links');
    JsonFile.save(
      {
        packageManager: 'pnpm@12.24.0',
        nodeLinker: 'isolated',
        storeDir: cas,
        virtualStoreDir: shared,
        virtualStoreDirMaxLength: 60
      },
      manifest
    );
    // Older PNPM releases kept the current lockfile in the shared folder, where another checkout can replace it.
    JsonFile.save({ settings: { enableGlobalVirtualStore: true } }, workspaceState);
    FileSystem.writeFile(path.join(shared, 'lock.yaml'), lock({ dependencies: { other: workspaceRef } }), {
      ensureFolderExists: true
    });
    link('other');
    const links: PnpmDirectLinks = new PnpmDirectLinks(workspace);
    await links.capturePreviousInstallAsync(projects);
    await links.reconcileAsync(root, [app], await wanted({}));
    expect(await links.hasReceiptAsync()).toBe(false);

    // Rush's marker identifies a global virtual store that PNPM 12 moved with virtualStoreDir.
    FileSystem.deleteFile(workspaceState);
    JsonFile.save(
      {
        packageManager: 'pnpm@12.24.0',
        nodeLinker: 'isolated',
        virtualStoreDir: store,
        virtualStoreDirMaxLength: 60
      },
      manifest
    );
    FileSystem.writeFile(installed, lock({ dependencies: { other: workspaceRef } }));
    await new LastInstallFlag(workspace, {
      packageManager: 'pnpm',
      packageManagerVersion: '12.24.0',
      pnpmGlobalVirtualStore: true
    }).createAsync();
    await links.capturePreviousInstallAsync(projects);
    await links.reconcileAsync(root, [app], await wanted({}));
    expect(isLinked('other')).toBe(true);
  });

  it.each(['10.26.0', 10])(
    'keeps a PNPM 10 store at the default global location private with a flag for version %p',
    async (packageManagerVersion) => {
      const cas: string = path.join(root, 'cas');
      JsonFile.save(
        {
          packageManager: 'pnpm@10.27.0',
          nodeLinker: 'isolated',
          storeDir: cas,
          virtualStoreDir: path.join(cas, 'links'),
          virtualStoreDirMaxLength: 60
        },
        manifest
      );
      await new LastInstallFlag(workspace, {
        packageManager: 'pnpm',
        packageManagerVersion: packageManagerVersion as string,
        pnpmGlobalVirtualStore: true
      }).createAsync();
      await expect(
        new PnpmDirectLinks(workspace).capturePreviousInstallAsync(projects)
      ).resolves.toMatchObject({ virtualStoreDir: path.join(cas, 'links'), isExternal: true });
    }
  );

  it('does not prune links while the installation uses the global virtual store', async () => {
    link('lib');
    const links: PnpmDirectLinks = new PnpmDirectLinks(workspace);
    await links.reconcileAsync(root, [app], await wanted({ dependencies: { lib: workspaceRef } }));
    const cas: string = path.join(root, 'cas');
    JsonFile.save({ settings: { enableGlobalVirtualStore: true } }, workspaceState);
    JsonFile.save(
      {
        packageManager: 'pnpm@12.24.0',
        nodeLinker: 'isolated',
        storeDir: cas,
        virtualStoreDir: path.join(cas, 'links'),
        virtualStoreDirMaxLength: 60
      },
      manifest
    );
    await links.reconcileAsync(root, [app], await wanted({}));
    expect(isLinked('lib')).toBe(true);
  });

  it('preserves real directories, replaced or unrelated links, and redirected scopes and bins', async () => {
    const elsewhere: string = path.join(root, 'elsewhere');
    link('removed');
    link('manual');
    link('replaced', elsewhere);
    link('foo', path.join(store, 'foo@2.0.0/node_modules/foo'));
    link('peer', path.join(store, 'peer@1.0.0_react@17.0.0/node_modules/peer'));
    link('@scope', elsewhere);
    link('@scope/lib');
    link('.bin', elsewhere);
    FileSystem.ensureFolder(path.join(modules, 'folder'));
    FileSystem.writeFile(path.join(elsewhere, 'tool'), `#!/bin/sh\n# cmd-shim-target=${modules}/removed/a\n`);
    FileSystem.writeFile(
      installed,
      lock({
        dependencies: {
          removed: workspaceRef,
          replaced: workspaceRef,
          foo: { specifier: '1.0.0', version: '1.0.0' },
          peer: { specifier: '1.0.0', version: '1.0.0(react@18.0.0)' },
          folder: workspaceRef,
          '@scope/lib': workspaceRef,
          '../elsewhere/lib': workspaceRef
        }
      })
    );
    const links: PnpmDirectLinks = new PnpmDirectLinks(workspace);
    await links.capturePreviousInstallAsync(projects);
    await links.reconcileAsync(root, [app], await wanted({}));
    expect(isLinked('removed')).toBe(false);
    expect(isLinked('manual')).toBe(true);
    expect(isLinked('replaced')).toBe(true);
    expect(isLinked('foo')).toBe(true);
    expect(isLinked('peer')).toBe(true);
    expect(isLinked('@scope/lib')).toBe(true);
    expect(FileSystem.exists(path.join(modules, 'folder'))).toBe(true);
    expect(FileSystem.exists(path.join(elsewhere, 'tool'))).toBe(true);
  });

  describe(removeUndeclaredProjectLinksAsync.name, () => {
    afterEach(() => {
      jest.restoreAllMocks();
    });

    it('matches the link identity even when rush.json uses different project folder casing', async () => {
      link('library');
      const project: string = process.platform === 'win32' ? path.join(root, 'APP') : app;
      const result = await removeUndeclaredProjectLinksAsync(
        root,
        new Map([[project, new Set<string>()]]),
        [project, library],
        await captureAsync([project]),
        false
      );
      expect(result.removed).toHaveLength(1);
      expect(isLinked('library')).toBe(false);
    });

    it('keeps an undeclared link that is the same file system entry as a differently cased declaration', async () => {
      link('library');
      const caseInsensitive: boolean = FileSystem.exists(path.join(modules, 'LIBRARY'));
      const result = await removeUndeclaredProjectLinksAsync(
        root,
        new Map([[app, new Set(['Library'])]]),
        [app, library],
        await captureAsync([app]),
        false
      );
      expect(isLinked('library')).toBe(caseInsensitive);
      expect(result).toEqual({
        removed: caseInsensitive ? [] : [path.join(modules, 'library')],
        unverified: [],
        redirected: [],
        failed: []
      });
    });

    it('reports entries that it cannot read without failing or losing earlier removals', async () => {
      // A cycle of links makes stat and realpath fail with ELOOP.
      const createLoop = (entry: string): void => {
        const other: string = path.join(root, `loop-${path.relative(root, entry).replace(/[\\/]/g, '-')}`);
        FileSystem.ensureFolder(other);
        FileSystem.ensureFolder(path.dirname(entry));
        FileSystem.createSymbolicLinkJunction({ newLinkPath: entry, linkTargetPath: other });
        FileSystem.deleteFolder(other);
        FileSystem.createSymbolicLinkJunction({ newLinkPath: other, linkTargetPath: entry });
      };
      const unreadable: string = path.join(root, 'unreadable');
      const unselected: string = path.join(root, 'unselected');
      link('library');
      const added = await captureAsync([app]);
      createLoop(unselected);
      createLoop(path.join(modules, '@loop'));
      createLoop(path.join(modules, 'zz'));
      createLoop(path.join(unreadable, 'node_modules'));
      const result = await removeUndeclaredProjectLinksAsync(
        root,
        new Map([
          [app, new Set<string>()],
          [unreadable, new Set<string>()]
        ]),
        [app, library, unreadable, unselected],
        added,
        false
      );
      expect(result.removed).toEqual([path.join(modules, 'library')]);
      expect(result.redirected).toEqual([]);
      expect(result.failed.sort((a, b) => a.path.localeCompare(b.path))).toEqual([
        { path: path.join(modules, '@loop'), reason: 'ELOOP' },
        { path: path.join(modules, 'zz'), reason: 'ELOOP' },
        // The warning names the node_modules folder, not the project folder.
        { path: path.join(unreadable, 'node_modules'), reason: 'ELOOP' },
        { path: unselected, reason: 'ELOOP' }
      ]);
      expect(isLinked('library')).toBe(false);
    });

    it('reports only the links that it removed, even if a command disappears while it checks them', async () => {
      link('library');
      link('vanished', app);
      FileSystem.writeFile(path.join(modules, '.bin', 'library.cmd'), '@SETLOCAL\n', {
        ensureFolderExists: true
      });
      // A later command of the same link
      const command: string = path.join(modules, '.bin', 'library2.cmd');
      FileSystem.writeFile(command, '@SETLOCAL\r\n"%~dp0\\..\\library\\bin\\cli.js" %*\r\n');
      const { deleteFileAsync, readFileAsync } = FileSystem;
      jest.spyOn(FileSystem, 'readFileAsync').mockImplementation(async (filePath, options) => {
        if (path.basename(filePath) === 'library.cmd') {
          throw Object.assign(new Error('not found'), { code: 'ENOENT', errno: -2, syscall: 'open' });
        }
        return await readFileAsync.call(FileSystem, filePath, options);
      });
      jest.spyOn(FileSystem, 'deleteFileAsync').mockImplementation(async (filePath, options) => {
        if (filePath === path.join(modules, 'vanished')) {
          // For example, another process removed the link after Rush checked it.
          await deleteFileAsync.call(FileSystem, filePath);
        }
        await deleteFileAsync.call(FileSystem, filePath, options);
      });
      const result = await removeUndeclaredProjectLinksAsync(
        root,
        new Map([[app, new Set<string>()]]),
        [app, library],
        await captureAsync([app]),
        false
      );
      expect(result).toEqual({
        removed: [path.join(modules, 'library')],
        unverified: [],
        redirected: [],
        failed: []
      });
      expect(isLinked('library')).toBe(false);
      expect(isLinked('vanished')).toBe(false);
      expect(FileSystem.exists(command)).toBe(false);
    });

    it.each(['pending', 'rejected'])(
      'keeps a replaced %s link and its command during bin cleanup',
      async (kind) => {
        link('library');
        const command: string = path.join(modules, '.bin', 'library.cmd');
        const replacement: string = '@SETLOCAL\r\n"%~dp0\\..\\library\\bin\\replacement.js" %*\r\n';
        FileSystem.ensureFolder(path.dirname(command));
        const added: Set<string> = await captureAsync([app]);
        if (kind === 'rejected') {
          const links: PnpmDirectLinks = new PnpmDirectLinks(workspace);
          links.recordRejectedLink(app, 'library', library);
          await links.reconcileAsync(root, [app], await wanted({}));
        }
        const { readFolderItemsAsync } = FileSystem;
        jest.spyOn(FileSystem, 'readFolderItemsAsync').mockImplementationOnce(async (folderPath, options) => {
          // Keep the original entry so that the replacement can't reuse its inode.
          fs.renameSync(path.join(modules, 'library'), path.join(root, 'library-original'));
          link('library');
          FileSystem.writeFile(command, replacement);
          return await readFolderItemsAsync.call(FileSystem, folderPath, options);
        });
        if (kind === 'rejected') {
          await new PnpmDirectLinks(workspace).reconcileAsync(root, [app], await wanted({}));
        } else {
          const result = await removeUndeclaredProjectLinksAsync(
            root,
            new Map([[app, new Set<string>()]]),
            [app, library],
            added,
            false
          );
          expect(result.removed).toEqual([]);
        }
        expect(isLinked('library')).toBe(true);
        expect(FileSystem.readFile(command)).toBe(replacement);
      }
    );
  });
});
