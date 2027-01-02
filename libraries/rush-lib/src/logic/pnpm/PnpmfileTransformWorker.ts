// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import * as semver from 'semver';

import type { IPackageJson } from '@rushstack/node-core-library';

import type { IPnpmfile, IPnpmfileContext, IPnpmfileShimSettings } from './IPnpmfile';
import type { IPnpmfileTransformResult } from './PnpmfileConfiguration';
import { hooks } from './PnpmfileShim';
import { loadPnpmfileAsync } from './loadPnpmfileAsync';

export interface IPnpmfileTransformInput {
  packages: IPackageJson[];
  globalPnpmfilePath: string | undefined;
  /** PNPM's version, which determines how PNPM loads the global pnpmfile. */
  pnpmVersion: string;
  pnpmfileShimSettings: IPnpmfileShimSettings | undefined;
}

export interface IPnpmfileTransformError {
  message: string;
  stack?: string;
  code?: unknown;
  requireStack?: unknown;
}

export type PnpmfileTransformOutput = IPnpmfileTransformResult | { error: IPnpmfileTransformError };

async function transformAsync({
  packages,
  globalPnpmfilePath,
  pnpmVersion,
  pnpmfileShimSettings
}: IPnpmfileTransformInput): Promise<IPnpmfileTransformResult> {
  const globalFile: IPnpmfile | undefined = globalPnpmfilePath
    ? await loadPnpmfileAsync(globalPnpmfilePath, pnpmVersion)
    : undefined;
  // Rush's shims don't forward "updateConfig", so only the global pnpmfile can define one for PNPM.
  const updateConfig: boolean =
    (globalFile?.hooks as Record<string, unknown> | undefined)?.updateConfig !== undefined;
  if (updateConfig && semver.gte(pnpmVersion, '10.8.0')) {
    // PNPM runs readPackage after this hook, which Rush rejects. Don't let a readPackage error hide it.
    return { packages, updateConfig };
  }
  const context: IPnpmfileContext = { log: () => {}, pnpmfileShimSettings };
  for (const [index, pkg] of packages.entries()) {
    const transformed: IPackageJson =
      (await globalFile?.hooks?.readPackage?.(pkg, {
        log: (message) => process.stdout.write(`${message}\n`)
      })) ?? pkg;
    packages[index] = (await hooks.readPackage!(transformed, context)) ?? transformed;
  }
  return { packages, updateConfig };
}

// Keep listening so that the IPC channel keeps this process alive until the parent receives the result.
process.on('message', (input: IPnpmfileTransformInput) => {
  transformAsync(input).then(
    (result) => process.send!(result satisfies PnpmfileTransformOutput),
    (error: unknown) => {
      // A serialized Error drops Node's code and requireStack, which identify a missing module.
      const { message, stack, code, requireStack } =
        error instanceof Error
          ? (error as Error & { code?: unknown; requireStack?: unknown })
          : { message: String(error), stack: undefined, code: undefined, requireStack: undefined };
      process.send!({ error: { message, stack, code, requireStack } } satisfies PnpmfileTransformOutput);
    }
  );
});
