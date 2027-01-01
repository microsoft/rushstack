// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import { FileSystem, JsonFile } from '@rushstack/node-core-library';
import { StringBufferTerminalProvider } from '@rushstack/terminal';

import { RushConfiguration } from '../../api/RushConfiguration';
import * as dotenv from '../../logic/dotenv';
import { InstallManagerFactory } from '../../logic/InstallManagerFactory';
import { WorkspaceInstallManager } from '../../logic/installManager/WorkspaceInstallManager';
import { Utilities } from '../../utilities/Utilities';
import { RushPnpmCommandLineParser } from '../RushPnpmCommandLineParser';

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
