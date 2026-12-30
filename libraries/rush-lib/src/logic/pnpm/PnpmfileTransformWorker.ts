// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import { parentPort, workerData } from 'node:worker_threads';

import type { IPackageJson } from '@rushstack/node-core-library';

import type { IPnpmfile, IPnpmfileContext, IPnpmfileShimSettings } from './IPnpmfile';
import { hooks } from './PnpmfileShim';

export interface IPnpmfileTransformInput {
  packages: IPackageJson[];
  globalPnpmfilePath: string | undefined;
  pnpmfileShimSettings: IPnpmfileShimSettings | undefined;
}

async function transformAsync({
  packages,
  globalPnpmfilePath,
  pnpmfileShimSettings
}: IPnpmfileTransformInput): Promise<void> {
  const globalFile: IPnpmfile | undefined = globalPnpmfilePath && require(globalPnpmfilePath);
  const context: IPnpmfileContext = { log: () => {}, pnpmfileShimSettings };
  for (const [index, pkg] of packages.entries()) {
    const transformed: IPackageJson =
      (await globalFile?.hooks?.readPackage?.(pkg, {
        log: (message) => process.stdout.write(`${message}\n`)
      })) ?? pkg;
    packages[index] = (await hooks.readPackage!(transformed, context)) ?? transformed;
  }
  parentPort!.postMessage(packages);
}

void transformAsync(workerData).catch((error: unknown) => {
  // The worker's error event preserves Node's code and requireStack. A structured clone of
  // an Error drops them, and an unhandled rejection can be configured to only emit a warning.
  queueMicrotask(() => {
    throw error;
  });
});
