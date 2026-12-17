// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import webpack, { type Compiler, type Stats } from 'webpack';

import { WorkspaceLayoutCache } from '../WorkspaceLayoutCache';
import { WorkspaceResolvePlugin } from '../WorkspaceResolvePlugin';

describe(WorkspaceResolvePlugin.name, () => {
  it('rejects unknown context formats', () => {
    expect(
      () =>
        new WorkspaceLayoutCache({
          cacheData: JSON.parse('{"basePath":"/workspace/","contexts":{"version":3,"entries":[]}}')
        })
    ).toThrow('Unsupported resolver cache context format');
  });

  it('keeps explicit aliases to the same package when excluding implicit self-references', () => {
    const cache: WorkspaceLayoutCache = new WorkspaceLayoutCache({
      cacheData: {
        basePath: '/workspace/',
        contexts: [{ root: 'parent', name: 'parent', deps: { alias: 0 } }]
      },
      resolverPathSeparator: '/'
    });
    const parent = cache.contextLookup.findLongestPrefixMatch('/workspace/parent')!.value;
    expect(parent.findDependency('parent/self', false)).toBeUndefined();
    expect(parent.findDependency('alias/self', false)?.value).toBe(parent);
    expect(parent.findDependency('parent/self')?.value).toBe(parent);
  });

  it('matches the full installed package name when resolving through node_modules', () => {
    const cache: WorkspaceLayoutCache = new WorkspaceLayoutCache({
      cacheData: {
        basePath: '/store/node_modules/',
        contexts: [
          { root: '@scope/parent', name: '@scope/parent' },
          { root: 'alias', name: 'parent' }
        ]
      },
      resolverPathSeparator: '\\'
    });
    const scoped = cache.contextLookup.findLongestPrefixMatch('\\store\\node_modules\\@scope\\parent')!.value;
    const alias = cache.contextLookup.findLongestPrefixMatch('\\store\\node_modules\\alias')!.value;
    expect(scoped.findDependency('@scope/parent/self', false)?.value).toBe(scoped);
    expect(alias.findDependency('parent/self', false)).toBeUndefined();
  });

  it('resolves root links with missing and unnamed manifests', async () => {
    const root: string = await fs.mkdtemp(path.join(os.tmpdir(), 'workspace-resolve-'));
    const project: string = path.join(root, 'project');
    const parent: string = path.join(root, 'store', 'parent');
    const target: string = path.join(parent, 'target');
    const unnamedTarget: string = path.join(parent, 'unnamed');
    const outer: string = path.join(parent, 'outer');
    const inner: string = path.join(outer, 'inner');
    const dependency: string = path.join(root, 'store', 'dependency');
    const installedRoot: string = 'node_modules/.pnpm/parent@1.0.0/node_modules/parent';
    const installed: string = path.join(root, installedRoot);
    const installedTarget: string = path.join(installed, 'unnamed');
    const linkType: 'junction' | 'dir' = process.platform === 'win32' ? 'junction' : 'dir';
    let compiler: Compiler | undefined;
    try {
      await Promise.all([
        fs.mkdir(path.join(project, 'node_modules'), { recursive: true }),
        fs.mkdir(path.join(parent, 'node_modules'), { recursive: true }),
        fs.mkdir(target, { recursive: true }),
        fs.mkdir(unnamedTarget, { recursive: true }),
        fs.mkdir(installedTarget, { recursive: true }),
        fs.mkdir(inner, { recursive: true }),
        fs.mkdir(dependency, { recursive: true })
      ]);
      await Promise.all([
        fs.writeFile(path.join(project, 'package.json'), '{"name":"project"}'),
        fs.writeFile(
          path.join(project, 'index.js'),
          'module.exports = [require("alias"), require("unnamed"), require("nested"), require("parent")];'
        ),
        fs.writeFile(
          path.join(parent, 'package.json'),
          '{"name":"parent","exports":{".":"./parent.js","./self":"./self.js"}}'
        ),
        fs.writeFile(path.join(parent, 'parent.js'), 'module.exports = "wrong";'),
        fs.writeFile(path.join(parent, 'self.js'), 'module.exports = "parent";'),
        fs.writeFile(
          path.join(target, 'index.js'),
          'module.exports = [require("dependency"), require("parent/self")];'
        ),
        fs.writeFile(
          path.join(unnamedTarget, 'index.js'),
          `let self;
          try { self = require("parent/self"); } catch (error) { self = error.code; }
          module.exports = [require("dependency"), self];`
        ),
        fs.writeFile(path.join(unnamedTarget, 'package.json'), '{"main":"index.js"}'),
        fs.writeFile(
          path.join(installed, 'package.json'),
          '{"name":"parent","exports":{".":"./index.js","./self":"./self.js"}}'
        ),
        fs.writeFile(path.join(installed, 'index.js'), 'module.exports = require("alias-unnamed");'),
        fs.writeFile(path.join(installed, 'self.js'), 'module.exports = "installed";'),
        fs.writeFile(path.join(installedTarget, 'package.json'), '{}'),
        fs.writeFile(path.join(installedTarget, 'index.js'), 'module.exports = require("parent/self");'),
        fs.writeFile(path.join(outer, 'package.json'), '{}'),
        fs.writeFile(
          path.join(inner, 'package.json'),
          '{"name":"inner-name","exports":{".":"./index.js","./self":"./self.js"}}'
        ),
        fs.writeFile(path.join(inner, 'index.js'), 'module.exports = require("inner-name/self");'),
        fs.writeFile(path.join(inner, 'self.js'), 'module.exports = "nested";'),
        fs.writeFile(path.join(dependency, 'package.json'), '{"name":"dependency","main":"index.js"}'),
        fs.writeFile(path.join(dependency, 'index.js'), 'module.exports = "correct";'),
        fs.symlink(target, path.join(project, 'node_modules', 'alias'), linkType),
        fs.symlink(unnamedTarget, path.join(project, 'node_modules', 'unnamed'), linkType),
        fs.symlink(inner, path.join(project, 'node_modules', 'nested'), linkType),
        fs.symlink(installed, path.join(project, 'node_modules', 'parent'), linkType),
        fs.symlink(installedTarget, path.join(installed, '..', 'alias-unnamed'), linkType),
        fs.symlink(dependency, path.join(parent, 'node_modules', 'dependency'), linkType)
      ]);
      const expected = [['correct', 'parent'], ['correct', 'MODULE_NOT_FOUND'], 'nested', 'installed'];
      expect(require(path.join(project, 'index.js'))).toEqual(expected);

      const basePath: string = `${root.replace(/\\/g, '/')}/`;
      const cache: WorkspaceLayoutCache = new WorkspaceLayoutCache({
        cacheData: {
          basePath,
          contexts: {
            version: 2,
            entries: [
              { root: 'project', name: 'project', deps: { alias: 2, unnamed: 3, nested: 5, parent: 7 } },
              {
                root: 'store/parent',
                name: 'parent',
                deps: { dependency: 4 },
                dirInfoFiles: ['outer', 'outer/inner']
              },
              { root: 'store/parent/target', hasDescriptionFile: false },
              { root: 'store/parent/unnamed' },
              { root: 'store/dependency', name: 'dependency' },
              { root: 'store/parent/outer/inner', name: 'inner-name' },
              { root: 'store/parent/outer', dirInfoFiles: ['inner'] },
              {
                root: installedRoot,
                name: 'parent',
                deps: { 'alias-unnamed': 8 },
                dirInfoFiles: ['unnamed']
              },
              { root: `${installedRoot}/unnamed` }
            ]
          }
        }
      });
      compiler = webpack({
        mode: 'development',
        context: project,
        entry: './index.js',
        target: 'node',
        resolve: { plugins: [] },
        output: { path: path.join(root, 'dist'), filename: 'bundle.js', library: { type: 'commonjs2' } },
        plugins: [new WorkspaceResolvePlugin({ cache })]
      });
      const stats: Stats = await new Promise((resolve, reject) => {
        compiler!.run((error, result) => {
          if (error) return reject(error);
          if (!result) return reject(new Error('Webpack returned no stats'));
          resolve(result);
        });
      });
      expect(stats.toString({ all: false, errors: true })).toBe('');
      expect(require(path.join(root, 'dist', 'bundle.js'))).toEqual(expected);
    } finally {
      if (compiler) {
        await new Promise<void>((resolve, reject) =>
          compiler!.close((error) => (error ? reject(error) : resolve()))
        );
      }
      await fs.rm(root, { recursive: true, force: true });
    }
  }, 30_000);
});
