// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import * as semver from 'semver';

import type { IPackageJson } from '@rushstack/node-core-library';

import type { PnpmCatalogs } from './EffectivePnpmOptions';
import { tryResolvePnpmCatalogReference } from './PnpmCatalogReference';

interface ISelector {
  name: string;
  range?: string;
  pattern?: string[];
}

interface IOverride {
  parent: ISelector | undefined;
  target: ISelector;
  value: string;
}

export type ResolvePnpmOverride = (name: string, version: string) => string | undefined;

function trimsSelectors(pnpmVersion: string): boolean {
  return semver.satisfies(pnpmVersion, '>=11.28.0 <12 || >=12.7.0');
}

function parseSelector(selector: string, wildcards: boolean): ISelector {
  const separator: number = selector.indexOf('@', 1);
  const name: string = separator < 0 ? selector : selector.slice(0, separator);
  return {
    name,
    range: separator < 0 ? undefined : selector.slice(separator + 1),
    pattern: wildcards && name.includes('*') ? name.split('*') : undefined
  };
}

function parseOverride(key: string, value: string, trim: boolean, wildcards: boolean = false): IOverride {
  // PNPM's parent delimiter excludes comparators like "pkg@>=1" and "pkg@1 || >2".
  const delimiter: number = key.search(/(?<=[^ |@])>/);
  const parse = (part: string): ISelector => parseSelector(trim ? part.trim() : part, wildcards);
  return {
    parent: delimiter < 0 ? undefined : parse(key.slice(0, delimiter)),
    target: parse(key.slice(delimiter + 1)),
    value
  };
}

// PNPM's '*' spans any part of a package name, including the scope separator.
function matchesName({ name, pattern }: ISelector, input: string): boolean {
  if (!pattern) {
    return name === input;
  }
  const last: string = pattern[pattern.length - 1];
  if (!input.startsWith(pattern[0]) || !input.endsWith(last)) {
    return false;
  }
  let offset: number = pattern[0].length;
  for (let i: number = 1; i < pattern.length - 1; i++) {
    const index: number = input.indexOf(pattern[i], offset);
    if (index < 0) {
      return false;
    }
    offset = index + pattern[i].length;
  }
  return offset + last.length <= input.length;
}

/** PNPM writes the resolved catalog value, not the catalog reference, in lockfile.overrides. */
export function getLockfileOverrides(
  overrides: Record<string, string>,
  catalogs: PnpmCatalogs | undefined,
  pnpmVersion: string
): Record<string, string> {
  const trimKeys: boolean = trimsSelectors(pnpmVersion);
  return Object.fromEntries(
    Object.entries(overrides).map(([key, value]) => {
      if (value.startsWith('catalog:') && semver.gte(pnpmVersion, '9.6.0')) {
        const { target } = parseOverride(key, value, trimKeys);
        const resolved: string | undefined = tryResolvePnpmCatalogReference(
          target.name,
          value,
          catalogs
        )?.resolvedVersion;
        // Never let a rejected catalog value compare equal to a previously valid literal override.
        const protocol: string | undefined = resolved?.split(':', 1)[0];
        if (
          resolved === undefined ||
          resolved.startsWith('catalog:') ||
          ((protocol === 'file' || protocol === 'link') && semver.lt(pnpmVersion, '12.6.0')) ||
          (protocol === 'workspace' && !semver.satisfies(pnpmVersion, '>=11.26.0 <12 || >=12.2.0'))
        ) {
          throw new Error(
            `PNPM ${pnpmVersion} cannot resolve "${value}" in globalOverrides for "${key}": ` +
              (resolved === undefined
                ? `missing catalog entry for "${target.name}".`
                : `unsupported catalog value "${resolved}".`)
          );
        }
        value = resolved;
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

function preferExactNames(matches: IOverride[], field: 'parent' | 'target'): IOverride[] {
  if (matches.length > 1 && matches.some((entry) => entry[field]?.pattern)) {
    const exact: IOverride[] = matches.filter((entry) => !entry[field]?.pattern);
    if (exact.length) {
      return exact;
    }
  }
  return matches;
}

/** Index once per workspace, preserving declaration order within each dependency. */
export class PnpmOverrides {
  readonly #byName: Map<string, IOverride[]> = new Map();
  readonly #wildcardTargets: IOverride[] = [];
  readonly #pnpmVersion: string;

  public constructor(overrides: Iterable<[string, string]>, pnpmVersion: string) {
    this.#pnpmVersion = pnpmVersion;
    const trim: boolean = trimsSelectors(pnpmVersion);
    const wildcards: boolean = semver.gte(pnpmVersion, '12.17.0');
    for (const [key, value] of overrides) {
      const override: IOverride = parseOverride(key, value, trim, wildcards);
      if (override.target.pattern) {
        this.#wildcardTargets.push(override);
        continue;
      }
      const { name } = override.target;
      let entries: IOverride[] | undefined = this.#byName.get(name);
      if (!entries) {
        entries = [];
        this.#byName.set(name, entries);
      }
      entries.push(override);
    }
  }

  public forProject(manifest: IPackageJson, catalogs: PnpmCatalogs | undefined): ResolvePnpmOverride {
    const pnpmVersion: string = this.#pnpmVersion;
    const isPnpm12: boolean = semver.gte(pnpmVersion, '12.0.0');
    const useSubset: boolean = semver.lt(pnpmVersion, '8.6.12');
    const resolveCatalogs: boolean = semver.gte(pnpmVersion, isPnpm12 ? '12.20.0' : '11.28.12');
    const preferNarrower: boolean = semver.gte(pnpmVersion, isPnpm12 ? '12.22.0' : '11.28.13');

    return (name, version) => {
      let entries: IOverride[] | undefined = this.#byName.get(name);
      if (this.#wildcardTargets.length) {
        const patterns: IOverride[] = this.#wildcardTargets.filter(({ target }) => matchesName(target, name));
        entries = entries ? entries.concat(patterns) : patterns;
      }
      if (!entries?.length) {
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
            matchesName(parent, manifest.name) &&
            (!parent.range || semver.satisfies(manifest.version, parent.range))
          ) {
            scoped.push(entry);
          }
        }
      }

      // Parent-scoped rules beat generic rules. Within that group PNPM prefers
      // exact parent names, then exact targets, before comparing version ranges.
      const parentMatches: IOverride[] = scoped.length ? preferExactNames(scoped, 'parent') : generic;
      const matches: IOverride[] = preferExactNames(parentMatches, 'target');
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
