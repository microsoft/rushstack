// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import type { LookupByPath } from '@rushstack/rush-sdk';
import type { IPnpmShrinkwrapDependencyYaml } from '@rushstack/rush-sdk/lib/logic/pnpm/PnpmShrinkwrapFile';
import type {
  ISerializedResolveContext,
  IResolverCacheFile
} from '@rushstack/webpack-workspace-resolve-plugin';

import type { PnpmShrinkwrapFile } from './externals';
import {
  getDescriptionFileRootFromKey,
  resolveDependencies,
  createContextSerializer,
  extractNameAndVersionFromKey
} from './helpers';
import {
  type PnpmMajorVersion,
  type IPnpmVersionHelpers,
  getPnpmVersionHelpersAsync,
  withVirtualStoreFolderNames
} from './pnpm/pnpmVersionHelpers';
import type { IResolverContext } from './types';
import { removeDepPathSuffix } from './pnpm/depPath/ambiguousEscapes';

/**
 * The only parts of a RushConfigurationProject needed by this tool.
 * Reduced for unit test typings.
 */
export interface IPartialRushProject {
  projectFolder: string;
  packageJson: {
    name: string;
  };
}

export interface IPlatformInfo {
  os: typeof process.platform;
  cpu: typeof process.arch;
  libc: 'glibc' | 'musl';
}

function isPackageCompatible(
  pack: Pick<IPnpmShrinkwrapDependencyYaml, 'os' | 'cpu' | 'libc'>,
  platformInfo: IPlatformInfo
): boolean {
  if (pack.os?.every((value) => value.toLowerCase() !== platformInfo.os)) {
    return false;
  }
  if (pack.cpu?.every((value) => value.toLowerCase() !== platformInfo.cpu)) {
    return false;
  }
  if (pack.libc?.every((value) => value.toLowerCase() !== platformInfo.libc)) {
    return false;
  }
  return true;
}

function extractBundledDependencies(
  contexts: Map<string, IResolverContext>,
  context: IResolverContext
): void {
  let { nestedPackageDirs } = context;
  if (!nestedPackageDirs) {
    return;
  }

  let foundBundledDependencies: boolean = false;
  for (let i: number = nestedPackageDirs.length - 1; i >= 0; i--) {
    const nestedDir: string = nestedPackageDirs[i];
    if (!nestedDir.startsWith('node_modules/')) {
      continue;
    }

    const isScoped: boolean = nestedDir.charAt(/* 'node_modules/'.length */ 13) === '@';
    let index: number = nestedDir.indexOf('/', 13);
    if (isScoped) {
      index = nestedDir.indexOf('/', index + 1);
    }

    const name: string = index === -1 ? nestedDir.slice(13) : nestedDir.slice(13, index);
    if (name.startsWith('.')) {
      continue;
    }

    if (!foundBundledDependencies) {
      foundBundledDependencies = true;
      // Make a copy of the nestedPackageDirs array so that we don't mutate the version being
      // saved into the subpackage index cache.
      context.nestedPackageDirs = nestedPackageDirs = nestedPackageDirs.slice(0);
    }
    // Remove this nested package from the list
    nestedPackageDirs.splice(i, 1);

    const remainder: string = index === -1 ? '' : nestedDir.slice(index + 1);
    const nestedRoot: string = `${context.descriptionFileRoot}/node_modules/${name}`;
    let nestedContext: IResolverContext | undefined = contexts.get(nestedRoot);
    if (!nestedContext) {
      nestedContext = {
        descriptionFileRoot: nestedRoot,
        descriptionFileHash: undefined,
        isProject: false,
        name,
        deps: new Map(),
        ordinal: -1
      };
      contexts.set(nestedRoot, nestedContext);
    }

    context.deps.set(name, nestedRoot);

    if (remainder) {
      nestedContext.nestedPackageDirs ??= [];
      nestedContext.nestedPackageDirs.push(remainder);
    }
  }
}

// Re-export for downstream consumers
export type { PnpmMajorVersion, IPnpmVersionHelpers } from './pnpm/pnpmVersionHelpers';

