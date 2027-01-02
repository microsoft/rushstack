// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import * as path from 'node:path';

import { AlreadyReportedError, FileSystem, JsonFile } from '@rushstack/node-core-library';
import {
  ConsoleTerminalProvider,
  type ITerminal,
  StringBufferTerminalProvider,
  Terminal
} from '@rushstack/terminal';

import { PurgeManager } from '../PurgeManager';
import { BaseInstallManager, pnpmIgnoreCompatibilityDbParameter } from '../base/BaseInstallManager';
import type { IInstallManagerOptions } from '../base/BaseInstallManagerTypes';

import { EnvironmentConfiguration, EnvironmentVariableNames } from '../../api/EnvironmentConfiguration';
import { getCommonTempFlag } from '../../api/LastInstallFlag';
import { RushConfiguration } from '../../api/RushConfiguration';
import type { RushConfigurationProject } from '../../api/RushConfigurationProject';
import { RushGlobalFolder } from '../../api/RushGlobalFolder';
import type { Subspace } from '../../api/Subspace';
import { PnpmOptionsConfiguration } from '../pnpm/PnpmOptionsConfiguration';
import type { PnpmCatalogs } from '../pnpm/EffectivePnpmOptions';
import * as npmrcUtilities from '../../utilities/npmrcUtilities';
import { HotlinkManager } from '../../utilities/HotlinkManager';
import { Utilities } from '../../utilities/Utilities';
import { InstallHelpers } from '../installManager/InstallHelpers';
import { WorkspaceInstallManager } from '../installManager/WorkspaceInstallManager';
import { getInstallOptions } from './WorkspaceInstallManagerTestUtilities';

class FakeBaseInstallManager extends BaseInstallManager {
  public constructor(
    rushConfiguration: RushConfiguration,
    rushGlobalFolder: RushGlobalFolder,
    purgeManager: PurgeManager,
    options: IInstallManagerOptions
  ) {
    super(rushConfiguration, rushGlobalFolder, purgeManager, options);
  }

  protected prepareCommonTempAsync(): Promise<{
    shrinkwrapIsUpToDate: boolean;
    shrinkwrapWarnings: string[];
  }> {
    return Promise.resolve({ shrinkwrapIsUpToDate: true, shrinkwrapWarnings: [] });
  }

  protected installAsync(): Promise<void> {
    return Promise.resolve();
  }

  protected postInstallAsync(): Promise<void> {
    return Promise.resolve();
  }

  public override pushConfigurationArgs(
    args: string[],
    options: IInstallManagerOptions,
    subspace: Subspace
  ): void {
    return super.pushConfigurationArgs(args, options, subspace);
  }

  public override saveShrinkwrapAfterInstallAsync(
    subspace: Subspace,
    variant: string | undefined,
    shrinkwrapIsUpToDate: boolean
  ): Promise<boolean> {
    return super.saveShrinkwrapAfterInstallAsync(subspace, variant, shrinkwrapIsUpToDate);
  }
}

class LifecycleInstallManager extends WorkspaceInstallManager {
  public installCount: number = 0;
  public cleanInstalls: boolean[] = [];
  public nextShrinkwrap: string = '';

  protected override async prepareAsync(): Promise<{
    shrinkwrapIsUpToDate: boolean;
    npmrcHash: string | undefined;
    projectImpactGraphIsUpToDate: boolean;
    variantIsUpToDate: boolean;
    hasShrinkwrap: boolean;
  }> {
    return {
      hasShrinkwrap: true,
      shrinkwrapIsUpToDate: true,
      npmrcHash: undefined,
      projectImpactGraphIsUpToDate: true,
      variantIsUpToDate: true
    };
  }

  protected override async installAsync(cleanInstall: boolean, subspace: Subspace): Promise<void> {
    this.installCount++;
    this.cleanInstalls.push(cleanInstall);
    await FileSystem.writeFileAsync(subspace.getTempShrinkwrapFilename(), this.nextShrinkwrap);
  }

  protected override validateNpmSetupAsync(): Promise<void> {
    return Promise.resolve();
  }

  protected override postInstallAsync(): Promise<void> {
    return Promise.resolve();
  }
}

