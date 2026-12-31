// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

const mockExtractAsync: jest.Mock = jest.fn();
jest.mock('@rushstack/package-extractor', () => ({
  PackageExtractor: jest.fn(() => ({ extractAsync: mockExtractAsync }))
}));

import { FileSystem, JsonFile, type IPackageJson } from '@rushstack/node-core-library';
import type { IExtractorOptions } from '@rushstack/package-extractor';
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

  async function getTransformAsync(
    globalHook: string,
    workspaceSettings?: Record<string, unknown>
  ): Promise<((packageJson: IPackageJson) => IPackageJson) | undefined> {
    const hook: string = `${tempFolderPath}/global-${++hookCount}.cjs`;
    await FileSystem.writeFileAsync(hook, globalHook);
    process.env.PNPM_CONFIG_GLOBAL_PNPMFILE = hook;
    const rushConfiguration: RushConfiguration = await createFixtureRepoAsync(tempFolderPath, {
      pnpmVersion: '12.24.0',
      workspaceSettings
    });
    // The workspace pnpmfile runs after the global one, so it sees the added dependency.
    await FileSystem.writeFileAsync(
      rushConfiguration.defaultSubspace.getPnpmfilePath(),
      "exports.hooks = { readPackage: (p) => (p.dependencies?.['is-number'] && (p.dependencies['is-number'] = '7.0.1'), p) };"
    );
    await JsonFile.saveAsync(
      { deploymentProjectNames: ['a'] },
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
    return subspaces!.find(({ subspaceName }) => subspaceName === 'default')!.transformPackageJson;
  }

  it('applies the global pnpmfile before the workspace pnpmfile', async () => {
    const transform = await getTransformAsync(
      "exports.hooks = { readPackage: (p) => p.name === 'ms' ? { ...p, dependencies: { 'is-number': '7.0.0' } } : p };"
    );
    expect(transform!({ name: 'ms', version: '2.1.2' })).toEqual({
      name: 'ms',
      version: '2.1.2',
      dependencies: { 'is-number': '7.0.1' }
    });
  });

  it('rejects an asynchronous global readPackage hook', async () => {
    const transform = await getTransformAsync('exports.hooks = { readPackage: async (p) => p };');
    expect(() => transform!({ name: 'ms', version: '2.1.2' })).toThrow(
      'rush deploy does not support asynchronous readPackage hooks in the global or workspace pnpmfile.'
    );
  });

  it('does not transform manifests in a subspace where PNPM ignores pnpmfiles', async () => {
    await expect(
      getTransformAsync('exports.hooks = { readPackage: (p) => p };', { ignorePnpmfile: true })
    ).resolves.toBeUndefined();
  });
});
