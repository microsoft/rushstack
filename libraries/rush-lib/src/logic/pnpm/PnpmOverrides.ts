// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import * as semver from 'semver';

import type { IPackageJson } from '@rushstack/node-core-library';

import type { PnpmCatalogs } from './EffectivePnpmOptions';
import { tryResolvePnpmCatalogReference } from './PnpmCatalogReference';

interface ISelector {
  name: string;
  range?: string;
}

interface IOverride {
  parent: ISelector | undefined;
  target: ISelector;
  value: string;
}

export type ResolvePnpmOverride = (name: string, version: string) => string | undefined;

function parseSelector(selector: string): ISelector {
  const separator: number = selector.indexOf('@', 1);
  return separator < 0
    ? { name: selector }
    : { name: selector.slice(0, separator), range: selector.slice(separator + 1) };
}

function parseOverride(key: string, value: string): IOverride {
  // PNPM's parent delimiter excludes comparators like "pkg@>=1" and "pkg@1 || >2".
  const delimiter: number = key.search(/(?<=[^ |@])>/);
  return {
    parent: delimiter < 0 ? undefined : parseSelector(key.slice(0, delimiter).trim()),
    target: parseSelector(key.slice(delimiter + 1).trim()),
    value
  };
}

/** PNPM writes the resolved catalog value, not the catalog reference, in lockfile.overrides. */
export function getLockfileOverrides(
  overrides: Record<string, string>,
  catalogs: PnpmCatalogs | undefined,
  pnpmVersion: string
): Record<string, string> {
  const trimKeys: boolean = semver.satisfies(pnpmVersion, '>=11.28.0 <12 || >=12.7.0');
  return Object.fromEntries(
    Object.entries(overrides).map(([key, value]) => {
      if (value.startsWith('catalog:')) {
        const { target } = parseOverride(key, value);
        value = tryResolvePnpmCatalogReference(target.name, value, catalogs)?.resolvedVersion ?? value;
      }
      return [trimKeys ? key.trim() : key, value];
    })
  );
}

function matchesRange(range: string | undefined, specifier: string, subset: boolean): boolean {
  return (
    !range ||
    range === specifier ||
    (!!semver.validRange(specifier) &&
      !!semver.validRange(range) &&
      (subset ? semver.subset(specifier, range) : semver.intersects(specifier, range)))
  );
}

function covers(broad: IOverride, narrow: IOverride): boolean {
  const coversRange = (outer: string | undefined, inner: string | undefined): boolean =>
    !outer || (!!inner && matchesRange(outer, inner, true));
  return (
    coversRange(broad.parent?.range, narrow.parent?.range) &&
    coversRange(broad.target.range, narrow.target.range)
  );
}

/** Index once per workspace, preserving declaration order within each dependency. */
export class PnpmOverrides {
  readonly #byName: Map<string, IOverride[]> = new Map();

  public constructor(overrides: Iterable<[string, string]>) {
    for (const [key, value] of overrides) {
      const override: IOverride = parseOverride(key, value);
      const { name } = override.target;
      let entries: IOverride[] | undefined = this.#byName.get(name);
      if (!entries) {
        entries = [];
        this.#byName.set(name, entries);
      }
      entries.push(override);
    }
  }

  public forProject(
    manifest: IPackageJson,
    pnpmVersion: string,
    catalogs: PnpmCatalogs | undefined
  ): ResolvePnpmOverride {
    const isPnpm12: boolean = semver.gte(pnpmVersion, '12.0.0');
    const useSubset: boolean = semver.lt(pnpmVersion, '8.6.12');
    const resolveCatalogs: boolean = semver.gte(pnpmVersion, isPnpm12 ? '12.20.0' : '11.28.12');
    const preferNarrower: boolean = semver.gte(pnpmVersion, isPnpm12 ? '12.22.0' : '11.28.13');

    return (name, version) => {
      const entries: IOverride[] | undefined = this.#byName.get(name);
      if (!entries) {
        return undefined;
      }
      const specifier: string = resolveCatalogs
        ? (tryResolvePnpmCatalogReference(name, version, catalogs)?.resolvedVersion ?? version)
        : version;
      const generic: IOverride[] = [];
      const scoped: IOverride[] = [];
      let convergence: string | undefined;
      for (const entry of entries) {
        const { parent, target, value } = entry;
        // An empty range ("pkg@") is a fallback pin, not an unconditional override.
        if (target.range === '' && semver.gte(pnpmVersion, '11.13.0')) {
          if (semver.satisfies(value, version, true)) {
            convergence = value;
          }
        } else if (matchesRange(target.range, specifier, useSubset)) {
          if (!parent) {
            generic.push(entry);
          } else if (
            parent.name === manifest.name &&
            (!parent.range || semver.satisfies(manifest.version, parent.range))
          ) {
            scoped.push(entry);
          }
        }
      }

      const matches: IOverride[] = scoped.length ? scoped : generic;
      if (matches.length <= 1) {
        return matches[0]?.value ?? convergence;
      }
      if (preferNarrower) {
        // Keep the first match for which no other (parent, target) pair is strictly narrower.
        return matches.find(
          (candidate) => !matches.some((other) => covers(candidate, other) && !covers(other, candidate))
        )?.value;
      }

      // Older JS releases sort intersecting selectors last-declared first. Early PNPM 12
      // treats mutual intersections as ties and keeps declaration order instead.
      return matches.sort(({ target: a }, { target: b }) => {
        if (!matchesRange(b.range, a.range ?? '', useSubset)) {
          return 1;
        }
        return isPnpm12 && matchesRange(a.range, b.range ?? '', useSubset) ? 0 : -1;
      })[0].value;
    };
  }
}