describe('BaseInstallManager Test', () => {
  const rushGlobalFolder: RushGlobalFolder = new RushGlobalFolder();

  afterEach(() => {
    EnvironmentConfiguration.reset();
  });

  it('pnpm version in 6.32.12 - 6.33.x || 7.0.1 - 7.8.x should output warning', () => {
    const rushJsonFilePnpmV6: string = path.resolve(__dirname, 'ignoreCompatibilityDb/rush1.json');
    const rushJsonFilePnpmV7: string = path.resolve(__dirname, 'ignoreCompatibilityDb/rush2.json');
    const rushConfigurationV6: RushConfiguration =
      RushConfiguration.loadFromConfigurationFile(rushJsonFilePnpmV6);
    const rushConfigurationV7: RushConfiguration =
      RushConfiguration.loadFromConfigurationFile(rushJsonFilePnpmV7);
    const terminal: ITerminal = new Terminal(new ConsoleTerminalProvider());
    const options6: IInstallManagerOptions = {
      subspace: rushConfigurationV6.defaultSubspace,
      terminal
    } as IInstallManagerOptions;
    const options7: IInstallManagerOptions = {
      subspace: rushConfigurationV7.defaultSubspace,
      terminal
    } as IInstallManagerOptions;
    const purgeManager6: typeof PurgeManager.prototype = new PurgeManager(
      rushConfigurationV6,
      rushGlobalFolder
    );
    const purgeManager7: typeof PurgeManager.prototype = new PurgeManager(
      rushConfigurationV7,
      rushGlobalFolder
    );

    const fakeBaseInstallManager6: FakeBaseInstallManager = new FakeBaseInstallManager(
      rushConfigurationV6,
      rushGlobalFolder,
      purgeManager6,
      options6
    );

    const fakeBaseInstallManager7: FakeBaseInstallManager = new FakeBaseInstallManager(
      rushConfigurationV7,
      rushGlobalFolder,
      purgeManager7,
      options7
    );

    const mockWrite = jest.fn();
    jest.spyOn(ConsoleTerminalProvider.prototype, 'write').mockImplementation(mockWrite);

    const argsPnpmV6: string[] = [];
    fakeBaseInstallManager6.pushConfigurationArgs(argsPnpmV6, options6, rushConfigurationV7.defaultSubspace);
    expect(argsPnpmV6).not.toContain(pnpmIgnoreCompatibilityDbParameter);
    expect(mockWrite.mock.calls[0][0]).toContain(
      "Warning: Your rush.json specifies a pnpmVersion with a known issue that may cause unintended version selections. It's recommended to upgrade to PNPM >=6.34.0 or >=7.9.0. For details see: https://rushjs.io/link/pnpm-issue-5132"
    );

    const argsPnpmV7: string[] = [];
    fakeBaseInstallManager7.pushConfigurationArgs(argsPnpmV7, options7, rushConfigurationV7.defaultSubspace);
    expect(argsPnpmV7).not.toContain(pnpmIgnoreCompatibilityDbParameter);
    expect(mockWrite.mock.calls[0][0]).toContain(
      "Warning: Your rush.json specifies a pnpmVersion with a known issue that may cause unintended version selections. It's recommended to upgrade to PNPM >=6.34.0 or >=7.9.0. For details see: https://rushjs.io/link/pnpm-issue-5132"
    );
  });

  it(`pnpm version ^6.34.0 || gte 7.9.0 should add ${pnpmIgnoreCompatibilityDbParameter}`, () => {
    const rushJsonFile: string = path.resolve(__dirname, 'ignoreCompatibilityDb/rush3.json');
    const rushConfiguration: RushConfiguration = RushConfiguration.loadFromConfigurationFile(rushJsonFile);
    const purgeManager: typeof PurgeManager.prototype = new PurgeManager(rushConfiguration, rushGlobalFolder);
    const options: IInstallManagerOptions = {
      subspace: rushConfiguration.defaultSubspace
    } as IInstallManagerOptions;

    const fakeBaseInstallManager: FakeBaseInstallManager = new FakeBaseInstallManager(
      rushConfiguration,
      rushGlobalFolder,
      purgeManager,
      options
    );

    const mockWrite = jest.fn();
    jest.spyOn(ConsoleTerminalProvider.prototype, 'write').mockImplementation(mockWrite);

    const args: string[] = [];
    fakeBaseInstallManager.pushConfigurationArgs(args, options, rushConfiguration.defaultSubspace);
    expect(args).toContain(pnpmIgnoreCompatibilityDbParameter);

    if (mockWrite.mock.calls.length) {
      expect(mockWrite.mock.calls[0][0]).not.toContain(
        "Warning: Your rush.json specifies a pnpmVersion with a known issue that may cause unintended version selections. It's recommended to upgrade to PNPM >=6.34.0 or >=7.9.0. For details see: https://rushjs.io/link/pnpm-issue-5132"
      );
    }
  });

  it('passes --store when RUSH_PNPM_ENABLE_GLOBAL_VIRTUAL_STORE is used with a local PNPM store', () => {
    const originalPnpmGlobalVirtualStore: string | undefined =
      process.env[EnvironmentVariableNames.RUSH_PNPM_ENABLE_GLOBAL_VIRTUAL_STORE];
    const originalPnpmStorePath: string | undefined =
      process.env[EnvironmentVariableNames.RUSH_PNPM_STORE_PATH];
    try {
      process.env[EnvironmentVariableNames.RUSH_PNPM_ENABLE_GLOBAL_VIRTUAL_STORE] = '1';
      delete process.env[EnvironmentVariableNames.RUSH_PNPM_STORE_PATH];
      EnvironmentConfiguration.reset();

      const rushJsonFile: string = path.resolve(__dirname, 'ignoreCompatibilityDb/rush3.json');
      const rushConfiguration: RushConfiguration = RushConfiguration.loadFromConfigurationFile(rushJsonFile);
      const purgeManager: typeof PurgeManager.prototype = new PurgeManager(
        rushConfiguration,
        rushGlobalFolder
      );
      const options: IInstallManagerOptions = {
        subspace: rushConfiguration.defaultSubspace
      } as IInstallManagerOptions;
      const fakeBaseInstallManager: FakeBaseInstallManager = new FakeBaseInstallManager(
        rushConfiguration,
        rushGlobalFolder,
        purgeManager,
        options
      );

      const args: string[] = [];
      fakeBaseInstallManager.pushConfigurationArgs(args, options, rushConfiguration.defaultSubspace);

      expect(rushConfiguration.pnpmOptions.pnpmStore).toEqual('local');
      expect(rushConfiguration.pnpmOptions.pnpmStorePath).not.toEqual('');
      expect(args).toContain('--store');
      expect(args).toContain(rushConfiguration.pnpmOptions.pnpmStorePath);
    } finally {
      if (originalPnpmGlobalVirtualStore === undefined) {
        delete process.env[EnvironmentVariableNames.RUSH_PNPM_ENABLE_GLOBAL_VIRTUAL_STORE];
      } else {
        process.env[EnvironmentVariableNames.RUSH_PNPM_ENABLE_GLOBAL_VIRTUAL_STORE] =
          originalPnpmGlobalVirtualStore;
      }
      if (originalPnpmStorePath === undefined) {
        delete process.env[EnvironmentVariableNames.RUSH_PNPM_STORE_PATH];
      } else {
        process.env[EnvironmentVariableNames.RUSH_PNPM_STORE_PATH] = originalPnpmStorePath;
      }
      EnvironmentConfiguration.reset();
    }
  });

  it('does not pass --store when RUSH_PNPM_ENABLE_GLOBAL_VIRTUAL_STORE is used with a global PNPM store', () => {
    const originalPnpmGlobalVirtualStore: string | undefined =
      process.env[EnvironmentVariableNames.RUSH_PNPM_ENABLE_GLOBAL_VIRTUAL_STORE];
    const originalPnpmStorePath: string | undefined =
      process.env[EnvironmentVariableNames.RUSH_PNPM_STORE_PATH];
    try {
      process.env[EnvironmentVariableNames.RUSH_PNPM_ENABLE_GLOBAL_VIRTUAL_STORE] = '1';
      delete process.env[EnvironmentVariableNames.RUSH_PNPM_STORE_PATH];
      EnvironmentConfiguration.reset();

      const rushJsonFile: string = path.resolve(__dirname, '../../api/test/repo/rush-pnpm-global.json');
      const rushConfiguration: RushConfiguration = RushConfiguration.loadFromConfigurationFile(rushJsonFile);
      const purgeManager: typeof PurgeManager.prototype = new PurgeManager(
        rushConfiguration,
        rushGlobalFolder
      );
      const options: IInstallManagerOptions = {
        subspace: rushConfiguration.defaultSubspace
      } as IInstallManagerOptions;
      const fakeBaseInstallManager: FakeBaseInstallManager = new FakeBaseInstallManager(
        rushConfiguration,
        rushGlobalFolder,
        purgeManager,
        options
      );

      const args: string[] = [];
      fakeBaseInstallManager.pushConfigurationArgs(args, options, rushConfiguration.defaultSubspace);

      expect(rushConfiguration.pnpmOptions.pnpmStore).toEqual('global');
      expect(rushConfiguration.pnpmOptions.pnpmStorePath).toEqual('');
      expect(args).not.toContain('--store');
    } finally {
      if (originalPnpmGlobalVirtualStore === undefined) {
        delete process.env[EnvironmentVariableNames.RUSH_PNPM_ENABLE_GLOBAL_VIRTUAL_STORE];
      } else {
        process.env[EnvironmentVariableNames.RUSH_PNPM_ENABLE_GLOBAL_VIRTUAL_STORE] =
          originalPnpmGlobalVirtualStore;
      }
      if (originalPnpmStorePath === undefined) {
        delete process.env[EnvironmentVariableNames.RUSH_PNPM_STORE_PATH];
      } else {
        process.env[EnvironmentVariableNames.RUSH_PNPM_STORE_PATH] = originalPnpmStorePath;
      }
      EnvironmentConfiguration.reset();
    }
  });

  it('passes --store when RUSH_PNPM_ENABLE_GLOBAL_VIRTUAL_STORE uses an explicit PNPM store path', () => {
    const originalPnpmGlobalVirtualStore: string | undefined =
      process.env[EnvironmentVariableNames.RUSH_PNPM_ENABLE_GLOBAL_VIRTUAL_STORE];
    const originalPnpmStorePath: string | undefined =
      process.env[EnvironmentVariableNames.RUSH_PNPM_STORE_PATH];
    try {
      const expectedStorePath: string = path.resolve('/var/temp/pnpm-store');
      process.env[EnvironmentVariableNames.RUSH_PNPM_ENABLE_GLOBAL_VIRTUAL_STORE] = '1';
      process.env[EnvironmentVariableNames.RUSH_PNPM_STORE_PATH] = expectedStorePath;
      EnvironmentConfiguration.reset();

      const rushJsonFile: string = path.resolve(__dirname, 'ignoreCompatibilityDb/rush3.json');
      const rushConfiguration: RushConfiguration = RushConfiguration.loadFromConfigurationFile(rushJsonFile);
      const purgeManager: typeof PurgeManager.prototype = new PurgeManager(
        rushConfiguration,
        rushGlobalFolder
      );
      const options: IInstallManagerOptions = {
        subspace: rushConfiguration.defaultSubspace
      } as IInstallManagerOptions;
      const fakeBaseInstallManager: FakeBaseInstallManager = new FakeBaseInstallManager(
        rushConfiguration,
        rushGlobalFolder,
        purgeManager,
        options
      );

      const args: string[] = [];
      fakeBaseInstallManager.pushConfigurationArgs(args, options, rushConfiguration.defaultSubspace);

      expect(rushConfiguration.pnpmOptions.pnpmStorePath).toEqual(expectedStorePath);
      expect(args).toContain('--store');
      expect(args).toContain(expectedStorePath);
    } finally {
      if (originalPnpmGlobalVirtualStore === undefined) {
        delete process.env[EnvironmentVariableNames.RUSH_PNPM_ENABLE_GLOBAL_VIRTUAL_STORE];
      } else {
        process.env[EnvironmentVariableNames.RUSH_PNPM_ENABLE_GLOBAL_VIRTUAL_STORE] =
          originalPnpmGlobalVirtualStore;
      }
      if (originalPnpmStorePath === undefined) {
        delete process.env[EnvironmentVariableNames.RUSH_PNPM_STORE_PATH];
      } else {
        process.env[EnvironmentVariableNames.RUSH_PNPM_STORE_PATH] = originalPnpmStorePath;
      }
      EnvironmentConfiguration.reset();
    }
  });
});

