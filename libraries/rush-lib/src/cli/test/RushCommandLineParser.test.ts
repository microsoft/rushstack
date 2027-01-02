// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

jest.mock(`@rushstack/package-deps-hash`, () => {
  return {
    getRepoRoot(dir: string): string {
      return dir;
    },
    getDetailedRepoStateAsync(): IDetailedRepoState {
      return {
        hasSubmodules: false,
        hasUncommittedChanges: false,
        files: new Map([['common/config/rush/npm-shrinkwrap.json', 'hash']]),
        symlinks: new Map()
      };
    },
    getRepoChangesAsync(): ReadonlyMap<string, string> {
      return new Map();
    },
    getGitHashForFiles(filePaths: Iterable<string>): ReadonlyMap<string, string> {
      return new Map(Array.from(filePaths, (filePath: string) => [filePath, filePath]));
    },
    hashFilesAsync(rootDirectory: string, filePaths: Iterable<string>): Promise<ReadonlyMap<string, string>> {
      return Promise.resolve(new Map(Array.from(filePaths, (filePath: string) => [filePath, filePath])));
    }
  };
});

import './mockRushCommandLineParser';

import type { SpawnOptions } from 'node:child_process';
import { Async, FileSystem, JsonFile, LockFile, Path } from '@rushstack/node-core-library';
import type { IDetailedRepoState } from '@rushstack/package-deps-hash';
import type { IReporterEmitEventInput, IReporterEventSink } from '@rushstack/rush-reporter';
import type { CommandLineAction } from '@rushstack/ts-command-line';
import { EnvironmentConfiguration } from '../../api/EnvironmentConfiguration';
import { getSubspaceInstallFlag, type ILastInstallFlagJson } from '../../api/LastInstallFlag';
import { PhasedCommandEngine } from '../../api/PhasedCommandEngine';
import { CobuildConfiguration } from '../../api/CobuildConfiguration';
import { RushConfiguration } from '../../api/RushConfiguration';
import { Autoinstaller } from '../../logic/Autoinstaller';
import { InstallManagerFactory } from '../../logic/InstallManagerFactory';
import { WorkspaceInstallManager } from '../../logic/installManager/WorkspaceInstallManager';
import { ProjectChangeAnalyzer } from '../../logic/ProjectChangeAnalyzer';
import type { IOperationGraph, IOperationGraphRequestResult } from '../../logic/operations/IOperationGraph';
import { OperationStatus } from '../../logic/operations/OperationStatus';
import { RUSH_PNPM_LOCK_NAME, RUSH_PNPM_ROLLBACK_FILENAME } from '../../logic/pnpm/RushPnpmSyncState';
import type { IRepositoryLockWait } from '../../logic/RepositoryLockWait';
import type { ITelemetryData } from '../../logic/Telemetry';
import type { RushCommandLineParser as RushCommandLineParserType } from '../RushCommandLineParser';
import {
  getCommandLineParserInstanceAsync,
  setSpawnMock,
  type IParserTestInstance,
  type SpawnMockArgs,
  type SpawnMockCall,
  isolateEnvironmentConfigurationForTests,
  TEST_REPO_FOLDER_PATH,
  type IEnvironmentConfigIsolation
} from './TestUtils';
import { IS_WINDOWS } from '../../utilities/executionUtilities';
import { AnsiEscape, StringBufferTerminalProvider } from '@rushstack/terminal';

// Ordinals into the `mock.calls` array referencing each of the arguments to `spawn`. Note that
// the exact structure of these arguments differs between Windows and non-Windows platforms, so
// we only reference the one that is common.
const SPAWN_ARG_OPTIONS: number = 2;

class CapturingReporterSink implements IReporterEventSink {
  public readonly inputs: IReporterEmitEventInput<unknown>[] = [];

  public emit<TPayload>(event: IReporterEmitEventInput<TPayload>): string {
    this.inputs.push(event);
    return `event-${this.inputs.length}`;
  }
}

function spawnOptionEquals<TOption extends keyof SpawnOptions, TExepcted>(
  spawnCall: SpawnMockCall,
  optionName: TOption,
  expected: TExepcted,
  tweakActual: (actual: SpawnOptions[TOption]) => TExepcted = (x) => x as TExepcted
): void {
  const spawnOptions: SpawnOptions = spawnCall[SPAWN_ARG_OPTIONS] as SpawnOptions;
  expect(spawnOptions).toEqual(expect.any(Object));
  expect(tweakActual(spawnOptions[optionName])).toEqual(expected);
}

function cwdOptionEquals(spawnCall: SpawnMockCall, expected: string): void {
  spawnOptionEquals(spawnCall, 'cwd', Path.convertToSlashes(expected), (actual) =>
    Path.convertToSlashes(String(actual))
  );
}

jest.setTimeout(1000000);

function expectSpawnToMatchRegexp(spawnCall: SpawnMockCall, expectedRegexp: RegExp): void {
  if (IS_WINDOWS) {
    // Phased runners supply an explicit environment, so Windows uses that environment's shell.
    spawnOptionEquals(spawnCall, 'shell', process.env.COMSPEC || process.env.comspec || 'cmd.exe');
    expect(spawnCall[0]).toMatch(expectedRegexp);
  } else {
    expect(spawnCall[1]).toEqual(expect.arrayContaining([expect.stringMatching(expectedRegexp)]));
  }
}

async function expectInitializationFailureAsync(repoName: string, expectedMessage: string): Promise<void> {
  const originalExitCode: string | number | undefined = process.exitCode;
  const exitSpy = jest.spyOn(process, 'exit').mockImplementation(() => undefined as never);
  const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => undefined);
  try {
    const { parser, spawnMock } = await getCommandLineParserInstanceAsync(repoName, 'doesnt-matter');
    await expect(parser.executeAsync()).resolves.toBe(false);
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(exitSpy).toHaveBeenCalledTimes(1);
    expect(exitSpy).toHaveBeenCalledWith(1);
    expect(process.exitCode).toBe(1);
    expect(spawnMock).not.toHaveBeenCalled();
    const errors: string = AnsiEscape.removeCodes(
      errorSpy.mock.calls.map((args) => args.join(' ')).join('\n')
    ).replace(/\s+/g, ' ');
    expect(errors).toContain(expectedMessage);
  } finally {
    exitSpy.mockRestore();
    errorSpy.mockRestore();
    process.exitCode = originalExitCode;
  }
}

function captureRequestResults(parser: IParserTestInstance['parser']): IOperationGraphRequestResult[] {
  const requests: IOperationGraphRequestResult[] = [];
  parser.rushSession.hooks.runAnyPhasedCommand.tap('RequestHookTest', (command) => {
    command.hooks.onGraphCreatedAsync.tap('RequestHookTest', (graph) => {
      graph.hooks.afterExecuteRequestAsync.tapPromise(
        'RequestHookTest',
        async (request: IOperationGraphRequestResult) => {
          requests.push(request);
        }
      );
    });
  });
  return requests;
}

function getStatusByProjectName(request: IOperationGraphRequestResult): Record<string, OperationStatus> {
  return Object.fromEntries(
    Array.from(request.operationResults, ([operation, { status }]) => [
      operation.associatedProject.packageName,
      status
    ])
  );
}

