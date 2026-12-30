// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import * as path from 'node:path';
import type { Stats } from 'node:fs';

import type {
  RushSession,
  RushConfiguration,
  RushConfigurationProject,
  ILogger,
  LookupByPath,
  Subspace
} from '@rushstack/rush-sdk';
import type { IResolverCacheFile, IResolverCacheFileV2 } from '@rushstack/webpack-workspace-resolve-plugin';

import { Async, EnvironmentConfiguration, FileSystem, loadYaml, PnpmShrinkwrapFile } from './externals';
import {
  computeResolverCacheFromLockfileAsync,
  type IPlatformInfo
} from './computeResolverCacheFromLockfileAsync';
import { tryFindNestedPackageJsonDirsOnDiskAsync } from './findNestedPackageJsonDirsOnDiskAsync';
import { DEFAULT_VIRTUAL_STORE_DIR_MAX_LENGTH } from './pnpm/depPath/common';
import {
  type PnpmMajorVersion,
  type IPnpmVersionHelpers,
  getPnpmVersionHelpersAsync
} from './pnpm/pnpmVersionHelpers';
import { EMPTY_STORE_INDEX, type IPnpmStoreIndex } from './pnpm/store/common';
import type { IResolverContext } from './types';

/**
 * Gets information used to determine compatibility of optional dependencies.
 * @returns Information about the platform Rush is running on
 */
function getPlatformInfo(): IPlatformInfo {
  // Acquiring the libc version is a bit more obnoxious than platform and arch,
  // but all of them are ultimately on the same object.
  const {
    platform: os,
    arch: cpu,
    glibcVersionRuntime
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  } = (process.report?.getReport() as any)?.header ?? process;
  const libc: 'glibc' | 'musl' = glibcVersionRuntime ? 'glibc' : 'musl';

  return {
    os,
    cpu,
    libc
  };
}

const RESOLVER_CACHE_FILE_VERSION: 5 = 5;
const SUPPORTED_PNPM_MAJOR_VERSIONS: ReadonlySet<number> = new Set<PnpmMajorVersion>([8, 9, 10, 11, 12]);
const STORE_VERSION_FOLDER_REGEX: RegExp = /^v\d+$/;
const PNPM_WORKSPACE_STATE_FILENAME: string = '.pnpm-workspace-state-v1.json';
const GLOBAL_VIRTUAL_STORE_ERROR_MESSAGE: string =
  'The resolver cache plugin does not support the pnpm global virtual store ' +
  '(RUSH_PNPM_ENABLE_GLOBAL_VIRTUAL_STORE, "enableGlobalVirtualStore" or "virtualStoreType: global"). ' +
  'Disable it and run the install again, or remove this plugin.';

/**
 * The settings that select pnpm's global virtual store. `virtualStoreType` is the canonical spelling of
 * `enableGlobalVirtualStore` in pnpm 12 and takes precedence when both are set.
 */
interface IPnpmGlobalVirtualStoreSettings {
  enableGlobalVirtualStore?: unknown;
  virtualStoreType?: unknown;
}

/**
 * The parts of the `node_modules/.modules.yaml` file written by pnpm that this plugin reads.
 */
interface IPnpmModulesYaml extends IPnpmGlobalVirtualStoreSettings {
  /**
   * The versioned folder of the pnpm store, e.g. `~/.local/share/pnpm/store/v10`
   */
  storeDir?: unknown;
  /**
   * The value of pnpm's `virtualStoreDirMaxLength` setting. Recorded by pnpm 9.1 and newer.
   */
  virtualStoreDirMaxLength?: unknown;
  virtualStoreDir?: unknown;
  nodeLinker?: unknown;
}

/**
 * The parts of the `node_modules/.pnpm-workspace-state-v1.json` file written by pnpm that this plugin reads.
 */
interface IPnpmWorkspaceState {
  settings?: IPnpmGlobalVirtualStoreSettings;
}

function isGlobalVirtualStoreSetting(settings: IPnpmGlobalVirtualStoreSettings | undefined): boolean {
  if (typeof settings?.virtualStoreType === 'string') {
    return settings.virtualStoreType === 'global';
  }
  return settings?.enableGlobalVirtualStore === true;
}

