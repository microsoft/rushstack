// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import { existsSync } from 'node:fs';
import { readFile, unlink } from 'node:fs/promises';
import * as path from 'node:path';

import * as semver from 'semver';
import {
  type ILockfile,
  type ILogMessageCallbackOptions,
  LogMessageIdentifier,
  type LogMessageDetails,
  LogMessageKind,
  pnpmSyncGetJsonVersion,
  pnpmSyncPrepareAsync,
  pnpmSyncUpdateFileAsync
} from 'pnpm-sync-lib';

import { AlreadyReportedError, Async, FileSystem, JsonFile, Path } from '@rushstack/node-core-library';
import { Colorize, type ITerminal } from '@rushstack/terminal';

import type { RushConfiguration } from '../api/RushConfiguration';
import type { Subspace } from '../api/Subspace';
import { RushConstants } from '../logic/RushConstants';

interface IPnpmModulesForSync {
  layoutVersion?: number;
  nodeLinker?: string;
  packageManager?: string;
  virtualStoreDir?: string;
  injectedDeps?: Record<string, string[]>;
}

export class PnpmSyncUtilities {
  public static async prepareAsync(
    rushConfiguration: RushConfiguration,
    subspace: Subspace,
    terminal: ITerminal
  ): Promise<void> {
    const { configuration: experiments } = rushConfiguration.experimentsConfiguration;
    // if usePnpmSyncForInjectedDependencies is true
    // the pnpm-sync will generate the pnpm-sync.json based on lockfile
    if (rushConfiguration.isPnpm && experiments?.usePnpmSyncForInjectedDependencies) {
      const pnpmLockfilePath: string = subspace.getTempShrinkwrapFilename();
      const dotPnpmFolder: string = `${subspace.getSubspaceTempFolderPath()}/node_modules/.pnpm`;
      const modulesFilePath: string = `${subspace.getSubspaceTempFolderPath()}/node_modules/.modules.yaml`;
      const useInstalledInjectedDeps: boolean = semver.gte(
        rushConfiguration.packageManagerToolVersion,
        '12.0.0'
      );

      // we have an edge case here
      // if a package.json has no dependencies, pnpm will still generate the pnpm-lock.yaml but not .pnpm folder
      // Native PNPM records its virtual-store location in .modules.yaml instead.
      if (
        (await FileSystem.existsAsync(pnpmLockfilePath)) &&
        (await FileSystem.existsAsync(modulesFilePath)) &&
        (useInstalledInjectedDeps || (await FileSystem.existsAsync(dotPnpmFolder)))
      ) {
        if (useInstalledInjectedDeps) {
          await PnpmSyncUtilities.prepareFromModulesAsync({
            modulesFilePath,
            lockfileFolder: path.dirname(pnpmLockfilePath),
            lockfileId: subspace.subspaceName,
            pnpmVersion: rushConfiguration.packageManagerToolVersion,
            sourceProjectFolders: rushConfiguration.projects.map((project) => project.projectFolder),
            terminal
          });
        } else {
          await pnpmSyncPrepareAsync({
            lockfilePath: pnpmLockfilePath,
            dotPnpmFolder,
            lockfileId: subspace.subspaceName,
            ensureFolderAsync: FileSystem.ensureFolderAsync.bind(FileSystem),
            // eslint-disable-next-line @typescript-eslint/naming-convention
            readPnpmLockfile: async (lockfilePath: string, options): Promise<ILockfile | undefined> => {
              const pnpmLockFolder: string = path.dirname(lockfilePath);

              // TODO: Rework this to pre-parse out the version first, then load
              // the relevant `@rushstack/rush-pnpm-kit-*` package.
              const { lockfileFs: lockfileFsV9 } = await import('@rushstack/rush-pnpm-kit-v9');
              const lockfileV9: ILockfile | null = (await lockfileFsV9.readWantedLockfile(
                pnpmLockFolder,
                options
                // TODO: pnpm-sync-lib.d.ts was at some point generalized to support multiple lockfile formats,
                // however its API still returns a single "ILockfile" that is incompatible with the newer interfaces
              )) as ILockfile | null;

              if (lockfileV9?.lockfileVersion.toString().startsWith('9')) {
                return lockfileV9;
              }

              const { lockfileFs: lockfileFsV6 } = await import('@rushstack/rush-pnpm-kit-v8');
              const lockfileV6: ILockfile | null = await lockfileFsV6.readWantedLockfile(
                pnpmLockFolder,
                options
              );

              if (lockfileV6?.lockfileVersion.toString().startsWith('6')) {
                return lockfileV6;
              }

              return undefined;
            },
            logMessageCallback: (logMessageOptions: ILogMessageCallbackOptions) =>
              PnpmSyncUtilities.processLogMessage(logMessageOptions, terminal)
          });
        }
      }

      // clean up the out of date .pnpm-sync.json
      for (const rushProject of subspace.getProjects()) {
        const pnpmSyncJsonPath: string = `${rushProject.projectFolder}/${RushConstants.nodeModulesFolderName}/${RushConstants.pnpmSyncFilename}`;
        if (!existsSync(pnpmSyncJsonPath)) {
          continue;
        }

        let existingPnpmSyncJsonFile: { version: string } | undefined;
        try {
          existingPnpmSyncJsonFile = JSON.parse((await readFile(pnpmSyncJsonPath)).toString());
          if (existingPnpmSyncJsonFile?.version !== pnpmSyncGetJsonVersion()) {
            await unlink(pnpmSyncJsonPath);
          }
        } catch (e) {
          await unlink(pnpmSyncJsonPath);
        }
      }
    }
  }

