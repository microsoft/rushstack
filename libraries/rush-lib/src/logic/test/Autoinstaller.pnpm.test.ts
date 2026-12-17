// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import { execFileSync } from 'node:child_process';
import * as path from 'node:path';
import { createHash } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import { createRequire } from 'node:module';

import { FileSystem, JsonFile, PackageJsonLookup, type IPackageJson } from '@rushstack/node-core-library';
import * as yaml from 'js-yaml';
import * as tar from 'tar';

import { Autoinstaller } from '../Autoinstaller';
import { InstallHelpers } from '../installManager/InstallHelpers';
import { RushConfiguration } from '../../api/RushConfiguration';
import type { RushGlobalFolder } from '../../api/RushGlobalFolder';
import { Utilities } from '../../utilities/Utilities';

interface ILockfile {
  packages: Record<string, { resolution: { integrity: string }; dependencies?: Record<string, string> }>;
  snapshots?: Record<string, { dependencies?: Record<string, string> }>;
  dependencies?: Record<string, { specifier: string; version: string }>;
  importers?: Record<string, { dependencies: NonNullable<ILockfile['dependencies']> }>;
}

interface IRegistryPackage {
  manifest: IPackageJson;
  tarball: Buffer;
  integrity: string;
}

interface IPnpmFixturePackageJson extends IPackageJson {
  pnpm: {
    overrides: Record<string, string>;
  };
}

const PROJECT_FOLDER: string = PackageJsonLookup.instance.tryGetPackageFolderFor(__dirname)!;
const TEST_FOLDER: string = path.join(PROJECT_FOLDER, 'temp/test/autoinstaller-pnpm');
const LIFECYCLE_SCRIPT: string =
  "node -e \"require('fs').writeFileSync(process.env.AUTOINSTALLER_LIFECYCLE_SENTINEL, 'ran')\"";

