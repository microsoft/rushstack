// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

// The "rush install" or "rush update" commands will copy this template to
// "common/temp-split/global-pnpmfile.js" so that it can implement Rush-specific features.
// It reads its input data from "common/temp/pnpmfileSettings.json". The pnpmfile is
// required directly by this shim and is called after Rush's transformations are applied.

import path from 'node:path';

// This file runs from the "common/temp" directory, so besides "import type" it may only import local modules
// without runtime dependencies, which webpack bundles into the shim
import type * as TSemver from 'semver';

import type { IPackageJson } from '@rushstack/node-core-library';

import type {
  IPnpmfile,
  IPnpmfileContext,
  IPnpmfileHooks,
  ISubspacePnpmfileShimSettings,
  IWorkspaceProjectInfo
} from './IPnpmfile';
import type { IPnpmShrinkwrapYaml } from './PnpmShrinkwrapFile';
import type { PnpmCatalogs } from './EffectivePnpmOptions';
import { tryGetPnpmCatalogVersion, tryParsePnpmCatalogName } from './PnpmCatalogReference';

let settings: ISubspacePnpmfileShimSettings | undefined;
let userPnpmfile: IPnpmfile | undefined;
let semver: typeof TSemver | undefined;

const INSTALLED_PACKAGE_DEPENDENCY_FIELDS: ReadonlyArray<
  'dependencies' | 'devDependencies' | 'optionalDependencies' | 'peerDependencies'
> = ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies'];

export function reset(): void {
  settings = undefined;
  userPnpmfile = undefined;
  semver = undefined;
}

// Initialize all external aspects of the pnpmfile shim. When using the shim, settings
// are always expected to be available. Init must be called before running any hook that
// depends on a resource obtained from or related to the settings, and will require modules
// once so they aren't repeatedly required in the hook functions.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function init(context: IPnpmfileContext | any): IPnpmfileContext {
  // Sometimes PNPM may provide us a context arg that doesn't fit spec, ex.:
  // https://github.com/pnpm/pnpm/blob/97c64bae4d14a8c8f05803f1d94075ee29c2df2f/packages/get-context/src/index.ts#L134
  // So we need to normalize the context format before we move on
  if (typeof context !== 'object' || Array.isArray(context)) {
    context = {
      log: (message: string) => {},
      originalContext: context
    } as IPnpmfileContext;
  }
  if (!settings) {
    // Initialize the settings from file
    if (!context.splitWorkspacePnpmfileShimSettings) {
      context.splitWorkspacePnpmfileShimSettings = __non_webpack_require__('./pnpmfileSettings.json');
    }
    settings = context.splitWorkspacePnpmfileShimSettings!;
  } else if (!context.splitWorkspacePnpmfileShimSettings) {
    // Reuse the already initialized settings
    context.splitWorkspacePnpmfileShimSettings = settings;
  }
  const definedSettings: ISubspacePnpmfileShimSettings = settings!;
  // If a userPnpmfilePath is provided, we expect it to exist
  if (!userPnpmfile && definedSettings.userPnpmfilePath) {
    userPnpmfile = require(definedSettings.userPnpmfilePath);
  }
  // If a semverPath is provided, we expect it to exist
  if (!semver && definedSettings.semverPath) {
    semver = require(definedSettings.semverPath);
  }
  // Return the normalized context
  return context as IPnpmfileContext;
}

