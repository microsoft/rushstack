// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import { ChildProcess } from 'node:child_process';
import { once } from 'node:events';

import { FileSystem, type IPackageJson, JsonFile, type JsonObject } from '@rushstack/node-core-library';

import { RushConfiguration } from '../../../api/RushConfiguration';
import type { IPnpmfileShimSettings } from '../IPnpmfile';
import { PnpmfileConfiguration } from '../PnpmfileConfiguration';
import { createHooks } from '../PnpmfileShim';

describe(PnpmfileConfiguration.name, () => {
  const repoPath: string = `${__dirname}/repo`;
  const rushFilename: string = `${repoPath}/rush3.json`;
  const rushConfiguration: RushConfiguration = RushConfiguration.loadFromConfigurationFile(rushFilename);
  const shimPath: string = `${rushConfiguration.defaultSubspace.getSubspaceTempFolderPath()}/pnpmfileSettings.json`;

  beforeAll(async () => {
    const subspace = rushConfiguration.defaultSubspace;
    await PnpmfileConfiguration.writeCommonTempPnpmfileShimAsync(
      rushConfiguration,
      subspace.getSubspaceTempFolderPath(),
      subspace,
      undefined
    );
  });

  it('should use the smallest-available SemVer range (preferredVersions)', async () => {
    const shimJson: JsonObject = await JsonFile.loadAsync(shimPath);
    expect(shimJson.allPreferredVersions).toHaveProperty('core-js', '3.6.5');
  });

  it('should use the smallest-available SemVer range (per-project)', async () => {
    const shimJson: JsonObject = await JsonFile.loadAsync(shimPath);
    expect(shimJson.allPreferredVersions).toHaveProperty('delay', '5.0.0');
  });

  it('should override preferredVersions when per-project versions conflict', async () => {
    const shimJson: JsonObject = await JsonFile.loadAsync(shimPath);
    expect(shimJson.allPreferredVersions).toHaveProperty('find-up', '5.0.0');
  });

  it.each([
    ['sync', '{ ...pkg }'],
    ['async', 'Promise.resolve({ ...pkg })'],
    ['thenable', '{ then(resolve) { resolve({ ...pkg }); } }']
  ])('refines preferred versions after a %s user hook', async (kind, expression) => {
    const userPnpmfilePath: string = `${__dirname}/temp/PnpmfileShim/${kind}.cjs`;
    await FileSystem.writeFileAsync(
      userPnpmfilePath,
      `module.exports = { hooks: { readPackage(pkg) { return ${expression}; } } };`,
      { ensureFolderExists: true }
    );
    const pnpmfileShimSettings: IPnpmfileShimSettings = {
      semverPath: require.resolve('semver'),
      allPreferredVersions: { ms: '2.1.2' },
      allowedAlternativeVersions: {},
      workspaceVersions: {},
      userPnpmfilePath
    };
    const result: IPackageJson | Promise<IPackageJson> = createHooks().readPackage!(
      { name: 'app', version: '1.0.0', dependencies: { ms: '^2.0.0' } },
      { log: () => {}, pnpmfileShimSettings }
    );
    expect(result instanceof Promise).toBe(kind !== 'sync');
    expect((await result).dependencies).toEqual({ ms: '2.1.2' });
  });

  it.each([
    ['hooks', '12.30.1', 'cjs', 'module.exports = { hooks: { updateConfig: (c) => c } };', true],
    // Only an ES module's default export provides hooks, and only from PNPM 12.6.
    [
      'CommonJS default',
      '12.30.1',
      'cjs',
      'module.exports = { default: { hooks: { updateConfig: (c) => c } } };',
      false
    ],
    ['ES module default', '12.30.1', 'mjs', 'export default { hooks: { updateConfig: (c) => c } };', true],
    ['ES module default', '11.29.1', 'mjs', 'export default { hooks: { updateConfig: (c) => c } };', false],
    ['readPackage only', '12.30.1', 'cjs', 'module.exports = { hooks: { readPackage: (p) => p } };', false]
  ])(
    'reports whether the global pnpmfile defines updateConfig (%s, PNPM %s)',
    async (kind, pnpmVersion, extension, source, expected) => {
      const globalPnpmfilePath: string = `${__dirname}/temp/PnpmfileWorker/${pnpmVersion}-${kind.replace(/ /g, '-')}.${extension}`;
      await FileSystem.writeFileAsync(globalPnpmfilePath, source, { ensureFolderExists: true });
      jest.replaceProperty(rushConfiguration, 'packageManagerToolVersion', pnpmVersion);
      const pnpmfileConfiguration: PnpmfileConfiguration = await PnpmfileConfiguration.initializeAsync(
        rushConfiguration,
        rushConfiguration.defaultSubspace,
        undefined
      );
      const result = await pnpmfileConfiguration.transformInWorkerAsync(
        [{ name: 'app', version: '1.0.0' }],
        globalPnpmfilePath
      );
      expect(result).toEqual({ packages: [{ name: 'app', version: '1.0.0' }], updateConfig: expected });
    }
  );

  it.each([
    ['throwing', 'readPackage() { throw new Error("needs updateConfig"); }', 'needs updateConfig'],
    // A configuration dependency that PNPM has yet to install.
    ['lazily importing', 'readPackage: (p) => require("missing-config-plugin")(p)', 'missing-config-plugin']
  ])(
    'reports updateConfig before running a %s readPackage hook that PNPM 10.8+ runs after it',
    async (kind, readPackage, error) => {
      const globalPnpmfilePath: string = `${__dirname}/temp/PnpmfileWorker/${kind}.cjs`;
      await FileSystem.writeFileAsync(
        globalPnpmfilePath,
        `module.exports = { hooks: { updateConfig: (c) => c, ${readPackage} } };`,
        { ensureFolderExists: true }
      );
      const transformAsync = async (pnpmVersion: string): Promise<unknown> => {
        jest.replaceProperty(rushConfiguration, 'packageManagerToolVersion', pnpmVersion);
        const pnpmfileConfiguration: PnpmfileConfiguration = await PnpmfileConfiguration.initializeAsync(
          rushConfiguration,
          rushConfiguration.defaultSubspace,
          undefined
        );
        return pnpmfileConfiguration.transformInWorkerAsync(
          [{ name: 'app', version: '1.0.0' }],
          globalPnpmfilePath
        );
      };
      for (const pnpmVersion of ['10.8.0', '12.30.1']) {
        await expect(transformAsync(pnpmVersion)).resolves.toMatchObject({ updateConfig: true });
      }
      // Earlier versions don't run updateConfig, so the hook only transforms packages.
      await expect(transformAsync('10.7.1')).rejects.toThrow(error);
    }
  );

  it('terminates the disposable worker even if the pnpmfile intercepts SIGTERM', async () => {
    const filename: string = `${__dirname}/temp/PnpmfileWorker/signal.cjs`;
    await FileSystem.writeFileAsync(filename, "process.on('SIGTERM', () => process.exit(1));", {
      ensureFolderExists: true
    });
    const kill = jest.spyOn(ChildProcess.prototype, 'kill');
    try {
      await expect(
        PnpmfileConfiguration.definesUpdateConfigHookAsync(filename, '12.30.1', {
          cwd: __dirname,
          env: process.env
        })
      ).resolves.toBe(false);
      const worker: ChildProcess = kill.mock.contexts[0];
      if (worker.exitCode === null && worker.signalCode === null) await once(worker, 'exit');
      expect(worker.signalCode).toBe('SIGKILL');
    } finally {
      kill.mockRestore();
    }
  });

  it('reports the signal that terminates the hook process', async () => {
    const filename: string = `${__dirname}/temp/PnpmfileWorker/killed.cjs`;
    await FileSystem.writeFileAsync(filename, 'module.exports = {};', { ensureFolderExists: true });
    // The same module object that PnpmfileConfiguration calls.
    const childProcessModule: typeof import('node:child_process') = require('node:child_process');
    const { fork } = childProcessModule;
    // For example, the operating system can kill the process when it runs out of memory.
    const spy = jest.spyOn(childProcessModule, 'fork').mockImplementation((...args: unknown[]) => {
      const child: ChildProcess = (fork as (...forkArgs: unknown[]) => ChildProcess)(...args);
      child.send = () => child.kill('SIGKILL');
      return child;
    });
    try {
      await expect(
        PnpmfileConfiguration.definesUpdateConfigHookAsync(filename, '12.30.1', {
          cwd: __dirname,
          env: process.env
        })
      ).rejects.toThrow('The PNPM hook process exited without a result (signal SIGKILL).');
    } finally {
      spy.mockRestore();
    }
  });

  describe('with PNPM catalogs', () => {
    const catalogRushConfiguration: RushConfiguration = RushConfiguration.loadFromConfigurationFile(
      `${__dirname}/repoWithCatalogs/rush.json`
    );
    const catalogShimPath: string = `${catalogRushConfiguration.defaultSubspace.getSubspaceTempFolderPath()}/pnpmfileSettings.json`;

    it('does not crash when a package in preferredVersions is referenced through a catalog', async () => {
      const subspace = catalogRushConfiguration.defaultSubspace;
      await PnpmfileConfiguration.writeCommonTempPnpmfileShimAsync(
        catalogRushConfiguration,
        subspace.getSubspaceTempFolderPath(),
        subspace,
        undefined
      );

      const shimJson: JsonObject = await JsonFile.loadAsync(catalogShimPath);
      expect(shimJson.allPreferredVersions).toEqual({
        typescript: '~5.8.2',
        tslib: '~2.3.1',
        eslint: '~9.37.0',
        // Not comparable as SemVer ranges, so the explicitly preferred versions win
        'aliased-dep': '^1.0.0',
        'git-dep': 'git+https://github.com/example/git-dep.git'
      });
    });

    it('narrows the dependency ranges of external packages to the catalog versions', async () => {
      const pnpmfileConfiguration: PnpmfileConfiguration = await PnpmfileConfiguration.initializeAsync(
        catalogRushConfiguration,
        catalogRushConfiguration.defaultSubspace,
        undefined
      );

      const transformed: IPackageJson = await pnpmfileConfiguration.transform({
        name: 'some-external-package',
        version: '1.0.0',
        dependencies: {
          typescript: '^5.0.0',
          tslib: '^2.0.0',
          eslint: '^9.0.0'
        }
      });
      expect(transformed.dependencies).toEqual({
        typescript: '~5.8.2',
        tslib: '~2.3.1',
        eslint: '~9.37.0'
      });
    });
  });
});
