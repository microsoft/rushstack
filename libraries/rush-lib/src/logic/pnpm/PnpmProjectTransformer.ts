// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import { isPromise } from 'node:util/types';

import * as semver from 'semver';

import { FileSystem, type IPackageJson } from '@rushstack/node-core-library';

import type { RushConfiguration } from '../../api/RushConfiguration';
import type { RushConfigurationProject } from '../../api/RushConfigurationProject';
import type { Subspace } from '../../api/Subspace';
import { PackageJsonEditor } from '../../api/PackageJsonEditor';
import type { IPnpmfile, IPnpmfileContext, IPnpmfileHooks } from './IPnpmfile';
import { type IPnpmHookProcessOptions, PnpmfileConfiguration } from './PnpmfileConfiguration';
import { getPnpmfileShimName, type IPnpmInstallSettings } from './PnpmLinkExclusion';
import { loadPnpmfileAsync } from './loadPnpmfileAsync';

export type TransformPnpmProject = (project: RushConfigurationProject) => Promise<PackageJsonEditor>;

/** Transforms a manifest like PNPM's readPackage hooks. The result is synchronous when the hooks are. */
export type TransformPnpmManifest = (packageJson: IPackageJson) => IPackageJson | Promise<IPackageJson>;

function getUnsupportedUpdateConfigMessage(globalPnpmfilePath: string | undefined): string {
  return `The global pnpmfile "${globalPnpmfilePath}" defines an "updateConfig" hook, which Rush does not support.`;
}

/**
 * Applies the global pnpmfile and then the workspace's pnpmfile, in PNPM's order.
 * @returns undefined if PNPM ignores the pnpmfiles
 */
export async function createPnpmManifestTransformerAsync(
  rushConfiguration: RushConfiguration,
  subspace: Subspace,
  variant: string | undefined,
  { ignorePnpmfile, globalPnpmfile: globalFilename }: Omit<IPnpmInstallSettings, 'autoInstallPeers'>
): Promise<TransformPnpmManifest | undefined> {
  if (ignorePnpmfile) {
    // PNPM loads neither Rush's shims nor the pnpmfiles that they call.
    return undefined;
  }
  const pnpmfile: PnpmfileConfiguration = await PnpmfileConfiguration.initializeAsync(
    rushConfiguration,
    subspace,
    variant
  );
  // Like PNPM, skip a global pnpmfile that does not exist.
  const globalPnpmfile: IPnpmfile | undefined =
    globalFilename && (await FileSystem.existsAsync(globalFilename))
      ? await loadPnpmfileAsync(globalFilename, rushConfiguration.packageManagerToolVersion)
      : undefined;
  const readPackage: IPnpmfileHooks['readPackage'] = globalPnpmfile?.hooks?.readPackage;
  const context: IPnpmfileContext = {
    // eslint-disable-next-line no-console
    log: (message) => console.log(message)
  };
  const applyWorkspacePnpmfile = (packageJson: IPackageJson): IPackageJson | Promise<IPackageJson> => {
    const result: IPackageJson | Promise<IPackageJson> = pnpmfile.transform(packageJson);
    return isPromise(result) ? result.then((resolved) => resolved ?? packageJson) : (result ?? packageJson);
  };

  return (packageJson) => {
    const globalResult: IPackageJson | PromiseLike<IPackageJson> | undefined = readPackage?.(
      packageJson,
      context
    );
    // Like PNPM's await, accept any thenable.
    return typeof (globalResult as Partial<PromiseLike<IPackageJson>> | undefined)?.then === 'function'
      ? Promise.resolve(globalResult).then((resolved) => applyWorkspacePnpmfile(resolved ?? packageJson))
      : applyWorkspacePnpmfile((globalResult as IPackageJson | undefined) ?? packageJson);
  };
}

/**
 * Like {@link createPnpmManifestTransformerAsync}, but runs a user's pnpmfiles the way PNPM does: in one process
 * that keeps them loaded, with PNPM's working directory and environment.
 * @param getHookProcessAsync - Only called if a user's pnpmfile runs.
 * @param abortSignal - Stops that process, even while it loads the hooks.
 * @returns undefined if PNPM ignores the pnpmfiles
 */