// PNPM resolves "catalog:" only for its own workspace projects. Projects from other subspaces are installed as
// external "file:" packages, so resolve their references with the catalogs of their own subspace.
function resolveOtherSubspaceCatalogReferences(pkg: IPackageJson): Set<string> {
  if (!settings) {
    throw new Error(`splitWorkspaceGlobalPnpmfileShimSettings not initialized`);
  }

  const isOtherSubspace: boolean = Object.prototype.hasOwnProperty.call(settings.workspaceProjects, pkg.name);
  const workspaceProject: IWorkspaceProjectInfo | undefined = isOtherSubspace
    ? settings.workspaceProjects[pkg.name]
    : Object.prototype.hasOwnProperty.call(settings.subspaceProjects, pkg.name)
      ? settings.subspaceProjects[pkg.name]
      : undefined;
  if (!workspaceProject) {
    return new Set();
  }

  const registryAliases: Set<string> = new Set();
  for (const dependencyField of INSTALLED_PACKAGE_DEPENDENCY_FIELDS) {
    if (
      (isOtherSubspace && dependencyField === 'devDependencies') ||
      (!isOtherSubspace && dependencyField === 'peerDependencies')
    ) {
      continue;
    }
    const dependencies: Record<string, string> | undefined = pkg[dependencyField];
    if (!dependencies) {
      continue;
    }

    for (const [dependencyName, versionSpecifier] of Object.entries(dependencies)) {
      const catalogName: string | undefined = tryParsePnpmCatalogName(versionSpecifier);
      if (catalogName !== undefined) {
        if (!isOtherSubspace) {
          const ownVersion: string | undefined = tryGetPnpmCatalogVersion(
            settings.subspaceCatalogs,
            catalogName,
            dependencyName
          );
          if (!ownVersion?.startsWith('workspace:')) {
            continue;
          }
          const packageSpec: string = ownVersion.slice('workspace:'.length);
          if (isRelativeWorkspacePath(packageSpec)) {
            const subspaceName: string | undefined = workspaceProject.subspaceName;
            const catalogRoot: string | undefined =
              subspaceName === undefined ? undefined : settings.catalogRootsBySubspaceName?.[subspaceName];
            if (catalogRoot && findOtherSubspaceProjectByPath(catalogRoot, packageSpec)) {
              dependencies[dependencyName] = resolveCatalogLocalPath(workspaceProject, ownVersion);
            }
            continue;
          }
          const nameEndsAt: number =
            packageSpec[0] === '@' ? packageSpec.slice(1).indexOf('@') + 1 : packageSpec.indexOf('@');
          const targetName: string = nameEndsAt > 0 ? packageSpec.slice(0, nameEndsAt) : dependencyName;
          if (!Object.prototype.hasOwnProperty.call(settings.workspaceProjects, targetName)) {
            continue;
          }
          dependencies[dependencyName] = ownVersion;
          continue;
        }
        const catalogVersion: string = getCatalogVersion(
          workspaceProject,
          dependencyName,
          versionSpecifier,
          catalogName
        );
        if (
          (dependencyField === 'dependencies' || dependencyField === 'optionalDependencies') &&
          catalogVersion.startsWith('npm:')
        ) {
          registryAliases.add(dependencyName);
        }
        dependencies[dependencyName] = resolveCatalogLocalPath(workspaceProject, catalogVersion);
      }
    }
  }
  return registryAliases;
}

function isRelativeWorkspacePath(packageSpec: string): boolean {
  return packageSpec.startsWith('./') || packageSpec.startsWith('../');
}

function findOtherSubspaceProjectByPath(
  baseFolder: string,
  relativePath: string
): IWorkspaceProjectInfo | undefined {
  const targetPath: string = path.resolve(baseFolder, relativePath);
  return Object.values(settings!.workspaceProjects).find(
    (project) => path.relative(project.projectRelativeFolder, targetPath) === ''
  );
}

function resolveCatalogLocalPath(workspaceProject: IWorkspaceProjectInfo, version: string): string {
  const subspaceName: string | undefined = workspaceProject.subspaceName;
  const catalogRoot: string | undefined =
    subspaceName === undefined ? undefined : settings?.catalogRootsBySubspaceName?.[subspaceName];
  if (!catalogRoot) {
    return version;
  }

  const protocolMatch: RegExpMatchArray | null = /^(file:|link:|workspace:)(.*)$/.exec(version);
  const protocol: string = protocolMatch?.[1] ?? '';
  const localPath: string = protocolMatch?.[2] ?? version;
  if (
    (!protocol && !localPath.startsWith('./') && !localPath.startsWith('../')) ||
    (protocol === 'workspace:' && !localPath.startsWith('./') && !localPath.startsWith('../')) ||
    localPath.startsWith('//') ||
    path.isAbsolute(localPath)
  ) {
    return version;
  }

  let relativePath: string = path.relative(
    workspaceProject.projectRelativeFolder,
    path.join(catalogRoot, localPath)
  );
  relativePath = relativePath.split(path.sep).join(path.posix.sep);
  if (!relativePath.startsWith('.')) {
    relativePath = `./${relativePath}`;
  }
  return protocol + relativePath;
}