function getPnpmMajorVersion(pnpmVersion: string): PnpmMajorVersion {
  const major: number = parseInt(pnpmVersion, 10);
  if (!SUPPORTED_PNPM_MAJOR_VERSIONS.has(major)) {
    throw new Error(`Unsupported pnpm major version: ${major}`);
  }
  return major as PnpmMajorVersion;
}

/**
 * Gets the default value of pnpm's `virtualStoreDirMaxLength` setting, which pnpm 10 and newer lower to 60 on Windows.
 */
function getDefaultVirtualStoreDirMaxLength(pnpmMajorVersion: PnpmMajorVersion): number {
  return pnpmMajorVersion >= 10 && process.platform === 'win32' ? 60 : DEFAULT_VIRTUAL_STORE_DIR_MAX_LENGTH;
}

/**
 * Gets the versioned folder of the pnpm store that was used for the install, e.g. `<store>/v10`.
 */
function getStoreDir(
  nodeModulesFolder: string,
  modulesYaml: IPnpmModulesYaml | undefined,
  pnpmStorePath: string,
  storeVersionFolderName: string
): string | undefined {
  const { storeDir } = modulesYaml ?? {};
  if (typeof storeDir === 'string' && storeDir) {
    const resolvedStoreDir: string = path.resolve(nodeModulesFolder, storeDir);
    return STORE_VERSION_FOLDER_REGEX.test(path.basename(resolvedStoreDir))
      ? resolvedStoreDir
      : `${resolvedStoreDir}/${storeVersionFolderName}`;
  }
  // The store path is empty if Rush uses the global pnpm store.
  return pnpmStorePath ? `${pnpmStorePath}/${storeVersionFolderName}` : undefined;
}

async function tryReadObjectFileAsync<T extends object>(
  filePath: string,
  parse: (content: string) => unknown
): Promise<T | undefined> {
  let content: string;
  try {
    content = await FileSystem.readFileAsync(filePath);
  } catch (error) {
    if (FileSystem.isNotExistError(error)) {
      return undefined;
    }
    throw error;
  }
  const parsed: unknown = parse(content);
  return parsed && typeof parsed === 'object' ? (parsed as T) : undefined;
}

type IExtendedResolverCacheFile = (IResolverCacheFile | IResolverCacheFileV2) & {
  /**
   * The hash of the shrinkwrap file this cache file was generated from.
   */
  shrinkwrapHash: string;
  /**
   * The version of the resolver cache file.
   */
  version: number;
};

interface INestedPackageJsonCache {
  subPackagesByIntegrity: [string, string[] | boolean][];
  version: number;
}

/**
 * Plugin entry point for after install.
 * @param rushSession - The Rush Session
 * @param rushConfiguration - The Rush Configuration
 * @param subspace - The subspace that was just installed
 * @param variant - The variant that was just installed
 * @param logger - The initialized logger
 */
