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
import { createHooks } from './PnpmfileShim';
import {
  pnpmfileShimFilename,
  pnpmfileTransformWorkerFilename,
  scriptsFolderPath
} from '../../utilities/PathConstants';
import type {
  IPnpmfileTransformInput,
  IPnpmfileTransformRequest,
  PnpmfileTransformOutput,
  PnpmfileTransformSettings
} from './PnpmfileTransformWorker';
import type { IPnpmfileContext, IPnpmfileHooks, IPnpmfileShimSettings } from './IPnpmfile';
import type { Subspace } from '../../api/Subspace';

export interface IPnpmHookProcessOptions {
  env: NodeJS.ProcessEnv;
  cwd: string;
}

// Declared here because rush-sdk's typings include this module but not the worker script.
export interface IPnpmfileTransformResult {
  packages: IPackageJson[];
  /** Whether the global pnpmfile, which PNPM loads directly, defines an "updateConfig" hook. */
  updateConfig: boolean;
}

/** A process that keeps the pnpmfiles loaded, like PNPM, to apply them to many manifests. */
export interface IPnpmfileTransformWorker {
  /** Applies the global pnpmfile and then the workspace's pnpmfile. Manifests can be transformed concurrently. */
  transformAsync(packageJson: IPackageJson): Promise<IPackageJson>;
  /** Stops the process. Pending and later transforms fail. */
  dispose(): void;
}

interface IPendingResponse {
  resolve: (output: PnpmfileTransformOutput) => void;
  reject: (error: Error) => void;
}

class PnpmfileTransformProcess implements IPnpmfileTransformWorker {
  readonly #child: ChildProcess;
  readonly #responses: Map<number, IPendingResponse> = new Map();
  // The settings include every project's version, so they are sent once.
  #unsentSettings: PnpmfileTransformSettings | undefined;
  #nextId: number = 0;
  #error: Error | undefined;

  public constructor(settings: PnpmfileTransformSettings, hookProcess: IPnpmHookProcessOptions | undefined) {
    this.#unsentSettings = settings;
    this.#child = fork(path.join(scriptsFolderPath, pnpmfileTransformWorkerFilename), [], {
      cwd: hookProcess?.cwd,
      env: hookProcess?.env ?? process.env,
      execArgv: [],
      serialization: 'advanced',
      stdio: ['ignore', 'inherit', 'inherit', 'ipc']
    });
    this.#child.on('message', (output: PnpmfileTransformOutput) => {
      const response: IPendingResponse | undefined = this.#responses.get(output.id);
      this.#responses.delete(output.id);
      response?.resolve(output);
    });
    this.#child.on('error', (error: Error) => this.#stop(error));
    this.#child.on('exit', (code, signal) =>
      this.#stop(
        new Error(
          `The PNPM hook process exited without a result (${signal ? `signal ${signal}` : `code ${code}`}).`
        )
      )
    );
  }

  /** Sends the packages in one message, and waits for its result. */
  public async runAsync(packages: IPackageJson[]): Promise<IPnpmfileTransformResult> {
    const output: PnpmfileTransformOutput = await new Promise((resolve, reject) => {
      if (this.#error) {
        reject(this.#error);
        return;
      }
      const id: number = this.#nextId++;
      this.#responses.set(id, { resolve, reject });
      const settings: PnpmfileTransformSettings | undefined = this.#unsentSettings;
      this.#unsentSettings = undefined;
      this.#child.send({ id, packages, settings } satisfies IPnpmfileTransformRequest);
    });
    if ('error' in output) {
      const { message, stack, ...details } = output.error;
      const error: Error = Object.assign(new Error(message), details);
      if (stack) {
        error.stack = stack;
      }
      throw error;
    }
    return { packages: output.packages, updateConfig: output.updateConfig };
  }

  public async transformAsync(packageJson: IPackageJson): Promise<IPackageJson> {
    const {
      packages: [transformed]
    } = await this.runAsync([packageJson]);
    return transformed;
  }

  public dispose(): void {
    this.#stop(new Error('The PNPM hook process was stopped.'));
  }

  #stop(error: Error): void {
    if (this.#error) {
      return;
    }
    this.#error = error;
    for (const { reject } of this.#responses.values()) {
      reject(error);
    }
    this.#responses.clear();
    // The hook can intercept SIGTERM and keep the worker's IPC channel open.
    this.#child.kill('SIGKILL');
  }
}

/**
 * Loads PNPM's pnpmfile.js configuration, and invokes it to preprocess package.json files,
 * optionally utilizing a pnpmfile shim to inject preferred versions.
 */
export class PnpmfileConfiguration {
  readonly #hooks: IPnpmfileHooks = createHooks();
  readonly #context: IPnpmfileContext;
  readonly #pnpmVersion: string;

  private constructor(context: IPnpmfileContext, pnpmVersion: string) {
    this.#context = context;
    this.#pnpmVersion = pnpmVersion;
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

    return new PnpmfileConfiguration(context, rushConfiguration.packageManagerToolVersion);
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
    return this.#hooks.readPackage?.(packageJson, this.#context) ?? packageJson;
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
    return await runTransformWorkerAsync(
      {
        packages,
        globalPnpmfilePath,
        pnpmVersion: this.#pnpmVersion,
        pnpmfileShimSettings: this.#context.pnpmfileShimSettings
      },
      hookProcess
    );
  }

  /**
   * Loads a global pnpmfile the way PNPM does, in a new process with the hook environment.
   * @returns Whether it defines an "updateConfig" hook. A load error has the code and require stack from Node.
   */
  public static async definesUpdateConfigHookAsync(
    globalPnpmfilePath: string,
    pnpmVersion: string,
    hookProcess: IPnpmHookProcessOptions
  ): Promise<boolean> {
    const { updateConfig } = await runTransformWorkerAsync(
      { packages: [], globalPnpmfilePath, pnpmVersion, pnpmfileShimSettings: undefined },
      hookProcess
    );
    return updateConfig;
  }

  /**
   * Starts one process that applies the pnpmfiles like {@link PnpmfileConfiguration.transformInWorkerAsync},
   * and keeps them loaded for later manifests, like PNPM.
   * @param abortSignal - Stops the process, even while it loads the global pnpmfile.
   * @returns The process, after it loaded the global pnpmfile, and whether that defines an "updateConfig" hook.
   * The caller must dispose the process.
   */
  public async startTransformWorkerAsync(
    globalPnpmfilePath: string | undefined,
    hookProcess: IPnpmHookProcessOptions,
    abortSignal?: AbortSignal
  ): Promise<{ worker: IPnpmfileTransformWorker; updateConfig: boolean }> {
    abortSignal?.throwIfAborted();
    const worker: PnpmfileTransformProcess = new PnpmfileTransformProcess(
      {
        globalPnpmfilePath,
        pnpmVersion: this.#pnpmVersion,
        pnpmfileShimSettings: this.#context.pnpmfileShimSettings
      },
      hookProcess
    );
    abortSignal?.addEventListener('abort', () => worker.dispose(), { once: true });
    try {
      const { updateConfig } = await worker.runAsync([]);
      return { worker, updateConfig };
    } catch (error) {
      worker.dispose();
      throw error;
    }
  }
}

async function runTransformWorkerAsync(
  { packages, ...settings }: IPnpmfileTransformInput,
  hookProcess: IPnpmHookProcessOptions | undefined
): Promise<IPnpmfileTransformResult> {
  const worker: PnpmfileTransformProcess = new PnpmfileTransformProcess(settings, hookProcess);
  try {
    return await worker.runAsync(packages);
  } finally {
    worker.dispose();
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