/**
 * Options for computing the resolver cache from a lockfile.
 */
export interface IComputeResolverCacheFromLockfileOptions {
  /**
   * The root folder of the workspace being installed
   */
  workspaceRoot: string;
  /**
   * The common root path to trim from the description file roots for brevity
   */
  commonPrefixToTrim: string;
  /**
   * Information about the platform Rush is running on
   */
  platformInfo: IPlatformInfo;
  /**
   * A lookup of projects by their importer path
   */
  projectByImporterPath: Pick<LookupByPath<IPartialRushProject>, 'findChildPath'>;
  /**
   * The lockfile to compute the cache from
   */
  lockfile: PnpmShrinkwrapFile;
  /**
   * The major version of pnpm configured in rush.json (e.g. `"10.27.0"` → 10).
   * Used to select the correct dep-path hashing algorithm and store layout.
   */
  pnpmVersion: PnpmMajorVersion;
  /**
   * The full pnpm version used for the install, for release-specific virtual-store naming.
   */
  pnpmToolVersion?: string;
  /**
   * The value of pnpm's `virtualStoreDirMaxLength` setting for the install, which is the maximum length of
   * a folder name in the virtual store (`node_modules/.pnpm`).
   * @defaultValue 120
   */
  virtualStoreDirMaxLength?: number;
  /**
   * The absolute path to the virtual store used by the install.
   * @defaultValue `<workspaceRoot>/node_modules/.pnpm`
   */
  virtualStoreDir?: string;
  /**
   * The names of the folders in the virtual store (`node_modules/.pnpm`), if known. Used to pick the folder
   * name for a dependency when pnpm releases or install modes name its folder differently.
   */
  virtualStoreFolderNames?: ReadonlySet<string>;
  /**
   * A callback to process external packages after they have been enumerated.
   * Broken out as a separate function to facilitate testing without hitting the disk.
   * @remarks This is useful for fetching additional data from the pnpm store
   * @param contexts - The current context information per description file root
   * @param missingOptionalDependencies - The set of optional dependencies that were not installed
   * @returns A promise that resolves when the external packages have been processed
   */
  afterExternalPackagesAsync?: (
    contexts: Map<string, IResolverContext>,
    missingOptionalDependencies: Set<string>
  ) => Promise<void>;
}

const BACKSLASH_REGEX: RegExp = /\\/g;

/**
 * Copied from `@rushstack/node-core-library/src/Path.ts` to avoid expensive dependency
 * @param path - Path using backslashes as path separators
 * @returns The same string using forward slashes as path separators
 */
function convertToSlashes(path: string): string {
  return path.replace(BACKSLASH_REGEX, '/');
}

/**
 * Given a lockfile and information about the workspace and platform, computes the resolver cache file.
 * @param params - The options for computing the resolver cache
 * @returns A promise that resolves with the resolver cache file
 */