describe('PNPM configuration arguments', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  interface IConfigurationArgsScenario {
    allowShrinkwrapUpdates?: boolean;
    frozenLockfileForInstall?: boolean;
    hasInjectedDependencies?: boolean;
    useWorkspaces?: boolean;
  }

  function getConfigurationArgs(
    pnpmVersion: string,
    npmrcSettings: boolean,
    pnpmOptions: Partial<Pick<PnpmOptionsConfiguration, 'autoInstallPeers' | 'resolutionMode'>> = {},
    {
      allowShrinkwrapUpdates = false,
      frozenLockfileForInstall = false,
      hasInjectedDependencies = false,
      useWorkspaces = false
    }: IConfigurationArgsScenario = {}
  ): { args: string[]; warnings: string } {
    jest.spyOn(npmrcUtilities, 'isVariableSetInNpmrcFile').mockReturnValue(npmrcSettings);
    const terminalProvider: StringBufferTerminalProvider = new StringBufferTerminalProvider();
    const config = RushConfiguration.loadFromConfigurationFile(
      path.resolve(__dirname, 'ignoreCompatibilityDb/rush3.json')
    );
    jest.replaceProperty(config, 'packageManagerToolVersion', pnpmVersion);
    jest.replaceProperty(
      config,
      'pnpmOptions',
      PnpmOptionsConfiguration.loadFromJsonObject(
        { pnpmStore: 'global', strictPeerDependencies: true, useWorkspaces, ...pnpmOptions },
        config.commonTempFolder
      )
    );
    jest.replaceProperty(config.experimentsConfiguration, 'configuration', {
      usePnpmFrozenLockfileForRushInstall: frozenLockfileForInstall
    });
    const options: IInstallManagerOptions = {
      ...getInstallOptions(config),
      allowShrinkwrapUpdates,
      terminal: new Terminal(terminalProvider)
    };
    jest
      .spyOn(options.subspace, 'getPackageJsonInjectedDependenciesHash')
      .mockReturnValue(hasInjectedDependencies ? 'hash' : undefined);
    const globalFolder = new RushGlobalFolder();
    const manager = new FakeBaseInstallManager(
      config,
      globalFolder,
      new PurgeManager(config, globalFolder),
      options
    );
    const args: string[] = [];
    manager.pushConfigurationArgs(args, options, options.subspace);
    return { args, warnings: terminalProvider.getWarningOutput() };
  }

  it.each([
    ['10.27.0', true, ['--frozen-lockfile']],
    ['12.10.1', false, ['--frozen-lockfile']],
    ['12.10.1', true, ['--no-frozen-lockfile', '--prefer-frozen-lockfile']]
  ])(
    'passes lockfile flags for install with PNPM %s and injected dependencies=%s',
    (pnpmVersion: string, hasInjectedDependencies: boolean, expectedFlags: string[]) => {
      const { args } = getConfigurationArgs(
        pnpmVersion,
        false,
        {},
        { frozenLockfileForInstall: true, hasInjectedDependencies }
      );

      expect(args.filter((arg) => arg.includes('frozen-lockfile'))).toEqual(expectedFlags);
    }
  );

  it.each([
    ['11.24.0', false, ['--no-prefer-frozen-lockfile']],
    ['12.10.1', false, ['--prefer-frozen-lockfile']],
    ['12.10.1', true, ['--no-prefer-frozen-lockfile']]
  ])(
    'passes default lockfile flags for workspaces with PNPM %s and allowShrinkwrapUpdates=%s',
    (pnpmVersion: string, allowShrinkwrapUpdates: boolean, expectedFlags: string[]) => {
      const { args } = getConfigurationArgs(
        pnpmVersion,
        false,
        {},
        { allowShrinkwrapUpdates, useWorkspaces: true }
      );

      expect(args.filter((arg) => arg.includes('frozen-lockfile'))).toEqual(expectedFlags);
    }
  );

  it('keeps the default install lockfile flag without workspaces for PNPM 12', () => {
    const { args } = getConfigurationArgs('12.10.1', false);

    expect(args.filter((arg) => arg.includes('frozen-lockfile'))).toEqual(['--no-prefer-frozen-lockfile']);
  });

  it.each([true, false])('passes verify-store-integrity=%s as a single argument', (value: boolean) => {
    jest.spyOn(EnvironmentConfiguration, 'pnpmVerifyStoreIntegrity', 'get').mockReturnValue(value);
    const { args } = getConfigurationArgs('12.10.1', false);

    expect(args).toContain(`--config.verify-store-integrity=${value}`);
    expect(args).not.toContain('--verify-store-integrity');
    expect(args).not.toContain(`${value}`);
  });

  it('uses universal config options supported by the first PNPM 12 release', () => {
    const { args } = getConfigurationArgs('12.0.0', false);
    expect(args).toContain('--config.strict-peer-dependencies=true');
    expect(args).not.toContain('--strict-peer-dependencies');
    expect(args).not.toContain('--no-strict-peer-dependencies');
  });

  it.each(['8.14.0', '12.11.2'])(
    'uses Rush defaults when settings are absent with PNPM %s',
    (pnpmVersion: string) => {
      const { args, warnings } = getConfigurationArgs(pnpmVersion, false);

      expect(args).toContain('--config.auto-install-peers=false');
      expect(args).toContain('--config.resolutionMode=highest');
      expect(warnings).toBe('');
    }
  );

  it.each(['8.14.0', '10.27.0', '11.0.0'])(
    'preserves the compatibility database flag for PNPM %s',
    (pnpmVersion: string) => {
      const { args } = getConfigurationArgs(pnpmVersion, false);

      expect(args).toContain('--config.ignoreCompatibilityDb');
      expect(args).not.toContain('--config.ignoreCompatibilityDb=true');
    }
  );

  it('explicitly disables the compatibility database for native PNPM', () => {
    const { args } = getConfigurationArgs('12.11.2', false);

    expect(args).toContain('--config.ignoreCompatibilityDb=true');
    expect(args).not.toContain('--config.ignoreCompatibilityDb');
  });

  it('lets PNPM 8 consume settings from npmrc', () => {
    const { args, warnings } = getConfigurationArgs('8.14.0', true);

    expect(args.some((arg) => arg.startsWith('--config.auto-install-peers='))).toBe(false);
    expect(args.some((arg) => arg.startsWith('--config.resolutionMode='))).toBe(false);
    expect(warnings).toBe('');
  });

  it.each(['11.0.0', '12.11.2'])(
    'does not let ignored npmrc settings suppress defaults with PNPM %s',
    (pnpmVersion: string) => {
      const { args, warnings } = getConfigurationArgs(pnpmVersion, true);

      expect(args).toContain('--config.auto-install-peers=false');
      expect(args).toContain('--config.resolutionMode=highest');
      expect(warnings).toContain('ignores "auto-install-peers" in .npmrc');
      expect(warnings).toContain('ignores "resolution-mode" in .npmrc');
      expect(warnings).toContain('pnpm-config.json');
    }
  );

  it.each([
    ['8.14.0', true],
    ['8.14.0', false],
    ['12.11.2', true],
    ['12.11.2', false]
  ])(
    'preserves explicit PNPM %s configuration with autoInstallPeers=%s',
    (pnpmVersion: string, autoInstallPeers: boolean) => {
      const { args } = getConfigurationArgs(pnpmVersion, true, {
        autoInstallPeers,
        resolutionMode: 'lowest-direct'
      });

      expect(args).toContain(`--config.auto-install-peers=${autoInstallPeers}`);
      expect(args).toContain('--config.resolutionMode=lowest-direct');
    }
  );
});