function getCatalogVersion(
  workspaceProject: IWorkspaceProjectInfo,
  dependencyName: string,
  versionSpecifier: string,
  catalogName: string
): string {
  const { packageName, subspaceName } = workspaceProject;
  const subspaceCatalogs: PnpmCatalogs | undefined =
    subspaceName !== undefined &&
    settings?.catalogsBySubspaceName &&
    Object.prototype.hasOwnProperty.call(settings.catalogsBySubspaceName, subspaceName)
      ? settings.catalogsBySubspaceName[subspaceName]
      : undefined;

  const catalogVersion: string | undefined = tryGetPnpmCatalogVersion(
    subspaceCatalogs,
    catalogName,
    dependencyName
  );
  if (catalogVersion !== undefined) {
    return catalogVersion;
  }

  const prefix: string = `The "${packageName}" project depends on "${dependencyName}@${versionSpecifier}", but`;
  if (!subspaceCatalogs) {
    throw new Error(`${prefix} no catalogs were found for the "${subspaceName}" subspace.`);
  } else if (!Object.prototype.hasOwnProperty.call(subspaceCatalogs, catalogName)) {
    throw new Error(`${prefix} the "${subspaceName}" subspace does not define a "${catalogName}" catalog.`);
  } else {
    throw new Error(
      `${prefix} the "${catalogName}" catalog of the "${subspaceName}" subspace has no "${dependencyName}" entry.`
    );
  }
}