export async function afterInstallAsync(
  rushSession: RushSession,
  rushConfiguration: RushConfiguration,
  subspace: Subspace,
  variant: string | undefined,
  logger: ILogger
): Promise<void> {
  const { terminal } = logger;
  const rushRoot: string = `${rushConfiguration.rushJsonFolder}/`;

  const pnpmMajorVersion: PnpmMajorVersion = getPnpmMajorVersion(rushConfiguration.packageManagerToolVersion);
  // PNPM 12 can resolve a workspace link to an injected copy without updating the committed lockfile.
  const lockFilePath: string =
    pnpmMajorVersion === 12 && rushConfiguration.pnpmOptions.useWorkspaces
      ? subspace.getTempShrinkwrapFilename()
      : subspace.getCommittedShrinkwrapFilePath(variant);

  terminal.writeLine(`Using pnpm-lock from: ${lockFilePath}`);

  const workspaceRoot: string = subspace.getSubspaceTempFolderPath();
  const cacheFilePath: string = `${workspaceRoot}/resolver-cache.json`;

  const lockFile: PnpmShrinkwrapFile | undefined = await PnpmShrinkwrapFile.loadFromFileAsync(lockFilePath, {
    withCaching: true,
    subspaceHasNoProjects: subspace.getProjects().length === 0
  });
  if (!lockFile) {
    throw new Error(`Failed to load shrinkwrap file: ${lockFilePath}`);
  }

  if (!lockFile.hash) {
    throw new Error(
      `Shrinkwrap file does not have a hash. This indicates linking to an old version of Rush.`
    );
  }

  const projectByImporterPath: LookupByPath<RushConfigurationProject> =
    rushConfiguration.getProjectLookupForRoot(workspaceRoot);

  // pnpm records the store location and the virtual store settings that it used for the install.
  const nodeModulesFolder: string = `${workspaceRoot}/node_modules`;
  async function tryReadInstallRecordAsync<T extends object>(
    filePath: string,
    parse: (content: string) => unknown
  ): Promise<T | undefined> {
    try {
      return await tryReadObjectFileAsync<T>(filePath, parse);
    } catch (error) {
      terminal.writeWarningLine(`Unable to read ${filePath}: ${error.message}`);
      return undefined;
    }
  }
  const modulesYaml: IPnpmModulesYaml | undefined = await tryReadInstallRecordAsync<IPnpmModulesYaml>(
    `${nodeModulesFolder}/.modules.yaml`,
    loadYaml
  );

  const virtualStoreDirMaxLength: number =
    typeof modulesYaml?.virtualStoreDirMaxLength === 'number'
      ? modulesYaml.virtualStoreDirMaxLength
      : getDefaultVirtualStoreDirMaxLength(pnpmMajorVersion);
  const virtualStoreDir: string = path.resolve(
    nodeModulesFolder,
    typeof modulesYaml?.virtualStoreDir === 'string' ? modulesYaml.virtualStoreDir : '.pnpm'
  );

  const pnpmHelpers: IPnpmVersionHelpers = await getPnpmVersionHelpersAsync(pnpmMajorVersion, {
    virtualStoreDirMaxLength,
    pnpmVersion: rushConfiguration.packageManagerToolVersion
  });

  const storeDir: string | undefined = getStoreDir(
    nodeModulesFolder,
    modulesYaml,
    rushConfiguration.pnpmOptions.pnpmStorePath,
    pnpmHelpers.storeVersionFolderName
  );

  if (modulesYaml?.nodeLinker === 'hoisted' || modulesYaml?.nodeLinker === 'pnp') {
    throw new Error(`The resolver cache plugin does not support pnpm nodeLinker: ${modulesYaml.nodeLinker}.`);
  }
  const workspaceSettings: IPnpmGlobalVirtualStoreSettings | undefined =
    rushConfiguration.pnpmOptions.pnpmWorkspaceSettings;
  // Rush enables the global virtual store with an environment variable, which it records in the generated
  // workspace file. PNPM 12 also records the effective setting in the workspace state, even when its
  // virtual store folder is moved elsewhere. Older Rush releases do not define the environment setting.
  const generatedWorkspaceFile: IPnpmGlobalVirtualStoreSettings | undefined =
    await tryReadInstallRecordAsync<IPnpmGlobalVirtualStoreSettings>(
      `${workspaceRoot}/pnpm-workspace.yaml`,
      loadYaml
    );
  const workspaceState: IPnpmWorkspaceState | undefined =
    await tryReadInstallRecordAsync<IPnpmWorkspaceState>(
      `${nodeModulesFolder}/${PNPM_WORKSPACE_STATE_FILENAME}`,
      JSON.parse
    );
  const defaultGlobalStore: string | undefined = storeDir && path.resolve(storeDir, 'links');
  const isDefaultGlobalStore: boolean =
    defaultGlobalStore !== undefined &&
    (process.platform === 'win32'
      ? virtualStoreDir.toLowerCase() === defaultGlobalStore.toLowerCase()
      : virtualStoreDir === defaultGlobalStore);
  if (
    EnvironmentConfiguration.enablePnpmGlobalVirtualStore === true ||
    isGlobalVirtualStoreSetting(modulesYaml) ||
    isGlobalVirtualStoreSetting(workspaceSettings) ||
    isGlobalVirtualStoreSetting(generatedWorkspaceFile) ||
    isGlobalVirtualStoreSetting(workspaceState?.settings) ||
    isDefaultGlobalStore
  ) {
    throw new Error(GLOBAL_VIRTUAL_STORE_ERROR_MESSAGE);
  }

  let virtualStoreFolderNames: Set<string> | undefined;
  if (pnpmMajorVersion >= 10 || pnpmHelpers.getDepPathToFilenameCandidates) {
    // Folder names can differ between pnpm releases or between fresh resolution and frozen installs.
    try {
      virtualStoreFolderNames = new Set(await FileSystem.readFolderItemNamesAsync(virtualStoreDir));
    } catch (error) {
      if (!FileSystem.isNotExistError(error)) {
        throw error;
      }
    }
  }
  if (virtualStoreFolderNames && Array.from(virtualStoreFolderNames).some((name) => /^@[^+@]*$/.test(name))) {
    throw new Error(GLOBAL_VIRTUAL_STORE_ERROR_MESSAGE);
  }

  const subPackageCacheFilePath: string = `${workspaceRoot}/subpackage-entry-cache.json`;

  terminal.writeLine(`Resolver cache will be written at ${cacheFilePath}`);

  let oldSubPackagesByIntegrity: Map<string, string[] | boolean> | undefined;
  const subPackagesByIntegrity: Map<string, string[] | boolean> = new Map();
  try {
    const cacheContent: string = await FileSystem.readFileAsync(subPackageCacheFilePath);
    const cacheJson: INestedPackageJsonCache = JSON.parse(cacheContent);
    if (cacheJson.version !== RESOLVER_CACHE_FILE_VERSION) {
      terminal.writeLine(
        `Expected subpackage cache version ${RESOLVER_CACHE_FILE_VERSION}, got ${cacheJson.version}`
      );
    } else {
      oldSubPackagesByIntegrity = new Map(cacheJson.subPackagesByIntegrity);
      terminal.writeLine(`Loaded subpackage cache from ${subPackageCacheFilePath}`);
    }
  } catch (err) {
    // Ignore
  }

  let storeIndexErrorCount: number = 0;
  let firstStoreIndexError: string | undefined;
  let storeIndex: IPnpmStoreIndex = EMPTY_STORE_INDEX;
  if (storeDir) {
    terminal.writeLine(`Using pnpm ${pnpmMajorVersion} store at: ${storeDir}`);
    try {
      storeIndex = pnpmHelpers.createStoreIndex(storeDir);
    } catch (error) {
      terminal.writeWarningLine(
        `Unable to read the pnpm store index at ${storeDir} (${error.message}). ` +
          `Nested "package.json" files will be found by scanning the installed packages, which is slower.`
      );
    }
  } else {
    terminal.writeWarningLine(
      `Unable to determine the location of the pnpm store. ` +
        `Nested "package.json" files will be found by scanning the installed packages, which is slower.`
    );
  }

  let hasPackageRootLinks: boolean = false;
  async function afterExternalPackagesAsync(
    contexts: Map<string, IResolverContext>,
    missingOptionalDependencies: Set<string>
  ): Promise<void> {
    /**
     * Loads the file list from the pnpm store index to discover nested package.json files in an external package.
     * If the store index does not have the package, scans the installed package instead.
     * @param context - The context to find nested package.json files for
     * @param integrity - The integrity hash of the package
     * @returns The nested package.json paths and whether the result came from the immutable store index.
     */
    async function tryFindNestedPackageJsonsForContextAsync(
      context: IResolverContext,
      integrity: string
    ): Promise<{ result: string[] | boolean; cacheable: boolean }> {
      const { descriptionFileRoot } = context;

      let nestedPackageDirs: string[] | undefined;
      try {
        nestedPackageDirs = await storeIndex.tryGetNestedPackageJsonDirsAsync(context, integrity);
      } catch (error) {
        storeIndexErrorCount++;
        firstStoreIndexError ??= `"${descriptionFileRoot}" (${integrity}): ${error.message}`;
      }

      const cacheable: boolean = nestedPackageDirs !== undefined;
      if (!nestedPackageDirs) {
        terminal.writeDebugLine(
          `Package at ${descriptionFileRoot} (${integrity}) is not in the pnpm store index. Scanning its files instead.`
        );
        try {
          nestedPackageDirs = await tryFindNestedPackageJsonDirsOnDiskAsync(descriptionFileRoot);
        } catch (error) {
          throw new Error(
            `Error reading the files of: "${descriptionFileRoot}" (${integrity}): ${error.toString()}`
          );
        }
      }

      if (!nestedPackageDirs) {
        return { result: false, cacheable: false };
      }

      return { result: nestedPackageDirs.length ? nestedPackageDirs : true, cacheable };
    }

    /**
     * Finds the nested package.json files of an external package that does not have an integrity hash.
     * @param context - The context to find nested package.json files for
     * @returns The nested package.json paths, false if missing, or true if there are none
     */
    async function tryFindNestedPackageJsonsWithoutIntegrityAsync(
      context: IResolverContext
    ): Promise<string[] | boolean> {
      const { descriptionFileRoot, isLocalDirectory } = context;
      // pnpm 9 does not record the integrity of packages from tarball URLs, and no pnpm version records it for
      // packages from git repositories. The files of these packages don't change after installation, so look for
      // nested package.json files on disk. The files of local folders can change when the folders are rebuilt.
      if (!isLocalDirectory) {
        const nestedPackageDirs: string[] | undefined =
          await tryFindNestedPackageJsonDirsOnDiskAsync(descriptionFileRoot);
        if (nestedPackageDirs === undefined) {
          return false;
        }
        return nestedPackageDirs.length ? nestedPackageDirs : true;
      }
      // Assume this package has no nested package json files for now.
      terminal.writeDebugLine(
        `Package at ${descriptionFileRoot} does not have a file list. Assuming no nested "package.json" files.`
      );
      return true;
    }

    /**
     * Loads the index file from the pnpm store to discover nested package.json files in an external package
     * For internal packages, assumes there are no nested package.json files.
     * @param context - The context to find nested package.json files for
     * @returns A promise that resolves when the nested package.json files are found, if applicable
     */
    async function findNestedPackageJsonsForContextAsync(context: IResolverContext): Promise<void> {
      const { descriptionFileRoot, descriptionFileHash } = context;

      let result: string[] | boolean | undefined;
      // Recheck installation state even when the immutable tarball's nested file list is cached.
      let packageIsInstalled: boolean = false;
      try {
        await FileSystem.getStatisticsAsync(descriptionFileRoot);
        packageIsInstalled = true;
      } catch (error) {
        if (!FileSystem.isNotExistError(error as Error)) {
          throw error;
        }
      }
      if (!packageIsInstalled) {
        // Filtered installs can retain unselected packages in the lockfile.
        result = false;
      } else if (context.isPatched) {
        // The store index and the integrity hash describe the unpatched tarball, not the installed files.
        const nestedPackageDirs: string[] | undefined =
          await tryFindNestedPackageJsonDirsOnDiskAsync(descriptionFileRoot);
        result =
          nestedPackageDirs === undefined ? false : nestedPackageDirs.length ? nestedPackageDirs : true;
      } else if (descriptionFileHash === undefined) {
        result = await tryFindNestedPackageJsonsWithoutIntegrityAsync(context);
      } else {
        result =
          oldSubPackagesByIntegrity?.get(descriptionFileHash) ??
          subPackagesByIntegrity.get(descriptionFileHash);
        if (result === undefined) {
          const found: { result: string[] | boolean; cacheable: boolean } =
            await tryFindNestedPackageJsonsForContextAsync(context, descriptionFileHash);
          result = found.result;
          if (found.cacheable) {
            subPackagesByIntegrity.set(descriptionFileHash, result);
          }
        } else {
          subPackagesByIntegrity.set(descriptionFileHash, result);
        }
      }

      if (result === true) {
        // Default case. Do nothing.
      } else if (result === false) {
        terminal.writeLine(`Trimming dependency not installed at: ${descriptionFileRoot}`);
        contexts.delete(descriptionFileRoot);
        missingOptionalDependencies.add(descriptionFileRoot);
      } else {
        terminal.writeDebugLine(
          `Nested "package.json" files found for package at ${descriptionFileRoot}: ${result.join(', ')}`
        );
        // eslint-disable-next-line require-atomic-updates
        context.nestedPackageDirs = result;
      }
    }

    // For external packages, update the contexts with data from the pnpm store
    // This gives us the list of nested package.json files, as well as the actual package name
    // We could also cache package.json contents, but that proves to be inefficient.
    await Async.forEachAsync(contexts.values(), findNestedPackageJsonsForContextAsync, {
      concurrency: 20
    });

    for (const context of contexts.values()) {
      if (!context.packageRootLinks) {
        continue;
      }
      for (const [dependencyName, { target, optional }] of context.packageRootLinks) {
        const targetRoot: string = `${context.descriptionFileRoot}/${target}`;
        if (optional) {
          let nodeModules: string = path.posix.dirname(context.descriptionFileRoot);
          if (context.name.startsWith('@')) {
            nodeModules = path.posix.dirname(nodeModules);
          }
          try {
            await FileSystem.getStatisticsAsync(`${nodeModules}/${dependencyName}`);
          } catch (error) {
            if (FileSystem.isNotExistError(error)) {
              context.deps.delete(dependencyName);
              continue;
            }
            throw error;
          }
        }
        hasPackageRootLinks = true;
        if (contexts.has(targetRoot)) {
          continue;
        }
        const targetStats: Stats = await FileSystem.getStatisticsAsync(targetRoot);
        if (!targetStats.isDirectory()) {
          throw new Error(`Package-root link target "${targetRoot}" is not a directory.`);
        }
        let packageJson: unknown;
        let hasDescriptionFile: boolean = true;
        try {
          const contents: string = await FileSystem.readFileAsync(`${targetRoot}/package.json`);
          packageJson = JSON.parse(contents);
        } catch (error) {
          if (FileSystem.isNotExistError(error)) {
            hasDescriptionFile = false;
          } else {
            throw new Error(`Unable to read package-root link target "${targetRoot}/package.json": ${error}`);
          }
        }
        const name: unknown =
          packageJson && typeof packageJson === 'object' && 'name' in packageJson
            ? packageJson.name
            : undefined;
        const prefix: string = `${target}/`;
        const nestedPackageDirs: string[] | undefined = context.nestedPackageDirs
          ?.filter((dir) => dir.startsWith(prefix))
          .map((dir) => dir.slice(prefix.length));
        contexts.set(targetRoot, {
          descriptionFileRoot: targetRoot,
          descriptionFileHash: undefined,
          isProject: false,
          name: typeof name === 'string' ? name : '',
          hasDescriptionFile: hasDescriptionFile ? undefined : false,
          deps: new Map(),
          ordinal: -1,
          nestedPackageDirs
        });
      }
    }
  }

  let rawCacheFile: IResolverCacheFile;
  try {
    rawCacheFile = await computeResolverCacheFromLockfileAsync({
      workspaceRoot,
      commonPrefixToTrim: rushRoot,
      platformInfo: getPlatformInfo(),
      projectByImporterPath,
      lockfile: lockFile,
      pnpmVersion: pnpmMajorVersion,
      pnpmToolVersion: rushConfiguration.packageManagerToolVersion,
      virtualStoreDirMaxLength,
      virtualStoreDir,
      virtualStoreFolderNames,
      afterExternalPackagesAsync
    });
  } finally {
    storeIndex.dispose();
  }

  if (storeIndexErrorCount > 0) {
    terminal.writeWarningLine(
      `Unable to read ${storeIndexErrorCount} package(s) from the pnpm store index at ${storeDir}, ` +
        `so their installed files were scanned instead. The first error was for ${firstStoreIndexError}`
    );
  }

  const cacheData: IResolverCacheFile | IResolverCacheFileV2 = hasPackageRootLinks
    ? { basePath: rawCacheFile.basePath, contexts: { version: 2, entries: rawCacheFile.contexts } }
    : rawCacheFile;
  const extendedCacheFile: IExtendedResolverCacheFile = {
    ...cacheData,
    version: RESOLVER_CACHE_FILE_VERSION,
    shrinkwrapHash: lockFile.hash
  };

  const newSubPackageCache: INestedPackageJsonCache = {
    version: RESOLVER_CACHE_FILE_VERSION,
    subPackagesByIntegrity: Array.from(subPackagesByIntegrity)
  };
  const serializedSubpackageCache: string = JSON.stringify(newSubPackageCache);

  const serialized: string = JSON.stringify(extendedCacheFile);

  await Promise.all([
    FileSystem.writeFileAsync(cacheFilePath, serialized, {
      ensureFolderExists: true
    }),
    FileSystem.writeFileAsync(subPackageCacheFilePath, serializedSubpackageCache, {
      ensureFolderExists: true
    })
  ]);

  // Free the memory used by the lockfiles, since nothing should read the lockfile from this point on.
  PnpmShrinkwrapFile.clearCache();

  terminal.writeLine(`Resolver cache written.`);
}