export async function computeResolverCacheFromLockfileAsync(
  params: IComputeResolverCacheFromLockfileOptions
): Promise<IResolverCacheFile> {
  const { platformInfo, projectByImporterPath, lockfile, afterExternalPackagesAsync } = params;
  // Needs to be normalized to `/` for path.posix.join to work correctly
  const workspaceRoot: string = convertToSlashes(params.workspaceRoot);
  // Needs to be normalized to `/` for path.posix.join to work correctly
  const commonPrefixToTrim: string = convertToSlashes(params.commonPrefixToTrim);
  const virtualStoreDir: string = convertToSlashes(
    params.virtualStoreDir ?? `${workspaceRoot}/node_modules/.pnpm`
  );

  const contexts: Map<string, IResolverContext> = new Map();
  const missingOptionalDependencies: Set<string> = new Set();

  const helpers: IPnpmVersionHelpers = withVirtualStoreFolderNames(
    await getPnpmVersionHelpersAsync(params.pnpmVersion, {
      virtualStoreDirMaxLength: params.virtualStoreDirMaxLength,
      pnpmVersion: params.pnpmToolVersion
    }),
    params.virtualStoreFolderNames
  );

  const { packages } = lockfile;

  // Enumerate external dependencies first, to simplify looping over them for store data
  for (const [key, pack] of packages) {
    let name: string | undefined = pack.name;
    const descriptionFileRoot: string = getDescriptionFileRootFromKey(
      workspaceRoot,
      key,
      helpers.depPathToFilename,
      name,
      virtualStoreDir
    );

    // Skip optional dependencies that are incompatible with the current environment
    if (pack.optional && !isPackageCompatible(pack, platformInfo)) {
      missingOptionalDependencies.add(descriptionFileRoot);
      continue;
    }

    const integrity: string | undefined = pack.resolution?.integrity;

    // Extract name and version from the key if not already provided
    const parsed: { name: string; version: string } | undefined = extractNameAndVersionFromKey(key);
    if (parsed) {
      name ||= parsed.name;
    }

    if (!name) {
      throw new Error(`Missing name for ${key}`);
    }

    const context: IResolverContext = {
      descriptionFileRoot,
      descriptionFileHash: integrity,
      isProject: false,
      name,
      version: parsed?.version,
      deps: new Map(),
      ordinal: -1,
      optional: pack.optional,
      isLocalDirectory: pack.resolution?.directory !== undefined,
      isPatched: key.slice(removeDepPathSuffix(key).length).startsWith('(patch_hash=')
    };

    contexts.set(descriptionFileRoot, context);

    if (pack.dependencies) {
      resolveDependencies(workspaceRoot, pack.dependencies, context, helpers, packages, virtualStoreDir);
    }
    if (pack.optionalDependencies) {
      resolveDependencies(
        workspaceRoot,
        pack.optionalDependencies,
        context,
        helpers,
        packages,
        virtualStoreDir,
        true
      );
    }
  }

  if (afterExternalPackagesAsync) {
    await afterExternalPackagesAsync(contexts, missingOptionalDependencies);
  }

  for (const context of contexts.values()) {
    if (context.nestedPackageDirs) {
      extractBundledDependencies(contexts, context);
    }
  }

  // Add the data for workspace projects
  for (const [importerPath, importer] of lockfile.importers) {
    // Ignore the root project. This plugin assumes you don't have one.
    // A non-empty root project results in global dependency hoisting, and that's bad for strictness.
    if (importerPath === '.') {
      continue;
    }

    const project: IPartialRushProject | undefined = projectByImporterPath.findChildPath(importerPath);
    if (!project) {
      throw new Error(`Missing project for importer ${importerPath}`);
    }

    const descriptionFileRoot: string = convertToSlashes(project.projectFolder);

    const context: IResolverContext = {
      descriptionFileRoot,
      descriptionFileHash: undefined, // Not needed anymore
      name: project.packageJson.name,
      isProject: true,
      deps: new Map(),
      ordinal: -1
    };

    contexts.set(descriptionFileRoot, context);

    if (importer.dependencies) {
      resolveDependencies(workspaceRoot, importer.dependencies, context, helpers, packages, virtualStoreDir);
    }
    if (importer.devDependencies) {
      resolveDependencies(
        workspaceRoot,
        importer.devDependencies,
        context,
        helpers,
        packages,
        virtualStoreDir
      );
    }
    if (importer.optionalDependencies) {
      resolveDependencies(
        workspaceRoot,
        importer.optionalDependencies,
        context,
        helpers,
        packages,
        virtualStoreDir,
        true
      );
    }
  }

  let ordinal: number = 0;
  for (const context of contexts.values()) {
    context.ordinal = ordinal++;
  }

  // Convert the intermediate representation to the final cache file
  const cacheBasePath: string = Array.from(contexts.keys()).every((root) =>
    root.startsWith(commonPrefixToTrim)
  )
    ? commonPrefixToTrim
    : '';
  const serializedContexts: ISerializedResolveContext[] = Array.from(
    contexts,
    createContextSerializer(missingOptionalDependencies, contexts, cacheBasePath)
  );

  const cacheFile: IResolverCacheFile = {
    basePath: cacheBasePath,
    contexts: serializedContexts
  };

  return cacheFile;
}
