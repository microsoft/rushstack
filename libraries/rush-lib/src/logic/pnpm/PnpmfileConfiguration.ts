// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import { type ChildProcess, fork } from 'node:child_process';
import * as path from 'node:path';

import * as semver from 'semver';

import { FileSystem, Import, type IPackageJson, JsonFile, MapExtensions } from '@rushstack/node-core-library';

import type { PnpmPackageManager } from '../../api/packageManager/PnpmPackageManager';
import type { RushConfiguration } from '../../api/RushConfiguration';
import type { CommonVersionsConfiguration } from '../../api/CommonVersionsConfiguration';
import type { PnpmOptionsConfiguration } from './PnpmOptionsConfiguration';
import * as pnpmfile from './PnpmfileShim';
import {
  pnpmfileShimFilename,
  pnpmfileTransformWorkerFilename,
  scriptsFolderPath
} from '../../utilities/PathConstants';
import type {
  IPnpmfileTransformInput,
  IPnpmfileTransformResult,
  PnpmfileTransformOutput
} from './PnpmfileTransformWorker';
import type { IPnpmfileContext, IPnpmfileShimSettings } from './IPnpmfile';
import type { Subspace } from '../../api/Subspace';

export interface IPnpmHookProcessOptions {
  env: NodeJS.ProcessEnv;
  cwd: string;
}

/**
 * Loads PNPM's pnpmfile.js configuration, and invokes it to preprocess package.json files,
 * optionally utilizing a pnpmfile shim to inject preferred versions.
 */
export class PnpmfileConfiguration {
  #context: IPnpmfileContext | undefined;

  private constructor(context: IPnpmfileContext) {
    pnpmfile.reset();
    this.#context = context;
  }

  public static async initializeAsync(
    rushConfiguration: RushConfiguration,
    subspace: Subspace,
    variant: string | undefined
  ): Promise<PnpmfileConfiguration> {
    if (rushConfiguration.packageManager !== 'pnpm') {
      throw new Error(
        `PnpmfileConfiguration cannot be used with package manager "${rushConfiguration.packageManager}"`
      );
    }

    // Set the context to swallow log output and store our settings
    const context: IPnpmfileContext = {
      log: (message: string) => {},
      pnpmfileShimSettings: await _getPnpmfileShimSettingsAsync(rushConfiguration, subspace, variant)
    };

    return new PnpmfileConfiguration(context);
  }

  public static async writeCommonTempPnpmfileShimAsync(
    rushConfiguration: RushConfiguration,
    targetDir: string,
    subspace: Subspace,
    variant: string | undefined
  ): Promise<void> {
    if (rushConfiguration.packageManager !== 'pnpm') {
      throw new Error(
        `PnpmfileConfiguration cannot be used with package manager "${rushConfiguration.packageManager}"`
      );
    }

    const pnpmfilePath: string = path.join(
      targetDir,
      (rushConfiguration.packageManagerWrapper as PnpmPackageManager).pnpmfileFilename
    );

    // Write the shim itself
    await FileSystem.copyFileAsync({
      sourcePath: `${scriptsFolderPath}/${pnpmfileShimFilename}`,
      destinationPath: pnpmfilePath
    });

    const pnpmfileShimSettings: IPnpmfileShimSettings = await _getPnpmfileShimSettingsAsync(
      rushConfiguration,
      subspace,
      variant
    );

    // Write the settings file used by the shim
    await JsonFile.saveAsync(pnpmfileShimSettings, path.join(targetDir, 'pnpmfileSettings.json'), {
      ensureFolderExists: true
    });
  }