describe('Saving the shrinkwrap file after installation', () => {
  const TEST_FOLDER: string = `${path.resolve(__dirname, '../../..')}/temp/base-install-manager-shrinkwrap-test`;
  const TEMP_SHRINKWRAP_PATH: string = `${TEST_FOLDER}/common/temp/pnpm-lock.yaml`;
  const COMMITTED_SHRINKWRAP_PATH: string = `${TEST_FOLDER}/common/config/rush/pnpm-lock.yaml`;
  const COMMITTED_SHRINKWRAP: string = "lockfileVersion: '9.0'\n\npackages:\n  graphql@17.0.0-alpha.7: {}\n";
  const RESOLVED_SHRINKWRAP: string = "lockfileVersion: '9.0'\n\npackages:\n  graphql@16.13.1: {}\n";
  const LINKED_SHRINKWRAP: string = `lockfileVersion: '9.0'
importers:
  .: {}
  ../../project:
    dependencies:
      lib: {specifier: 'workspace:*', version: 'link:../lib'}
  ../../lib: {}
  ../../other: {}
`;
  const INJECTED_SHRINKWRAP: string = `${LINKED_SHRINKWRAP.replace('link:../lib', 'file:../../lib')}packages:
  lib@file:../../lib:
    resolution: {directory: ../../lib, type: directory}
snapshots:
  lib@file:../../lib: {}
`;
  const CONFIG_SHRINKWRAP: string = `---
lockfileVersion: '9.0'
importers:
  .:
    configDependencies:
      is-negative: {specifier: 2.1.0, version: 2.1.0}
packages:
  is-negative@2.1.0:
    resolution: {integrity: sha512-original}
snapshots:
  is-negative@2.1.0: {}
---
${LINKED_SHRINKWRAP}`;

  interface IShrinkwrapScenario {
    pnpmVersion: string;
    allowShrinkwrapUpdates: boolean;
    tempShrinkwrap: string | undefined;
    committedShrinkwrap?: string;
    globalCatalogs?: PnpmCatalogs;
    enforcePolicy?: boolean;
    shrinkwrapIsUpToDate?: boolean;
    pnpmFilterArgumentValues?: string[];
    variant?: string;
  }

  beforeEach(async () => {
    await FileSystem.ensureEmptyFolderAsync(TEST_FOLDER);
    jest.spyOn(console, 'log').mockImplementation(() => undefined);
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    await FileSystem.deleteFolderAsync(TEST_FOLDER);
  });

  async function saveShrinkwrapAsync({
    pnpmVersion,
    allowShrinkwrapUpdates,
    tempShrinkwrap,
    committedShrinkwrap = COMMITTED_SHRINKWRAP,
    globalCatalogs,
    enforcePolicy = false,
    shrinkwrapIsUpToDate = true,
    pnpmFilterArgumentValues = [],
    variant
  }: IShrinkwrapScenario): Promise<{ committedShrinkwrap: string; output: string; warnings: string }> {
    if (tempShrinkwrap !== undefined) {
      await FileSystem.writeFileAsync(TEMP_SHRINKWRAP_PATH, tempShrinkwrap, { ensureFolderExists: true });
    }
    await FileSystem.writeFileAsync(COMMITTED_SHRINKWRAP_PATH, committedShrinkwrap, {
      ensureFolderExists: true
    });

    const terminalProvider: StringBufferTerminalProvider = new StringBufferTerminalProvider();
    const pnpmOptions: PnpmOptionsConfiguration | undefined = enforcePolicy
      ? PnpmOptionsConfiguration.loadFromJsonFileOrThrow(
          `${__dirname}/../pnpm/test/jsonFiles/pnpm-config-disallow-sha1.json`,
          TEST_FOLDER
        )
      : undefined;
    const projects: RushConfigurationProject[] = [];
    const subspace: Subspace = {
      subspaceName: 'default',
      getSubspaceTempFolderPath: () => `${TEST_FOLDER}/common/temp`,
      getTempShrinkwrapFilename: () => TEMP_SHRINKWRAP_PATH,
      getCommittedShrinkwrapFilePath: () => COMMITTED_SHRINKWRAP_PATH,
      getProjects: () => projects,
      getPnpmOptions: () => pnpmOptions,
      getPnpmConfigFilePath: () => `${TEST_FOLDER}/pnpm-config.json`
    } as unknown as Subspace;
    projects.push({ projectFolder: `${TEST_FOLDER}/project`, subspace } as RushConfigurationProject);
    const rushConfiguration: RushConfiguration = {
      packageManager: 'pnpm',
      isPnpm: true,
      packageManagerToolVersion: pnpmVersion,
      pnpmOptions: { useWorkspaces: true, globalCatalogs },
      shrinkwrapFilePhrase: 'shrinkwrap file (pnpm-lock.yaml)',
      customTipsConfiguration: { _showErrorTip: () => undefined },
      subspacesFeatureEnabled: false
    } as unknown as RushConfiguration;
    const manager: FakeBaseInstallManager = new FakeBaseInstallManager(
      rushConfiguration,
      {} as RushGlobalFolder,
      { commonTempFolderRecycler: {} } as unknown as PurgeManager,
      {
        subspace,
        terminal: new Terminal(terminalProvider),
        allowShrinkwrapUpdates,
        selectedProjects: new Set(projects),
        pnpmFilterArgumentValues
      } as unknown as IInstallManagerOptions
    );

    await manager.saveShrinkwrapAfterInstallAsync(subspace, variant, shrinkwrapIsUpToDate);

    return {
      committedShrinkwrap: await FileSystem.readFileAsync(COMMITTED_SHRINKWRAP_PATH),
      output: terminalProvider.getOutput(),
      warnings: terminalProvider.getWarningOutput()
    };
  }

  it('saves a shrinkwrap file that PNPM 12 changed during "rush update"', async () => {
    const { committedShrinkwrap, output } = await saveShrinkwrapAsync({
      pnpmVersion: '12.10.1',
      allowShrinkwrapUpdates: true,
      tempShrinkwrap: RESOLVED_SHRINKWRAP
    });

    expect(committedShrinkwrap).toEqual(RESOLVED_SHRINKWRAP);
    expect(output).toContain('PNPM 12.10.1 updated the shrinkwrap file (pnpm-lock.yaml)');
  });

  it('ignores line ending differences', async () => {
    const { committedShrinkwrap, output } = await saveShrinkwrapAsync({
      pnpmVersion: '12.10.1',
      allowShrinkwrapUpdates: true,
      tempShrinkwrap: COMMITTED_SHRINKWRAP.replace(/\n/g, '\r\n')
    });

    expect(committedShrinkwrap).toEqual(COMMITTED_SHRINKWRAP);
    expect(output).toEqual('');
  });

  it('keeps the existing behavior for PNPM 11', async () => {
    const { committedShrinkwrap, output } = await saveShrinkwrapAsync({
      pnpmVersion: '11.24.0',
      allowShrinkwrapUpdates: true,
      tempShrinkwrap: RESOLVED_SHRINKWRAP
    });

    expect(committedShrinkwrap).toEqual(COMMITTED_SHRINKWRAP);
    expect(output).toEqual('');
  });

  it('saves an out-of-date shrinkwrap file with any PNPM version', async () => {
    const { committedShrinkwrap } = await saveShrinkwrapAsync({
      pnpmVersion: '11.24.0',
      allowShrinkwrapUpdates: true,
      tempShrinkwrap: RESOLVED_SHRINKWRAP,
      shrinkwrapIsUpToDate: false
    });

    expect(committedShrinkwrap).toEqual(RESOLVED_SHRINKWRAP);
  });

  it('warns when PNPM 12 changes the shrinkwrap file during "rush install"', async () => {
    const { committedShrinkwrap, warnings } = await saveShrinkwrapAsync({
      pnpmVersion: '12.10.1',
      allowShrinkwrapUpdates: false,
      tempShrinkwrap: RESOLVED_SHRINKWRAP
    });

    expect(committedShrinkwrap).toEqual(COMMITTED_SHRINKWRAP);
    expect(warnings).toContain(
      'PNPM 12.10.1 changed the shrinkwrap file (pnpm-lock.yaml) during installation'
    );
    expect(warnings).toContain('Run "rush update"');
  });

  it.each(['9.15.9', '10.27.0', '11.29.0', '12.15.0'])(
    'preserves the committed lockfile when PNPM %s generates no shared lockfile',
    async (pnpmVersion) => {
      await expect(
        saveShrinkwrapAsync({
          pnpmVersion,
          allowShrinkwrapUpdates: true,
          shrinkwrapIsUpToDate: false,
          tempShrinkwrap: undefined
        })
      ).rejects.toThrow('PNPM did not generate the shared workspace lockfile');
      expect(await FileSystem.readFileAsync(COMMITTED_SHRINKWRAP_PATH)).toEqual(COMMITTED_SHRINKWRAP);
    }
  );

  it('rejects stale catalog specifiers before saving the lockfile on update', async () => {
    const tempShrinkwrap: string = `lockfileVersion: '9.0'
catalogs:
  tools:
    typescript: {specifier: ~5.8.2, version: 5.8.3}
importers:
  .: {}
  ../../project:
    devDependencies:
      typescript: {specifier: 'catalog:tools', version: 5.8.3}
`;
    const scenario: IShrinkwrapScenario = {
      pnpmVersion: '12.24.0',
      allowShrinkwrapUpdates: true,
      shrinkwrapIsUpToDate: false,
      tempShrinkwrap,
      globalCatalogs: { tools: { typescript: '~5.9.0', unused: '1.0.0' } },
      variant: 'canary'
    };
    await expect(saveShrinkwrapAsync(scenario)).rejects.toThrow(
      /^PNPM left outdated catalog specifiers in ".+", so Rush did not save it\. Update every project that uses the catalogs by running "rush update --variant canary"\.$/
    );
    expect(await FileSystem.readFileAsync(COMMITTED_SHRINKWRAP_PATH)).toEqual(COMMITTED_SHRINKWRAP);

    const { committedShrinkwrap } = await saveShrinkwrapAsync({
      ...scenario,
      globalCatalogs: { tools: { typescript: '~5.8.2', unused: '1.0.0' } }
    });
    expect(committedShrinkwrap).toEqual(tempShrinkwrap);
  });

  it('does not warn about unselected changes during a filtered "rush install"', async () => {
    const { committedShrinkwrap, warnings } = await saveShrinkwrapAsync({
      pnpmVersion: '12.10.1',
      allowShrinkwrapUpdates: false,
      committedShrinkwrap: LINKED_SHRINKWRAP,
      tempShrinkwrap: LINKED_SHRINKWRAP.replace('  ../../other: {}\n', ''),
      pnpmFilterArgumentValues: ['project...']
    });

    expect(committedShrinkwrap).toEqual(LINKED_SHRINKWRAP);
    expect(warnings).toEqual('');
  });

  it('warns if a filtered "rush install" changes a selected dependency to an injected copy', async () => {
    const { committedShrinkwrap, warnings } = await saveShrinkwrapAsync({
      pnpmVersion: '12.15.0',
      allowShrinkwrapUpdates: false,
      committedShrinkwrap: LINKED_SHRINKWRAP,
      tempShrinkwrap: INJECTED_SHRINKWRAP,
      pnpmFilterArgumentValues: ['project...']
    });

    expect(committedShrinkwrap).toEqual(LINKED_SHRINKWRAP);
    expect(warnings).toContain('Run "rush update"');
  });

  it.each([
    {
      description: 'changes a configuration specifier',
      tempShrinkwrap: CONFIG_SHRINKWRAP.replace('specifier: 2.1.0', 'specifier: ^2.1.0')
    },
    {
      description: 'changes a configuration package integrity',
      tempShrinkwrap: CONFIG_SHRINKWRAP.replace('sha512-original', 'sha512-changed')
    },
    { description: 'removes the configuration document', tempShrinkwrap: LINKED_SHRINKWRAP }
  ])('warns if a filtered "rush install" $description', async ({ tempShrinkwrap }) => {
    const { committedShrinkwrap, warnings } = await saveShrinkwrapAsync({
      pnpmVersion: '12.24.0',
      allowShrinkwrapUpdates: false,
      committedShrinkwrap: CONFIG_SHRINKWRAP,
      tempShrinkwrap,
      pnpmFilterArgumentValues: ['project...']
    });

    expect(committedShrinkwrap).toEqual(CONFIG_SHRINKWRAP);
    expect(warnings).toContain('Run "rush update"');
  });

  it.each([
    {
      pnpmVersion: '12.30.1',
      pnpmFilterArgumentValues: ['project'],
      shrinkwrapIsUpToDate: true,
      keepsField: true
    },
    {
      pnpmVersion: '12.30.1',
      pnpmFilterArgumentValues: ['project'],
      shrinkwrapIsUpToDate: false,
      keepsField: true
    },
    // Only filtered installations omit the field, so a full installation that omits it is authoritative.
    { pnpmVersion: '12.30.1', pnpmFilterArgumentValues: [], shrinkwrapIsUpToDate: false, keepsField: false },
    // PNPM 10 doesn't write the field, even if a newer PNPM version wrote the committed lockfile.
    {
      pnpmVersion: '10.34.10',
      pnpmFilterArgumentValues: ['project'],
      shrinkwrapIsUpToDate: false,
      keepsField: false
    }
  ])(
    'keeps untrackedPnpmfileReadPackageHook=$keepsField after "rush update" with PNPM $pnpmVersion, filters $pnpmFilterArgumentValues and shrinkwrapIsUpToDate=$shrinkwrapIsUpToDate',
    async ({ pnpmVersion, pnpmFilterArgumentValues, shrinkwrapIsUpToDate, keepsField }) => {
      const hookField: string = 'untrackedPnpmfileReadPackageHook: true\n\n';
      const committed: string = `lockfileVersion: '9.0'

pnpmfileChecksum: sha256-o9NWnyJr1q7uvZDA/GBXqzQXKe/uhkwf3RRQVbdXP+4=

${hookField}importers:

  .: {}

  ../../project:
    dependencies:
      ms:
        specifier: 2.1.3
        version: 2.1.3
`;
      const resolved: string = shrinkwrapIsUpToDate ? committed : committed.replace(/2\.1\.3/g, '2.1.2');
      const { committedShrinkwrap, output } = await saveShrinkwrapAsync({
        pnpmVersion,
        allowShrinkwrapUpdates: true,
        shrinkwrapIsUpToDate,
        pnpmFilterArgumentValues,
        // Git can check out the committed lockfile with CRLF line endings.
        committedShrinkwrap: committed.replace(/\n/g, '\r\n'),
        tempShrinkwrap: resolved.replace(hookField, '')
      });

      expect(committedShrinkwrap.replace(/\r\n/g, '\n')).toEqual(
        keepsField ? resolved : resolved.replace(hookField, '')
      );
      expect(output).toEqual('');
    }
  );

  it.each([true, false])(
    'validates the new lockfile rather than the old lockfile when the new lockfile is insecure=%s',
    async (newIsInsecure) => {
      jest.restoreAllMocks();
      const insecure: string = `lockfileVersion: '9.0'
packages:
  graphql@16.13.1:
    resolution: {integrity: sha1-KQzv7h3EqVCA2u7BOFut5Vqbl5o=}
snapshots:
  graphql@16.13.1: {}
`;
      const secure: string = insecure.replace(/sha1-/g, 'sha512-');
      const operation: Promise<{ committedShrinkwrap: string; output: string; warnings: string }> =
        saveShrinkwrapAsync({
          pnpmVersion: '12.10.1',
          allowShrinkwrapUpdates: true,
          committedShrinkwrap: newIsInsecure ? secure : insecure,
          tempShrinkwrap: newIsInsecure ? insecure : secure,
          enforcePolicy: true
        });
      if (newIsInsecure) {
        await expect(operation).rejects.toThrow(AlreadyReportedError);
        expect(await FileSystem.readFileAsync(COMMITTED_SHRINKWRAP_PATH)).toEqual(secure);
      } else {
        expect((await operation).committedShrinkwrap).toEqual(secure);
      }
    }
  );

  describe('PNPM workspace installs', () => {
    class TestWorkspaceInstallManager extends WorkspaceInstallManager {
      public async runAsync(): Promise<void> {
        await this.installAsync(false, this.options.subspace);
      }
    }

    interface IWorkspaceInstallOptions {
      frozen?: boolean;
      injected?: boolean;
      closure?: boolean;
      pnpmVersion?: string;
      resolutionOnly?: boolean;
    }

    function createConfiguration({
      frozen = false,
      injected = false,
      pnpmVersion = '12.15.0'
    }: IWorkspaceInstallOptions): RushConfiguration {
      const projects = ['app', 'lib'].map((name) => ({ packageName: name, projectFolder: name }));
      for (const { packageName } of projects) {
        JsonFile.save(
          {
            name: packageName,
            version: '1.0.0',
            dependencies: packageName === 'app' ? { lib: 'workspace:*' } : {}
          },
          `${TEST_FOLDER}/${packageName}/package.json`,
          { ensureFolderExists: true }
        );
      }
      const config: string = `${TEST_FOLDER}/common/config/rush`;
      JsonFile.save({ useWorkspaces: true }, `${config}/pnpm-config.json`, { ensureFolderExists: true });
      JsonFile.save({ usePnpmFrozenLockfileForRushInstall: frozen }, `${config}/experiments.json`);
      const rushJson: string = `${TEST_FOLDER}/rush.json`;
      JsonFile.save(
        {
          rushVersion: '5.0.0',
          pnpmVersion,
          projectFolderMinDepth: 1,
          suppressRushIsPublicVersionCheck: true,
          variants: [{ variantName: 'canary', description: 'Canary' }],
          projects
        },
        rushJson
      );
      const rushConfiguration: RushConfiguration = RushConfiguration.loadFromConfigurationFile(rushJson);
      const subspace: Subspace = rushConfiguration.defaultSubspace;
      jest
        .spyOn(subspace, 'getPackageJsonInjectedDependenciesHash')
        .mockReturnValue(injected ? 'hash' : undefined);
      FileSystem.writeFile(
        subspace.getTempShrinkwrapFilename(),
        `lockfileVersion: '9.0'
importers:
  .: {}
  ../../app:
    dependencies:
      lib: {specifier: 'workspace:*', version: 'link:../lib'}
  ../../lib: {}
`,
        { ensureFolderExists: true }
      );
      return rushConfiguration;
    }

    function createWorkspaceManager(
      rushConfiguration: RushConfiguration,
      overrides: Partial<IInstallManagerOptions>
    ): TestWorkspaceInstallManager {
      const globalFolder: RushGlobalFolder = new RushGlobalFolder();
      return new TestWorkspaceInstallManager(
        rushConfiguration,
        globalFolder,
        new PurgeManager(rushConfiguration, globalFolder),
        {
          subspace: rushConfiguration.defaultSubspace,
          terminal: new Terminal(new StringBufferTerminalProvider()),
          selectedProjects: new Set(rushConfiguration.projects),
          pnpmFilterArgumentValues: [],
          allowShrinkwrapUpdates: false,
          debug: false,
          checkOnly: false,
          bypassPolicy: false,
          noLink: false,
          fullUpgrade: false,
          recheckShrinkwrap: false,
          offline: true,
          networkConcurrency: undefined,
          collectLogFile: false,
          variant: undefined,
          maxInstallAttempts: 2,
          ...overrides
        }
      );
    }

    function createManager(options: IWorkspaceInstallOptions = {}): TestWorkspaceInstallManager {
      const config = createConfiguration(options);
      return createWorkspaceManager(config, {
        selectedProjects: new Set(options.closure ? config.projects : [config.getProjectByName('app')!]),
        pnpmFilterArgumentValues: [options.closure ? 'app...' : 'app'],
        resolutionOnly: options.resolutionOnly
      });
    }

    it('skips PNPM on the unchanged install after rejecting a frozen variant', async () => {
      const config = createConfiguration({ frozen: true });
      const subspace = config.defaultSubspace;
      const wanted = FileSystem.readFile(TEMP_SHRINKWRAP_PATH);
      FileSystem.writeFile(subspace.getCommittedShrinkwrapFilePath(), wanted);
      FileSystem.writeFile(subspace.getCommittedShrinkwrapFilePath('canary'), `${wanted}# canary\n`, {
        ensureFolderExists: true
      });
      JsonFile.save({}, subspace.getCommonVersionsFilePath());
      await subspace.getRepoState().refreshStateAsync(config, subspace);
      jest.spyOn(InstallHelpers, 'ensureLocalPackageManagerAsync').mockResolvedValue(undefined);
      const run = jest.spyOn(Utilities, 'executeCommandWithRetryAsync').mockResolvedValue(undefined);
      const installAsync = (variant?: string): Promise<void> =>
        createWorkspaceManager(config, { variant }).doInstallAsync();
      await installAsync();
      expect(run).toHaveBeenCalledTimes(2);
      run.mockClear();
      await installAsync();
      expect(run).not.toHaveBeenCalled();

      run.mockImplementationOnce(async ({ args, workingDirectory }) => {
        expect(args).toContain('--lockfile-only');
        // PNPM 12 probes its modules directory with a temporary file even when it rejects the lock.
        const modulesDir = args.find((arg) => arg.startsWith('--config.modules-dir='))?.split('=')[1];
        const folder = path.join(workingDirectory, modulesDir ?? 'node_modules');
        if (FileSystem.exists(folder)) {
          const later = new Date(Date.now() + 10000);
          FileSystem.updateTimes(folder, { accessedTime: later, modifiedTime: later });
        }
        throw new Error('lockfile config mismatch');
      });
      await expect(installAsync('canary')).rejects.toThrow('lockfile config mismatch');
      expect(run).toHaveBeenCalledTimes(1);
      run.mockClear();
      await installAsync();
      expect(run).not.toHaveBeenCalled();
    });

    it('does not install from a lockfile rewritten by the unfiltered frozen check', async () => {
      const config = createConfiguration({ frozen: true });
      const original = FileSystem.readFile(TEMP_SHRINKWRAP_PATH);
      const run = jest
        .spyOn(Utilities, 'executeCommandWithRetryAsync')
        .mockImplementation(async ({ args }) => {
          if (args.includes('--lockfile-only')) {
            FileSystem.writeFile(TEMP_SHRINKWRAP_PATH, `${original}\n`);
          } else {
            expect(FileSystem.readFile(TEMP_SHRINKWRAP_PATH)).toBe(original);
            expect(args.some((arg) => arg.startsWith('--config.modules-dir='))).toBe(false);
          }
        });
      await createWorkspaceManager(config, {}).runAsync();
      expect(run).toHaveBeenCalledTimes(2);
    });

    it('does not insert another lockfile-only check into a two-pass update', async () => {
      const config = createConfiguration({ frozen: true });
      jest.replaceProperty(config.experimentsConfiguration, 'configuration', {
        usePnpmFrozenLockfileForRushInstall: true,
        usePnpmLockfileOnlyThenFrozenLockfileForRushUpdate: true
      });
      const run = jest.spyOn(Utilities, 'executeCommandWithRetryAsync').mockResolvedValue(undefined);
      await createWorkspaceManager(config, { allowShrinkwrapUpdates: true }).runAsync();
      expect(run).toHaveBeenCalledTimes(2);
      expect(run.mock.calls[0][0].args).toContain('--lockfile-only');
      expect(run.mock.calls[1][0].args).toContain('--frozen-lockfile');
    });

    it.each([true, false])('validates before applying the exact filter with frozen=%s', async (frozen) => {
      const run = jest.spyOn(Utilities, 'executeCommandWithRetryAsync').mockResolvedValue(undefined);
      await createManager({ frozen }).runAsync();
      expect(run).toHaveBeenCalledTimes(2);
      const [validation, install] = run.mock.calls.map(([{ args }]) => args);
      expect(validation).toEqual(
        expect.arrayContaining(['--frozen-lockfile', '--offline', '--lockfile-only', '--ignore-scripts'])
      );
      expect(validation).not.toContain('--filter');
      expect(validation).not.toContain('--ignore-manifest-check');
      expect(install).toEqual(
        expect.arrayContaining(['--frozen-lockfile', '--offline', '--ignore-manifest-check'])
      );
      expect(install.slice(-2)).toEqual(['--filter', 'app']);
      expect(install).not.toContain('--lockfile-only');
      expect(install).not.toContain('--ignore-scripts');
    });

    it.each([true, false])('keeps the injected workspace fallback with frozen=%s', async (frozen) => {
      const run = jest.spyOn(Utilities, 'executeCommandWithRetryAsync').mockResolvedValue(undefined);
      await createManager({ frozen, injected: true }).runAsync();
      expect(run).toHaveBeenCalledTimes(1);
      const { args } = run.mock.calls[0][0];
      expect(args).toEqual(expect.arrayContaining(['--no-frozen-lockfile', '--prefer-frozen-lockfile']));
      expect(args.slice(-2)).toEqual(['--filter', 'app']);
      expect(args).not.toContain('--ignore-manifest-check');
    });

    it.each([{ closure: true }, { pnpmVersion: '12.14.0' }])(
      'leaves unaffected filters alone: %j',
      async (options) => {
        const run = jest.spyOn(Utilities, 'executeCommandWithRetryAsync').mockResolvedValue(undefined);
        await createManager(options).runAsync();
        expect(run).toHaveBeenCalledTimes(1);
        const { args } = run.mock.calls[0][0];
        expect(args).toContain('--prefer-frozen-lockfile');
        expect(args).not.toContain('--ignore-manifest-check');
      }
    );

    it('does not install after a failed validation', async () => {
      const run = jest
        .spyOn(Utilities, 'executeCommandWithRetryAsync')
        .mockRejectedValue(new Error('stale manifest'));
      await expect(createManager().runAsync()).rejects.toThrow('stale manifest');
      expect(run).toHaveBeenCalledTimes(1);
    });

    it.each([
      { retried: 'validation', recycled: false },
      { retried: 'installation', recycled: true },
      { retried: 'resolution', recycled: false, resolutionOnly: true, pnpmVersion: '10.27.0' }
    ])(
      'recycles node_modules only to retry the $retried',
      async ({ retried, recycled, resolutionOnly, pnpmVersion }) => {
        jest.spyOn(console, 'error').mockImplementation(() => undefined);
        const manager: TestWorkspaceInstallManager = createManager({ resolutionOnly, pnpmVersion });
        const installed: string = `${path.dirname(TEMP_SHRINKWRAP_PATH)}/node_modules/.modules.yaml`;
        FileSystem.writeFile(installed, '{}', { ensureFolderExists: true });
        let failed: boolean = false;
        const run = jest.spyOn(Utilities, 'executeCommandAsync').mockImplementation(async ({ args }) => {
          if (!failed && args.includes('--lockfile-only') === (retried === 'validation')) {
            failed = true;
            throw new Error('transient failure');
          }
        });
        await manager.runAsync();
        // Only PNPM 12.15 and newer validate filtered installs separately.
        expect(run).toHaveBeenCalledTimes(resolutionOnly ? 2 : 3);
        expect(run.mock.calls.some(([{ args }]) => args.includes('--resolution-only'))).toBe(
          !!resolutionOnly
        );
        expect(FileSystem.exists(installed)).toBe(!recycled);
      }
    );

    it.each([false, true])(
      'refuses lockfile drift before materialization or retry (retry=%s)',
      async (retry) => {
        const run = jest
          .spyOn(Utilities, 'executeCommandWithRetryAsync')
          .mockImplementation(async ({ args }, attempts, onRetry) => {
            if (args.includes('--lockfile-only') !== retry) {
              await FileSystem.writeFileAsync(TEMP_SHRINKWRAP_PATH, RESOLVED_SHRINKWRAP);
              if (retry) {
                await onRetry!();
              }
            }
          });
        await expect(createManager().runAsync()).rejects.toThrow('lockfile changed during frozen validation');
        expect(run).toHaveBeenCalledTimes(retry ? 2 : 1);
      }
    );
  });

  it.each([
    {
      description: 'full install marked current by a Rush version that did not check lockfile drift',
      installLockfile: RESOLVED_SHRINKWRAP,
      filtered: false,
      legacyMarker: 'before lockfile tracking',
      markerExists: true,
      reruns: true
    },
    {
      description: 'legacy subspace install after the last named variant was removed',
      installLockfile: COMMITTED_SHRINKWRAP,
      filtered: false,
      legacyMarker: 'before variant tracking',
      markerExists: true,
      reruns: true
    },
    {
      description: 'legacy subspace install and resolution-only checks',
      installLockfile: COMMITTED_SHRINKWRAP,
      filtered: false,
      legacyMarker: 'before variant tracking',
      resolutionOnly: true,
      markerExists: true,
      reruns: true
    },
    {
      description: 'changed full install',
      installLockfile: RESOLVED_SHRINKWRAP,
      filtered: false,
      markerExists: false,
      reruns: true
    },
    {
      description: 'unchanged full install',
      installLockfile: COMMITTED_SHRINKWRAP,
      filtered: false,
      markerExists: true,
      reruns: false
    },
    {
      description: 'default install when only another subspace switched to canary',
      installLockfile: COMMITTED_SHRINKWRAP,
      filtered: false,
      nextVariant: 'canary',
      markerExists: true,
      reruns: true
    },
    {
      description: 'canary install when only another subspace switched to default',
      installLockfile: COMMITTED_SHRINKWRAP,
      filtered: false,
      installedVariant: 'canary',
      markerExists: true,
      reruns: true
    },
    {
      description: 'filtered install that pruned an unrelated importer',
      committedLockfile: LINKED_SHRINKWRAP,
      installLockfile: LINKED_SHRINKWRAP.replace('  ../../other: {}\n', ''),
      filtered: true,
      markerExists: true,
      reruns: true
    },
    {
      description: 'filtered install that pruned an importer but kept the configuration dependencies',
      committedLockfile: CONFIG_SHRINKWRAP,
      installLockfile: CONFIG_SHRINKWRAP.replace('  ../../other: {}\n', ''),
      filtered: true,
      markerExists: true,
      reruns: true
    },
    {
      description: 'filtered install that changed only a configuration dependency',
      committedLockfile: CONFIG_SHRINKWRAP,
      installLockfile: CONFIG_SHRINKWRAP.replaceAll('2.1.0', '2.0.2'),
      filtered: true,
      markerExists: false,
      reruns: true
    },
    {
      description: 'filtered install that injected a selected dependency',
      committedLockfile: LINKED_SHRINKWRAP,
      installLockfile: INJECTED_SHRINKWRAP,
      filtered: true,
      markerExists: false,
      reruns: true
    }
  ])(
    'handles the next update after a $description',
    async ({
      committedLockfile,
      installLockfile,
      filtered,
      legacyMarker,
      resolutionOnly,
      markerExists,
      reruns,
      installedVariant,
      nextVariant
    }) => {
      await FileSystem.writeFileAsync(COMMITTED_SHRINKWRAP_PATH, committedLockfile ?? COMMITTED_SHRINKWRAP, {
        ensureFolderExists: true
      });
      await FileSystem.ensureFolderAsync(path.dirname(TEMP_SHRINKWRAP_PATH));
      const projectFolder: string = `${TEST_FOLDER}/project`;
      await FileSystem.ensureFolderAsync(`${projectFolder}/node_modules`);
      await FileSystem.ensureFolderAsync(`${path.dirname(TEMP_SHRINKWRAP_PATH)}/node_modules`);
      await FileSystem.writeFileAsync(`${projectFolder}/package.json`, '{}');
      await FileSystem.writeFileAsync(`${TEST_FOLDER}/common/config/rush/common-versions.json`, '{}');
      await FileSystem.writeFileAsync(`${TEST_FOLDER}/common/config/rush/pnpm-config.json`, '{}');
      await FileSystem.writeFileAsync(`${path.dirname(TEMP_SHRINKWRAP_PATH)}/pnpm-workspace.yaml`, '');
      jest.spyOn(HotlinkManager, 'loadFromRushConfiguration').mockReturnValue({
        hasAnyHotlinksInSubspace: () => false,
        purgeLinksAsync: () => Promise.resolve(false)
      } as unknown as HotlinkManager);
      const subspace: Subspace = {
        subspaceName: 'default',
        getSubspaceTempFolderPath: () => path.dirname(TEMP_SHRINKWRAP_PATH),
        getTempShrinkwrapFilename: () => TEMP_SHRINKWRAP_PATH,
        getTempShrinkwrapPreinstallFilePath: () => `${TEST_FOLDER}/common/temp/pnpm-lock-preinstall.yaml`,
        getCommittedShrinkwrapFilePath: () => COMMITTED_SHRINKWRAP_PATH,
        getProjects: () => [{ projectFolder }],
        getCommonVersionsFilePath: () => `${TEST_FOLDER}/common/config/rush/common-versions.json`,
        getPnpmfilePath: () => `${TEST_FOLDER}/common/config/rush/.pnpmfile.cjs`,
        getPnpmOptions: () => undefined,
        getRepoState: () => ({ refreshStateAsync: async () => false })
      } as unknown as Subspace;
      const rushConfiguration: RushConfiguration = {
        packageManager: 'pnpm',
        isPnpm: true,
        packageManagerToolVersion: '12.10.1',
        pnpmOptions: { useWorkspaces: true, pnpmStorePath: TEST_FOLDER },
        rushJsonFolder: TEST_FOLDER,
        commonRushConfigFolder: `${TEST_FOLDER}/common/config/rush`,
        rushConfigurationJson: { suppressRushIsPublicVersionCheck: true },
        experimentsConfiguration: { configuration: {} },
        subspacesFeatureEnabled: !!(
          installedVariant ||
          nextVariant ||
          legacyMarker === 'before variant tracking'
        ),
        subspaces: [subspace],
        currentVariantJsonFilePath: `${TEST_FOLDER}/common/temp/current-variants.json`,
        getCurrentlyInstalledVariantAsync: async () => installedVariant,
        variants: new Set(legacyMarker ? [] : ['canary']),
        shrinkwrapFilePhrase: 'shrinkwrap file (pnpm-lock.yaml)'
      } as unknown as RushConfiguration;
      const commonOptions = {
        subspace,
        terminal: new Terminal(new StringBufferTerminalProvider()),
        debug: false,
        checkOnly: false,
        bypassPolicy: false,
        noLink: false,
        fullUpgrade: false,
        recheckShrinkwrap: false,
        offline: false,
        networkConcurrency: undefined,
        collectLogFile: false,
        maxInstallAttempts: 1,
        selectedProjects: new Set([
          { packageName: 'project', projectFolder, subspace } as RushConfigurationProject
        ])
      };
      const createManager = (
        allowShrinkwrapUpdates: boolean,
        isFiltered: boolean,
        isResolutionOnly: boolean = false
      ): LifecycleInstallManager =>
        new LifecycleInstallManager(
          rushConfiguration,
          {} as RushGlobalFolder,
          { commonTempFolderRecycler: {} } as unknown as PurgeManager,
          {
            ...commonOptions,
            allowShrinkwrapUpdates,
            resolutionOnly: isResolutionOnly,
            variant: allowShrinkwrapUpdates ? nextVariant : installedVariant,
            pnpmFilterArgumentValues: isFiltered ? ['project'] : []
          }
        );
      if (legacyMarker) {
        await FileSystem.writeFileAsync(TEMP_SHRINKWRAP_PATH, installLockfile);
        await getCommonTempFlag(rushConfiguration, subspace, {
          npmrcHash: '<NO NPMRC>',
          ...(legacyMarker === 'before variant tracking' && { pnpmLockfileTrackingVersion: '1' })
        }).createAsync();
      } else {
        const install: LifecycleInstallManager = createManager(false, filtered);
        install.nextShrinkwrap = installLockfile;
        await install.doInstallAsync();
        expect(install.installCount).toBe(1);
      }
      const flagPath: string = `${path.dirname(TEMP_SHRINKWRAP_PATH)}/last-install.flag`;
      expect(await FileSystem.existsAsync(flagPath)).toBe(markerExists);

      if (resolutionOnly) {
        // Resolution doesn't install packages, so it must keep them and leave the marker to a real install.
        const flag: string = await FileSystem.readFileAsync(flagPath);
        for (let i: number = 0; i < 2; i++) {
          const check: LifecycleInstallManager = createManager(false, false, true);
          check.nextShrinkwrap = installLockfile;
          await check.doInstallAsync();
          expect(check.cleanInstalls).toEqual([false]);
        }
        expect(await FileSystem.readFileAsync(flagPath)).toEqual(flag);
      }

      const update: LifecycleInstallManager = createManager(true, false);
      update.nextShrinkwrap = RESOLVED_SHRINKWRAP;
      await update.doInstallAsync();
      expect(update.installCount).toBe(reruns ? 1 : 0);
      if (reruns) {
        expect(update.cleanInstalls).toEqual([true]);
      }
      expect(await FileSystem.readFileAsync(COMMITTED_SHRINKWRAP_PATH)).toEqual(
        reruns ? RESOLVED_SHRINKWRAP : COMMITTED_SHRINKWRAP
      );
    }
  );
});
