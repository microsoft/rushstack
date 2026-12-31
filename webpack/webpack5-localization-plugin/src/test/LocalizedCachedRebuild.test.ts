// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

jest.disableAutomock();
import { resolve } from 'node:path';
import { promisify } from 'node:util';

import webpack, { type Compiler, type Stats } from 'webpack';
import { Volume } from 'memfs/lib/volume';

import { LocalizationPlugin } from '../LocalizationPlugin';
import type { ILocalizationStats } from '../interfaces';
import { MemFSPlugin } from './MemFSPlugin';

interface IBuildResult {
  errors: string[];
  assetNames: string[];
  localizationStats: ILocalizationStats | undefined;
}

function createBuild(memoryFileSystem: Volume): {
  compiler: Compiler;
  buildAsync: () => Promise<IBuildResult>;
} {
  let localizationStats: ILocalizationStats | undefined;
  const compiler: Compiler = webpack({
    entry: { main: '/a/entry.js' },
    output: {
      path: '/release',
      filename: '[name]-[locale]-[contenthash].js',
      chunkFilename: 'chunks/[name]-[locale]-[contenthash].js'
    },
    module: {
      rules: [
        {
          test: /\.resjson$/,
          use: { loader: resolve(__dirname, '../loaders/resjson-loader.js') },
          type: 'json',
          sideEffects: false
        }
      ]
    },
    optimization: {
      minimize: false,
      moduleIds: 'named',
      realContentHash: false
    },
    cache: { type: 'memory' },
    context: '/',
    mode: 'production',
    plugins: [
      new LocalizationPlugin({
        localizedData: {
          defaultLocale: { localeName: 'LOCALE1' },
          translatedStrings: { LOCALE2: { '/a/strings.resjson': { test: 'baz' } } }
        },
        realContentHash: true,
        localizationStats: {
          callback: (stats: ILocalizationStats) => {
            localizationStats = stats;
          }
        }
      }),
      new MemFSPlugin(memoryFileSystem)
    ]
  });

  async function buildAsync(): Promise<IBuildResult> {
    const stats: Stats | undefined = await promisify(compiler.run.bind(compiler))();
    if (!stats) {
      throw new Error(`Expected stats`);
    }

    const { compilation } = stats;
    return {
      errors: compilation.errors.map(({ message }) => message),
      assetNames: Object.keys(compilation.assets).sort(),
      localizationStats
    };
  }

  return { compiler, buildAsync };
}

describe(LocalizationPlugin.name, () => {
  it('Rebuilds with cached localized chunks when realContentHash is set', async () => {
    const memoryFileSystem: Volume = new Volume();
    memoryFileSystem.fromJSON(
      {
        '/a/package.json': '{ "name": "a", "sideEffects": ["entry.js", "async.js"] }',
        '/a/async.js': `import strings from './strings.resjson'; console.log(strings.test);`,
        '/a/entry.js': `import(/* webpackChunkName: 'async' */ './async');`,
        '/a/strings.resjson': `{"test":"blah","_test.comment":"A string"}`
      },
      '/'
    );

    const { compiler, buildAsync } = createBuild(memoryFileSystem);
    await buildAsync();

    // Change a module that is not in the localized chunk
    memoryFileSystem.writeFileSync(
      '/a/entry.js',
      `console.log('changed');import(/* webpackChunkName: 'async' */ './async');`
    );

    const rebuildResult: IBuildResult = await buildAsync();
    await promisify(compiler.close.bind(compiler))();

    const { compiler: freshCompiler, buildAsync: freshBuildAsync } = createBuild(memoryFileSystem);
    const freshResult: IBuildResult = await freshBuildAsync();
    await promisify(freshCompiler.close.bind(freshCompiler))();

    expect(rebuildResult.errors).toEqual([]);
    expect(rebuildResult).toEqual(freshResult);
  });
});