  public static async prepareFromModulesAsync(options: {
    modulesFilePath: string;
    lockfileFolder: string;
    lockfileId: string;
    pnpmVersion: string;
    sourceProjectFolders: Iterable<string>;
    terminal: ITerminal;
  }): Promise<void> {
    const { modulesFilePath, lockfileFolder, lockfileId, pnpmVersion, terminal } = options;
    const yaml: typeof import('js-yaml') = await import('js-yaml');
    const modules: IPnpmModulesForSync | undefined = yaml.load(
      await FileSystem.readFileAsync(modulesFilePath)
    ) as IPnpmModulesForSync | undefined;
    if (
      modules?.layoutVersion !== 5 ||
      modules.nodeLinker !== 'isolated' ||
      modules.packageManager !== `pnpm@${pnpmVersion}` ||
      typeof modules.virtualStoreDir !== 'string' ||
      !modules.virtualStoreDir
    ) {
      throw new Error(
        `Cannot prepare injected dependency sync from an unsupported PNPM layout: ${modulesFilePath}`
      );
    }

    if (
      modules.injectedDeps !== undefined &&
      (!modules.injectedDeps ||
        typeof modules.injectedDeps !== 'object' ||
        Array.isArray(modules.injectedDeps))
    ) {
      throw new Error(`Invalid injectedDeps in ${modulesFilePath}`);
    }
    const injectedDeps: Record<string, string[]> = modules.injectedDeps ?? {};
    const sourceProjectFolders: Set<string> = new Set(
      Array.from(options.sourceProjectFolders, (folder) => path.resolve(folder))
    );
    // injectedDeps paths are lockfile-relative; virtualStoreDir is node_modules-relative.
    const virtualStoreFolder: string = path.resolve(path.dirname(modulesFilePath), modules.virtualStoreDir);
    const injectedEntries: [string, string[]][] = Object.entries(injectedDeps);
    // The virtual store may not exist when nothing was installed, so only resolve it when needed.
    const virtualStoreRealPath: string = injectedEntries.length
      ? await FileSystem.getRealPathAsync(virtualStoreFolder)
      : virtualStoreFolder;

    const preparedEntries: [string, string[]][] = await Async.mapAsync(
      injectedEntries,
      async ([sourceRelativePath, targets]): Promise<[string, string[]]> => {
        const sourceProjectFolder: string = path.resolve(lockfileFolder, sourceRelativePath);
        if (!sourceProjectFolders.has(sourceProjectFolder)) {
          throw new Error(
            `PNPM injected dependency is not a configured Rush project: ${sourceProjectFolder}`
          );
        }
        if (!Array.isArray(targets) || targets.some((target) => typeof target !== 'string' || !target)) {
          throw new Error(`Invalid injected dependency targets for ${sourceProjectFolder}`);
        }
        const targetFolders: string[] = Array.from(
          new Set(targets.map((target) => path.resolve(lockfileFolder, target)))
        );
        for (const targetFolder of targetFolders) {
          if (!Path.isUnder(targetFolder, virtualStoreFolder)) {
            throw new Error(`PNPM injected dependency target is outside the virtual store: ${targetFolder}`);
          }
        }

        const [sourcePackageJson, sourceRealPath] = await Promise.all([
          JsonFile.loadAsync(`${sourceProjectFolder}/package.json`) as Promise<{ name?: string }>,
          FileSystem.getRealPathAsync(sourceProjectFolder)
        ]);
        if (typeof sourcePackageJson.name !== 'string' || !sourcePackageJson.name) {
          throw new Error(`Missing package name for PNPM injected dependency: ${sourceProjectFolder}`);
        }

        await Async.forEachAsync(
          targetFolders,
          async (targetFolder: string) => {
            const targetRealPath: string = await FileSystem.getRealPathAsync(targetFolder);
            if (targetRealPath === sourceRealPath || !Path.isUnder(targetRealPath, virtualStoreRealPath)) {
              throw new Error(
                `PNPM injected dependency target is not a materialized virtual-store copy: ${targetFolder}`
              );
            }
            const targetPackageJson: { name?: string } = await JsonFile.loadAsync(
              `${targetFolder}/package.json`
            );
            if (targetPackageJson.name !== sourcePackageJson.name) {
              throw new Error(
                `PNPM injected dependency target has an unexpected package name: ${targetFolder}`
              );
            }
          },
          { concurrency: 10 }
        );

        return [sourceProjectFolder, targetFolders];
      },
      { concurrency: 10 }
    );
    const preparedTargets: Map<string, string[]> = new Map(preparedEntries);

    // Sources that pnpm no longer injects must drop this lockfile's stale destinations.
    await Async.forEachAsync(
      sourceProjectFolders,
      async (sourceProjectFolder: string) => {
        if (
          !preparedTargets.has(sourceProjectFolder) &&
          (await FileSystem.existsAsync(
            `${sourceProjectFolder}/${RushConstants.nodeModulesFolderName}/${RushConstants.pnpmSyncFilename}`
          ))
        ) {
          preparedTargets.set(sourceProjectFolder, []);
        }
      },
      { concurrency: 50 }
    );

    // Every destination has been validated above, before any sync descriptor is written.
    await Async.forEachAsync(
      preparedTargets,
      async ([sourceProjectFolder, targetFolders]) => {
        await FileSystem.ensureFolderAsync(`${sourceProjectFolder}/${RushConstants.nodeModulesFolderName}`);
        await pnpmSyncUpdateFileAsync({
          sourceProjectFolder,
          targetFolders,
          lockfileId,
          logMessageCallback: (message: ILogMessageCallbackOptions) =>
            PnpmSyncUtilities.processLogMessage(message, terminal)
        });
      },
      { concurrency: 10 }
    );
  }

