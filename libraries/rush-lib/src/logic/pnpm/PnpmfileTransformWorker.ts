// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import type { IPackageJson } from '@rushstack/node-core-library';

import type { IPnpmfile, IPnpmfileContext, IPnpmfileShimSettings } from './IPnpmfile';
import { hooks } from './PnpmfileShim';

export interface IPnpmfileTransformInput {
  packages: IPackageJson[];
  globalPnpmfilePath: string | undefined;
  pnpmfileShimSettings: IPnpmfileShimSettings | undefined;
}

export interface IPnpmfileTransformError {
  message: string;
  stack?: string;
  code?: unknown;
  requireStack?: unknown;
}

export interface IPnpmfileTransformResult {
  packages: IPackageJson[];
  /** Whether the global pnpmfile, which PNPM loads directly, defines an "updateConfig" hook. */
  updateConfig: boolean;
}

export type PnpmfileTransformOutput = IPnpmfileTransformResult | { error: IPnpmfileTransformError };

async function transformAsync({
  packages,
  globalPnpmfilePath,
  pnpmfileShimSettings
}: IPnpmfileTransformInput): Promise<IPnpmfileTransformResult> {
  const globalFile: (IPnpmfile & { default?: IPnpmfile }) | undefined =
    globalPnpmfilePath && require(globalPnpmfilePath);
  // Rush's shims don't forward "updateConfig", so only the global pnpmfile can define one for PNPM.
  // Some PNPM versions also read the hooks of a default export.
  const updateConfig: boolean = [globalFile?.hooks, globalFile?.default?.hooks].some(
    (globalHooks) => (globalHooks as Record<string, unknown> | undefined)?.updateConfig !== undefined
  );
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