export async function startPnpmManifestTransformerAsync(
  rushConfiguration: RushConfiguration,
  subspace: Subspace,
  variant: string | undefined,
  installSettings: Omit<IPnpmInstallSettings, 'autoInstallPeers'>,
  getHookProcessAsync: () => Promise<IPnpmHookProcessOptions>,
  abortSignal: AbortSignal
): Promise<TransformPnpmManifest | undefined> {
  const { ignorePnpmfile, globalPnpmfile: globalFilename } = installSettings;
  if (ignorePnpmfile) {
    return undefined;
  }
  // Like PNPM, skip a global pnpmfile that does not exist.
  const globalPnpmfilePath: string | undefined =
    globalFilename && (await FileSystem.existsAsync(globalFilename)) ? globalFilename : undefined;
  if (!globalPnpmfilePath && !(await FileSystem.existsAsync(subspace.getPnpmfilePath(variant)))) {
    // Rush's own shim needs no environment.
    return await createPnpmManifestTransformerAsync(rushConfiguration, subspace, variant, installSettings);
  }
  const pnpmfile: PnpmfileConfiguration = await PnpmfileConfiguration.initializeAsync(
    rushConfiguration,
    subspace,
    variant
  );
  const { worker, updateConfig } = await pnpmfile.startTransformWorkerAsync(
    globalPnpmfilePath,
    await getHookProcessAsync(),
    abortSignal
  );
  if (updateConfig && semver.gte(rushConfiguration.packageManagerToolVersion, '10.8.0')) {
    worker.dispose();
    throw new Error(getUnsupportedUpdateConfigMessage(globalPnpmfilePath));
  }
  return (packageJson) => worker.transformAsync(packageJson);
}

/**
 * Apply the workspace's pnpmfiles once per project, before selecting overrides or comparing importers.
 * @param hookProcess - The environment and working directory that PNPM runs the hooks with. If specified, the
 * pnpmfiles run in a new process, which can also load replaced configuration dependencies.
 */
export async function createPnpmProjectTransformerAsync(
  rushConfiguration: RushConfiguration,
  subspace: Subspace,
  variant: string | undefined,
  installSettings: Omit<IPnpmInstallSettings, 'autoInstallPeers'>,
  hookProcess?: IPnpmHookProcessOptions
): Promise<TransformPnpmProject> {
  const { ignorePnpmfile, globalPnpmfile: globalFilename } = installSettings;
  // Before version 10.13, PNPM skips a global pnpmfile that does not exist.
  const globalPnpmfilePath: string | undefined =
    !ignorePnpmfile && globalFilename && (await FileSystem.existsAsync(globalFilename))
      ? globalFilename
      : undefined;
  const pnpmVersion: string = rushConfiguration.packageManagerToolVersion;
  if (
    hookProcess &&
    !ignorePnpmfile &&
    globalFilename &&
    !globalPnpmfilePath &&
    semver.gte(pnpmVersion, '10.13.0') &&
    // Rush writes its own shims before it checks the projects.
    !getPnpmfileShimName(globalFilename, subspace.getSubspaceTempFolderPath())
  ) {
    throw new Error(
      `PNPM ${pnpmVersion} cannot load the global pnpmfile "${globalFilename}" because it does not exist.`
    );
  }
  // Rush's own shim needs no environment, but a user's pnpmfile can read it.
  if (
    hookProcess &&
    !ignorePnpmfile &&
    (globalPnpmfilePath || (await FileSystem.existsAsync(subspace.getPnpmfilePath(variant))))
  ) {
    const pnpmfile: PnpmfileConfiguration = await PnpmfileConfiguration.initializeAsync(
      rushConfiguration,
      subspace,
      variant
    );
    const projects: readonly RushConfigurationProject[] = subspace.getProjects();
    const { packages: transformed, updateConfig } = await pnpmfile.transformInWorkerAsync(
      projects.map((project) => project.packageJsonEditor.saveToObject()),
      globalPnpmfilePath,
      hookProcess
    );
    if (updateConfig && semver.gte(pnpmVersion, '10.8.0')) {
      // Since PNPM 10.8, this hook runs after Rush checks the settings, so it could change how PNPM writes the
      // lockfile.
      throw new Error(getUnsupportedUpdateConfigMessage(globalPnpmfilePath));
    }
    const byProject: Map<RushConfigurationProject, IPackageJson> = new Map(
      projects.map((project, index) => [project, transformed[index]])
    );
    return async (project) =>
      PackageJsonEditor.fromObject(byProject.get(project)!, project.packageJsonEditor.filePath);
  }
  const transform: TransformPnpmManifest | undefined = await createPnpmManifestTransformerAsync(
    rushConfiguration,
    subspace,
    variant,
    installSettings
  );
  if (!transform) {
    return async (project) => project.packageJsonEditor;
  }

  return async (project) =>
    PackageJsonEditor.fromObject(
      await transform(project.packageJsonEditor.saveToObject()),
      project.packageJsonEditor.filePath
    );
}
