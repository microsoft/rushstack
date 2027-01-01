// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import * as semver from 'semver';

import type { IInstallManagerOptions } from '../base/BaseInstallManagerTypes';
import { DependencyType, type PackageJsonEditor } from '../../api/PackageJsonEditor';
import type { RushConfiguration } from '../../api/RushConfiguration';
import type { RushConfigurationProject } from '../../api/RushConfigurationProject';
import type { Subspace } from '../../api/Subspace';
import type { PnpmShrinkwrapFile } from '../pnpm/PnpmShrinkwrapFile';
import type { PnpmCatalogs } from '../pnpm/EffectivePnpmOptions';
import { tryGetPnpmCatalogVersion, tryParsePnpmCatalogName } from '../pnpm/PnpmCatalogReference';
import { tryGetProjectDependency } from '../pnpm/ProjectDependencySpecifier';
import { SubspacePnpmfileConfiguration } from '../pnpm/SubspacePnpmfileConfiguration';

interface ICatalogEntryReference {
  catalogName: string;
  name: string;
}

/**
 * Returns the dependencies that the lockfile resolved from a catalog for a project.
 */
function getLockfileCatalogReferences(
  shrinkwrapFile: PnpmShrinkwrapFile,
  subspace: Subspace,
  project: RushConfigurationProject
): ICatalogEntryReference[] {
  const importerKey: string = shrinkwrapFile.getImporterKeyByPath(
    subspace.getSubspaceTempFolderPath(),
    project.projectFolder
  );
  const references: ICatalogEntryReference[] = [];
  for (const [name, specifier] of Object.entries(shrinkwrapFile.getImporter(importerKey)?.specifiers ?? {})) {
    const catalogName: string | undefined = tryParsePnpmCatalogName(specifier);
    if (catalogName !== undefined) {
      references.push({ catalogName, name });
    }
  }
  return references;
}

/**
 * Rush projects are outside the PNPM workspace root, so before PNPM 12, a filtered PNPM install only
 * resolves the selected projects. It doesn't update the other projects that use a changed catalog entry
 * or the injected dependencies of the other projects, and PNPM before 11.28.6 also removes the lockfile
 * catalog entries that only the other projects use. PNPM 12 updates them. Like PNPM 11, prereleases of
 * PNPM 12 are checked, which can only refuse an update unnecessarily.
 */