describe('Autoinstaller with real PNPM', () => {
  // By default, use the tool installed by Rush. An explicit path also permits testing older
  // PNPM releases and native executables without changing this repository's package-manager pin.
  const pnpmPath: string =
    process.env.PNPM_TEST_EXECUTABLE ??
    path.resolve(PROJECT_FOLDER, '../../common/temp/pnpm-local/node_modules/.bin/pnpm');
  let fixtureEnvironment: NodeJS.ProcessEnv;
  let rushConfiguration: RushConfiguration;

  function setPackageManagerSetting(name: string, value: string): void {
    for (const prefix of ['npm_config_', 'pnpm_config_']) {
      fixtureEnvironment[`${prefix}${name}`] = value;
    }
  }

  beforeEach(async () => {
    const originalEnvironment: NodeJS.ProcessEnv = process.env;
    await FileSystem.ensureEmptyFolderAsync(TEST_FOLDER);
    await FileSystem.ensureFolderAsync(`${TEST_FOLDER}/home`);
    await FileSystem.writeFileAsync(`${TEST_FOLDER}/empty.npmrc`, '');
    await FileSystem.writeFileAsync(`${TEST_FOLDER}/empty-global.npmrc`, '');
    fixtureEnvironment = {
      CI: 'true',
      HOME: `${TEST_FOLDER}/home`,
      USERPROFILE: `${TEST_FOLDER}/home`,
      APPDATA: `${TEST_FOLDER}/home/appdata`,
      LOCALAPPDATA: `${TEST_FOLDER}/home/localappdata`,
      XDG_CONFIG_HOME: `${TEST_FOLDER}/home/config`,
      XDG_CACHE_HOME: `${TEST_FOLDER}/home/cache`,
      XDG_DATA_HOME: `${TEST_FOLDER}/home/data`,
      XDG_STATE_HOME: `${TEST_FOLDER}/home/state`,
      TMPDIR: TEST_FOLDER,
      TMP: TEST_FOLDER,
      TEMP: TEST_FOLDER,
      AUTOINSTALLER_LIFECYCLE_SENTINEL: `${TEST_FOLDER}/lifecycle-ran`
    };
    // Inherit only executable lookup and OS variables, not CI registry settings, proxies or credentials.
    const inheritedVariableNames: Set<string> = new Set([
      'PATH',
      'PATHEXT',
      'SYSTEMROOT',
      'SYSTEMDRIVE',
      'WINDIR',
      'COMSPEC'
    ]);
    for (const name of Object.keys(originalEnvironment)) {
      const normalizedName: string = name.toUpperCase();
      if (inheritedVariableNames.has(normalizedName)) {
        fixtureEnvironment[normalizedName] = originalEnvironment[name];
      }
    }
    setPackageManagerSetting('userconfig', `${TEST_FOLDER}/empty.npmrc`);
    setPackageManagerSetting('globalconfig', `${TEST_FOLDER}/empty-global.npmrc`);
    setPackageManagerSetting('cache', `${TEST_FOLDER}/cache`);
    setPackageManagerSetting('store_dir', `${TEST_FOLDER}/store`);
    setPackageManagerSetting('ignore_scripts', 'true');
    setPackageManagerSetting('prefer_online', 'true');

    const version: string = (
      await Utilities.executeCommandAndCaptureOutputAsync({
        command: pnpmPath,
        args: ['--version'],
        workingDirectory: TEST_FOLDER,
        environment: fixtureEnvironment,
        keepEnvironment: true
      })
    ).trim();
    await JsonFile.saveAsync(
      { rushVersion: '5.0.0', pnpmVersion: version, projects: [] },
      `${TEST_FOLDER}/rush.json`
    );
    rushConfiguration = RushConfiguration.loadFromConfigurationFile(`${TEST_FOLDER}/rush.json`);
    Object.defineProperty(rushConfiguration, 'packageManagerToolFilename', { value: pnpmPath });
    jest.spyOn(InstallHelpers, 'ensureLocalPackageManagerAsync').mockResolvedValue(undefined);
    // Exercise Rush's environment overrides, but never inherit the CI host's environment in child_process.
    jest.replaceProperty(process, 'env', fixtureEnvironment);
    const executeCommandAsync: typeof Utilities.executeCommandAsync = Utilities.executeCommandAsync;
    jest.spyOn(Utilities, 'executeCommandAsync').mockImplementation(async (options) => {
      expect(options.command).toBe(pnpmPath);
      await executeCommandAsync({ ...options, environment: options.environment ?? fixtureEnvironment });
    });
  }, 60_000);

  afterEach(async () => {
    jest.restoreAllMocks();
    await FileSystem.deleteFolderAsync(TEST_FOLDER);
  });

  it.each(['branch lockfiles', 'inherited settings'])(
    'updates the canonical lockfile despite %s',
    async (scenario) => {
      setPackageManagerSetting('offline', 'true');
      const cleanEnvironment: NodeJS.ProcessEnv = { ...fixtureEnvironment };
      execFileSync('git', ['init', '--quiet', '--initial-branch=topic'], {
        cwd: TEST_FOLDER,
        env: fixtureEnvironment
      });
      const autoinstaller: Autoinstaller = new Autoinstaller({
        autoinstallerName: 'tools',
        rushConfiguration,
        rushGlobalFolder: {} as RushGlobalFolder,
        restrictConsoleOutput: true
      });
      const { folderFullPath, packageJsonPath, shrinkwrapFilePath } = autoinstaller;
      const parent: string = rushConfiguration.commonAutoinstallersFolder;
      for (const version of [1, 2]) {
        await JsonFile.saveAsync(
          { name: 'fixture', version: `${version}.0.0` },
          `${parent}/v${version}/package.json`,
          { ensureFolderExists: true }
        );
      }
      const manifest: IPackageJson = {
        name: 'tools',
        version: '1.0.0',
        dependencies: { fixture: 'link:../v1' }
      };
      await JsonFile.saveAsync(manifest, packageJsonPath, { ensureFolderExists: true });
      await autoinstaller.updateAsync();
      const original: string = await FileSystem.readFileAsync(shrinkwrapFilePath);
      const otherBranch: string = `${folderFullPath}/pnpm-lock.other.yaml`;
      await FileSystem.writeFileAsync(otherBranch, original);

      if (scenario === 'branch lockfiles') {
        await FileSystem.writeFileAsync(
          `${folderFullPath}/pnpm-workspace.yaml`,
          'packages: []\ngitBranchLockfile: true\n'
        );
      } else {
        // An enclosing workspace that excludes tools can make PNPM install the parent instead.
        await JsonFile.saveAsync({ name: 'parent', version: '1.0.0' }, `${parent}/package.json`);
        await FileSystem.writeFileAsync(`${parent}/pnpm-workspace.yaml`, 'packages: []\n');
        setPackageManagerSetting('workspace_dir', parent);
        setPackageManagerSetting('lockfile_dir', '..');
        setPackageManagerSetting('lockfile', 'false');
        setPackageManagerSetting('merge_git_branch_lockfiles', 'true');
      }
      await JsonFile.saveAsync({ ...manifest, dependencies: { fixture: 'link:../v2' } }, packageJsonPath);
      await autoinstaller.updateAsync({ preserveLockfile: true });

      expect(await FileSystem.readFileAsync(shrinkwrapFilePath)).toContain('link:../v2');
      expect(await FileSystem.existsAsync(`${folderFullPath}/pnpm-lock.topic.yaml`)).toBe(false);
      expect(await FileSystem.readFileAsync(otherBranch)).toBe(original);

      // Install from just the files that would be committed, without any branch or internal lockfile.
      const freshFolder: string = `${parent}/fresh`;
      await FileSystem.ensureFolderAsync(freshFolder);
      for (const filename of ['package.json', 'pnpm-lock.yaml']) {
        await FileSystem.copyFileAsync({
          sourcePath: `${folderFullPath}/${filename}`,
          destinationPath: `${freshFolder}/${filename}`
        });
      }
      await Utilities.executeCommandAsync({
        command: pnpmPath,
        args: ['install', '--offline', '--ignore-workspace', '--frozen-lockfile'],
        workingDirectory: freshFolder,
        environment: cleanEnvironment,
        keepEnvironment: true
      });
      const installed: IPackageJson = await JsonFile.loadAsync(
        `${freshFolder}/node_modules/fixture/package.json`
      );
      expect(installed.version).toBe('2.0.0');
    },
    60_000
  );

  it('reconciles an existing lockfile without opting into a full update', async () => {
    const version: string = rushConfiguration.packageManagerToolVersion;
    let server: Server | undefined;
    let newerVersionsAvailable: boolean = false;
    let tarballRequests: number = 0;
    const unexpectedRequests: string[] = [];
    const metadataRequests: Set<string> = new Set();
    const requestedTarballs: string[] = [];

    try {
      const registryPackages: IRegistryPackage[] = [];
      async function addPackageAsync(
        name: string,
        packageVersion: string,
        dependencies: Record<string, string> = {}
      ): Promise<void> {
        const manifest: IPackageJson = {
          name,
          version: packageVersion,
          dependencies,
          scripts: { postinstall: LIFECYCLE_SCRIPT }
        };
        const folder: string = `${TEST_FOLDER}/tarballs/${name}-${packageVersion}`;
        await JsonFile.saveAsync(manifest, `${folder}/package/package.json`, { ensureFolderExists: true });
        const tarballPath: string = `${folder}/package.tgz`;
        await tar.create({ cwd: folder, file: tarballPath, gzip: true, portable: true }, ['package']);
        const tarball: Buffer = await FileSystem.readFileToBufferAsync(tarballPath);
        registryPackages.push({
          manifest,
          tarball,
          integrity: `sha512-${createHash('sha512').update(tarball).digest('base64')}`
        });
      }

      for (const name of ['child', 'leaf', 'unrelated-child', 'overridden']) {
        for (const packageVersion of ['1.0.0', '1.9.0']) {
          await addPackageAsync(`fixture-${name}`, packageVersion);
        }
      }
      for (const packageVersion of ['1.0.0', '1.9.0']) {
        await addPackageAsync('fixture-grandchild', packageVersion, { 'fixture-leaf': '^1.0.0' });
        await addPackageAsync('fixture-unrelated', packageVersion, { 'fixture-unrelated-child': '^1.0.0' });
      }
      for (const packageVersion of ['1.0.0', '2.0.0']) {
        await addPackageAsync('fixture-parent', packageVersion, { 'fixture-grandchild': '^1.0.0' });
        await addPackageAsync('fixture-incompatible', packageVersion);
        await addPackageAsync('fixture-root', packageVersion, {
          'fixture-child': '^1.0.0',
          'fixture-parent': `^${packageVersion}`,
          'fixture-incompatible': `^${packageVersion}`,
          'fixture-overridden': '^1.0.0'
        });
      }

      server = createServer();
      await new Promise<void>((resolve, reject) => {
        server!.once('error', reject);
        server!.listen(0, '127.0.0.1', resolve);
      });
      const address = server.address();
      if (!address || typeof address === 'string') {
        throw new Error('Expected a loopback TCP server');
      }
      const registryUrl: string = `http://127.0.0.1:${address.port}`;
      const expectedMetadataPaths: Set<string> = new Set(
        registryPackages.map(({ manifest }) => `/${manifest.name}`)
      );
      const expectedPackagePaths: Set<string> = new Set(
        registryPackages.flatMap(({ manifest }) => [
          `/${manifest.name}/-/${manifest.version}.tgz`,
          // Some PNPM releases check attestations for locked packages. The fixture has none (404).
          `/-/npm/v1/attestations/${manifest.name}@${manifest.version}`
        ])
      );
      server.on('request', (request, response) => {
        const requestPath: string = request.url ?? '';
        if (
          request.method !== 'GET' ||
          request.headers.host !== `127.0.0.1:${address.port}` ||
          (!expectedMetadataPaths.has(requestPath) && !expectedPackagePaths.has(requestPath))
        ) {
          unexpectedRequests.push(`${request.method} ${request.headers.host}${requestPath}`);
          response.writeHead(404);
          response.end();
          return;
        }
        const tarball: IRegistryPackage | undefined = registryPackages.find(
          ({ manifest }) => requestPath === `/${manifest.name}/-/${manifest.version}.tgz`
        );
        if (tarball) {
          tarballRequests++;
          requestedTarballs.push(requestPath);
          response.end(tarball.tarball);
          return;
        }
        const packages: IRegistryPackage[] = registryPackages.filter(
          ({ manifest }) =>
            requestPath === `/${manifest.name}` && (newerVersionsAvailable || manifest.version === '1.0.0')
        );
        if (packages.length === 0) {
          response.writeHead(404);
          response.end();
          return;
        }
        metadataRequests.add(requestPath);
        response.setHeader('Content-Type', 'application/json');
        // The available versions change between installs, so a metadata cache must revalidate them.
        response.setHeader('Cache-Control', 'no-store');
        response.end(
          JSON.stringify({
            name: packages[0].manifest.name,
            'dist-tags': { latest: packages[packages.length - 1].manifest.version },
            versions: Object.fromEntries(
              packages.map(({ manifest, integrity }) => [
                manifest.version,
                {
                  ...manifest,
                  dist: { integrity, tarball: `${registryUrl}/${manifest.name}/-/${manifest.version}.tgz` }
                }
              ])
            ),
            time: Object.fromEntries(
              packages.map(({ manifest }) => [manifest.version, '2020-01-01T00:00:00Z'])
            )
          })
        );
      });
      setPackageManagerSetting('registry', registryUrl);

      await FileSystem.writeFileAsync(
        `${rushConfiguration.commonRushConfigFolder}/.npmrc`,
        `registry=${registryUrl}\n`,
        { ensureFolderExists: true }
      );

      function packageJson(rootVersion: string): IPnpmFixturePackageJson {
        return {
          name: 'fixture-autoinstaller',
          version: '1.0.0',
          private: true,
          dependencies: { 'fixture-root': rootVersion, 'fixture-unrelated': '^1.0.0' },
          scripts: { postinstall: LIFECYCLE_SCRIPT },
          pnpm: { overrides: { 'fixture-overridden': '1.0.0' } }
        };
      }

      async function readLockfileAsync(folder: string): Promise<ILockfile> {
        return yaml.load(await FileSystem.readFileAsync(`${folder}/pnpm-lock.yaml`)) as ILockfile;
      }

      function lockedPackage(
        lockfile: ILockfile,
        name: string,
        packageVersion: string,
        phase: string,
        baseline?: ILockfile
      ): unknown {
        const key: string = `${name}@${packageVersion}`;
        const packageEntry = lockfile.packages[key] ?? lockfile.packages[`/${key}`];
        if (packageEntry === undefined) {
          const diagnostic: string = JSON.stringify(
            { pnpmVersion: version, phase, expectedPackage: key, baseline, lockfile },
            undefined,
            2
          );
          const summary: string = `PNPM ${version}: missing ${key} during ${phase}.`;
          if (Buffer.byteLength(diagnostic, 'utf8') > 64 * 1024) {
            throw new Error(`${summary} Fixture lockfile diagnostics exceed the 64 KiB limit.`);
          }
          throw new Error(`${summary}\n${diagnostic}`);
        }
        expect(packageEntry).toBeDefined();
        const published: IRegistryPackage = registryPackages.find(
          ({ manifest }) => manifest.name === name && manifest.version === packageVersion
        )!;
        expect(packageEntry.resolution.integrity).toBe(published.integrity);
        return { packageEntry, snapshot: lockfile.snapshots?.[key] };
      }

      const autoinstallers: Autoinstaller[] = [];
      const initialLockfiles: ILockfile[] = [];
      for (const name of ['preserve', 'full-update']) {
        const autoinstaller: Autoinstaller = new Autoinstaller({
          autoinstallerName: name,
          rushConfiguration,
          rushGlobalFolder: {} as RushGlobalFolder,
          restrictConsoleOutput: true
        });
        await JsonFile.saveAsync(packageJson('1.0.0'), autoinstaller.packageJsonPath, {
          ensureFolderExists: true
        });
        await autoinstaller.updateAsync();
        autoinstallers.push(autoinstaller);
        initialLockfiles.push(await readLockfileAsync(autoinstaller.folderFullPath));
      }

      newerVersionsAvailable = true;
      // PNPM 11+ can reuse cached metadata for ranges even with Cache-Control: no-store.
      // Both updates must see the new releases so only the lockfile affects resolution.
      setPackageManagerSetting('cache_dir', `${TEST_FOLDER}/updated-cache`);
      for (const [index, autoinstaller] of autoinstallers.entries()) {
        const preserveLockfile: boolean = index === 0;
        await JsonFile.saveAsync(packageJson('2.0.0'), autoinstaller.packageJsonPath);
        await autoinstaller.updateAsync(preserveLockfile ? { preserveLockfile: true } : undefined);
        const reconciled: ILockfile = await readLockfileAsync(autoinstaller.folderFullPath);
        const retainedVersion: string = preserveLockfile ? '1.0.0' : '1.9.0';
        for (const name of ['child', 'grandchild', 'leaf', 'unrelated', 'unrelated-child', 'overridden']) {
          const expectedVersion: string = name === 'overridden' ? '1.0.0' : retainedVersion;
          const entry: unknown = lockedPackage(
            reconciled,
            `fixture-${name}`,
            expectedVersion,
            `${autoinstaller.name}:updated`,
            initialLockfiles[index]
          );
          if (preserveLockfile || name === 'overridden') {
            expect(entry).toEqual(
              lockedPackage(
                initialLockfiles[index],
                `fixture-${name}`,
                '1.0.0',
                `${autoinstaller.name}:initial`
              )
            );
          }
        }
        for (const name of ['root', 'parent', 'incompatible']) {
          lockedPackage(
            reconciled,
            `fixture-${name}`,
            '2.0.0',
            `${autoinstaller.name}:updated`,
            initialLockfiles[index]
          );
        }
        expect(reconciled.importers?.['.'].dependencies ?? reconciled.dependencies).toMatchObject({
          'fixture-root': { specifier: '2.0.0', version: '2.0.0' },
          'fixture-unrelated': { specifier: '^1.0.0', version: retainedVersion }
        });
        expect(
          await FileSystem.existsAsync(`${autoinstaller.folderFullPath}/node_modules/rush-autoinstaller.flag`)
        ).toBe(false);
      }

      const freshFolder: string = `${TEST_FOLDER}/fresh`;
      await FileSystem.ensureFolderAsync(freshFolder);
      const freshFiles: string[] = ['package.json', 'pnpm-lock.yaml', '.npmrc'];
      if (parseInt(version, 10) >= 11) {
        freshFiles.push('pnpm-workspace.yaml');
      }
      for (const filename of freshFiles) {
        await FileSystem.copyFileAsync({
          sourcePath: `${autoinstallers[0].folderFullPath}/${filename}`,
          destinationPath: `${freshFolder}/${filename}`
        });
      }
      const beforeFrozen: string = await FileSystem.readFileAsync(`${freshFolder}/pnpm-lock.yaml`);
      const frozenLockfile: ILockfile = await readLockfileAsync(freshFolder);
      const expectedFrozenTarballs: Set<string> = new Set(
        registryPackages
          .filter(({ manifest }) => {
            const key: string = `${manifest.name}@${manifest.version}`;
            return !!(frozenLockfile.packages[key] ?? frozenLockfile.packages[`/${key}`]);
          })
          .map(({ manifest }) => `/${manifest.name}/-/${manifest.version}.tgz`)
      );
      const requestsBeforeFrozen: number = tarballRequests;
      expect(await FileSystem.existsAsync(`${freshFolder}/node_modules`)).toBe(false);
      expect(await FileSystem.existsAsync(`${TEST_FOLDER}/fresh-store`)).toBe(false);
      setPackageManagerSetting('store_dir', `${TEST_FOLDER}/fresh-store`);
      await Utilities.executeCommandAsync({
        command: pnpmPath,
        args: ['install', '--frozen-lockfile'],
        workingDirectory: freshFolder,
        environment: fixtureEnvironment,
        keepEnvironment: true
      });
      expect(tarballRequests).toBeGreaterThan(requestsBeforeFrozen);
      expect(new Set(requestedTarballs.slice(requestsBeforeFrozen))).toEqual(expectedFrozenTarballs);
      expect(metadataRequests).toEqual(expectedMetadataPaths);
      expect(unexpectedRequests).toEqual([]);
      expect(await FileSystem.readFileAsync(`${freshFolder}/pnpm-lock.yaml`)).toBe(beforeFrozen);
      let manifestPath: string = `${freshFolder}/package.json`;
      for (const [name, expectedVersion] of [
        ['root', '2.0.0'],
        ['parent', '2.0.0'],
        ['grandchild', '1.0.0'],
        ['leaf', '1.0.0']
      ]) {
        manifestPath = createRequire(manifestPath).resolve(`fixture-${name}/package.json`);
        expect((await JsonFile.loadAsync(manifestPath)).version).toBe(expectedVersion);
      }
      expect(await FileSystem.existsAsync(`${TEST_FOLDER}/lifecycle-ran`)).toBe(false);
    } finally {
      if (server) {
        await new Promise<void>((resolve, reject) => {
          server!.close((error) => (error ? reject(error) : resolve()));
        });
      }
    }
  }, 120_000);
});