// Rewrite rush project referenced in split workspace.
// For example: "project-a": "workspace:*" --> "project-a": "link:../../project-a"
function rewriteRushProjectVersions(
  packageName: string,
  dependencies: { [dependencyName: string]: string } | undefined,
  registryAliases?: ReadonlySet<string>,
  rewriteNpmAliases: boolean = true
): void {
  if (!dependencies) {
    return;
  }

  if (!settings) {
    throw new Error(`splitWorkspaceGlobalPnpmfileShimSettings not initialized`);
  }

  const workspaceProject: IWorkspaceProjectInfo | undefined =
    settings.subspaceProjects[packageName] || settings.workspaceProjects[packageName];
  if (!workspaceProject) {
    return;
  }

  for (const dependencyName of Object.keys(dependencies)) {
    const currentVersion: string = dependencies[dependencyName];

    if (currentVersion.startsWith('workspace:')) {
      const packageSpec: string = currentVersion.slice('workspace:'.length);
      if (isRelativeWorkspacePath(packageSpec)) {
        const targetProject: IWorkspaceProjectInfo | undefined = findOtherSubspaceProjectByPath(
          workspaceProject.projectRelativeFolder,
          packageSpec
        );
        if (targetProject) {
          const relativePath: string = path
            .relative(workspaceProject.projectRelativeFolder, targetProject.projectRelativeFolder)
            .split(path.sep)
            .join(path.posix.sep);
          const protocol: string = workspaceProject.injectedDependencies.includes(dependencyName)
            ? 'file:'
            : 'link:';
          dependencies[dependencyName] = protocol + relativePath;
        }
        continue;
      }
      const nameEndsAt: number =
        packageSpec[0] === '@' ? packageSpec.slice(1).indexOf('@') + 1 : packageSpec.indexOf('@');
      const targetName: string = nameEndsAt > 0 ? packageSpec.slice(0, nameEndsAt) : dependencyName;
      const workspaceProjectInfo: IWorkspaceProjectInfo | undefined = settings.workspaceProjects[targetName];
      if (workspaceProjectInfo) {
        let workspaceVersionProtocol: string = 'link:';

        const injectedDependenciesSet: ReadonlySet<string> = new Set(workspaceProject.injectedDependencies);
        if (injectedDependenciesSet.has(dependencyName)) {
          workspaceVersionProtocol = 'file:';
        }
        let relativePath: string = path.normalize(
          path.relative(workspaceProject.projectRelativeFolder, workspaceProjectInfo.projectRelativeFolder)
        );
        // convert path in posix style, otherwise pnpm install will fail in subspace case
        relativePath = relativePath.split(path.sep).join(path.posix.sep);
        const newVersion: string = workspaceVersionProtocol + relativePath;
        dependencies[dependencyName] = newVersion;
      } else if (nameEndsAt <= 0) {
        const aliasedPackageName: string = packageSpec;
        const aliasedWorkspaceProjectInfo: IWorkspaceProjectInfo | undefined =
          settings.workspaceProjects[aliasedPackageName];
        if (aliasedWorkspaceProjectInfo) {
          const relativePath: string = path.normalize(
            path.relative(
              workspaceProject.projectRelativeFolder,
              aliasedWorkspaceProjectInfo.projectRelativeFolder
            )
          );
          const protocol: string = workspaceProject.injectedDependencies.includes(dependencyName)
            ? 'file:'
            : 'link:';
          const newVersion: string = protocol + relativePath.split(path.sep).join(path.posix.sep);
          dependencies[dependencyName] = newVersion;
        }
      }
    } else if (
      rewriteNpmAliases &&
      currentVersion.startsWith('npm:') &&
      !registryAliases?.has(dependencyName)
    ) {
      // Case 3. "<alias>": "npm:<package_name>@<dep_version>"
      const packageSpec: string = currentVersion.slice('npm:'.length);
      const nameEndsAt: number =
        packageSpec[0] === '@' ? packageSpec.slice(1).indexOf('@') + 1 : packageSpec.indexOf('@');
      const aliasedPackageName: string = nameEndsAt > 0 ? packageSpec.slice(0, nameEndsAt) : packageSpec;
      // const depVersion: string = nameEndsAt > 0 ? packageSpec.slice(nameEndsAt + 1) : '';
      const aliasedWorkspaceProjectInfo: IWorkspaceProjectInfo | undefined =
        settings.workspaceProjects[aliasedPackageName];
      if (aliasedWorkspaceProjectInfo) {
        const relativePath: string = path.normalize(
          path.relative(
            workspaceProject.projectRelativeFolder,
            aliasedWorkspaceProjectInfo.projectRelativeFolder
          )
        );
        const newVersion: string = 'link:' + relativePath;
        dependencies[dependencyName] = newVersion;
      }
    }
  }
}

export const hooks: IPnpmfileHooks = {
  // Call the original pnpmfile (if it exists)
  afterAllResolved: (lockfile: IPnpmShrinkwrapYaml, context: IPnpmfileContext) => {
    context = init(context);
    return userPnpmfile?.hooks?.afterAllResolved
      ? userPnpmfile.hooks.afterAllResolved(lockfile, context)
      : lockfile;
  },

  // Rewrite workspace protocol to link protocol for non split workspace projects
  readPackage: (pkg: IPackageJson, context: IPnpmfileContext) => {
    context = init(context);
    const registryAliases: Set<string> = resolveOtherSubspaceCatalogReferences(pkg);
    rewriteRushProjectVersions(pkg.name, pkg.dependencies, registryAliases);
    rewriteRushProjectVersions(pkg.name, pkg.devDependencies);
    rewriteRushProjectVersions(pkg.name, pkg.optionalDependencies, registryAliases, false);
    return userPnpmfile?.hooks?.readPackage ? userPnpmfile.hooks.readPackage(pkg, context) : pkg;
  },

  // Call the original pnpmfile (if it exists)
  filterLog: userPnpmfile?.hooks?.filterLog
};