  public static processLogMessage(options: ILogMessageCallbackOptions, terminal: ITerminal): void {
    const message: string = options.message;
    const details: LogMessageDetails = options.details;

    // Special formatting for interested messages
    switch (details.messageIdentifier) {
      case LogMessageIdentifier.PREPARE_FINISHING:
        terminal.writeVerboseLine(
          _addLinePrefix(
            `Regenerated ${RushConstants.pnpmSyncFilename} in ${Math.round(details.executionTimeInMs)} ms`
          )
        );
        return;

      case LogMessageIdentifier.COPY_FINISHING:
        {
          const customMessage: string =
            `Synced ${details.fileCount} ` +
            (details.fileCount === 1 ? 'file' : 'files') +
            ` in ${Math.round(details.executionTimeInMs)} ms`;

          terminal.writeVerboseLine(_addLinePrefix(customMessage));
        }
        return;

      case LogMessageIdentifier.PREPARE_REPLACING_FILE:
        {
          const customMessage: string =
            `Expecting ${RushConstants.pnpmSyncFilename} version ${details.expectedVersion}, ` +
            `but found version ${details.actualVersion}`;

          terminal.writeVerboseLine(_addLinePrefix(message));
          terminal.writeVerboseLine(_addLinePrefix(customMessage));
        }
        return;

      case LogMessageIdentifier.COPY_ERROR_INCOMPATIBLE_SYNC_FILE: {
        terminal.writeErrorLine(
          _addLinePrefix(
            `The workspace was installed using an incompatible version of pnpm-sync.\n` +
              `Please run "rush install" or "rush update" again.`
          )
        );

        terminal.writeLine(
          _addLinePrefix(
            `Expecting ${RushConstants.pnpmSyncFilename} version ${details.expectedVersion}, ` +
              `but found version ${details.actualVersion}\n` +
              `Affected folder: ${details.pnpmSyncJsonPath}`
          )
        );
        throw new AlreadyReportedError();
      }
    }

    // Default handling for other messages
    switch (options.messageKind) {
      case LogMessageKind.ERROR:
        terminal.writeErrorLine(Colorize.red('ERROR: pnpm-sync: ' + message));
        throw new AlreadyReportedError();

      case LogMessageKind.WARNING:
        terminal.writeWarningLine(Colorize.yellow('pnpm-sync: ' + message));
        return;

      case LogMessageKind.INFO:
      case LogMessageKind.VERBOSE:
        terminal.writeDebugLine(_addLinePrefix(message));
        return;
    }
  }
}

function _addLinePrefix(message: string): string {
  return message
    .split('\n')
    .map((x) => (x.trim() ? Colorize.cyan(`pnpm-sync: `) + x : x))
    .join('\n');
}
