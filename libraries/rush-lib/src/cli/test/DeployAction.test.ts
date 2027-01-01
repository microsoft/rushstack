// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

const mockExtractAsync: jest.Mock = jest.fn();
jest.mock('@rushstack/package-extractor', () => ({
  PackageExtractor: jest.fn(() => ({ extractAsync: mockExtractAsync }))
}));

import { FileSystem, JsonFile, type IPackageJson } from '@rushstack/node-core-library';
import type { IExtractorOptions, IExtractorSubspace } from '@rushstack/package-extractor';
import { StringBufferTerminalProvider, Terminal } from '@rushstack/terminal';

import type { RushConfiguration } from '../../api/RushConfiguration';
// Load the parser first, as Rush does, so that the action modules it imports resolve their base classes.
import '../RushCommandLineParser';
import { DeployAction } from '../actions/DeployAction';
import type { RushCommandLineParser } from '../RushCommandLineParser';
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

  async function getTransformAsync({
    globalHook,
    workspaceSettings,
    pnpmVersion = '12.24.0',
    globalPnpmfileSource = 'environment',
    projectName = 'a'
  }: ITransformOptions): Promise<
    ((packageJson: IPackageJson) => IPackageJson | Promise<IPackageJson>) | undefined
  > {
    const hook: string = `${tempFolderPath}/global-${++hookCount}.cjs`;
    await FileSystem.writeFileAsync(hook, globalHook);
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
    const subspaces = await deployAsync(rushConfiguration, projectName);
    return subspaces.find(({ subspaceName }) => subspaceName === subspace.subspaceName)!.transformPackageJson;
  }

  async function deployAsync(
    rushConfiguration: RushConfiguration,
    projectName: string,
    omitPnpmWorkaroundLinks: boolean = false
  ): Promise<readonly IExtractorSubspace[]> {
    await JsonFile.saveAsync(
      { deploymentProjectNames: [projectName], omitPnpmWorkaroundLinks },
      `${rushConfiguration.commonRushConfigFolder}/deploy.json`
    );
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
    const { subspaces } = mockExtractAsync.mock.calls[0][0] as IExtractorOptions;
    return subspaces!;
  }

  const addIsNumber: string =
    "exports.hooks = { readPackage: (p) => p.name === 'ms' ? { ...p, dependencies: { 'is-number': '7.0.0' } } : p };";
  const transformed: IPackageJson = { name: 'ms', version: '2.1.2', dependencies: { 'is-number': '7.0.1' } };

  it('applies the global pnpmfile before the workspace pnpmfile', async () => {
    const transform = await getTransformAsync({ globalHook: addIsNumber });
    expect(transform!({ name: 'ms', version: '2.1.2' })).toEqual(transformed);
  });

  it('applies the global pnpmfile from the .npmrc file that PNPM 10 reads', async () => {
    const transform = await getTransformAsync({
      globalHook: addIsNumber,
      pnpmVersion: '10.27.0',
      globalPnpmfileSource: 'npmrc'
    });
    expect(transform!({ name: 'ms', version: '2.1.2' })).toEqual(transformed);
  });

  it('reads the user .npmrc file that PNPM 10 reads when the subspace has no .npmrc file', async () => {
    // isolatePnpmSettings makes the temp folder the home folder.
    await FileSystem.writeFileAsync(`${tempFolderPath}/.npmrc`, 'ignore-pnpmfile=true\n');
    await expect(
      getTransformAsync({ globalHook: addIsNumber, pnpmVersion: '10.27.0' })
    ).resolves.toBeUndefined();
  });

  it('applies an asynchronous global readPackage hook', async () => {
    const transform = await getTransformAsync({
      globalHook:
        "exports.hooks = { readPackage: async (p) => p.name === 'ms' ? { ...p, dependencies: { 'is-number': '7.0.0' } } : p };"
    });
    await expect(transform!({ name: 'ms', version: '2.1.2' })).resolves.toEqual(transformed);
  });

  it('does not transform manifests in a subspace where PNPM ignores pnpmfiles', async () => {
    await expect(
      getTransformAsync({
        globalHook: 'exports.hooks = { readPackage: (p) => p };',
        workspaceSettings: { ignorePnpmfile: true }
      })
    ).resolves.toBeUndefined();
  });

  it('does not load a global hook when omitPnpmWorkaroundLinks disables the transforms', async () => {
    const config = await createFixtureRepoAsync(tempFolderPath, { pnpmVersion: '12.24.0' });
    const hook = `${tempFolderPath}/unused.cjs`;
    await FileSystem.writeFileAsync(hook, "throw new Error('Missing config dependency');");
    process.env.PNPM_CONFIG_GLOBAL_PNPMFILE = hook;

    const subspaces = await deployAsync(config, 'a', true);
    expect(subspaces.some((subspace) => subspace.transformPackageJson)).toBe(false);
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

    const subspaces = await deployAsync(config, 'a');
    const results = await Promise.all(
      [first, second].map(({ subspaceName }) =>
        subspaces.find((s) => s.subspaceName === subspaceName)!.transformPackageJson!({
          name: 'external',
          version: '1.0.0'
        })
      )
    );
    expect(results.map((pkg) => pkg.dependencies)).toEqual([
      { ms: '2.1.1', first: '1' },
      { ms: '2.1.2', second: '2' }
    ]);
  });

  it("uses the pnpmfile settings of the deployed project's subspace", async () => {
    // Only the default subspace ignores pnpmfiles.
    const transform = await getTransformAsync({
      globalHook: addIsNumber,
      workspaceSettings: { ignorePnpmfile: true },
      projectName: 'd'
    });
    expect(transform!({ name: 'ms', version: '2.1.2' })).toEqual(transformed);
  });
});
