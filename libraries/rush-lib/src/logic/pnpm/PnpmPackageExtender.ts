// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import * as semver from 'semver';

import type { IPackageJson } from '@rushstack/node-core-library';

import type { IPnpmPackageExtension } from './PnpmOptionsConfiguration';

interface IPackageExtensionForRange {
  readonly range: string | undefined;
  readonly packageExtension: IPnpmPackageExtension;
}

/**
 * Returns a function that applies PNPM "packageExtensions" (the `globalPackageExtensions` setting in
 * pnpm-config.json) to a package.json object, or `undefined` if there are no extensions.
 *
 * @remarks
 * This follows `createPackageExtender()` in PNPM's `@pnpm/hooks.read-package-hook`:
 *
 * - A selector is a package name, optionally followed by `@` and a SemVer range, for example
 *   `"react-redux"` or `"@scope/name@^1.2.0"`. The range is tested with `semver.satisfies()`.
 *
 * - For each matching selector, the `dependencies`, `optionalDependencies`, `peerDependencies` and
 *   `peerDependenciesMeta` of the extension are merged into the package.json. When both declare the
 *   same entry, the package's own entry wins.
 *
 * PNPM runs its package extender before the pnpmfile `readPackage` hook, so a caller that also runs the
 * pnpmfile should apply this function first. Unlike PNPM, this function does not modify its input.
 *
 * PNPM's function is not reused because that package does not export it. Its exported
 * `createReadPackageHook()` returns a hook that can return a promise, and the package extractor's
 * `transformPackageJson` callback is synchronous.
 */
export function createPackageExtender(
  packageExtensions: Record<string, IPnpmPackageExtension> | undefined
): ((packageJson: IPackageJson) => IPackageJson) | undefined {
  const extensionsByPackageName: Map<string, IPackageExtensionForRange[]> = new Map();
  for (const [selector, packageExtension] of Object.entries(packageExtensions ?? {})) {
    // Start searching after the first character, so that the "@" of a scope is not read as the delimiter
    const delimiterIndex: number = selector.indexOf('@', 1);
    const packageName: string = delimiterIndex < 0 ? selector : selector.slice(0, delimiterIndex);
    const range: string | undefined = delimiterIndex < 0 ? undefined : selector.slice(delimiterIndex + 1);

    let extensions: IPackageExtensionForRange[] | undefined = extensionsByPackageName.get(packageName);
    if (!extensions) {
      extensions = [];
      extensionsByPackageName.set(packageName, extensions);
    }
    extensions.push({ range, packageExtension });
  }

  if (extensionsByPackageName.size === 0) {
    return undefined;
  }

  return (packageJson: IPackageJson): IPackageJson => {
    const extensions: IPackageExtensionForRange[] | undefined = extensionsByPackageName.get(packageJson.name);
    if (!extensions) {
      return packageJson;
    }

    let result: IPackageJson = packageJson;
    for (const { range, packageExtension } of extensions) {
      if (range !== undefined && !semver.satisfies(packageJson.version, range)) {
        continue;
      }

      if (result === packageJson) {
        result = { ...packageJson };
      }

      const { dependencies, optionalDependencies, peerDependencies, peerDependenciesMeta } = packageExtension;
      if (dependencies) {
        result.dependencies = { ...dependencies, ...result.dependencies };
      }
      if (optionalDependencies) {
        result.optionalDependencies = { ...optionalDependencies, ...result.optionalDependencies };
      }
      if (peerDependencies) {
        result.peerDependencies = { ...peerDependencies, ...result.peerDependencies };
      }
      if (peerDependenciesMeta) {
        result.peerDependenciesMeta = { ...peerDependenciesMeta, ...result.peerDependenciesMeta };
      }
    }

    return result;
  };
}