  /**
   * Transform a package.json file using the pnpmfile.js hook.
   * @returns the transformed object, or the original input if pnpmfile.js was not found.
   */
  public transform(packageJson: IPackageJson): IPackageJson | Promise<IPackageJson> {
    if (!pnpmfile.hooks?.readPackage || !this.#context) {
      return packageJson;
    } else {
      return pnpmfile.hooks.readPackage(packageJson, this.#context);
    }
  }

  /**
   * PNPM can retarget .pnpm-config symlinks. Even deleting require.cache leaves Node's old resolutions.
   * Unlike a Worker's copy of process.env, a child process keeps the platform's environment semantics
   * (such as case-insensitive names on Windows), as when PNPM runs the hook.
   * @param hookProcess - The environment and working directory that PNPM runs the hook with.
   */
  public async transformInWorkerAsync(
    packages: IPackageJson[],
    globalPnpmfilePath: string | undefined,
    hookProcess?: IPnpmHookProcessOptions
  ): Promise<IPnpmfileTransformResult> {
    const input: IPnpmfileTransformInput = {
      packages,
      globalPnpmfilePath,
      pnpmfileShimSettings: this.#context?.pnpmfileShimSettings
    };
    const child: ChildProcess = fork(path.join(scriptsFolderPath, pnpmfileTransformWorkerFilename), [], {
      cwd: hookProcess?.cwd,
      env: hookProcess?.env ?? process.env,
      execArgv: [],
      serialization: 'advanced',
      stdio: ['ignore', 'inherit', 'inherit', 'ipc']
    });
    try {
      const output: PnpmfileTransformOutput = await new Promise((resolve, reject) => {
        child.once('message', resolve);
        child.once('error', reject);
        child.once('exit', (code) =>
          reject(new Error(`The PNPM hook process exited without a result (code ${code}).`))
        );
        child.send(input);
      });
      if ('error' in output) {
        const { message, stack, ...details } = output.error;
        const error: Error = Object.assign(new Error(message), details);
        if (stack) {
          error.stack = stack;
        }
        throw error;
      }
      return output;
    } finally {
      child.kill();
    }
  }
}

async function _getPnpmfileShimSettingsAsync(
  rushConfiguration: RushConfiguration,
  subspace: Subspace,
  variant: string | undefined
): Promise<IPnpmfileShimSettings> {
  let allPreferredVersions: { [dependencyName: string]: string } = {};
  let allowedAlternativeVersions: { [dependencyName: string]: readonly string[] } = {};
  const workspaceVersions: Record<string, string> = {};

  // Only workspaces shims in the common versions using pnpmfile
  if ((rushConfiguration.packageManagerOptions as PnpmOptionsConfiguration).useWorkspaces) {
    const commonVersionsConfiguration: CommonVersionsConfiguration = subspace.getCommonVersions(variant);
    const preferredVersions: Map<string, string> = new Map();
    MapExtensions.mergeFromMap(
      preferredVersions,
      rushConfiguration.getImplicitlyPreferredVersions(subspace, variant)
    );
    for (const [name, version] of commonVersionsConfiguration.getAllPreferredVersions()) {
      // Use the most restrictive version range available. semver.subset() throws for specifiers that
      // aren't ranges (e.g. "npm:" aliases or git URLs); in that case the explicitly preferred version wins.
      const implicitlyPreferredVersion: string | undefined = preferredVersions.get(name);
      if (
        implicitlyPreferredVersion === undefined ||
        !semver.validRange(version) ||
        !semver.validRange(implicitlyPreferredVersion) ||
        semver.subset(version, implicitlyPreferredVersion)
      ) {
        preferredVersions.set(name, version);
      }
    }
    allPreferredVersions = MapExtensions.toObject(preferredVersions);
    allowedAlternativeVersions = MapExtensions.toObject(
      commonVersionsConfiguration.allowedAlternativeVersions
    );

    for (const project of rushConfiguration.projects) {
      workspaceVersions[project.packageName] = project.packageJson.version;
    }
  }

  const settings: IPnpmfileShimSettings = {
    allPreferredVersions,
    allowedAlternativeVersions,
    workspaceVersions,
    semverPath: Import.resolveModule({ modulePath: 'semver', baseFolderPath: __dirname })
  };

  // Use the provided path if available. Otherwise, use the default path.
  const userPnpmfilePath: string | undefined = subspace.getPnpmfilePath(variant);
  if (userPnpmfilePath && FileSystem.exists(userPnpmfilePath)) {
    settings.userPnpmfilePath = userPnpmfilePath;
  }

  return settings;
}
