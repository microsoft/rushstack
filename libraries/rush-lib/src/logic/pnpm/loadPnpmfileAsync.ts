// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import { pathToFileURL } from 'node:url';

import * as semver from 'semver';

import type { IPackageJson } from '@rushstack/node-core-library';

import type { IPnpmfile, IPnpmfileContext, IPnpmfileHooks } from './IPnpmfile';

const PNPMFILE_EXPORT_NAMES: readonly string[] = ['hooks', 'finders', 'resolvers', 'fetchers'];
const ESM_REQUIRE_ERROR_CODES: ReadonlySet<string | undefined> = new Set([
  'ERR_REQUIRE_ESM',
  'ERR_REQUIRE_ASYNC_MODULE'
]);

// TypeScript's CommonJS output and webpack would otherwise rewrite import() as require().
// eslint-disable-next-line no-new-func
const importModuleAsync: (url: string) => Promise<unknown> = new Function('url', 'return import(url)') as (
  url: string
) => Promise<unknown>;

/**
 * Loads a pnpmfile the way the specified PNPM version does. This only needs the file path, so a process
 * without a Rush configuration can use it.
 *
 * @remarks
 * PNPM 10 requires the file. PNPM 11 and PNPM 12 before 12.6 import a `.mjs` file and require other files.
 * They use only named exports. From 12.6, PNPM requires the file, imports an ES module that can't be required,
 * and uses the default export of an ES module that has no named pnpmfile exports.
 */
export async function loadPnpmfileAsync(
  filename: string,
  pnpmVersion: string
): Promise<IPnpmfile | undefined> {
  const url: string = pathToFileURL(filename).href;
  if (semver.lt(pnpmVersion, '12.6.0')) {
    return semver.gte(pnpmVersion, '11.0.0') && filename.endsWith('.mjs')
      ? ((await importModuleAsync(url)) as IPnpmfile | undefined)
      : require(filename);
  }
  let loaded: unknown;
  try {
    loaded = require(filename);
  } catch (error) {
    if (!ESM_REQUIRE_ERROR_CODES.has((error as NodeJS.ErrnoException).code)) {
      throw error;
    }
    return getPnpmfileExports(await importModuleAsync(url));
  }
  return Object.prototype.toString.call(loaded) === '[object Module]'
    ? getPnpmfileExports(loaded)
    : (loaded as IPnpmfile | undefined);
}

function getPnpmfileExports(namespace: unknown): IPnpmfile | undefined {
  const exports: Record<string, unknown> = namespace as Record<string, unknown>;
  const hasOwn = (name: string): boolean => Object.prototype.hasOwnProperty.call(exports, name);
  return (PNPMFILE_EXPORT_NAMES.some(hasOwn) || !hasOwn('default') ? exports : exports.default) as
    | IPnpmfile
    | undefined;
}

export interface IPnpmfileEvaluation {
  mayUpdateConfig: boolean;
  manifests: IPackageJson[];
}

/** Called in the isolated pnpmfile process. An empty batch just checks for an updateConfig hook. */
export async function evaluatePnpmfileAsync(
  filename: string,
  pnpmVersion: string,
  manifests: IPackageJson[]
): Promise<IPnpmfileEvaluation> {
  const hooks: IPnpmfileHooks | undefined = (await loadPnpmfileAsync(filename, pnpmVersion))?.hooks;
  const mayUpdateConfig: boolean = !!hooks && 'updateConfig' in hooks && hooks.updateConfig !== undefined;
  const readPackage: IPnpmfileHooks['readPackage'] = hooks?.readPackage;
  if (readPackage) {
    const context: IPnpmfileContext = {
      // eslint-disable-next-line no-console
      log: (message) => console.log(message)
    };
    for (const [index, manifest] of manifests.entries()) {
      manifests[index] = (await readPackage(manifest, context)) ?? manifest;
    }
  }
  return { mayUpdateConfig, manifests };
}