export function validateFilteredPnpmUpdate(
  rushConfiguration: RushConfiguration,
  options: Pick<IInstallManagerOptions, 'pnpmFilterArgumentValues' | 'selectedProjects' | 'variant'>,
  subspace: Subspace,
  shrinkwrapFile: PnpmShrinkwrapFile | undefined,
  editors: ReadonlyMap<RushConfigurationProject, PackageJsonEditor> | undefined,
  catalogs: PnpmCatalogs | undefined,
  catalogsChanged: boolean,
  injectedInputsChanged: boolean
): void {
  const { pnpmFilterArgumentValues, selectedProjects, variant } = options;
  const pnpmVersion: string = rushConfiguration.packageManagerToolVersion;
  if (
    !rushConfiguration.isPnpm ||
    !shrinkwrapFile ||
    !pnpmFilterArgumentValues.length ||
    semver.gte(pnpmVersion, '12.0.0')
  ) {
    return;
  }

  const variantParameter: string = variant ? ` --variant ${variant}` : '';
  const advice: string =
    `Run "rush update --subspace ${subspace.subspaceName}${variantParameter}", or run ` +
    `"rush update${variantParameter}" without selecting projects.`;
  if (
    !editors &&
    (catalogs || catalogsChanged) &&
    subspace.getProjects().some((project) => !selectedProjects.has(project))
  ) {
    throw new Error(
      'Rush cannot check catalog references for a filtered update until PNPM installs the configuration ' +
        `dependencies that the pnpmfiles can load. ${advice}`
    );
  }
  // Like pushConfigurationArgs(), which passes the "autoInstallPeers" setting of pnpm-config.json. If only
  // .npmrc enables "auto-install-peers", PNPM decides, and ignoring the peer dependencies of the selected
  // projects can only refuse an update unnecessarily.
  const autoInstallPeers: boolean = rushConfiguration.pnpmOptions.autoInstallPeers === true;
  const selectedEntries: Set<string> = new Set();
  const unselectedReferences: (ICatalogEntryReference & {
    project: RushConfigurationProject;
    isInLockfile: boolean;
  })[] = [];
  // Only the post-hook manifests describe which catalog references PNPM resolves.
  for (const [project, editor] of editors ?? []) {
    const isSelected: boolean = selectedProjects.has(project);
    const { dependencyList, devDependencyList } = editor;
    // Like PNPM, a regular or optional dependency replaces a dev dependency on the same package. With
    // "auto-install-peers", PNPM installs a peer dependency like a regular dependency, unless the project
    // also has another kind of dependency on that package.
    const specifiers: Map<string, string> = new Map();
    for (const { name, version, dependencyType } of [...devDependencyList, ...dependencyList]) {
      if (dependencyType !== DependencyType.Peer) {
        specifiers.set(name, version);
      }
    }
    for (const { name, version, dependencyType } of dependencyList) {
      if (autoInstallPeers && dependencyType === DependencyType.Peer && !specifiers.has(name)) {
        specifiers.set(name, version);
      }
    }
    for (const [name, version] of specifiers) {
      const catalogName: string | undefined = tryParsePnpmCatalogName(version);
      if (catalogName === undefined) {
        continue;
      } else if (isSelected) {
        selectedEntries.add(`${catalogName}\0${name}`);
      } else {
        unselectedReferences.push({ project, catalogName, name, isInLockfile: false });
      }
    }
    if (!isSelected) {
      // PNPM 11.28.6 and newer keep the catalog entries that the lockfile uses for unselected projects.
      for (const reference of getLockfileCatalogReferences(shrinkwrapFile, subspace, project)) {
        unselectedReferences.push({ project, ...reference, isInLockfile: true });
      }
    }
  }

  const dropsEntries: boolean = semver.lt(pnpmVersion, '11.28.6');
  for (const { project, catalogName, name, isInLockfile } of unselectedReferences) {
    const recordedSpecifier: string | undefined = shrinkwrapFile.tryGetCatalogSpecifier(catalogName, name);
    if (recordedSpecifier === undefined) {
      // Like hasOutdatedCatalogs(), ignore the entries that PNPM didn't record, such as overridden ones.
      // A filtered update with PNPM before 11.28.6 removed the entries that only unselected projects use.
      // PNPM doesn't always add them again, even for a full update, so only refuse if they could be outdated.
      // Repo state only has a hash of all catalogs, so any catalog change counts, even a reordering.
      if (!isInLockfile || !catalogsChanged) {
        continue;
      }
      throw new Error(
        `The PNPM catalogs changed, and project "${project.packageName}", which uses the "${name}" entry ` +
          `of the "${catalogName}" PNPM catalog, is not selected. The lockfile doesn't record that entry, so ` +
          `with PNPM ${pnpmVersion}, a filtered "rush update" could leave that project out of date. ${advice} ` +
          'If later catalog changes still stop filtered updates, run ' +
          `"rush update --full --subspace ${subspace.subspaceName}${variantParameter}", which records that ` +
          'entry again but also upgrades the other dependencies of the subspace.'
      );
    }

    if (recordedSpecifier !== tryGetPnpmCatalogVersion(catalogs, catalogName, name)) {
      throw new Error(
        `The "${name}" entry of the "${catalogName}" PNPM catalog changed, but project ` +
          `"${project.packageName}", which uses it, is not selected. With PNPM ${pnpmVersion}, a filtered ` +
          `"rush update" would leave that project out of date. ${advice}`
      );
    }
    if (dropsEntries && !selectedEntries.has(`${catalogName}\0${name}`)) {
      throw new Error(
        `Project "${project.packageName}" uses the "${name}" entry of the "${catalogName}" PNPM catalog ` +
          `but is not selected. With PNPM ${pnpmVersion}, a filtered "rush update" would remove that entry ` +
          `from the lockfile. ${advice}`
      );
    }
  }

  if (!injectedInputsChanged) {
    return;
  }

  // Repo state records one hash for all injected dependencies of the subspace, so it doesn't show which
  // projects they affect. Like getPackageJsonInjectedDependenciesHash(), only count workspace projects.
  const { subspaceProjects } = SubspacePnpmfileConfiguration.getSubspacePnpmfileShimSettings(
    rushConfiguration,
    subspace,
    variant
  );
  for (const project of subspace.getProjects()) {
    if (selectedProjects.has(project)) {
      continue;
    }
    for (const dependencyName of subspaceProjects[project.packageName]?.injectedDependencies ?? []) {
      const dependencyProject: RushConfigurationProject | undefined = tryGetProjectDependency(
        project,
        dependencyName
      );
      if (dependencyProject && project.dependencyProjects.has(dependencyProject)) {
        throw new Error(
          `The package manifests or catalogs of injected dependencies changed, but project ` +
            `"${project.packageName}", which has injected dependencies, is not selected. With PNPM ` +
            `${pnpmVersion}, a filtered "rush update" would leave its injected dependencies out of date. ` +
            advice
        );
      }
    }
  }
}