describe('RushCommandLineParser', () => {
  describe('execute', () => {
    let _envIsolation: IEnvironmentConfigIsolation;

    beforeEach(() => {
      _envIsolation = isolateEnvironmentConfigurationForTests();
    });

    afterEach(() => {
      jest.clearAllMocks();
      _envIsolation.restore();
    });

    describe('build after a partial install', () => {
      let repoPath: string;
      let originalExitCode: typeof process.exitCode;
      let originalPath: string | undefined;
      let lockSpy: jest.SpiedFunction<typeof LockFile.tryAcquire>;

      beforeEach(async () => {
        originalExitCode = process.exitCode;
        originalPath = process.env.PATH;
        lockSpy = jest.spyOn(LockFile, 'tryAcquire');
        repoPath = `${TEST_REPO_FOLDER_PATH}/subspaces-${performance.now()}`;
        await FileSystem.copyFilesAsync({
          sourcePath: `${__dirname}/basicAndRunBuildActionRepo`,
          destinationPath: repoPath
        });
        JsonFile.save(
          {
            rushVersion: '5.166.0',
            pnpmVersion: '11.29.0',
            projectFolderMinDepth: 1,
            projects: [
              { packageName: 'a', projectFolder: 'a', subspaceName: 'tools' },
              { packageName: 'b', projectFolder: 'b' }
            ]
          },
          `${repoPath}/rush.json`
        );
        JsonFile.save({ useWorkspaces: true }, `${repoPath}/common/config/rush/pnpm-config.json`);
        JsonFile.save(
          { subspacesEnabled: true, subspaceNames: ['tools'] },
          `${repoPath}/common/config/rush/subspaces.json`
        );
        for (const name of ['default', 'tools']) {
          FileSystem.ensureFolder(`${repoPath}/common/config/subspaces/${name}`);
        }
        JsonFile.save({}, `${repoPath}/common/temp/default/last-link.flag`, { ensureFolderExists: true });
        await saveInstallFlagAsync('default');
        JsonFile.save({ variant: null }, `${repoPath}/common/temp/current-variants.json`);
      });

      async function saveInstallFlagAsync(
        subspaceName: string,
        state: Partial<ILastInstallFlagJson> = {}
      ): Promise<void> {
        const validated: boolean = EnvironmentConfiguration.hasBeenValidated;
        try {
          const configuration: RushConfiguration = RushConfiguration.loadFromConfigurationFile(
            `${repoPath}/rush.json`
          );
          const subspace = configuration.getSubspace(subspaceName);
          const flag = getSubspaceInstallFlag(configuration, subspace, undefined);
          flag.mergeFromObject(state);
          await flag.createAsync();
        } finally {
          if (!validated) {
            // A parser created later must load .env files before validating the environment.
            EnvironmentConfiguration.reset();
          }
        }
      }

      afterEach(() => {
        process.exitCode = originalExitCode;
        // Each Rush action adds its temp bin folder to PATH. Without a reset, the dozens of builds here make
        // PATH too long for cmd.exe, so later tests on Windows can't run node.
        process.env.PATH = originalPath;
        for (const result of lockSpy.mock.results) {
          if (result.type === 'return' && result.value && !result.value.isReleased) {
            result.value.release();
          }
        }
        lockSpy.mockRestore();
      });

      function mockSnapshotProvider(): jest.SpiedFunction<
        ProjectChangeAnalyzer['_tryGetSnapshotProviderAsync']
      > {
        return jest
          .spyOn(ProjectChangeAnalyzer.prototype, '_tryGetSnapshotProviderAsync')
          .mockResolvedValue(async () => ({
            hashes: new Map(),
            rootDirectory: repoPath,
            hasUncommittedChanges: false,
            getTrackedFileHashesForOperation: () => new Map(),
            getOperationOwnStateHash: (project) => project.projectRelativeFolder
          }));
      }

      const phase = '_phase:compile';
      function configurePhasedBuild(alwaysInstall: boolean, upstream: boolean, fullGraph: boolean): void {
        JsonFile.save(
          {
            phases: [{ name: phase, dependencies: { upstream: upstream ? [phase] : [] } }],
            commands: [
              {
                name: 'build',
                commandKind: 'phased',
                summary: 'Compile',
                phases: [phase],
                watchOptions: {
                  alwaysWatch: false,
                  watchPhases: [phase],
                  includeAllProjectsInWatchGraph: fullGraph
                },
                installOptions: { alwaysInstall }
              }
            ]
          },
          `${repoPath}/common/config/rush/command-line.json`
        );
        for (const project of ['a', 'b']) {
          const filename = `${repoPath}/${project}/package.json`;
          const manifest = JsonFile.load(filename);
          manifest.scripts[phase] = manifest.scripts.build;
          JsonFile.save(manifest, filename);
        }
      }

      it.each([
        ['--only a', 'tools', false],
        ['--only a', 'tools', true],
        ['--to b', 'tools', false],
        ['--only b --include-phase-deps', 'tools', false],
        ['--only b --include-phase-deps', 'tools', true],
        ['--only a', 'default', false],
        ['--only b --include-phase-deps', 'default', false]
      ])('requires reinstall for %s in %s (missing rig: %s)', async (selection, subspace, missingRig) => {
        if (missingRig) {
          JsonFile.save({ rigPackageName: 'fixture-rig' }, `${repoPath}/a/config/rig.json`, {
            ensureFolderExists: true
          });
        }
        if (subspace === 'default') {
          const rushJson: { projects: { subspaceName?: string }[] } = JsonFile.load(`${repoPath}/rush.json`);
          delete rushJson.projects[0].subspaceName;
          JsonFile.save(rushJson, `${repoPath}/rush.json`);
          await saveInstallFlagAsync('default', { selectedProjectNames: ['b'] });
        }
        const { RushCommandLineParser } = await import('../RushCommandLineParser');
        const parser = new RushCommandLineParser({ cwd: repoPath });
        const spawnMock = setSpawnMock();
        const exitSpy = jest.spyOn(process, 'exit').mockImplementation(() => undefined as never);
        const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => undefined);
        try {
          await parser.executeAsync(['build', ...selection.split(' ')]);
          await new Promise<void>((resolve) => setImmediate(resolve));
          expect(exitSpy).toHaveBeenCalledWith(1);
          expect(spawnMock).not.toHaveBeenCalled();
          expect(errorSpy.mock.calls.flat().join(' ')).toContain(`rush install --subspace ${subspace}`);
        } finally {
          exitSpy.mockRestore();
          errorSpy.mockRestore();
        }
      });

      it.each([
        { selection: '--only a', alwaysInstall: false, subspaces: ['tools'] },
        { selection: '--only a', alwaysInstall: true, subspaces: ['tools'] },
        { selection: '--to-version-policy sdk', alwaysInstall: false, subspaces: ['tools'] },
        // Only b runs, but its state hash includes a's shrinkwrap-deps.json even without a rig.
        { selection: '--only b', alwaysInstall: false, subspaces: ['default', 'tools'], builds: 1 },
        { selection: '--only b', alwaysInstall: true, subspaces: ['default', 'tools'], builds: 1 },
        {
          selection: '--only b',
          alwaysInstall: false,
          subspaces: ['default', 'tools'],
          dependencyConfig: 'rig',
          upstream: false,
          builds: 1
        },
        {
          selection: '--only b',
          alwaysInstall: true,
          subspaces: ['default', 'tools'],
          dependencyConfig: 'extends',
          builds: 1
        },
        {
          selection: '--only b',
          alwaysInstall: false,
          subspaces: ['default', 'rigs', 'tools'],
          dependencyConfig: 'local rig',
          builds: 1
        },
        {
          selection: '--only b',
          alwaysInstall: true,
          subspaces: ['default', 'rigs', 'tools'],
          dependencyConfig: 'local extends',
          builds: 1
        },
        {
          selection: '--only b',
          alwaysInstall: false,
          subspaces: ['default', 'rigs', 'tools'],
          dependencyConfig: 'local relative',
          builds: 1
        },
        {
          selection: '--only b',
          alwaysInstall: false,
          subspaces: ['default', 'rigs', 'tools'],
          dependencyConfig: 'local linked profile',
          builds: 1
        },
        {
          selection: '--only b',
          alwaysInstall: false,
          subspaces: ['default', 'rigs', 'tools'],
          dependencyConfig: 'local shared file',
          builds: 1
        },
        {
          selection: '--only b',
          alwaysInstall: true,
          subspaces: ['default', 'rigs', 'tools'],
          dependencyConfig: 'local chain',
          builds: 1
        },
        {
          selection: '--only b',
          alwaysInstall: false,
          subspaces: ['default', 'rigs', 'tools'],
          dependencyConfig: 'local rig chain',
          builds: 1
        },
        {
          selection: '--only b',
          alwaysInstall: true,
          subspaces: ['default', 'rigs', 'tools'],
          dependencyConfig: 'local extends chain',
          builds: 1
        },
        {
          selection: '--only b',
          alwaysInstall: false,
          subspaces: ['default', 'rigs', 'tools'],
          dependencyConfig: 'local main chain',
          builds: 1
        },
        {
          selection: '--only b',
          alwaysInstall: false,
          subspaces: ['default', 'tools'],
          dependencyConfig: 'own',
          builds: 1
        },
        {
          selection: '--only b --include-phase-deps',
          alwaysInstall: true,
          subspaces: ['default'],
          upstream: false
        },
        { selection: '--only b --include-phase-deps', alwaysInstall: false, subspaces: ['default', 'tools'] },
        { selection: '--watch --only a', alwaysInstall: true, subspaces: ['tools'], fullGraph: false },
        { selection: '--watch --only a', alwaysInstall: false, subspaces: ['tools', 'default'], builds: 1 },
        { selection: '--watch', alwaysInstall: true, subspaces: ['tools', 'default'], builds: 0 }
      ])(
        'installs $subspaces for $selection (alwaysInstall: $alwaysInstall, config: $dependencyConfig)',
        async ({
          selection,
          alwaysInstall,
          subspaces,
          upstream = true,
          dependencyConfig,
          fullGraph = true,
          builds = subspaces.length
        }) => {
          const localProvider = dependencyConfig?.startsWith('local');
          const providerName = '@scope/local-rig';
          const relativeChain = dependencyConfig?.endsWith(' chain');
          const rigProfile = dependencyConfig === 'local rig chain' ? 'browser' : undefined;
          const profile = `profiles/${rigProfile ?? 'default'}/config/rush-project.json`;
          if (localProvider) {
            const rushJson = JsonFile.load(`${repoPath}/rush.json`);
            // On Windows the junction resolves to "rig" even if rush.json spells the folder differently.
            const projectFolder = IS_WINDOWS && dependencyConfig === 'local linked profile' ? 'RiG' : 'rig';
            rushJson.projects.push({ packageName: providerName, projectFolder, subspaceName: 'rigs' });
            JsonFile.save(rushJson, `${repoPath}/rush.json`);
            JsonFile.save(
              { subspacesEnabled: true, subspaceNames: ['tools', 'rigs'] },
              `${repoPath}/common/config/rush/subspaces.json`
            );
            FileSystem.ensureFolder(`${repoPath}/common/config/subspaces/rigs`);
            const b = JsonFile.load(`${repoPath}/b/package.json`);
            b.dependencies = { [providerName]: 'workspace:*' };
            JsonFile.save(b, `${repoPath}/b/package.json`);
            JsonFile.save(
              {
                name: providerName,
                version: '1.0.0',
                ...(dependencyConfig === 'local main chain' && { main: profile }),
                // The relative chain reaches a project outside the dependency graph.
                dependencies: relativeChain ? {} : { a: 'workspace:*' },
                scripts: { [phase]: 'echo rig' }
              },
              `${repoPath}/rig/package.json`,
              { ensureFolderExists: true }
            );
            // Neither provider has its own project configuration. The profile needs a's installation.
            const profileBase = relativeChain ? '../../../../a/base.json' : 'a/base.json';
            JsonFile.save({ extends: profileBase }, `${repoPath}/rig/${profile}`, {
              ensureFolderExists: true
            });
            JsonFile.save({ extends: `fixture-rig/${profile}` }, `${repoPath}/a/base.json`);
            const configFolder = `${repoPath}/b/config`;
            if (dependencyConfig === 'local linked profile') {
              FileSystem.createSymbolicLinkJunction({
                newLinkPath: configFolder,
                linkTargetPath: `${repoPath}/rig/profiles/default/config`
              });
            } else {
              FileSystem.ensureFolder(configFolder);
            }
            if (dependencyConfig === 'local rig' || dependencyConfig === 'local rig chain') {
              JsonFile.save(
                { rigPackageName: providerName, ...(rigProfile && { rigProfile }) },
                `${configFolder}/rig.json`
              );
            } else if (dependencyConfig === 'local main chain') {
              JsonFile.save({ extends: providerName }, `${configFolder}/rush-project.json`);
            } else if (dependencyConfig === 'local relative' || dependencyConfig === 'local chain') {
              JsonFile.save({ extends: `../../rig/${profile}` }, `${configFolder}/rush-project.json`);
            } else if (dependencyConfig === 'local shared file') {
              JsonFile.save({ extends: '../../common/shared.json' }, `${configFolder}/rush-project.json`);
              JsonFile.save({ extends: `../rig/${profile}` }, `${repoPath}/common/shared.json`);
            } else {
              JsonFile.save({ extends: './base.json' }, `${configFolder}/rush-project.json`);
              const base =
                dependencyConfig === 'local linked profile' ? profileBase : `${providerName}/${profile}`;
              JsonFile.save({ extends: base }, `${configFolder}/base.json`);
            }
          } else if (dependencyConfig === 'own') {
            JsonFile.save(
              { incrementalBuildIgnoredGlobs: ['ignored.txt'] },
              `${repoPath}/b/config/rush-project.json`,
              {
                ensureFolderExists: true
              }
            );
          } else if (dependencyConfig === 'rig') {
            JsonFile.save({ rigPackageName: 'fixture-rig' }, `${repoPath}/a/config/rig.json`, {
              ensureFolderExists: true
            });
          } else if (dependencyConfig === 'extends') {
            JsonFile.save({ extends: `fixture-rig/${profile}` }, `${repoPath}/a/config/rush-project.json`, {
              ensureFolderExists: true
            });
          }
          if (selection === '--to-version-policy sdk') {
            const rushJson = JsonFile.load(`${repoPath}/rush.json`);
            rushJson.projects[0].versionPolicyName = 'sdk';
            JsonFile.save(rushJson, `${repoPath}/rush.json`);
            JsonFile.save(
              [{ definitionName: 'individualVersion', policyName: 'sdk' }],
              `${repoPath}/common/config/rush/version-policies.json`
            );
          }
          configurePhasedBuild(alwaysInstall, upstream, fullGraph);
          const { RushCommandLineParser } = await import('../RushCommandLineParser');
          const parser = new RushCommandLineParser({ cwd: repoPath });
          const spawnMock = setSpawnMock();
          const snapshotSpy =
            selection.includes('--watch') || dependencyConfig ? mockSnapshotProvider() : undefined;
          if (selection.includes('--watch')) {
            parser.rushSession.hooks.runAnyPhasedCommand.tap('WatchTest', (command) => {
              command.hooks.onGraphCreatedAsync.tap('WatchTest', (graph) => {
                graph.hooks.onIdle.tap({ name: 'WatchTest', stage: Infinity }, () =>
                  command.sessionAbortController.abort()
                );
              });
            });
          }
          const exitSpy = jest.spyOn(process, 'exit').mockImplementation(() => undefined as never);
          const installs = jest
            .spyOn(InstallManagerFactory, 'getInstallManagerAsync')
            .mockImplementation(async (...args) => {
              const manager = new WorkspaceInstallManager(...args);
              const [configuration, , , { subspace }] = args;
              manager.doInstallAsync = async () => {
                const folder = subspace.getSubspaceTempFolderPath();
                JsonFile.save({}, `${folder}/last-link.flag`, { ensureFolderExists: true });
                await getSubspaceInstallFlag(configuration, subspace, undefined).createAsync();
                if (localProvider && subspace.subspaceName === 'default') {
                  FileSystem.ensureFolder(`${repoPath}/b/node_modules/@scope`);
                  FileSystem.createSymbolicLinkJunction({
                    newLinkPath: `${repoPath}/b/node_modules/${providerName}`,
                    linkTargetPath: `${repoPath}/rig`
                  });
                }
                if (localProvider && !relativeChain && subspace.subspaceName === 'rigs') {
                  FileSystem.ensureFolder(`${repoPath}/rig/node_modules`);
                  FileSystem.createSymbolicLinkJunction({
                    newLinkPath: `${repoPath}/rig/node_modules/a`,
                    linkTargetPath: `${repoPath}/a`
                  });
                }
                if (dependencyConfig && subspace.subspaceName === 'tools') {
                  const rig = `${repoPath}/a/node_modules/fixture-rig`;
                  JsonFile.save({ name: 'fixture-rig', version: '1.0.0' }, `${rig}/package.json`, {
                    ensureFolderExists: true
                  });
                  JsonFile.save({ incrementalBuildIgnoredGlobs: ['ignored.txt'] }, `${rig}/${profile}`, {
                    ensureFolderExists: true
                  });
                }
              };
              return manager;
            });
          try {
            await parser.executeAsync([
              'build',
              ...(alwaysInstall ? [] : ['--install']),
              ...selection.split(' ')
            ]);
            await new Promise<void>((resolve) => setImmediate(resolve));
            const options = installs.mock.calls.map((call) => call[3]);
            expect(options.map(({ subspace }) => subspace.subspaceName)).toEqual(subspaces);
            expect(options.filter((o) => !o.skipVariantUpdate)).toEqual([options[options.length - 1]]);
            if (dependencyConfig) {
              const configurations = snapshotSpy!.mock.calls[0][0];
              const configuredProject = localProvider || dependencyConfig === 'own' ? 'b' : 'a';
              expect(
                configurations.get(parser.rushConfiguration.getProjectByName(configuredProject)!)
                  ?.incrementalBuildIgnoredGlobs
              ).toContain('ignored.txt');
            }
            if (selection === '--to-version-policy sdk') {
              expect(parser.selectedAction?.getStringListParameter('--to').values).toEqual([
                'version-policy:sdk'
              ]);
            }
            expect(exitSpy).not.toHaveBeenCalled();
            expect(spawnMock).toHaveBeenCalledTimes(builds);
            if (selection === '--only b') {
              cwdOptionEquals(spawnMock.mock.calls[0], `${repoPath}/b`);
            }
          } finally {
            snapshotSpy?.mockRestore();
            installs.mockRestore();
            exitSpy.mockRestore();
          }
        }
      );

      it.each<{
        name: string;
        state?: Partial<ILastInstallFlagJson>;
        moved?: boolean;
        unfinished?: boolean;
        error?: string;
      }>([
        { name: 'another checkout', moved: true, error: 'Run "rush install --subspace tools"' },
        {
          name: 'a checkout moved with its store',
          moved: true,
          state: { storePath: 'old-checkout/common/temp/pnpm-store' },
          error: 'Current PNPM store path does not match the last one used.'
        },
        {
          name: 'another PNPM version',
          state: { packageManagerVersion: '10.27.0' },
          error: 'Run "rush install --subspace tools"'
        },
        {
          name: 'other Node.js, .npmrc and pnpmfile inputs',
          state: { node: '0', npmrcHash: 'a', pnpmfileHash: 'a' }
        },
        { name: 'a filtered install covering the selection', state: { selectedProjectNames: ['a'] } },
        {
          // For example, CI that sets the variable only for its install step.
          name: 'a global virtual store that the build does not enable',
          state: { pnpmGlobalVirtualStore: true },
          error: 'RUSH_PNPM_ENABLE_GLOBAL_VIRTUAL_STORE'
        },
        {
          name: 'an installation whose afterInstall hook did not finish',
          unfinished: true,
          error: 'Run "rush install --subspace tools"'
        }
      ])('checks that the install flag is for $name', async ({ state, moved, unfinished, error }) => {
        JsonFile.save({}, `${repoPath}/common/temp/tools/last-link.flag`, { ensureFolderExists: true });
        if (unfinished) {
          JsonFile.save({}, `${repoPath}/common/temp/tools/rush-install-unfinished.flag`);
        }
        await saveInstallFlagAsync('tools', { ...state, ...(moved && { rushJsonFolder: 'old-checkout' }) });
        const { RushCommandLineParser } = await import('../RushCommandLineParser');
        const parser = new RushCommandLineParser({ cwd: repoPath });
        const spawnMock = setSpawnMock();
        const exitSpy = jest.spyOn(process, 'exit').mockImplementation(() => undefined as never);
        const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => undefined);
        try {
          await parser.executeAsync(['build', '--only', 'a']);
          await new Promise<void>((resolve) => setImmediate(resolve));
          if (error) {
            expect(exitSpy).toHaveBeenCalledWith(1);
            expect(spawnMock).not.toHaveBeenCalled();
            expect(errorSpy.mock.calls.flat().join(' ')).toContain(error);
          } else {
            expect(exitSpy).not.toHaveBeenCalled();
            expect(spawnMock).toHaveBeenCalledTimes(1);
          }
        } finally {
          exitSpy.mockRestore();
          errorSpy.mockRestore();
        }
      });

      it('selects changed projects for an automatic install with the requested variant', async () => {
        const rushJson = JsonFile.load(`${repoPath}/rush.json`);
        rushJson.variants = [{ variantName: 'canary', description: 'Canary' }];
        JsonFile.save(rushJson, `${repoPath}/rush.json`);
        configurePhasedBuild(false, false, false);
        const { RushCommandLineParser } = await import('../RushCommandLineParser');
        const parser = new RushCommandLineParser({ cwd: repoPath });
        const spawnMock = setSpawnMock();
        const comparedVariants: (string | undefined)[] = [];
        const changes = jest
          .spyOn(ProjectChangeAnalyzer.prototype, 'getChangedProjectsAsync')
          .mockImplementation(async ({ variant }) => {
            // Only the canary lockfile of the tools subspace changed.
            variant ??= await parser.rushConfiguration.getCurrentlyInstalledVariantAsync();
            comparedVariants.push(variant);
            return new Set(variant === 'canary' ? [parser.rushConfiguration.getProjectByName('a')!] : []);
          });
        const installs = jest
          .spyOn(InstallManagerFactory, 'getInstallManagerAsync')
          .mockImplementation(async (...args) => {
            const manager = new WorkspaceInstallManager(...args);
            const [configuration, , , { subspace, variant, skipVariantUpdate }] = args;
            manager.doInstallAsync = async () => {
              const folder = subspace.getSubspaceTempFolderPath();
              JsonFile.save({}, `${folder}/last-link.flag`, { ensureFolderExists: true });
              await getSubspaceInstallFlag(configuration, subspace, variant).createAsync();
              if (!skipVariantUpdate) {
                JsonFile.save({ variant: variant ?? null }, configuration.currentVariantJsonFilePath);
                configuration._currentVariantJsonLoadingPromise = undefined;
              }
            };
            return manager;
          });
        try {
          await parser.executeAsync(['build', '--install', '--variant', 'canary', '--only', 'git:main']);
          expect(installs.mock.calls.map((call) => call[3].subspace.subspaceName)).toEqual(['tools']);
          expect(spawnMock).toHaveBeenCalledTimes(1);
          cwdOptionEquals(spawnMock.mock.calls[0], `${repoPath}/a`);
          expect(comparedVariants[0]).toBe('canary');
        } finally {
          installs.mockRestore();
          changes.mockRestore();
        }
      });

      it('selects nothing when the requested variant has no changes, even if no install runs', async () => {
        const rushJson = JsonFile.load(`${repoPath}/rush.json`);
        rushJson.variants = [{ variantName: 'canary', description: 'Canary' }];
        JsonFile.save(rushJson, `${repoPath}/rush.json`);
        configurePhasedBuild(false, false, false);
        JsonFile.save({}, `${repoPath}/common/temp/tools/last-link.flag`, { ensureFolderExists: true });
        await saveInstallFlagAsync('tools');
        const { RushCommandLineParser } = await import('../RushCommandLineParser');
        const parser = new RushCommandLineParser({ cwd: repoPath });
        const spawnMock = setSpawnMock();
        const changes = jest
          .spyOn(ProjectChangeAnalyzer.prototype, 'getChangedProjectsAsync')
          .mockImplementation(async ({ variant }) => {
            // Only the lockfile of the installed default variant changed.
            variant ??= await parser.rushConfiguration.getCurrentlyInstalledVariantAsync();
            return new Set(variant === 'canary' ? [] : [parser.rushConfiguration.getProjectByName('a')!]);
          });
        const installs = jest.spyOn(InstallManagerFactory, 'getInstallManagerAsync');
        try {
          await parser.executeAsync(['build', '--install', '--variant', 'canary', '--only', 'git:main']);
          expect(installs).not.toHaveBeenCalled();
          expect(spawnMock).not.toHaveBeenCalled();
        } finally {
          installs.mockRestore();
          changes.mockRestore();
        }
      });

      it('does not require a subspace used only by a disabled dependency', async () => {
        const { RushCommandLineParser } = await import('../RushCommandLineParser');
        const parser = new RushCommandLineParser({ cwd: repoPath });
        const spawnMock = setSpawnMock();
        await parser.executeAsync(['build', '--only', 'b']);
        expect(spawnMock).toHaveBeenCalledTimes(1);
        cwdOptionEquals(spawnMock.mock.calls[0], `${repoPath}/b`);
      });

      it('destroys the cobuild lock provider when the phased command lock fails to release', async () => {
        const destroyLockProviderAsync: jest.Mock = jest.fn(async () => {});
        const cobuildSpy = jest.spyOn(CobuildConfiguration, 'tryLoadAsync').mockResolvedValue({
          cobuildFeatureEnabled: false,
          createLockProviderAsync: async () => {},
          destroyLockProviderAsync
        } as unknown as CobuildConfiguration);
        const acquireAsync: typeof LockFile.acquireAsync = LockFile.acquireAsync;
        const acquireSpy = jest.spyOn(LockFile, 'acquireAsync').mockImplementation(async (...args) => {
          if (args[1].startsWith('rush-pack-')) {
            return {
              release: () => {
                throw new Error('The phased command lock could not be released.');
              }
            } as unknown as LockFile;
          }
          return acquireAsync(...args);
        });
        const exitSpy = jest.spyOn(process, 'exit').mockImplementation(() => undefined as never);
        const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => undefined);
        try {
          const { RushCommandLineParser } = await import('../RushCommandLineParser');
          const parser = new RushCommandLineParser({ cwd: repoPath });
          setSpawnMock();
          await parser.executeAsync(['build', '--only', 'b']);
          await new Promise<void>((resolve) => setImmediate(resolve));
          expect(errorSpy.mock.calls.flat().join(' ')).toContain('could not be released');
          expect(exitSpy).toHaveBeenCalledWith(1);
          expect(destroyLockProviderAsync).toHaveBeenCalledTimes(1);
        } finally {
          errorSpy.mockRestore();
          exitSpy.mockRestore();
          acquireSpy.mockRestore();
          cobuildSpy.mockRestore();
        }
      });

      it.each([
        [undefined, false, 'run "rush install --subspace default" before building'],
        ['canary', true, 'run "rush install --subspace default --variant canary" before building'],
        ['canary', false, 'run "rush install --subspace default" before building']
      ])(
        'rejects a pending rush-pnpm journal even when the last link flag is valid (variant: %s, defined: %s)',
        async (variant, defined, expected) => {
          JsonFile.save({ variant: variant ?? null }, `${repoPath}/common/temp/current-variants.json`);
          if (defined) {
            const rushJson = JsonFile.load(`${repoPath}/rush.json`);
            rushJson.variants = [{ variantName: variant, description: 'Canary' }];
            JsonFile.save(rushJson, `${repoPath}/rush.json`);
          }
          const { RushCommandLineParser } = await import('../RushCommandLineParser');
          const parser = new RushCommandLineParser({ cwd: repoPath });
          const spawnMock = setSpawnMock();
          const exitSpy = jest.spyOn(process, 'exit').mockImplementation(() => undefined as never);
          const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => undefined);
          try {
            JsonFile.save({ files: {} }, `${repoPath}/common/temp/default/${RUSH_PNPM_ROLLBACK_FILENAME}`);
            await parser.executeAsync(['build', '--only', 'b']);
            await new Promise<void>((resolve) => setImmediate(resolve));
            expect(exitSpy).toHaveBeenCalledWith(1);
            expect(spawnMock).not.toHaveBeenCalled();
            // The error is colored per line, so a wrapped command would otherwise contain escape codes.
            const message = AnsiEscape.removeCodes(errorSpy.mock.calls.flat().join(' ')).replace(/\s+/g, ' ');
            expect(message).toContain('rush-pnpm');
            expect(message).toContain(expected);
          } finally {
            exitSpy.mockRestore();
            errorSpy.mockRestore();
          }
        }
      );

      it('checks newly enabled watch operations before dispatch and permits a repaired retry', async () => {
        configurePhasedBuild(false, true, true);
        const { RushCommandLineParser } = await import('../RushCommandLineParser');
        const parser = new RushCommandLineParser({ cwd: repoPath });
        const spawnMock = setSpawnMock();
        const snapshotSpy = mockSnapshotProvider();
        const output = jest.spyOn(parser.rushSession.terminalProvider, 'write');
        const [idle, markIdle] = Async.getSignal();
        let graph!: IOperationGraph;
        parser.rushSession.hooks.runAnyPhasedCommand.tap('WatchTest', (command) => {
          command.hooks.onGraphCreatedAsync.tap('WatchTest', (created) => {
            graph = created;
            graph.hooks.onIdle.tap({ name: 'WatchTest', stage: Infinity }, markIdle);
          });
        });
        const run = parser.executeAsync(['build', '--watch', '--only', 'b']);
        try {
          await Promise.race([idle, run]);
          expect(graph.status).toBe(OperationStatus.Success);
          expect(spawnMock).toHaveBeenCalledTimes(1);
          cwdOptionEquals(spawnMock.mock.calls[0], `${repoPath}/b`);

          // Like rush-serve-plugin, enable a previously disabled operation on the same graph.
          graph.setEnabledStates(graph.operations, false, 'unsafe');
          const operations = [...graph.operations].filter(
            (operation) => operation.associatedProject.packageName === 'a'
          );
          graph.setEnabledStates(operations, true, 'safe');
          await graph.scheduleIterationAsync({});
          // Changing the next selection doesn't disable work that's already scheduled.
          graph.setEnabledStates(operations, false, 'unsafe');
          await graph.executeScheduledIterationAsync();
          expect(graph.status).toBe(OperationStatus.Failure);
          expect(output.mock.calls.map(([text]) => text).join('')).toContain('rush install --subspace tools');
          expect(spawnMock).toHaveBeenCalledTimes(1);

          JsonFile.save({}, `${repoPath}/common/temp/tools/last-link.flag`, { ensureFolderExists: true });
          await saveInstallFlagAsync('tools');
          graph.setEnabledStates(operations, true, 'safe');
          await graph.scheduleIterationAsync({});
          await graph.executeScheduledIterationAsync();
          expect(graph.status).toBe(OperationStatus.Success);
          expect(spawnMock).toHaveBeenCalledTimes(2);
          cwdOptionEquals(spawnMock.mock.calls[1], `${repoPath}/a`);
        } finally {
          graph?.abortController.abort();
          await run;
          output.mockRestore();
          snapshotSpy.mockRestore();
        }
      });

      it('checks each engine request, not all the projects in the shared graph', async () => {
        const rushConfiguration = RushConfiguration.loadFromConfigurationFile(`${repoPath}/rush.json`);
        const parseAsync = (project: string): Promise<PhasedCommandEngine> =>
          PhasedCommandEngine.parseAsync({
            argv: ['build', '--only', project],
            cwd: repoPath,
            rushConfiguration,
            terminalProvider: new StringBufferTerminalProvider()
          });
        const buildB = await parseAsync('b');
        const snapshotSpy = mockSnapshotProvider();
        let engine: Awaited<ReturnType<PhasedCommandEngine['createEngineAsync']>> | undefined;
        try {
          engine = await buildB.createEngineAsync();
          const { operationGraph, validateInstallStateAsync } = engine;
          const selectedB = await buildB.selectOperationsAsync(operationGraph);
          expect(selectedB.size).toBe(1);
          await validateInstallStateAsync!(selectedB.keys());
          const buildA = await parseAsync('a');
          // Selection precedes the daemon's lease and must tolerate flags in the process of being replaced.
          const selectedA = await buildA.selectOperationsAsync(operationGraph);
          expect(selectedA.size).toBe(1);
          const validateAsync = (): Promise<void> => validateInstallStateAsync!(selectedA.keys());
          await expect(validateAsync()).rejects.toThrow('rush install --subspace tools');
          JsonFile.save({}, `${repoPath}/common/temp/tools/last-link.flag`, { ensureFolderExists: true });
          // Link creation can succeed even when the lockfile changed and Rush withheld the install flag.
          await expect(validateAsync()).rejects.toThrow('rush install --subspace tools');
          // A partial variant switch can leave a successfully installed subspace on another variant.
          await saveInstallFlagAsync('tools', { variant: 'canary' });
          await expect(validateAsync()).rejects.toThrow('rush install --subspace tools');
          // Like "rush install", the daemon rejects an installation of another checkout.
          await saveInstallFlagAsync('tools', { rushJsonFolder: `${repoPath}-moved` });
          await expect(validateAsync()).rejects.toThrow('rush install --subspace tools');
          await saveInstallFlagAsync('tools');
          await validateAsync();
          JsonFile.save({ variant: 'canary' }, `${repoPath}/common/temp/current-variants.json`);
          // The last named variant was removed from rush.json, but is still recorded on disk.
          await expect(validateAsync()).rejects.toThrow('Run "rush install --subspace tools"');
          jest.replaceProperty(rushConfiguration, 'variants', new Set(['canary']));
          await expect(validateAsync()).rejects.toThrow('rush install --subspace tools --variant canary');
          await saveInstallFlagAsync('tools', { variant: 'canary' });
          await validateAsync();
          await saveInstallFlagAsync('tools', { variant: 'canary', selectedProjectNames: [] });
          await expect(validateAsync()).rejects.toThrow('rush install --subspace tools --variant canary');
          await saveInstallFlagAsync('tools', { variant: 'canary', selectedProjectNames: ['a'] });
          await validateAsync();
        } finally {
          snapshotSpy.mockRestore();
          await engine?.[Symbol.asyncDispose]();
        }
      });
    });

    describe('in basic repo', () => {
      it.each(['install', 'update', 'purge'])(
        'refuses %s before changing the workspace during an automatic install',
        async (command) => {
          const reporterSink = new CapturingReporterSink();
          const { parser, spawnMock } = await getCommandLineParserInstanceAsync(
            'catalogSyncTestRepo',
            command,
            {
              eventSink: reporterSink,
              sessionId: 'parser-install-conflict',
              operationStreamEnabled: true
            }
          );
          const folder = parser.rushConfiguration.commonTempFolder;
          const lock = LockFile.tryAcquire(folder, RUSH_PNPM_LOCK_NAME)!;
          const originalExitCode = process.exitCode;
          const exitSpy = jest.spyOn(process, 'exit').mockImplementation(() => undefined as never);
          try {
            await parser.executeAsync();
            await new Promise<void>((resolve) => setImmediate(resolve));
            expect(reporterSink.inputs).toContainEqual(
              expect.objectContaining({
                type: 'messageEmitted',
                payload: expect.objectContaining({
                  severity: 'error',
                  text: expect.stringContaining('Another Rush command is installing dependencies')
                })
              })
            );
            expect(spawnMock).not.toHaveBeenCalled();
            expect(FileSystem.exists(`${folder}/last-link.flag`)).toBe(true);
          } finally {
            exitSpy.mockRestore();
            process.exitCode = originalExitCode;
            lock.release();
          }
        }
      );

      describe("'build' action", () => {
        if (IS_WINDOWS) {
          it.each([
            { comspec: 'C:\\Native shell\\cmd.exe', expectedShell: 'C:\\Native shell\\cmd.exe' },
            { comspec: undefined, expectedShell: 'cmd.exe' }
          ])(
            'uses exactly $expectedShell for an explicit Windows runner environment',
            async ({ comspec, expectedShell }) => {
              const { parser, spawnMock } = await getCommandLineParserInstanceAsync(
                'basicAndRunBuildActionRepo',
                'build'
              );
              const originalComspec: string | undefined = process.env.COMSPEC;
              try {
                if (comspec === undefined) delete process.env.COMSPEC;
                else process.env.COMSPEC = comspec;

                await expect(parser.executeAsync()).resolves.toEqual(true);

                expect(spawnMock.mock.calls).toHaveLength(2);
                for (const spawnCall of spawnMock.mock.calls) {
                  spawnOptionEquals(spawnCall, 'shell', expectedShell);
                }
              } finally {
                if (originalComspec === undefined) delete process.env.COMSPEC;
                else process.env.COMSPEC = originalComspec;
              }
            }
          );
        }

        it(`executes the package's 'build' script`, async () => {
          const repoName: string = 'basicAndRunBuildActionRepo';
          const reporterSink: CapturingReporterSink = new CapturingReporterSink();
          const { parser, spawnMock, repoPath } = await getCommandLineParserInstanceAsync(repoName, 'build', {
            eventSink: reporterSink,
            sessionId: 'parser-shadow'
          });

          await expect(parser.executeAsync()).resolves.toEqual(true);

          // There should be 1 build per package
          const packageCount: number = spawnMock.mock.calls.length;
          expect(packageCount).toEqual(2);

          // Use regex for task name in case spaces were prepended or appended to spawned command
          const expectedBuildTaskRegexp: RegExp = /fake_build_task_but_works_with_mock/;

          const firstSpawn: SpawnMockArgs = spawnMock.mock.calls[0];
          expectSpawnToMatchRegexp(firstSpawn, expectedBuildTaskRegexp);
          cwdOptionEquals(firstSpawn, `${repoPath}/a`);

          const secondSpawn: SpawnMockArgs = spawnMock.mock.calls[1];
          expectSpawnToMatchRegexp(secondSpawn, expectedBuildTaskRegexp);
          cwdOptionEquals(secondSpawn, `${repoPath}/b`);

          const eventTypes: string[] = reporterSink.inputs.map(({ type }) => type);
          expect(eventTypes[0]).toBe('sessionStarted');
          expect(eventTypes[1]).toBe('commandStarted');
          expect(eventTypes).toContain('operationRegistered');
          expect(eventTypes).toContain('operationStatusChanged');
          expect(eventTypes.slice(-3)).toEqual(['commandResult', 'commandCompleted', 'sessionCompleted']);
          expect(reporterSink.inputs.at(-3)?.payload).toMatchObject({
            commandName: 'build',
            succeeded: true,
            exitCode: 0
          });
          for (const event of reporterSink.inputs.filter(({ type }) => type === 'operationRegistered')) {
            const scope = event.scope!;
            expect(scope.operationId).toBe(`${scope.projectName}#${scope.phaseName}`);
          }
          expect(reporterSink.inputs.some(({ type }) => type === 'externalOutput')).toBe(false);
        });

        it('makes the opted-in reporter stream the sole visible operation writer', async () => {
          const reporterSink: CapturingReporterSink = new CapturingReporterSink();
          const stdoutSpy: jest.SpiedFunction<typeof process.stdout.write> = jest
            .spyOn(process.stdout, 'write')
            .mockImplementation(() => true);
          const stderrSpy: jest.SpiedFunction<typeof process.stderr.write> = jest
            .spyOn(process.stderr, 'write')
            .mockImplementation(() => true);
          try {
            const { parser } = await getCommandLineParserInstanceAsync(
              'basicAndRunBuildActionRepo',
              'build',
              {
                eventSink: reporterSink,
                sessionId: 'parser-visible-cutover',
                operationStreamEnabled: true
              }
            );

            await expect(parser.executeAsync()).resolves.toEqual(true);

            expect(stdoutSpy).not.toHaveBeenCalled();
            expect(stderrSpy).not.toHaveBeenCalled();
            expect(reporterSink.inputs.some(({ type }) => type === 'operationCompleted')).toBe(true);
          } finally {
            stdoutSpy.mockRestore();
            stderrSpy.mockRestore();
          }
        });

        it('preserves the actionable lock contention reason in reporter mode', async () => {
          const reporterSink: CapturingReporterSink = new CapturingReporterSink();
          const lockSpy: jest.SpiedFunction<typeof LockFile.tryAcquire> = jest
            .spyOn(LockFile, 'tryAcquire')
            .mockReturnValue(undefined);
          const exitSpy: jest.SpiedFunction<typeof process.exit> = jest
            .spyOn(process, 'exit')
            .mockImplementation(() => undefined as never);
          try {
            const { parser } = await getCommandLineParserInstanceAsync(
              'basicAndRunBuildActionRepo',
              'build',
              {
                eventSink: reporterSink,
                sessionId: 'parser-lock-conflict',
                operationStreamEnabled: true
              }
            );

            await parser.executeAsync();
            await new Promise<void>((resolve: () => void) => setImmediate(resolve));

            expect(reporterSink.inputs).toContainEqual(
              expect.objectContaining({
                type: 'messageEmitted',
                payload: expect.objectContaining({
                  severity: 'error',
                  text: expect.stringContaining('Another Rush command is already running')
                })
              })
            );
          } finally {
            exitSpy.mockRestore();
            lockSpy.mockRestore();
          }
        });

        // The file's default timeout is about 17 minutes, so each lock-wait test, which takes a few seconds, sets
        // its own: a wait that never ends then fails the test in a minute.
        it('waits for the lock until the deadline that rush-client set, and names the daemon that holds it', async () => {
          const daemonPid: number = process.pid + 1;
          const deadlineMs: number = Date.now() + 60000;
          process.env._RUSH_LOCK_WAIT_DEADLINE = `${deadlineMs}`;
          process.env._RUSH_LOCK_WAIT_DAEMON_PID = `${daemonPid}`;
          const reporterSink: CapturingReporterSink = new CapturingReporterSink();
          let attempts: number = 0;
          const lockSpy: jest.SpiedFunction<typeof LockFile.tryAcquire> = jest
            .spyOn(LockFile, 'tryAcquire')
            .mockImplementation(() => {
              // The wait below tries every 100 ms for 300 ms. One that never stopped would outlive this test.
              if (++attempts > 100) throw new Error(`tryAcquire was called ${attempts} times`);
              return undefined;
            });
          const exitSpy: jest.SpiedFunction<typeof process.exit> = jest
            .spyOn(process, 'exit')
            .mockImplementation(() => undefined as never);
          try {
            const { parser } = await getCommandLineParserInstanceAsync(
              'basicAndRunBuildActionRepo',
              'build',
              {
                eventSink: reporterSink,
                sessionId: 'parser-lock-wait-expired',
                operationStreamEnabled: true
              }
            );
            // The command's operations must not inherit the wait.
            expect(process.env._RUSH_LOCK_WAIT_DEADLINE).toBeUndefined();
            expect(process.env._RUSH_LOCK_WAIT_DAEMON_PID).toBeUndefined();
            expect(parser.repositoryLockWait).toEqual({ deadlineMs, daemonPid });
            // A deadline that starts now does not depend on how long the parser took to start.
            const shortDeadlineMs: number = Date.now() + 300;
            (parser as unknown as { repositoryLockWait: IRepositoryLockWait }).repositoryLockWait = {
              deadlineMs: shortDeadlineMs,
              daemonPid
            };
            FileSystem.writeFile(
              `${parser.rushConfiguration.commonTempFolder}/rush#${daemonPid}.lock`,
              'start time',
              { ensureFolderExists: true }
            );

            await parser.executeAsync();
            await new Promise<void>((resolve: () => void) => setImmediate(resolve));

            expect(Date.now()).toBeGreaterThanOrEqual(shortDeadlineMs);
            expect(
              lockSpy.mock.calls.filter(([, resourceName]) => resourceName === 'rush').length
            ).toBeGreaterThan(1);
            const messages: unknown[] = reporterSink.inputs
              .filter(({ type }) => type === 'messageEmitted')
              .map(({ payload }) => payload);
            expect(messages).toContainEqual(
              expect.objectContaining({
                severity: 'warning',
                text: expect.stringContaining(
                  `Waiting up to 1 s for the Rush daemon (PID ${daemonPid}) to release this repository's lock.`
                )
              })
            );
            expect(messages).toContainEqual(
              expect.objectContaining({
                severity: 'error',
                text: expect.stringContaining(
                  'Another Rush command is already running in this repository. ' +
                    `The Rush daemon (PID ${daemonPid}) still holds this repository's lock.`
                )
              })
            );
          } finally {
            delete process.env._RUSH_LOCK_WAIT_DEADLINE;
            delete process.env._RUSH_LOCK_WAIT_DAEMON_PID;
            exitSpy.mockRestore();
            lockSpy.mockRestore();
          }
        }, 60000);

        it('runs the command once the lock is released before the deadline that rush-client set', async () => {
          process.env._RUSH_LOCK_WAIT_DEADLINE = `${Date.now() + 60000}`;
          const reporterSink: CapturingReporterSink = new CapturingReporterSink();
          const lockSpy: jest.SpiedFunction<typeof LockFile.tryAcquire> = jest
            .spyOn(LockFile, 'tryAcquire')
            .mockReturnValueOnce(undefined)
            .mockReturnValueOnce(undefined);
          // A command that fails exits the process, which would end this test file instead of this test.
          const exitSpy: jest.SpiedFunction<typeof process.exit> = jest
            .spyOn(process, 'exit')
            .mockImplementation(() => undefined as never);
          try {
            const { parser } = await getCommandLineParserInstanceAsync(
              'basicAndRunBuildActionRepo',
              'build',
              {
                eventSink: reporterSink,
                sessionId: 'parser-lock-wait-released',
                operationStreamEnabled: true
              }
            );

            await expect(parser.executeAsync()).resolves.toEqual(true);

            expect(exitSpy).not.toHaveBeenCalled();
            expect(lockSpy.mock.calls.filter(([, resourceName]) => resourceName === 'rush')).toHaveLength(3);
            expect(reporterSink.inputs).toContainEqual(
              expect.objectContaining({
                type: 'messageEmitted',
                payload: expect.objectContaining({
                  severity: 'warning',
                  text: expect.stringMatching(
                    /Waiting up to \d+ s for another Rush process to release this repository's lock\./
                  )
                })
              })
            );
            expect(reporterSink.inputs.at(-3)?.payload).toMatchObject({ succeeded: true, exitCode: 0 });
          } finally {
            delete process.env._RUSH_LOCK_WAIT_DEADLINE;
            exitSpy.mockRestore();
            lockSpy.mockRestore();
          }
        }, 60000);

        it('leaves the wait that rush-client set alone in an engine host, whose environment is not the request', async () => {
          process.env._RUSH_LOCK_WAIT_DEADLINE = '1000';
          process.env._RUSH_LOCK_WAIT_DAEMON_PID = '42';
          try {
            const { RushCommandLineParser } = await import('../RushCommandLineParser');
            const rushConfiguration: RushConfiguration = RushConfiguration.loadFromConfigurationFile(
              `${__dirname}/basicAndRunBuildActionRepo/rush.json`
            );
            const parser: RushCommandLineParserType = new RushCommandLineParser({
              cwd: rushConfiguration.rushJsonFolder,
              engine: { rushConfiguration, terminalProvider: new StringBufferTerminalProvider() }
            });

            expect(parser.repositoryLockWait).toBeUndefined();
            expect(process.env._RUSH_LOCK_WAIT_DEADLINE).toBe('1000');
            expect(process.env._RUSH_LOCK_WAIT_DAEMON_PID).toBe('42');
          } finally {
            delete process.env._RUSH_LOCK_WAIT_DEADLINE;
            delete process.env._RUSH_LOCK_WAIT_DAEMON_PID;
          }
        });

        it('invokes afterExecuteRequestAsync once, after afterExecuteIterationAsync, with the command results', async () => {
          const { parser } = await getCommandLineParserInstanceAsync('basicAndRunBuildActionRepo', 'build');
          const hookOrder: string[] = [];
          const requests: IOperationGraphRequestResult[] = [];
          parser.rushSession.hooks.runAnyPhasedCommand.tap('RequestHookTest', (command) => {
            command.hooks.onGraphCreatedAsync.tap('RequestHookTest', (graph) => {
              graph.hooks.afterExecuteIterationAsync.tap(
                { name: 'RequestHookTest', stage: Number.MAX_SAFE_INTEGER },
                (status: OperationStatus) => {
                  hookOrder.push('afterExecuteIterationAsync');
                  return status;
                }
              );
              graph.hooks.afterExecuteRequestAsync.tapPromise(
                'RequestHookTest',
                async (request: IOperationGraphRequestResult) => {
                  hookOrder.push('afterExecuteRequestAsync');
                  requests.push(request);
                }
              );
            });
          });

          await expect(parser.executeAsync()).resolves.toEqual(true);

          expect(hookOrder).toEqual(['afterExecuteIterationAsync', 'afterExecuteRequestAsync']);
          expect(requests).toHaveLength(1);
          const [request] = requests;
          expect(request).toMatchObject({
            commandName: 'build',
            requestId: undefined,
            status: OperationStatus.Success
          });
          expect(request.environment).toBe(process.env);
          expect(request.terminal).toBeDefined();
          expect(Array.from(request.operationResults.values(), ({ status }) => status)).toEqual([
            OperationStatus.Success,
            OperationStatus.Success
          ]);
        });

        it('invokes afterExecuteRequestAsync with the Failure status when an operation fails', async () => {
          const originalExitCode: typeof process.exitCode = process.exitCode;
          let onExit!: () => void;
          const exited: Promise<void> = new Promise<void>((resolve: () => void) => {
            onExit = resolve;
          });
          // Rush exits after it reports the failure, so wait for that before restoring process.exit.
          const exitSpy: jest.SpiedFunction<typeof process.exit> = jest
            .spyOn(process, 'exit')
            .mockImplementation((): never => {
              onExit();
              return undefined as never;
            });
          const stderrSpy: jest.SpiedFunction<typeof process.stderr.write> = jest
            .spyOn(process.stderr, 'write')
            .mockImplementation(() => true);
          try {
            const { parser } = await getCommandLineParserInstanceAsync('basicAndRunBuildActionRepo', 'build');
            const requests: IOperationGraphRequestResult[] = captureRequestResults(parser);
            setSpawnMock({ emitError: false, returnCode: 1 });

            await parser.executeAsync();
            await exited;

            expect(exitSpy).toHaveBeenCalledWith(1);
            expect(requests).toHaveLength(1);
            const [request] = requests;
            expect(request).toMatchObject({
              commandName: 'build',
              requestId: undefined,
              status: OperationStatus.Failure
            });
            expect(getStatusByProjectName(request)).toEqual({
              a: OperationStatus.Failure,
              b: OperationStatus.Blocked
            });
          } finally {
            stderrSpy.mockRestore();
            exitSpy.mockRestore();
            process.exitCode = originalExitCode;
          }
        });
      });

      describe("'custom-output' action", () => {
        it('preserves custom parameters that overlap reporter controls', async () => {
          const { parser, repoPath } = await getCommandLineParserInstanceAsync(
            'basicAndRunBuildActionRepo',
            'custom-output'
          );
          process.argv.push(
            '--reporter',
            'junit',
            '--output',
            'custom-artifact.zip',
            '--log-level',
            'custom-level',
            '--verbose'
          );

          await expect(parser.executeAsync()).resolves.toEqual(true);

          expect(JsonFile.load(`${repoPath}/custom-output-args.json`)).toEqual([
            '--reporter',
            'junit',
            '--output',
            'custom-artifact.zip',
            '--log-level',
            'custom-level',
            '--verbose'
          ]);
        });
      });

      describe("'custom-short-name' action", () => {
        it('accepts a custom parameter by its long name when its short name is also the global -d', async () => {
          const { parser, repoPath } = await getCommandLineParserInstanceAsync(
            'basicAndRunBuildActionRepo',
            'custom-short-name'
          );
          process.argv.push('--stale-after-days', '3');

          await expect(parser.executeAsync()).resolves.toEqual(true);

          expect(JsonFile.load(`${repoPath}/custom-output-args.json`)).toEqual(['--stale-after-days', '3']);
        });
      });

      describe("'update-cloud-credentials' action", () => {
        it('accepts --delete, whose short name -d is also the global --debug parameter', async () => {
          const { parser } = await getCommandLineParserInstanceAsync(
            'basicAndRunBuildActionRepo',
            'update-cloud-credentials'
          );
          process.argv.push('--delete');
          const action: CommandLineAction = parser.getAction('update-cloud-credentials');
          // Stop before the action loads the build cache configuration, which this repo doesn't have
          const runSpy: jest.SpyInstance = jest
            .spyOn(action as unknown as { runAsync(): Promise<void> }, 'runAsync')
            .mockResolvedValue(undefined);

          await expect(parser.executeAsync()).resolves.toEqual(true);

          expect(runSpy).toHaveBeenCalledTimes(1);
          expect(action.getFlagParameter('--delete').value).toBe(true);
          expect(parser.getFlagParameter('--debug').value).toBe(false);
        });

        it('reports -d after the action name as ambiguous', async () => {
          const { parser } = await getCommandLineParserInstanceAsync(
            'basicAndRunBuildActionRepo',
            'update-cloud-credentials'
          );
          process.argv.push('-d');
          const originalExitCode: string | number | undefined = process.exitCode;
          const errorSpy: jest.SpyInstance = jest.spyOn(console, 'error').mockImplementation(() => undefined);
          const logSpy: jest.SpyInstance = jest.spyOn(console, 'log').mockImplementation(() => undefined);
          try {
            await expect(parser.executeAsync()).resolves.toEqual(false);

            expect(process.exitCode).toBe(1);
            expect(errorSpy).toHaveBeenCalledWith(
              'Error: rush update-cloud-credentials: error: Ambiguous option: "-d".\n'
            );
          } finally {
            errorSpy.mockRestore();
            logSpy.mockRestore();
            process.exitCode = originalExitCode;
          }
        });
      });

      describe("'rebuild' action", () => {
        it(`executes the package's 'build' script`, async () => {
          const repoName: string = 'basicAndRunRebuildActionRepo';
          const { parser, spawnMock, repoPath } = await getCommandLineParserInstanceAsync(
            repoName,
            'rebuild'
          );

          await expect(parser.executeAsync()).resolves.toEqual(true);

          // There should be 1 build per package
          const packageCount: number = spawnMock.mock.calls.length;
          expect(packageCount).toEqual(2);

          // Use regex for task name in case spaces were prepended or appended to spawned command
          const expectedBuildTaskRegexp: RegExp = /fake_build_task_but_works_with_mock/;

          const firstSpawn: SpawnMockCall = spawnMock.mock.calls[0];
          expectSpawnToMatchRegexp(firstSpawn, expectedBuildTaskRegexp);
          cwdOptionEquals(firstSpawn, `${repoPath}/a`);

          const secondSpawn: SpawnMockCall = spawnMock.mock.calls[1];
          expectSpawnToMatchRegexp(secondSpawn, expectedBuildTaskRegexp);
          cwdOptionEquals(secondSpawn, `${repoPath}/b`);
        });

        it('invokes afterExecuteRequestAsync with the rebuild command name', async () => {
          const { parser } = await getCommandLineParserInstanceAsync(
            'basicAndRunRebuildActionRepo',
            'rebuild'
          );
          const requests: IOperationGraphRequestResult[] = captureRequestResults(parser);

          await expect(parser.executeAsync()).resolves.toEqual(true);

          expect(requests).toHaveLength(1);
          const [request] = requests;
          expect(request).toMatchObject({
            commandName: 'rebuild',
            requestId: undefined,
            status: OperationStatus.Success
          });
          expect(getStatusByProjectName(request)).toEqual({
            a: OperationStatus.Success,
            b: OperationStatus.Success
          });
        });
      });

      describe("'custom-reporter-flag' action", () => {
        it('preserves a value-less custom reporter flag', async () => {
          const { parser, repoPath } = await getCommandLineParserInstanceAsync(
            'basicAndRunRebuildActionRepo',
            'custom-reporter-flag'
          );
          process.argv.push('--reporter');

          await expect(parser.executeAsync()).resolves.toEqual(true);

          expect(JsonFile.load(`${repoPath}/custom-reporter-flag-args.json`)).toEqual(['--reporter']);
        });
      });
    });

    describe("in repo with 'rebuild' command overridden", () => {
      describe("'build' action", () => {
        it(`executes the package's 'build' script`, async () => {
          const repoName: string = 'overrideRebuildAndRunBuildActionRepo';
          const { parser, spawnMock, repoPath } = await getCommandLineParserInstanceAsync(repoName, 'build');

          await expect(parser.executeAsync()).resolves.toEqual(true);

          // There should be 1 build per package
          const packageCount: number = spawnMock.mock.calls.length;
          expect(packageCount).toEqual(2);

          // Use regex for task name in case spaces were prepended or appended to spawned command
          const expectedBuildTaskRegexp: RegExp = /fake_build_task_but_works_with_mock/;

          const firstSpawn: SpawnMockCall = spawnMock.mock.calls[0];
          expectSpawnToMatchRegexp(firstSpawn, expectedBuildTaskRegexp);
          cwdOptionEquals(firstSpawn, `${repoPath}/a`);

          const secondSpawn: SpawnMockCall = spawnMock.mock.calls[1];
          expectSpawnToMatchRegexp(secondSpawn, expectedBuildTaskRegexp);
          cwdOptionEquals(secondSpawn, `${repoPath}/b`);
        });
      });

      describe("'rebuild' action", () => {
        it(`executes the package's 'rebuild' script`, async () => {
          const repoName: string = 'overrideRebuildAndRunRebuildActionRepo';
          const { parser, spawnMock, repoPath } = await getCommandLineParserInstanceAsync(
            repoName,
            'rebuild'
          );

          await expect(parser.executeAsync()).resolves.toEqual(true);

          // There should be 1 build per package
          const packageCount: number = spawnMock.mock.calls.length;
          expect(packageCount).toEqual(2);

          // Use regex for task name in case spaces were prepended or appended to spawned command
          const expectedBuildTaskRegexp: RegExp = /fake_REbuild_task_but_works_with_mock/;

          const firstSpawn: SpawnMockCall = spawnMock.mock.calls[0];
          expectSpawnToMatchRegexp(firstSpawn, expectedBuildTaskRegexp);
          cwdOptionEquals(firstSpawn, `${repoPath}/a`);

          const secondSpawn: SpawnMockCall = spawnMock.mock.calls[1];
          expectSpawnToMatchRegexp(secondSpawn, expectedBuildTaskRegexp);
          cwdOptionEquals(secondSpawn, `${repoPath}/b`);
        });
      });
    });

    describe("in repo with 'rebuild' or 'build' partially set", () => {
      describe("'build' action", () => {
        it(`executes the package's 'build' script`, async () => {
          const repoName: string = 'overrideAndDefaultBuildActionRepo';
          const { parser, spawnMock, repoPath } = await getCommandLineParserInstanceAsync(repoName, 'build');
          await expect(parser.executeAsync()).resolves.toEqual(true);

          // There should be 1 build per package
          const packageCount: number = spawnMock.mock.calls.length;
          expect(packageCount).toEqual(2);

          // Use regex for task name in case spaces were prepended or appended to spawned command
          const expectedBuildTaskRegexp: RegExp = /fake_build_task_but_works_with_mock/;

          const firstSpawn: SpawnMockCall = spawnMock.mock.calls[0];
          expectSpawnToMatchRegexp(firstSpawn, expectedBuildTaskRegexp);
          cwdOptionEquals(firstSpawn, `${repoPath}/a`);

          const secondSpawn: SpawnMockCall = spawnMock.mock.calls[1];
          expectSpawnToMatchRegexp(secondSpawn, expectedBuildTaskRegexp);
          cwdOptionEquals(secondSpawn, `${repoPath}/b`);
        });
      });

      describe("'rebuild' action", () => {
        it(`executes the package's 'build' script`, async () => {
          // broken
          const repoName: string = 'overrideAndDefaultRebuildActionRepo';
          const { parser, spawnMock, repoPath } = await getCommandLineParserInstanceAsync(
            repoName,
            'rebuild'
          );
          await expect(parser.executeAsync()).resolves.toEqual(true);

          // There should be 1 build per package
          const packageCount: number = spawnMock.mock.calls.length;
          expect(packageCount).toEqual(2);

          // Use regex for task name in case spaces were prepended or appended to spawned command
          const expectedBuildTaskRegexp: RegExp = /fake_build_task_but_works_with_mock/;

          const firstSpawn: SpawnMockCall = spawnMock.mock.calls[0];
          expectSpawnToMatchRegexp(firstSpawn, expectedBuildTaskRegexp);
          cwdOptionEquals(firstSpawn, `${repoPath}/a`);

          const secondSpawn: SpawnMockCall = spawnMock.mock.calls[1];
          expectSpawnToMatchRegexp(secondSpawn, expectedBuildTaskRegexp);
          cwdOptionEquals(secondSpawn, `${repoPath}/b`);
        });
      });
    });

    describe("in repo with 'build' command overridden as a global command", () => {
      it('reports an error and refuses execution when starting Rush', async () => {
        await expectInitializationFailureAsync(
          'overrideBuildAsGlobalCommandRepo',
          'command-line.json defines a command "build" using the command kind "global". This command can only be designated as a command kind "bulk" or "phased".'
        );
      });
    });

    describe("in repo with 'rebuild' command overridden as a global command", () => {
      it('reports an error and refuses execution when starting Rush', async () => {
        await expectInitializationFailureAsync(
          'overrideRebuildAsGlobalCommandRepo',
          'command-line.json defines a command "rebuild" using the command kind "global". This command can only be designated as a command kind "bulk" or "phased".'
        );
      });
    });

    describe("in repo with 'build' command overridden with 'safeForSimultaneousRushProcesses=true'", () => {
      it('reports an error and refuses execution when starting Rush', async () => {
        await expectInitializationFailureAsync(
          'overrideBuildWithSimultaneousProcessesRepo',
          'command-line.json defines a command "build" using "safeForSimultaneousRushProcesses=true". This configuration is not supported for "build".'
        );
      });
    });

    describe("in repo with 'rebuild' command overridden with 'safeForSimultaneousRushProcesses=true'", () => {
      it('reports an error and refuses execution when starting Rush', async () => {
        await expectInitializationFailureAsync(
          'overrideRebuildWithSimultaneousProcessesRepo',
          'command-line.json defines a command "rebuild" using "safeForSimultaneousRushProcesses=true". This configuration is not supported for "rebuild".'
        );
      });
    });

    describe('in repo plugin custom flushTelemetry', () => {
      it('creates a custom telemetry file', async () => {
        const repoName: string = 'tapFlushTelemetryAndRunBuildActionRepo';
        const { parser } = await getCommandLineParserInstanceAsync(repoName, 'build');
        const telemetryFilePath: string = `${parser.rushConfiguration.commonTempFolder}/test-telemetry.json`;
        FileSystem.deleteFile(telemetryFilePath);

        /**
         * The plugin is copied into the autoinstaller folder using an option in /config/heft.json
         */
        jest.spyOn(Autoinstaller.prototype, 'prepareAsync').mockImplementation(async function () {});

        await expect(parser.executeAsync()).resolves.toEqual(true);

        expect(FileSystem.exists(telemetryFilePath)).toEqual(true);

        const telemetryStore: ITelemetryData[] = await JsonFile.loadAsync(telemetryFilePath);
        expect(telemetryStore?.[0].name).toEqual('build');
        expect(telemetryStore?.[0].result).toEqual('Succeeded');
      });
    });

    describe('in repo plugin that produces no operations', () => {
      it('succeeds when a plugin returns an empty operation set', async () => {
        // Regression test: `@rushstack/rush-buildxl-graph-plugin` writes the build graph to disk in
        // response to `--drop-graph` and then returns an empty operation set, because there is
        // nothing left for Rush to execute. An iteration with zero operations resolves to
        // `OperationStatus.NoOp`, which must not be reported as a failure.
        const repoName: string = 'clearOperationsAndRunBuildActionRepo';
        const { parser, spawnMock } = await getCommandLineParserInstanceAsync(repoName, 'build');

        /**
         * The plugin is copied into the autoinstaller folder using an option in /config/heft.json
         */
        jest.spyOn(Autoinstaller.prototype, 'prepareAsync').mockImplementation(async function () {});

        await expect(parser.executeAsync()).resolves.toEqual(true);

        // Nothing should have been executed, since the plugin removed every operation.
        expect(spawnMock.mock.calls.length).toEqual(0);
      });
    });

    describe('in repo plugin with build command', () => {
      describe("'build' action", () => {
        it(`executes the package's 'build' script`, async () => {
          const repoName: string = 'pluginWithBuildCommandRepo';
          const { parser, spawnMock, repoPath } = await getCommandLineParserInstanceAsync(repoName, 'build');

          expect(parser.getAction('build').summary).toEqual('Override build command summary in plugin');
          expect(parser.getAction('rebuild').summary).toEqual(expect.any(String));

          await expect(parser.executeAsync()).resolves.toEqual(true);

          // There should be 1 build per package
          const packageCount: number = spawnMock.mock.calls.length;
          expect(packageCount).toEqual(2);

          // Use regex for task name in case spaces were prepended or appended to spawned command
          const expectedBuildTaskRegexp: RegExp = /fake_build_task_but_works_with_mock/;

          const firstSpawn: SpawnMockCall = spawnMock.mock.calls[0];
          expectSpawnToMatchRegexp(firstSpawn, expectedBuildTaskRegexp);
          cwdOptionEquals(firstSpawn, `${repoPath}/a`);

          const secondSpawn: SpawnMockCall = spawnMock.mock.calls[1];
          expectSpawnToMatchRegexp(secondSpawn, expectedBuildTaskRegexp);
          cwdOptionEquals(secondSpawn, `${repoPath}/b`);
        });
      });

      describe("'rebuild' action", () => {
        it(`executes the package's 'rebuild' script`, async () => {
          const repoName: string = 'pluginWithBuildCommandRepo';
          const { parser, spawnMock, repoPath } = await getCommandLineParserInstanceAsync(
            repoName,
            'rebuild'
          );

          await expect(parser.executeAsync()).resolves.toEqual(true);

          // There should be 1 build per package
          const packageCount: number = spawnMock.mock.calls.length;
          expect(packageCount).toEqual(2);

          // Use regex for task name in case spaces were prepended or appended to spawned command
          const expectedBuildTaskRegexp: RegExp = /fake_build_task_but_works_with_mock/;

          const firstSpawn: SpawnMockCall = spawnMock.mock.calls[0];
          expectSpawnToMatchRegexp(firstSpawn, expectedBuildTaskRegexp);
          cwdOptionEquals(firstSpawn, `${repoPath}/a`);

          const secondSpawn: SpawnMockCall = spawnMock.mock.calls[1];
          expectSpawnToMatchRegexp(secondSpawn, expectedBuildTaskRegexp);
          cwdOptionEquals(secondSpawn, `${repoPath}/b`);
        });
      });
    });

    describe('in repo plugin with rebuild command', () => {
      describe("'build' action", () => {
        it(`executes the package's 'build' script`, async () => {
          const repoName: string = 'pluginWithRebuildCommandRepo';
          const { parser, spawnMock, repoPath } = await getCommandLineParserInstanceAsync(repoName, 'build');

          expect(parser.getAction('rebuild').summary).toEqual('Override rebuild command summary in plugin');
          expect(parser.getAction('build').summary).toEqual(expect.any(String));
          await expect(parser.executeAsync()).resolves.toEqual(true);

          // There should be 1 build per package
          const packageCount: number = spawnMock.mock.calls.length;
          expect(packageCount).toEqual(2);

          // Use regex for task name in case spaces were prepended or appended to spawned command
          const expectedBuildTaskRegexp: RegExp = /fake_build_task_but_works_with_mock/;

          const firstSpawn: SpawnMockCall = spawnMock.mock.calls[0];
          expectSpawnToMatchRegexp(firstSpawn, expectedBuildTaskRegexp);
          cwdOptionEquals(firstSpawn, `${repoPath}/a`);

          const secondSpawn: SpawnMockCall = spawnMock.mock.calls[1];
          expectSpawnToMatchRegexp(secondSpawn, expectedBuildTaskRegexp);
          cwdOptionEquals(secondSpawn, `${repoPath}/b`);
        });
      });

      describe("'rebuild' action", () => {
        it(`executes the package's 'rebuild' script`, async () => {
          const repoName: string = 'pluginWithRebuildCommandRepo';
          const { parser, spawnMock, repoPath } = await getCommandLineParserInstanceAsync(
            repoName,
            'rebuild'
          );

          await expect(parser.executeAsync()).resolves.toEqual(true);

          // There should be 1 build per package
          const packageCount: number = spawnMock.mock.calls.length;
          expect(packageCount).toEqual(2);

          // Use regex for task name in case spaces were prepended or appended to spawned command
          const expectedBuildTaskRegexp: RegExp = /fake_REbuild_task_but_works_with_mock/;

          const firstSpawn: SpawnMockCall = spawnMock.mock.calls[0];
          expectSpawnToMatchRegexp(firstSpawn, expectedBuildTaskRegexp);
          cwdOptionEquals(firstSpawn, `${repoPath}/a`);

          const secondSpawn: SpawnMockCall = spawnMock.mock.calls[1];
          expectSpawnToMatchRegexp(secondSpawn, expectedBuildTaskRegexp);
          cwdOptionEquals(secondSpawn, `${repoPath}/b`);
        });
      });
    });

    describe('in repo plugin with conflict build command', () => {
      it('reports an error and refuses execution when starting Rush', async () => {
        await expectInitializationFailureAsync(
          'pluginWithConflictBuildCommandRepo',
          'Error from plugin rush-build-command-plugin by rush-build-command-plugin: Error: command-line.json defines a command "build" using a name that already exists'
        );
      });
    });

    describe("in repo plugin with conflict rebuild command'", () => {
      it('reports an error and refuses execution when starting Rush', async () => {
        await expectInitializationFailureAsync(
          'pluginWithConflictRebuildCommandRepo',
          'command-line.json defines a parameter "--no-color" that is associated with a command "build" that is not defined in this file.'
        );
      });
    });
  });
});
