// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import { pnpmSyncUpdateFileAsync, pnpmSyncCopyAsync, type ILogMessageCallbackOptions } from 'pnpm-sync-lib';
import * as semver from 'semver';

import { Colorize, type ITerminal } from '@rushstack/terminal';
import {
  AlreadyExistsBehavior,
  AlreadyReportedError,
  Async,
  FileConstants,
  FileSystem,
  JsonFile,
  JsonSchema,
  type INodePackageJson,
  type IPackageJsonDependencyTable
} from '@rushstack/node-core-library';
import { PackageExtractor } from '@rushstack/package-extractor';

import type { RushConfiguration } from '../api/RushConfiguration';
import type { RushConfigurationProject } from '../api/RushConfigurationProject';
import { RushConstants } from '../logic/RushConstants';
import { PnpmSyncUtilities } from './PnpmSyncUtilities';
import { BaseLinkManager, SymlinkKind } from '../logic/base/BaseLinkManager';
import { getStoreFolderIdentity } from '../logic/pnpm/checkExternalVirtualStoreLayout';
import schema from '../schemas/rush-hotlink-state.schema.json';
import { PURGE_ACTION_NAME } from './actionNameConstants';
import type { Subspace } from '../api/Subspace';

type HotlinkLinkType = 'LinkPackage' | 'BridgePackage';

interface IProjectLinkInSubspaceJson {
  linkedPackagePath: string;
  linkedPackageName: string;
  affectedPnpmVirtualStoreFolderPaths?: string[];
  linkType: HotlinkLinkType;
}

interface IProjectLinksStateJson {
  fileVersion: 0;
  linksBySubspace: Record<string, IProjectLinkInSubspaceJson[]>;
}

interface ILinkedPackageInfo {
  packageName: string;
  linkedPackageNodeModulesPath: string;
  externalDependencies: string[];
  workspaceDependencies: string[];
  peerDependencies: IPackageJsonDependencyTable;
}

type LinksBySubspaceNameMap = Map<string, IProjectLinkInSubspaceJson[]>;

interface IRushLinkOptions {
  rushLinkStateFilePath: string;
  linksBySubspaceName: LinksBySubspaceNameMap;
}

const PROJECT_LINKS_STATE_JSON_SCHEMA: JsonSchema = JsonSchema.fromLoadedObject(schema);

export class HotlinkManager {
  #linksBySubspaceName: LinksBySubspaceNameMap;
  readonly #rushLinkStateFilePath: string;

  private constructor(options: IRushLinkOptions) {
    const { rushLinkStateFilePath, linksBySubspaceName } = options;
    this.#rushLinkStateFilePath = rushLinkStateFilePath;
    this.#linksBySubspaceName = linksBySubspaceName;
  }

  public hasAnyHotlinksInSubspace(subspaceName: string): boolean {
    return !!this.#linksBySubspaceName.get(subspaceName)?.length;
  }

