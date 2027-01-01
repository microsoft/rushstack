// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import { spawnSync } from 'node:child_process';

import { FileSystem } from '@rushstack/node-core-library';

import { PnpmfileConfiguration } from '../PnpmfileConfiguration';

const tempFolderPath: string = `${__dirname}/temp/loadPnpmfileAsync`;
const NAMED: string = "export const hooks = { readPackage: () => 'named' };";
const DEFAULT: string = "export default { hooks: { readPackage: () => 'default', updateConfig: (c) => c } };";
const files: Record<string, string> = {
  'both.mjs': `${NAMED}\n${DEFAULT}`,
  'finders.mjs': `export const finders = {};\n${DEFAULT}`,
  'named-config.mjs': 'export const hooks = { updateConfig: (c) => c }; export default {};',
  'default.mjs': DEFAULT,
  'default-await.mjs': `await Promise.resolve();\n${DEFAULT}`,
  'named-await.mjs': `await Promise.resolve();\n${NAMED}`,
  'module/package.json': '{ "type": "module" }',
  'module/default.js': DEFAULT,
  'default.cjs':
    "module.exports = { default: { hooks: { readPackage: () => 'default', updateConfig: (c) => c } } };"
};
// Jest can't import ES modules, so load them in a separate Node process.
const LOAD_SCRIPT: string = [
  'const [loader, file, version] = process.argv.slice(1);',
  'require(loader).loadPnpmfileAsync(file, version).then(',
  "  (m) => process.stdout.write(m?.hooks?.readPackage?.() ?? 'none'),",
  '  (e) => process.stdout.write(e.code ?? e.message)',
  ');'
].join('\n');

describe('loadPnpmfileAsync', () => {
  const canRequireEsm: boolean =
    spawnSync(process.execPath, ['-p', 'process.features.require_module'], {
      encoding: 'utf8'
    }).stdout.trim() === 'true';

  beforeAll(async () => {
    await FileSystem.ensureEmptyFolderAsync(tempFolderPath);
    for (const [name, text] of Object.entries(files)) {
      await FileSystem.writeFileAsync(`${tempFolderPath}/${name}`, text, { ensureFolderExists: true });
    }
  });

  it.each([
    ['10.27.0', 'both.mjs', canRequireEsm ? 'named' : 'ERR_REQUIRE_ESM'],
    ['10.27.0', 'default.mjs', canRequireEsm ? 'none' : 'ERR_REQUIRE_ESM'],
    ['10.27.0', 'default-await.mjs', canRequireEsm ? 'ERR_REQUIRE_ASYNC_MODULE' : 'ERR_REQUIRE_ESM'],
    ['11.29.1', 'default-await.mjs', 'none'],
    ['11.29.1', 'named-await.mjs', 'named'],
    ['12.1.0', 'default.mjs', 'none'],
    ['12.24.0', 'both.mjs', 'named'],
    ['12.24.0', 'default.mjs', 'default'],
    ['12.24.0', 'default-await.mjs', 'default'],
    ['12.30.1', 'named-await.mjs', 'named'],
    ['12.30.1', 'module/default.js', 'default'],
    ['12.30.1', 'default.cjs', 'none']
  ])('loads hooks like PNPM %s from %s: %s', (pnpmVersion, name, expected) => {
    const { stdout, stderr } = spawnSync(
      process.execPath,
      ['-e', LOAD_SCRIPT, require.resolve('../loadPnpmfileAsync'), `${tempFolderPath}/${name}`, pnpmVersion],
      { encoding: 'utf8' }
    );
    // Show the error output if the process fails before writing its result.
    expect(stdout || stderr).toBe(expected);
  });

  it.each([
    ['10.27.0', 'default.mjs', canRequireEsm ? false : 'ERR_REQUIRE_ESM'],
    ['10.27.0', 'named-await.mjs', canRequireEsm ? 'ERR_REQUIRE_ASYNC_MODULE' : 'ERR_REQUIRE_ESM'],
    ['11.29.1', 'default-await.mjs', false],
    ['12.1.0', 'default.mjs', false],
    ['12.24.0', 'default-await.mjs', true],
    ['12.24.0', 'both.mjs', false],
    ['12.24.0', 'finders.mjs', false],
    ['12.24.0', 'named-config.mjs', true],
    ['12.30.1', 'default.cjs', false]
  ] as const)('probes only the exports PNPM %s loads from %s: %s', async (pnpmVersion, name, expected) => {
    const result = PnpmfileConfiguration.definesUpdateConfigHookAsync(
      `${tempFolderPath}/${name}`,
      pnpmVersion,
      {
        cwd: tempFolderPath,
        env: process.env
      }
    );
    if (typeof expected === 'string') {
      await expect(result).rejects.toMatchObject({ code: expected });
    } else {
      await expect(result).resolves.toBe(expected);
    }
  });
});
