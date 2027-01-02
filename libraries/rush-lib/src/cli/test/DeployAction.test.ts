// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

const mockExtractAsync: jest.Mock = jest.fn();
jest.mock('@rushstack/package-extractor', () => ({
  PackageExtractor: jest.fn(() => ({ extractAsync: mockExtractAsync }))
}));

import * as path from 'node:path';

import { FileSystem, JsonFile, type IPackageJson } from '@rushstack/node-core-library';
import type { IExtractorOptions, IExtractorSubspace, PackageExtractor } from '@rushstack/package-extractor';
import { StringBufferTerminalProvider, Terminal } from '@rushstack/terminal';

import type { RushConfiguration } from '../../api/RushConfiguration';
import type { Subspace } from '../../api/Subspace';
// Load the parser first, as Rush does, so that the action modules it imports resolve their base classes.
import '../RushCommandLineParser';
import { DeployAction } from '../actions/DeployAction';
import type { RushCommandLineParser } from '../RushCommandLineParser';
import { PnpmfileConfiguration } from '../../logic/pnpm/PnpmfileConfiguration';
import {
  createFixtureRepoAsync,
  isolatePnpmSettings
} from '../../logic/test/WorkspaceInstallManagerTestUtilities';

class TestDeployAction extends DeployAction {
  public runForTestAsync(): Promise<void> {
    return this.runAsync();
  }
}

