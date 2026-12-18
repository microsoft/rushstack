// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import * as semver from 'semver';

import type { IPackageJson } from '@rushstack/node-core-library';

import { DependencyType, type PackageJsonDependency } from '../../api/PackageJsonEditor';
import type { PnpmCatalogs } from './EffectivePnpmOptions';
import { tryResolvePnpmCatalogReference } from './PnpmCatalogReference';

const GROUP_SUFFIXES: Map<string, DependencyType> = new Map([
  [':prod', DependencyType.Regular],
  [':optional', DependencyType.Optional],
  [':peer', DependencyType.Peer]
]);

interface ISelector {
  name: string;
  range?: string;
  pattern?: string[];
}

interface IOverride {
  parent: ISelector | undefined;
  target: ISelector;
  dependencyType: DependencyType | undefined;
  value: string;
}

export type ResolvePnpmOverride = (dependency: PackageJsonDependency) => string | undefined;

function trimsSelectors(pnpmVersion: string): boolean {
  return semver.satisfies(pnpmVersion, '>=11.28.0 <12 || >=12.7.0');
}

function supportsGroupsAndWildcards(pnpmVersion: string): boolean {
  return semver.gte(pnpmVersion, '12.17.0');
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

function parseOverride(key: string, value: string, trim: boolean, groupsAndWildcards: boolean): IOverride {
  // PNPM's parent delimiter excludes comparators like "pkg@>=1" and "pkg@1 || >2".
  const delimiter: number = key.search(/(?<=[^ |@])>/);
  const parent: string | undefined = delimiter < 0 ? undefined : key.slice(0, delimiter);
  let target: string = key.slice(delimiter + 1);
  if (trim) {
    target = target.trim();
  }
  let dependencyType: DependencyType | undefined;
  if (groupsAndWildcards) {
    const suffix: number = target.lastIndexOf(':');
    if (suffix > 0 && target[suffix - 1] !== '@') {
      dependencyType = GROUP_SUFFIXES.get(target.slice(suffix));
      if (dependencyType) {
        target = target.slice(0, suffix);
      }
    }
  }
  return {
    parent:
      parent === undefined ? undefined : parseSelector(trim ? parent.trim() : parent, groupsAndWildcards),
    target: parseSelector(target, groupsAndWildcards),
    dependencyType,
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
        const { target } = parseOverride(key, value, trimKeys, supportsGroupsAndWildcards(pnpmVersion));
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

function prefer(matches: IOverride[], predicate: (entry: IOverride) => boolean): IOverride[] {
  if (matches.length > 1) {
    const preferred: IOverride[] = matches.filter(predicate);
    if (preferred.length) {
      return preferred;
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
    const groupsAndWildcards: boolean = supportsGroupsAndWildcards(pnpmVersion);
    for (const [key, value] of overrides) {
      const override: IOverride = parseOverride(key, value, trim, groupsAndWildcards);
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

    return ({ name, version, dependencyType }) => {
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
        if (entry.dependencyType && entry.dependencyType !== dependencyType) {
          continue;
        }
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
      // exact parents, exact targets and group suffixes, in that order, before comparing ranges.
      const parentMatches: IOverride[] = scoped.length
        ? prefer(scoped, (entry) => !entry.parent?.pattern)
        : generic;
      const targetMatches: IOverride[] = prefer(parentMatches, (entry) => !entry.target.pattern);
      const matches: IOverride[] = prefer(targetMatches, (entry) => !!entry.dependencyType);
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
