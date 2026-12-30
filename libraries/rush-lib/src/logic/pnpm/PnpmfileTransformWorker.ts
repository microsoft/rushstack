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

export type PnpmfileTransformOutput = { packages: IPackageJson[] } | { error: IPnpmfileTransformError };

async function transformAsync({
  packages,
  globalPnpmfilePath,
  pnpmfileShimSettings
}: IPnpmfileTransformInput): Promise<IPackageJson[]> {
  const globalFile: IPnpmfile | undefined = globalPnpmfilePath && require(globalPnpmfilePath);
  const context: IPnpmfileContext = { log: () => {}, pnpmfileShimSettings };
  for (const [index, pkg] of packages.entries()) {
    const transformed: IPackageJson =
      (await globalFile?.hooks?.readPackage?.(pkg, {
        log: (message) => process.stdout.write(`${message}\n`)
      })) ?? pkg;
    packages[index] = (await hooks.readPackage!(transformed, context)) ?? transformed;
  }
  return packages;
}

// Keep listening so that the IPC channel keeps this process alive until the parent receives the result.
process.on('message', (input: IPnpmfileTransformInput) => {
  transformAsync(input).then(
    (packages) => process.send!({ packages } satisfies PnpmfileTransformOutput),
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