describe(DeployAction.name, () => {
  const tempFolderPath: string = `${__dirname}/temp/${DeployAction.name}`;
  // Node caches required pnpmfiles by path.
  let hookCount: number = 0;

  beforeEach(async () => {
    jest.replaceProperty(process, 'env', { ...process.env });
    isolatePnpmSettings(tempFolderPath);
    await FileSystem.ensureEmptyFolderAsync(tempFolderPath);
    mockExtractAsync.mockReset();
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    await FileSystem.deleteFolderAsync(tempFolderPath);
  });

  interface ITransformOptions {
    globalHook: string;
    workspaceSettings?: Record<string, unknown>;
    pnpmVersion?: string;
    /** Before PNPM 11, the prepared .npmrc can set the global pnpmfile. */
    globalPnpmfileSource?: 'environment' | 'npmrc';
    projectName?: string;
  }

  function transformFor(
    subspaces: readonly IExtractorSubspace[],
    subspace: Subspace
  ): NonNullable<IExtractorSubspace['transformPackageJson']> {
    return subspaces.find((s) => s.subspaceName === subspace.subspaceName)!.transformPackageJson!;
  }

  async function writeGlobalHookAsync(globalHook: string): Promise<string> {
    const hook: string = `${tempFolderPath}/global-${++hookCount}.cjs`;
    await FileSystem.writeFileAsync(hook, globalHook);
    return hook;
  }

  /** Calls `useTransformAsync` while the deployment extracts the packages. */
  async function withTransformAsync<T>(
    {
      globalHook,
      workspaceSettings,
      pnpmVersion = '12.24.0',
      globalPnpmfileSource = 'environment',
      projectName = 'a'
    }: ITransformOptions,
    useTransformAsync: (transform: NonNullable<IExtractorSubspace['transformPackageJson']>) => Promise<T>
  ): Promise<T> {
    const hook: string = await writeGlobalHookAsync(globalHook);
    const rushConfiguration: RushConfiguration = await createFixtureRepoAsync(tempFolderPath, {
      pnpmVersion,
      workspaceSettings
    });
    const { subspace } = rushConfiguration.getProjectByName(projectName)!;
    if (globalPnpmfileSource === 'npmrc') {
      await FileSystem.writeFileAsync(
        `${subspace.getSubspaceTempFolderPath()}/.npmrc`,
        `global-pnpmfile=${hook.replace(/\\/g, '/')}\n`,
        { ensureFolderExists: true }
      );
    } else {
      process.env.PNPM_CONFIG_GLOBAL_PNPMFILE = hook;
    }
    // The workspace pnpmfile runs after the global one, so it sees the added dependency.
    await FileSystem.writeFileAsync(
      subspace.getPnpmfilePath(),
      "exports.hooks = { readPackage: (p) => (p.dependencies?.['is-number'] && (p.dependencies['is-number'] = '7.0.1'), p) };"
    );
    return await deployAsync(rushConfiguration, projectName, (subspaces) =>
      useTransformAsync(transformFor(subspaces, subspace))
    );
  }

  async function runDeployAsync(
    rushConfiguration: RushConfiguration,
    scenarioJson: Record<string, unknown>
  ): Promise<void> {
    await JsonFile.saveAsync(scenarioJson, `${rushConfiguration.commonRushConfigFolder}/deploy.json`);
    // The extractor only transforms the packages that PNPM installed in these folders.
    for (const subspace of rushConfiguration.subspaces) {
      await FileSystem.ensureFolderAsync(subspace.getSubspaceTempFolderPath());
    }
    const terminal: Terminal = new Terminal(new StringBufferTerminalProvider());
    const action: TestDeployAction = new TestDeployAction({
      rushConfiguration,
      terminal,
      rushSession: {
        getReporter: () => undefined,
        getLogger: () => ({ terminal, emitError: jest.fn() })
      }
    } as unknown as RushCommandLineParser);

    await action.runForTestAsync();
  }

  /** Calls `useSubspacesAsync` while the deployment extracts the packages. */
  async function deployAsync<T>(
    rushConfiguration: RushConfiguration,
    projectName: string,
    useSubspacesAsync: (subspaces: readonly IExtractorSubspace[]) => Promise<T>,
    omitPnpmWorkaroundLinks: boolean = false
  ): Promise<T> {
    let result: T | undefined;
    mockExtractAsync.mockImplementation(async ({ subspaces }: IExtractorOptions) => {
      result = await useSubspacesAsync(subspaces!);
    });
    await runDeployAsync(rushConfiguration, {
      deploymentProjectNames: [projectName],
      omitPnpmWorkaroundLinks
    });
    return result!;
  }

  function sleepAsync(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  /** Waits for the hook to write its process ID, unless the transform settles first. */
  async function readPidAsync(pidFile: string, transform: Promise<string | undefined>): Promise<number> {
    let outcome: { message: string | undefined } | undefined;
    void transform.then((message) => (outcome = { message }));
    const deadline: number = Date.now() + 10000;
    while (Date.now() < deadline) {
      let text: string = '';
      try {
        text = await FileSystem.readFileAsync(pidFile);
      } catch (error) {
        if (!FileSystem.isNotExistError(error as Error)) {
          throw error;
        }
      }
      const pid: number = Number(text);
      if (pid) {
        return pid;
      }
      if (outcome) {
        throw new Error(`The transform settled before the hook started: ${outcome.message ?? 'success'}`);
      }
      await sleepAsync(20);
    }
    throw new Error(`The hook did not write ${pidFile}.`);
  }

  async function waitForExitAsync(pid: number): Promise<void> {
    expect(Number.isInteger(pid) && pid > 0).toBe(true);
    const deadline: number = Date.now() + 10000;
    while (Date.now() < deadline) {
      try {
        process.kill(pid, 0);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ESRCH') {
          return;
        }
        throw error;
      }
      await sleepAsync(20);
    }
    throw new Error(`The hook process ${pid} is still running.`);
  }

  const addIsNumber: string =
    "exports.hooks = { readPackage: (p) => p.name === 'ms' ? { ...p, dependencies: { 'is-number': '7.0.0' } } : p };";
  const transformed: IPackageJson = { name: 'ms', version: '2.1.2', dependencies: { 'is-number': '7.0.1' } };
  const reportPid: string =
    'exports.hooks = { readPackage: (p) => ({ ...p, description: String(process.pid) }) };';
  const reportIgnoreScripts: string =
    'exports.hooks = { readPackage: (p) => ({ ...p, description: process.env.PNPM_CONFIG_IGNORE_SCRIPTS }) };';

  it('shares the global and workspace pnpmfiles across concurrent packages', async () => {
    const initialize = jest.spyOn(PnpmfileConfiguration, 'initializeAsync');
    const other = { name: 'other', version: '1.0.0' };
    const results = await withTransformAsync({ globalHook: addIsNumber }, async (transform) => {
      expect(initialize).not.toHaveBeenCalled();
      return await Promise.all([transform({ name: 'ms', version: '2.1.2' }), transform(other)]);
    });
    expect(results).toEqual([transformed, other]);
    expect(initialize).toHaveBeenCalledTimes(1);
  });

  it('runs the hooks in one process, which it stops after the deployment', async () => {
    const pids = await withTransformAsync({ globalHook: reportPid }, async (transform) => {
      const manifest = { name: 'ms', version: '2.1.2' };
      const concurrent = await Promise.all([transform(manifest), transform(manifest), transform(manifest)]);
      const later = await transform(manifest);
      return [...concurrent, later].map((pkg) => Number(pkg.description));
    });
    expect(new Set(pids).size).toBe(1);
    expect(pids[0]).not.toBe(process.pid);
    await waitForExitAsync(pids[0]);
  });

  it('stops the hook process when the extraction fails', async () => {
    let pid: number | undefined;
    await expect(
      withTransformAsync({ globalHook: reportPid }, async (transform) => {
        pid = Number((await transform({ name: 'ms', version: '2.1.2' })).description);
        throw new Error('Extraction failed');
      })
    ).rejects.toThrow('Extraction failed');
    await waitForExitAsync(pid!);
  });

  it('stops a hook process that is still loading the hooks when the extraction fails', async () => {
    const config = await createFixtureRepoAsync(tempFolderPath, { pnpmVersion: '12.24.0' });
    const pidFile = `${tempFolderPath}/loading.pid`;
    const hook = `${tempFolderPath}/loading.mjs`;
    await FileSystem.writeFileAsync(
      hook,
      [
        "import { writeFileSync } from 'node:fs';",
        `writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));`,
        'await new Promise((resolve) => setTimeout(resolve, 60000));',
        'export const hooks = {};'
      ].join('\n')
    );
    process.env.PNPM_CONFIG_GLOBAL_PNPMFILE = hook;

    let pid: number | undefined;
    let loading: Promise<string | undefined> | undefined;
    await expect(
      deployAsync(config, 'a', async (subspaces) => {
        loading = Promise.resolve(
          transformFor(subspaces, config.defaultSubspace)({ name: 'ms', version: '2.1.2' })
        ).then(
          () => undefined,
          (error: Error) => error.message
        );
        pid = await readPidAsync(pidFile, loading);
        throw new Error('Extraction failed');
      })
    ).rejects.toThrow('Extraction failed');
    await waitForExitAsync(pid!);
    expect(await loading).toBe('The PNPM hook process was stopped.');
  });

  it('lets asynchronous hooks for different packages overlap, like PNPM', async () => {
    const results = await withTransformAsync(
      {
        globalHook: [
          'let release;',
          'const released = new Promise((resolve) => (release = resolve));',
          'const timeout = () => new Promise((resolve, reject) =>',
          "  setTimeout(() => reject(new Error('The hooks ran one at a time')), 10000).unref());",
          'exports.hooks = { readPackage: async (p) => {',
          "  if (p.name === 'first') await Promise.race([released, timeout()]); else release();",
          '  return p;',
          '} };'
        ].join('\n')
      },
      (transform) =>
        Promise.all([
          transform({ name: 'first', version: '1.0.0' }),
          transform({ name: 'second', version: '1.0.0' })
        ])
    );
    expect(results.map((pkg) => pkg.name)).toEqual(['first', 'second']);
  });

  it('gives the hooks the settings from the workspace file that PNPM installed with', async () => {
    const config = await createFixtureRepoAsync(tempFolderPath, { pnpmVersion: '12.24.0' });
    // For example, a "beforeInstall" plugin can add settings to this file.
    await FileSystem.writeFileAsync(
      `${config.defaultSubspace.getSubspaceTempFolderPath()}/pnpm-workspace.yaml`,
      'packages:\n  - ../../a\nignoreScripts: true\n'
    );
    process.env.PNPM_CONFIG_GLOBAL_PNPMFILE = await writeGlobalHookAsync(reportIgnoreScripts);
    const result = await deployAsync(config, 'a', async (subspaces) =>
      transformFor(subspaces, config.defaultSubspace)({ name: 'ms', version: '2.1.2' })
    );
    expect(result.description).toBe('true');
  });

  it('does not check the build policy that the installation already checked', async () => {
    // Installation rejects this, but it doesn't change how the hooks transform the deployed packages.
    process.env.PNPM_CONFIG_ALLOW_BUILDS = '{}';
    const result = await withTransformAsync(
      { globalHook: addIsNumber },
      async (transform) => await transform({ name: 'ms', version: '2.1.2' })
    );
    expect(result).toEqual(transformed);
  });

  it('does not reject an ignoreScripts override that it cannot check against a config dependency', async () => {
    const config = await createFixtureRepoAsync(tempFolderPath, { pnpmVersion: '12.24.0' });
    await FileSystem.writeFileAsync(
      `${config.defaultSubspace.getSubspaceTempFolderPath()}/pnpm-workspace.yaml`,
      [
        'packages:',
        '  - ../../a',
        'configDependencies:',
        '  policy: 1.0.0+sha512-YQ==',
        'include:',
        '  policy:',
        '    - ignoreScripts',
        ''
      ].join('\n')
    );
    // Installation rejects this, since Rush doesn't read the config dependency.
    process.env.PNPM_CONFIG_IGNORE_SCRIPTS = 'false';
    process.env.PNPM_CONFIG_GLOBAL_PNPMFILE = await writeGlobalHookAsync(reportIgnoreScripts);
    const result = await deployAsync(config, 'a', async (subspaces) =>
      transformFor(subspaces, config.defaultSubspace)({ name: 'ms', version: '2.1.2' })
    );
    expect(result.description).toBe('false');
  });

  it('rejects an "updateConfig" hook in the global pnpmfile, like installation', async () => {
    await expect(
      withTransformAsync(
        { globalHook: 'exports.hooks = { updateConfig: (config) => config };' },
        async (transform) => await transform({ name: 'ms', version: '2.1.2' })
      )
    ).rejects.toThrow('defines an "updateConfig" hook, which Rush does not support');
  });

  it.each([
    {
      name: 'a global pnpmfile reads a file from the workspace folder',
      globalHook:
        "const fs = require('fs'); exports.hooks = { readPackage: (p) => p.name === 'ms' && fs.existsSync('deploy-hook.txt') ? { ...p, dependencies: { 'is-number': '7.0.0' } } : p };"
    },
    {
      name: 'a workspace pnpmfile reads an environment variable from pnpm-config.json',
      workspaceHook:
        "exports.hooks = { readPackage: (p) => p.name === 'ms' && process.env.RUSH_DEPLOY_TEST_HOOK === 'add' ? { ...p, dependencies: { 'is-number': '7.0.0' } } : p };"
    }
  ])('deploys a dependency that PNPM installed because $name', async ({ globalHook, workspaceHook }) => {
    delete process.env.RUSH_DEPLOY_TEST_HOOK;
    const config = await createFixtureRepoAsync(tempFolderPath, {
      pnpmVersion: '12.24.0',
      environmentVariables: { RUSH_DEPLOY_TEST_HOOK: { value: 'add' } }
    });
    const project = config.getProjectByName('a')!;
    const { subspace } = project;
    const workspaceFolder = subspace.getSubspaceTempFolderPath();
    await FileSystem.writeFileAsync(`${workspaceFolder}/deploy-hook.txt`, '');
    if (globalHook) {
      process.env.PNPM_CONFIG_GLOBAL_PNPMFILE = await writeGlobalHookAsync(globalHook);
    }
    if (workspaceHook) {
      await FileSystem.writeFileAsync(subspace.getPnpmfilePath(), workspaceHook);
    }

    // PNPM installed the dependency that the hook added next to "ms" in the virtual store.
    const virtualStore = `${workspaceFolder}/node_modules/.pnpm`;
    const ms = `${virtualStore}/ms@2.1.2/node_modules/ms`;
    const isNumber = `${virtualStore}/ms@2.1.2/node_modules/is-number`;
    await JsonFile.saveAsync({ name: 'ms', version: '2.1.2' }, `${ms}/package.json`, {
      ensureFolderExists: true
    });
    await JsonFile.saveAsync({ name: 'is-number', version: '7.0.0' }, `${isNumber}/package.json`, {
      ensureFolderExists: true
    });
    await JsonFile.saveAsync(
      { name: 'a', version: '1.0.0', dependencies: { ms: '2.1.2' } },
      `${project.projectFolder}/package.json`
    );
    for (const [newLinkPath, linkTargetPath] of [
      [`${project.projectFolder}/node_modules/ms`, ms],
      [`${virtualStore}/node_modules/ms`, ms],
      [`${virtualStore}/node_modules/is-number`, isNumber]
    ]) {
      await FileSystem.ensureFolderAsync(path.dirname(newLinkPath));
      await FileSystem.createSymbolicLinkJunctionAsync({ newLinkPath, linkTargetPath });
    }

    const { PackageExtractor: ActualPackageExtractor } = jest.requireActual<{
      PackageExtractor: typeof PackageExtractor;
    }>('@rushstack/package-extractor');
    mockExtractAsync.mockImplementation((options: IExtractorOptions) =>
      new ActualPackageExtractor().extractAsync(options)
    );
    await runDeployAsync(config, { deploymentProjectNames: ['a'], linkCreation: 'none' });

    const deployedFolder = `${config.commonFolder}/deploy/${path.relative(config.rushJsonFolder, isNumber)}`;
    expect(await FileSystem.existsAsync(`${deployedFolder}/package.json`)).toBe(true);
  });

  it('applies the global pnpmfile from the .npmrc file that PNPM 10 reads', async () => {
    const result = await withTransformAsync(
      { globalHook: addIsNumber, pnpmVersion: '10.27.0', globalPnpmfileSource: 'npmrc' },
      async (transform) => await transform({ name: 'ms', version: '2.1.2' })
    );
    expect(result).toEqual(transformed);
  });

  it('reads the user .npmrc file that PNPM 10 reads when the subspace has no .npmrc file', async () => {
    // isolatePnpmSettings makes the temp folder the home folder.
    await FileSystem.writeFileAsync(`${tempFolderPath}/.npmrc`, 'ignore-pnpmfile=true\n');
    const manifest = { name: 'ms', version: '2.1.2', dependencies: { 'is-number': '7.0.0' } };
    const result = await withTransformAsync(
      { globalHook: addIsNumber, pnpmVersion: '10.27.0' },
      async (transform) => await transform(manifest)
    );
    expect(result).toBe(manifest);
    expect(manifest.dependencies['is-number']).toBe('7.0.0');
  });

  it('applies an asynchronous global readPackage hook', async () => {
    const result = await withTransformAsync(
      {
        globalHook:
          "exports.hooks = { readPackage: async (p) => p.name === 'ms' ? { ...p, dependencies: { 'is-number': '7.0.0' } } : p };"
      },
      async (transform) => await transform({ name: 'ms', version: '2.1.2' })
    );
    expect(result).toEqual(transformed);
  });

  it('does not transform manifests in a subspace where PNPM ignores pnpmfiles', async () => {
    const manifest = { name: 'ms', version: '2.1.2' };
    const result = await withTransformAsync(
      {
        globalHook: "throw new Error('Ignored pnpmfile was loaded');",
        workspaceSettings: { ignorePnpmfile: true }
      },
      async (transform) => await transform(manifest)
    );
    expect(result).toBe(manifest);
  });

  it('only reports a missing local include when extracting packages from that subspace', async () => {
    const config = await createFixtureRepoAsync(tempFolderPath, {
      pnpmVersion: '12.24.0',
      workspaceSettings: { include: { './missing.yaml': ['ignorePnpmfile'] } }
    });
    const manifest = { name: 'ms', version: '2.1.2' };
    await deployAsync(config, 'd', async (subspaces) => {
      const deployed = transformFor(subspaces, config.getProjectByName('d')!.subspace);
      const unused = transformFor(subspaces, config.defaultSubspace);
      expect(await deployed(manifest)).toEqual(manifest);
      await expect(unused(manifest)).rejects.toThrow('missing.yaml');
    });
  });

  it('does not load a global hook when omitPnpmWorkaroundLinks disables the transforms', async () => {
    const config = await createFixtureRepoAsync(tempFolderPath, { pnpmVersion: '12.24.0' });
    const hook = `${tempFolderPath}/unused.cjs`;
    await FileSystem.writeFileAsync(hook, "throw new Error('Missing config dependency');");
    process.env.PNPM_CONFIG_GLOBAL_PNPMFILE = hook;

    const transforms = await deployAsync(
      config,
      'a',
      async (subspaces) => subspaces.filter((subspace) => subspace.transformPackageJson),
      true
    );
    expect(transforms).toEqual([]);
  });

  it('keeps concurrent workspace hooks and preferred versions isolated by subspace', async () => {
    const config = await createFixtureRepoAsync(`${tempFolderPath}/split`, { pnpmVersion: '12.24.0' });
    const first = config.getProjectByName('a')!.subspace;
    const second = config.getProjectByName('d')!.subspace;
    first.getCommonVersions().preferredVersions.set('ms', '2.1.1');
    second.getCommonVersions().preferredVersions.set('ms', '2.1.2');
    await FileSystem.writeFileAsync(
      first.getPnpmfilePath(),
      "exports.hooks = { readPackage: async (p) => ({ ...p, dependencies: { ms: '^2', first: '1' } }) };"
    );
    await FileSystem.writeFileAsync(
      second.getPnpmfilePath(),
      "exports.hooks = { readPackage: (p) => ({ ...p, dependencies: { ms: '^2', second: '2' } }) };"
    );

    const results = await deployAsync(config, 'a', (subspaces) =>
      Promise.all(
        [first, second].map((subspace) =>
          transformFor(subspaces, subspace)({ name: 'external', version: '1.0.0' })
        )
      )
    );
    expect(results.map((pkg) => pkg.dependencies)).toEqual([
      { ms: '2.1.1', first: '1' },
      { ms: '2.1.2', second: '2' }
    ]);
  });

  it("uses the pnpmfile settings of the deployed project's subspace", async () => {
    // Only the default subspace ignores pnpmfiles.
    const result = await withTransformAsync(
      { globalHook: addIsNumber, workspaceSettings: { ignorePnpmfile: true }, projectName: 'd' },
      async (transform) => await transform({ name: 'ms', version: '2.1.2' })
    );
    expect(result).toEqual(transformed);
  });
});