  async #hardLinkToLinkedPackageAsync(
    terminal: ITerminal,
    sourcePath: string,
    targetFolder: Set<string>,
    lockfileId: string
  ): Promise<void> {
    const logMessageCallback = (logMessageOptions: ILogMessageCallbackOptions): void => {
      PnpmSyncUtilities.processLogMessage(logMessageOptions, terminal);
    };
    await pnpmSyncUpdateFileAsync({
      sourceProjectFolder: sourcePath,
      // TODO: Update pnpmSyncUpdateFileAsync to take an Iterable<string>
      targetFolders: Array.from(targetFolder),
      lockfileId,
      logMessageCallback
    });
    const pnpmSyncJsonPath: string = `${sourcePath}/${RushConstants.nodeModulesFolderName}/${RushConstants.pnpmSyncFilename}`;
    await pnpmSyncCopyAsync({
      pnpmSyncJsonPath,
      ensureFolderAsync: FileSystem.ensureFolderAsync,
      forEachAsyncWithConcurrency: Async.forEachAsync,
      getPackageIncludedFiles: PackageExtractor.getPackageIncludedFilesAsync,
      logMessageCallback
    });
  }

  async #modifyAndSaveLinkStateAsync(
    cb: (linkState: LinksBySubspaceNameMap) => Promise<LinksBySubspaceNameMap> | LinksBySubspaceNameMap
  ): Promise<void> {
    const newLinksBySubspaceName: LinksBySubspaceNameMap = await cb(this.#linksBySubspaceName);
    this.#linksBySubspaceName = newLinksBySubspaceName;
    const linkStateJson: IProjectLinksStateJson = {
      fileVersion: 0,
      linksBySubspace: Object.fromEntries(newLinksBySubspaceName)
    };
    await JsonFile.saveAsync(linkStateJson, this.#rushLinkStateFilePath);
  }

  public captureBridgedFolders(subspaceName: string): ReadonlyMap<string, string | undefined> {
    const identities: Map<string, string | undefined> = new Map();
    for (const link of this.#linksBySubspaceName.get(subspaceName) ?? []) {
      for (const folder of link.affectedPnpmVirtualStoreFolderPaths ?? []) {
        identities.set(folder, getStoreFolderIdentity(folder));
      }
    }
    return identities;
  }

  public async purgeLinksAsync(
    terminal: ITerminal,
    subspaceName: string,
    bridgedFolders?: ReadonlyMap<string, string | undefined>
  ): Promise<boolean> {
    if (!this.hasAnyHotlinksInSubspace(subspaceName)) {
      return false;
    }

    const logMessageCallback = (logMessageOptions: ILogMessageCallbackOptions): void => {
      PnpmSyncUtilities.processLogMessage(logMessageOptions, terminal);
    };

    await this.#modifyAndSaveLinkStateAsync(async (linksBySubspaceName) => {
      const rushLinkFileState: IProjectLinkInSubspaceJson[] = linksBySubspaceName.get(subspaceName) ?? [];
      await Async.forEachAsync(
        rushLinkFileState,
        async ({ linkedPackagePath, affectedPnpmVirtualStoreFolderPaths = [] }) => {
          await pnpmSyncUpdateFileAsync({
            sourceProjectFolder: linkedPackagePath,
            targetFolders: [],
            lockfileId: subspaceName,
            logMessageCallback
          });
          // pnpm will reuse packages in .pnpm directory, so we need to manually delete them before installation
          await Async.forEachAsync(
            affectedPnpmVirtualStoreFolderPaths,
            async (folder) => {
              // A cache hook may have replaced the bridged folder with a clean package at the same path.
              if (!bridgedFolders || bridgedFolders.get(folder) === getStoreFolderIdentity(folder)) {
                await FileSystem.deleteFolderAsync(folder);
              }
            },
            { concurrency: 10 }
          );
        },
        { concurrency: 10 }
      );

      const newLinksBySubspaceName: LinksBySubspaceNameMap = new Map(linksBySubspaceName);
      newLinksBySubspaceName.delete(subspaceName);
      return newLinksBySubspaceName;
    });

    return true;
  }

  async #getLinkedPackageInfoAsync(linkedPackagePath: string): Promise<ILinkedPackageInfo> {
    const linkedPackageJsonPath: string = `${linkedPackagePath}/${FileConstants.PackageJson}`;

    const linkedPackageJsonExists: boolean = await FileSystem.existsAsync(linkedPackageJsonPath);
    if (!linkedPackageJsonExists) {
      throw new Error(`Cannot find ${FileConstants.PackageJson} in the path ${linkedPackagePath}`);
    }

    const {
      dependencies = {},
      name: packageName,
      peerDependencies = {}
    }: INodePackageJson = await JsonFile.loadAsync(linkedPackageJsonPath);
    const linkedPackageNodeModulesPath: string = `${linkedPackagePath}/${RushConstants.nodeModulesFolderName}`;

    const externalDependencies: string[] = [];
    const workspaceDependencies: string[] = [];

    for (const [name, protocol] of Object.entries(dependencies)) {
      if (protocol.startsWith('workspace')) {
        workspaceDependencies.push(name);
      } else {
        externalDependencies.push(name);
      }
    }

    return {
      packageName,
      linkedPackageNodeModulesPath,
      externalDependencies,
      workspaceDependencies,
      peerDependencies
    };
  }

  async #getPackagePathsMatchingNameAndVersionAsync(
    consumerPackagePnpmDependenciesFolderPath: string,
    packageName: string,
    versionRange: string
  ): Promise<Set<string>> {
    const subDirectories: string[] = await FileSystem.readFolderItemNamesAsync(
      consumerPackagePnpmDependenciesFolderPath
    );
    const packageSourcePathSet: Set<string> = new Set();
    for (const dirName of subDirectories) {
      const packageSourcePath: string = `${consumerPackagePnpmDependenciesFolderPath}/${dirName}/${RushConstants.nodeModulesFolderName}/${packageName}`;
      if (await FileSystem.existsAsync(packageSourcePath)) {
        const { version } = await JsonFile.loadAsync(`${packageSourcePath}/${FileConstants.PackageJson}`);
        if (semver.satisfies(version, versionRange, { includePrerelease: true })) {
          packageSourcePathSet.add(packageSourcePath);
        }
      }
    }
    return packageSourcePathSet;
  }

  public async bridgePackageAsync(
    terminal: ITerminal,
    subspace: Subspace,
    linkedPackagePath: string,
    version: string
  ): Promise<void> {
    const subspaceName: string = subspace.subspaceName;
    try {
      const { packageName } = await this.#getLinkedPackageInfoAsync(linkedPackagePath);
      const consumerPackagePnpmDependenciesFolderPath: string = `${subspace.getSubspaceTempFolderPath()}/${
        RushConstants.nodeModulesFolderName
      }/${RushConstants.pnpmVirtualStoreFolderName}`;
      const sourcePathSet: Set<string> = await this.#getPackagePathsMatchingNameAndVersionAsync(
        consumerPackagePnpmDependenciesFolderPath,
        packageName,
        version
      );
      if (sourcePathSet.size === 0) {
        throw new Error(
          `Cannot find package ${packageName} ${version} in ${consumerPackagePnpmDependenciesFolderPath}`
        );
      }
      await this.#hardLinkToLinkedPackageAsync(terminal, linkedPackagePath, sourcePathSet, subspaceName);
      await this.#modifyAndSaveLinkStateAsync((linksBySubspaceName) => {
        const newConsumerPackageLinks: IProjectLinkInSubspaceJson[] = [
          ...(linksBySubspaceName.get(subspaceName) ?? [])
        ];
        const existingLinkIndex: number = newConsumerPackageLinks.findIndex(
          (link) => link.linkedPackageName === packageName
        );

        if (existingLinkIndex >= 0) {
          newConsumerPackageLinks.splice(existingLinkIndex, 1);
        }

        newConsumerPackageLinks.push({
          linkedPackagePath,
          linkedPackageName: packageName,
          affectedPnpmVirtualStoreFolderPaths: Array.from(sourcePathSet),
          linkType: 'BridgePackage'
        });

        const newLinksBySubspaceName: LinksBySubspaceNameMap = new Map(linksBySubspaceName);
        newLinksBySubspaceName.set(subspaceName, newConsumerPackageLinks);
        return newLinksBySubspaceName;
      });

      terminal.writeLine(
        Colorize.green(`Successfully bridged package "${packageName}" for "${subspaceName}"`)
      );
    } catch (error) {
      terminal.writeErrorLine(
        Colorize.red(`Failed to bridge package "${linkedPackagePath}" to "${subspaceName}": ${error.message}`)
      );

      const alreadyExistsError: Error = new AlreadyReportedError();
      alreadyExistsError.message = error.message;
      alreadyExistsError.stack = error.stack;
      throw alreadyExistsError;
    }
  }

  public async linkPackageAsync(
    terminal: ITerminal,
    consumerPackage: RushConfigurationProject,
    linkedPackagePath: string
  ): Promise<void> {
    const consumerPackageName: string = consumerPackage.packageName;
    try {
      const { packageName: linkedPackageName } = await this.#getLinkedPackageInfoAsync(linkedPackagePath);

      const slashIndex: number = linkedPackageName.indexOf('/');
      const [scope, packageBaseName] =
        slashIndex !== -1
          ? [linkedPackageName.substring(0, slashIndex), linkedPackageName.substring(slashIndex)]
          : [undefined, linkedPackageName];

      let sourceNodeModulesPath: string = `${consumerPackage.projectFolder}/${RushConstants.nodeModulesFolderName}`;
      if (scope) {
        sourceNodeModulesPath = `${sourceNodeModulesPath}/${scope}`;
      }

      await FileSystem.ensureFolderAsync(sourceNodeModulesPath);

      const symlinkPath: string = `${sourceNodeModulesPath}/${packageBaseName}`;

      // Create symlink to linkedPackage
      await BaseLinkManager._createSymlinkAsync({
        symlinkKind: SymlinkKind.Directory,
        linkTargetPath: linkedPackagePath,
        newLinkPath: symlinkPath,
        alreadyExistsBehavior: AlreadyExistsBehavior.Overwrite
      });

      // Record the link information between the consumer package and the linked package
      await this.#modifyAndSaveLinkStateAsync((linksBySubspaceName) => {
        const subspaceName: string = consumerPackage.subspace.subspaceName;
        const newConsumerPackageLinks: IProjectLinkInSubspaceJson[] = [
          ...(linksBySubspaceName.get(subspaceName) ?? [])
        ];
        const existingLinkIndex: number = newConsumerPackageLinks.findIndex(
          (link) => link.linkedPackageName === linkedPackageName
        );

        if (existingLinkIndex >= 0) {
          newConsumerPackageLinks.splice(existingLinkIndex, 1);
        }

        newConsumerPackageLinks.push({
          linkedPackagePath,
          linkedPackageName,
          linkType: 'LinkPackage'
        });

        const newLinksBySubspaceName: LinksBySubspaceNameMap = new Map(linksBySubspaceName);
        newLinksBySubspaceName.set(subspaceName, newConsumerPackageLinks);
        return newLinksBySubspaceName;
      });

      terminal.writeLine(
        Colorize.green(`Successfully linked package "${linkedPackageName}" for "${consumerPackageName}"`)
      );
    } catch (error) {
      terminal.writeErrorLine(
        Colorize.red(
          `Failed to link package "${linkedPackagePath}" to "${consumerPackageName}": ${error.message}`
        )
      );

      const alreadyExistsError: Error = new AlreadyReportedError();
      alreadyExistsError.message = error.message;
      alreadyExistsError.stack = error.stack;
      throw alreadyExistsError;
    }
  }

  public static loadFromRushConfiguration(rushConfiguration: RushConfiguration): HotlinkManager {
    // TODO: make this function async
    const rushLinkStateFilePath: string = `${rushConfiguration.commonTempFolder}/${RushConstants.rushHotlinkStateFilename}`;
    let rushLinkState: IProjectLinksStateJson | undefined;
    try {
      rushLinkState = JsonFile.loadAndValidate(rushLinkStateFilePath, PROJECT_LINKS_STATE_JSON_SCHEMA);
    } catch (error) {
      if (!FileSystem.isNotExistError(error as Error)) {
        throw error;
      }
    }

    if (!rushLinkState) {
      return new HotlinkManager({
        rushLinkStateFilePath,
        linksBySubspaceName: new Map()
      });
    } else {
      const { fileVersion, linksBySubspace } = rushLinkState;
      if (fileVersion !== 0) {
        throw new Error(
          `The rush project link state file "${rushLinkStateFilePath}" has an unexpected format, so this repo's ` +
            `installation state is likely in an inconsistent state. Run 'rush ${PURGE_ACTION_NAME}' purge to clear ` +
            `the installation.`
        );
      } else {
        const linksBySubspaceName: LinksBySubspaceNameMap = new Map(Object.entries(linksBySubspace));

        return new HotlinkManager({
          rushLinkStateFilePath,
          linksBySubspaceName
        });
      }
    }
  }
}
