// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import * as path from 'node:path';

import { FileSystem, JsonFile } from '@rushstack/node-core-library';
import { StringBufferTerminalProvider } from '@rushstack/terminal';

import { RushConfiguration } from '../../api/RushConfiguration';
import * as dotenv from '../../logic/dotenv';
import { InstallManagerFactory } from '../../logic/InstallManagerFactory';
import { WorkspaceInstallManager } from '../../logic/installManager/WorkspaceInstallManager';
import { reset } from '../../logic/pnpm/SubspaceGlobalPnpmfileShim';
import { Utilities } from '../../utilities/Utilities';
import { RushPnpmCommandLineParser } from '../RushPnpmCommandLineParser';

export interface IApprovalRepo {
  folder: string;
  rushFile: string;
  subspacesFile: string;
}

/** Copies the fixture repo into a fresh temporary folder before each test and removes it afterwards. */
export function useApprovalRepo(folderName: string): IApprovalRepo {
  const fixture = path.resolve(__dirname, '../../logic/pnpm/test/repoWithInjectedSubspaceCatalogs');
  const folder = path.resolve(__dirname, `../../../temp/${folderName}`);
  const rushFile = `${folder}/rush.json`;
  const originalExitCode = process.exitCode;

  beforeEach(async () => {
    // Another test file in the same Jest worker may leave process.exitCode set.
    process.exitCode = undefined;
    jest.replaceProperty(process, 'env', {
      ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^p?npm_config_/i.test(key))),
      HOME: `${folder}/home`,
      USERPROFILE: `${folder}/home`,
      XDG_CONFIG_HOME: `${folder}/config`,
      PREFIX: `${folder}/prefix`
    });
    await FileSystem.deleteFolderAsync(folder);
    await FileSystem.copyFilesAsync({ sourcePath: fixture, destinationPath: folder });
    await FileSystem.ensureFolderAsync(`${folder}/home`);
    JsonFile.save({ ...JsonFile.load(rushFile), rushVersion: '5.183.0', pnpmVersion: '10.25.0' }, rushFile);
  });

  afterEach(async () => {
    process.exitCode = originalExitCode;
    reset();
    jest.restoreAllMocks();
    await FileSystem.deleteFolderAsync(folder);
  });

  return { folder, rushFile, subspacesFile: `${folder}/common/config/rush/subspaces.json` };
}

export class PrepareOnlyInstallManager extends WorkspaceInstallManager {
  public override async doInstallAsync(): Promise<void> {
    const { subspace } = this.options;
    await this.prepareCommonTempAsync(subspace, undefined);
    await subspace.getRepoState().refreshStateAsync(this.rushConfiguration, subspace);
  }
}

export interface IApprovalSetup {
  config: RushConfiguration;
  owner: string;
  temp: string;
  before: string;
  runPnpm: jest.Mock;
  update: jest.SpiedFunction<typeof InstallManagerFactory.getInstallManagerAsync>;
  initializeAsync: () => Promise<RushPnpmCommandLineParser>;
  errors: () => string;
  warnings: () => string;
}

/** Prepares a copy of the fixture repo to run "rush-pnpm --subspace <name> approve-builds" against a fake PNPM. */
export function setupApproval(
  rushFile: string,
  name: string,
  pnpmVersion: string,
  duringPrompt?: () => void
): IApprovalSetup {
  JsonFile.save({ ...JsonFile.load(rushFile), pnpmVersion }, rushFile);
  const config = RushConfiguration.loadFromConfigurationFile(rushFile);
  const subspace = config.getSubspace(name);
  const owner = subspace.getPnpmConfigFilePath();
  const before = FileSystem.readFile(owner);
  const temp = subspace.getSubspaceTempFolderPath();
  const workspace = `${temp}/pnpm-workspace.yaml`;
  const terminalProvider = new StringBufferTerminalProvider();
  FileSystem.writeFile(config.packageManagerToolFilename, '', { ensureFolderExists: true });
  JsonFile.save({ packages: [] }, workspace, { ensureFolderExists: true });
  jest.replaceProperty(process, 'argv', ['node', 'rush-pnpm', '--subspace', name, 'approve-builds']);
  jest.spyOn(process, 'cwd').mockReturnValue(temp);
  jest.spyOn(dotenv, 'initializeDotEnv').mockImplementation(() => {});
  jest.spyOn(RushConfiguration, 'tryFindRushJsonLocation').mockReturnValue(rushFile);
  jest.spyOn(process, 'exit').mockImplementation((code) => {
    throw new Error(`exit ${code}`);
  });
  const update = jest
    .spyOn(InstallManagerFactory, 'getInstallManagerAsync')
    .mockImplementation(async (...args) => new PrepareOnlyInstallManager(...args));
  const runPnpm: jest.Mock = jest.fn(async () => {
    duringPrompt?.();
    if (pnpmVersion === '10.25.0') {
      const pnpm = { onlyBuiltDependencies: ['allowed'], ignoredBuiltDependencies: ['declined'] };
      JsonFile.save({ name: 'rush-common', pnpm }, `${temp}/package.json`);
    } else {
      const settings = JsonFile.load(workspace);
      JsonFile.save({ ...settings, allowBuilds: { ...settings.allowBuilds, allowed: true } }, workspace);
    }
    return { exitCode: 0, signal: null };
  });
  jest.spyOn(Utilities, 'executeCommandAsync').mockImplementation(runPnpm);
  // The fixture has no PNPM executable to answer the update's "pnpm config list --json" query.
  jest
    .spyOn(Utilities, 'executeCommandAndCaptureOutputAsync')
    .mockResolvedValue({ stdout: '{}', stderr: '', exitCode: 0, signal: null });
  const errors = (): string =>
    terminalProvider.getErrorOutput({ normalizeSpecialCharacters: false }).replace(/\s+/g, ' ');
  const warnings = (): string =>
    terminalProvider.getWarningOutput({ normalizeSpecialCharacters: false }).replace(/\s+/g, ' ');
  const initializeAsync = (): Promise<RushPnpmCommandLineParser> =>
    RushPnpmCommandLineParser.initializeAsync({ terminalProvider });
  return { config, owner, temp, before, runPnpm, update, initializeAsync, errors, warnings };
}
