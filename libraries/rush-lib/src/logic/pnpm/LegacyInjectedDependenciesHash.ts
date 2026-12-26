// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import * as crypto from 'node:crypto';

import type { IPackageJson } from '@rushstack/node-core-library';

import type { RushConfiguration } from '../../api/RushConfiguration';
import type { RushConfigurationProject } from '../../api/RushConfigurationProject';
import type { Subspace } from '../../api/Subspace';
import type { ISubspacePnpmfileShimSettings } from './IPnpmfile';
import { SubspacePnpmfileConfiguration } from './SubspacePnpmfileConfiguration';
import { tryGetProjectDependency } from './ProjectDependencySpecifier';

/**
 * Reproduce the pre-5.183.0 fingerprint, not the current catalog-aware normalization.
 * A historical match is required before permitting a metadata-only migration.
 */
export function getLegacyInjectedDependenciesHash(
  configuration: RushConfiguration,
  subspace: Subspace,
  variant?: string
): string | undefined {
  const settings: ISubspacePnpmfileShimSettings =
    SubspacePnpmfileConfiguration.getSubspacePnpmfileShimSettings(configuration, subspace, variant);
  const queue: RushConfigurationProject[] = [];
  for (const project of subspace.getProjects()) {
    const injected: ReadonlySet<string> = new Set(
      settings.subspaceProjects[project.packageName]?.injectedDependencies
    );
    const roots: RushConfigurationProject[] = [...project.dependencyProjects].filter((dependency) =>
      injected.has(dependency.packageName)
    );
    for (const dependencyName of injected) {
      const version: string | undefined =
        project.packageJson.optionalDependencies?.[dependencyName] ??
        project.packageJson.dependencies?.[dependencyName] ??
        project.packageJson.devDependencies?.[dependencyName];
      if (version?.startsWith('catalog:')) {
        return undefined;
      }
      const target: RushConfigurationProject | undefined = tryGetProjectDependency(
        project,
        dependencyName,
        version
      );
      if (target && (target.packageName !== dependencyName || !roots.includes(target))) {
        return undefined;
      }
    }
    queue.push(...roots);
  }
  if (queue.length === 0) {
    return undefined;
  }
  const manifests: Array<Partial<IPackageJson>> = [];
  while (queue.length > 0) {
    const project: RushConfigurationProject = queue.pop()!;
    const {
      name,
      bin,
      dependencies,
      optionalDependencies,
      dependenciesMeta,
      peerDependenciesMeta,
      resolutions
    } = project.packageJson;
    let peers: Record<string, string> | undefined = project.packageJson.peerDependencies;
    if (
      [dependencies, optionalDependencies, project.packageJson.devDependencies, peers].some((entries) =>
        Object.values(entries ?? {}).some((version) => version.startsWith('catalog:'))
      )
    ) {
      return undefined;
    }
    if (peers) {
      peers = { ...peers };
      for (const dependencyName of Object.keys(peers)) {
        if (configuration.projectsByName.has(dependencyName)) {
          if (
            tryGetProjectDependency(project, dependencyName, peers[dependencyName])?.packageName !==
            dependencyName
          ) {
            return undefined;
          }
          peers[dependencyName] = 'workspace:*';
        }
      }
    }
    manifests.push({
      name,
      bin,
      dependencies,
      peerDependencies: peers,
      optionalDependencies,
      dependenciesMeta,
      peerDependenciesMeta,
      resolutions
    });
    queue.push(...project.dependencyProjects);
  }
  const collator: Intl.Collator = new Intl.Collator('en');
  manifests.sort((a, b) => collator.compare(a.name!, b.name!));
  const hash: crypto.Hash = crypto.createHash('sha1');
  for (const manifest of manifests) {
    hash.update(JSON.stringify(manifest));
  }
  return hash.digest('hex');
}
