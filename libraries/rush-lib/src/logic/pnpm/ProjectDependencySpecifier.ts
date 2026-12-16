// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import * as path from 'node:path';

import type { RushConfigurationProject } from '../../api/RushConfigurationProject';
import { DependencySpecifier, DependencySpecifierType } from '../DependencySpecifier';
import { getEffectivePnpmCatalogs } from './EffectivePnpmOptions';
import { tryResolvePnpmCatalogReference } from './PnpmCatalogReference';

export function getProjectDependencySpecifier(
  project: RushConfigurationProject,
  dependencyName: string,
  version: string
): DependencySpecifier {
  if (version.startsWith('catalog:')) {
    const resolvedVersion: string | undefined = tryResolvePnpmCatalogReference(
      dependencyName,
      version,
      getEffectivePnpmCatalogs(project.subspace, project.rushConfiguration)
    )?.resolvedVersion;
    if (resolvedVersion?.startsWith('workspace:')) {
      version = resolvedVersion;
    }
  }
  return DependencySpecifier.parseWithCache(dependencyName, version);
}

export function tryGetProjectDependency(
  project: RushConfigurationProject,
  dependencyName: string,
  version: string | undefined = project.packageJson.optionalDependencies?.[dependencyName] ??
    project.packageJson.dependencies?.[dependencyName] ??
    project.packageJson.devDependencies?.[dependencyName]
): RushConfigurationProject | undefined {
  if (version === undefined) {
    return undefined;
  }
  const dependencySpecifier: DependencySpecifier = getProjectDependencySpecifier(
    project,
    dependencyName,
    version
  );
  const workspacePath: string = dependencySpecifier.versionSpecifier;
  if (
    dependencySpecifier.specifierType === DependencySpecifierType.Workspace &&
    (workspacePath.startsWith('./') || workspacePath.startsWith('../'))
  ) {
    const baseFolder: string = version.startsWith('catalog:')
      ? project.subspace.getSubspaceTempFolderPath()
      : project.projectFolder;
    const targetPath: string = path.resolve(baseFolder, workspacePath);
    return project.rushConfiguration.projects.find(
      (candidate) => path.relative(candidate.projectFolder, targetPath) === ''
    );
  }

  return project.rushConfiguration.getProjectByName(
    dependencySpecifier.aliasTarget?.packageName ?? dependencyName
  );
}
