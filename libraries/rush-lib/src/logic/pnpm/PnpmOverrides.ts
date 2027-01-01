// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import * as semver from 'semver';

import type { IPackageJson } from '@rushstack/node-core-library';

import { DependencyType, type PackageJsonDependency } from '../../api/PackageJsonEditor';
import type { PnpmCatalogs } from './EffectivePnpmOptions';
import { tryParsePnpmCatalogName, tryResolvePnpmCatalogReference } from './PnpmCatalogReference';

const GROUP_SUFFIXES: Map<string, DependencyType> = new Map([
  [':prod', DependencyType.Regular],
  [':optional', DependencyType.Optional],
  [':peer', DependencyType.Peer]
]);

// PNPM's parent delimiter excludes comparators like "pkg@>=1" and "pkg@1 || >2".
const PARENT_DELIMITER: RegExp = /(?<=[^ |@])>/;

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
  const delimiter: number = key.search(PARENT_DELIMITER);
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

/**
 * Resolves catalog values as PNPM does before matching overrides. Keeps every declared selector in order,
 * because selectors that differ only by surrounding whitespace remain separate rules. From PNPM 12.30,
 * a wildcard target with a catalog value becomes one rule per matching catalog entry, in catalog order.
 */
export function resolvePnpmOverrideEntries(
  overrides: Record<string, string>,
  catalogs: PnpmCatalogs | undefined,
  pnpmVersion: string
): [string, string][] {
  const trimKeys: boolean = trimsSelectors(pnpmVersion);
  const groupsAndWildcards: boolean = supportsGroupsAndWildcards(pnpmVersion);
  const entries: [string, string][] = [];
  // The written key that each entry comes from, and the entries that expand a wildcard.
  const declarations: number[] = [];
  const expansions: Set<number> = new Set();
  const resolveCatalogValue = (key: string, name: string, value: string): string => {
    const resolved: string | undefined = tryResolvePnpmCatalogReference(
      name,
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
        `PNPM ${pnpmVersion} cannot resolve "${value}" for the override "${key}": ` +
          (resolved === undefined
            ? `missing catalog entry for "${name}".`
            : `unsupported catalog value "${resolved}".`)
      );
    }
    return resolved;
  };

  Object.entries(overrides).forEach(([key, value], declaration) => {
    const target: ISelector | undefined =
      value.startsWith('catalog:') && semver.gte(pnpmVersion, '9.6.0')
        ? parseOverride(key, value, trimKeys, groupsAndWildcards).target
        : undefined;
    if (!target?.pattern || semver.lt(pnpmVersion, '12.30.0')) {
      entries.push([key, target ? resolveCatalogValue(key, target.name, value) : value]);
      declarations.push(declaration);
      return;
    }
    // Like PNPM, reject an invalid wildcard selector before expanding it. A wildcard cannot be a fallback pin ("pkg@"),
    // so expanding "m*@" would otherwise produce the valid "ms@". A range cannot contain ":", even as "@:prod".
    if (target.range === '' || target.range?.includes(':')) {
      throw new Error(`PNPM ${pnpmVersion} cannot parse the override selector "${key}".`);
    }
    const catalog: Record<string, string> | undefined = catalogs?.[tryParsePnpmCatalogName(value)!];
    const names: string[] = Object.keys(catalog ?? {}).filter(
      (name) => isExactTargetName(name) && matchesName(target, name)
    );
    if (!names.length) {
      throw new Error(
        `PNPM ${pnpmVersion} cannot resolve "${value}" for the override "${key}": ` +
          `no catalog entry matches "${target.name}".`
      );
    }
    // PNPM records each expansion under the selector with the matched name in place of the pattern.
    const delimiter: number = key.search(PARENT_DELIMITER);
    const parent: string = key.slice(0, delimiter + 1);
    const rest: string = key
      .slice(delimiter + 1)
      .trim()
      .slice(target.name.length);
    for (const name of names) {
      expansions.add(entries.length);
      entries.push([`${parent}${name}${rest}`, resolveCatalogValue(key, name, value)]);
      declarations.push(declaration);
    }
  });

  if (expansions.size) {
    rejectCompetingExpansions(entries, declarations, expansions, trimKeys);
  }
  return entries;
}

// A catalog entry expands a wildcard only if its name reads back as the same exact target.
function isExactTargetName(name: string): boolean {
  if (/[*?>]/.test(name)) {
    return false;
  }
  const { target, dependencyType } = parseOverride(name, '', false, true);
  return target.name === name && target.range === undefined && !dependencyType;
}

/**
 * Like PNPM, reject an expansion when a rule from another declaration has the same selector or can match the
 * same dependency with an equally specific parent. Precedence could not choose between them.
 */
function rejectCompetingExpansions(
  entries: [string, string][],
  declarations: number[],
  expansions: ReadonlySet<number>,
  trim: boolean
): void {
  const parsed: IOverride[] = entries.map(([key, value]) => parseOverride(key, value, trim, true));
  for (const index of expansions) {
    const { parent, target } = parsed[index];
    const competitor: number = parsed.findIndex(
      (other, otherIndex) =>
        declarations[otherIndex] !== declarations[index] &&
        matchesName(other.target, target.name) &&
        namesCanTie(parent, other.parent)
    );
    if (competitor >= 0) {
      throw new Error(
        `The globalOverrides selectors "${entries[index][0]}" and "${entries[competitor][0]}" overlap. ` +
          `PNPM rejects a wildcard catalog override that another override can compete with.`
      );
    }
  }
}

function namesCanTie(a: ISelector | undefined, b: ISelector | undefined): boolean {
  if (!a || !b) {
    return !a && !b;
  }
  if (!a.pattern || !b.pattern) {
    return !a.pattern && !b.pattern && a.name === b.name;
  }
  // A conservative test: patterns whose literal prefixes or suffixes disagree cannot match the same name.
  const first: string = a.pattern[0];
  const otherFirst: string = b.pattern[0];
  const last: string = a.pattern[a.pattern.length - 1];
  const otherLast: string = b.pattern[b.pattern.length - 1];
  return (
    (first.startsWith(otherFirst) || otherFirst.startsWith(first)) &&
    (last.endsWith(otherLast) || otherLast.endsWith(last))
  );
}

/**
 * PNPM writes the resolved catalog value, not the catalog reference, in lockfile.overrides. Selectors that
 * PNPM records under the same key must agree: PNPM applies the first one but records the last one, so the
 * lockfile could not show a change to the rule that applies.
 */
export function getLockfileOverrides(
  entries: Iterable<[string, string]>,
  pnpmVersion: string
): Record<string, string> {
  const trimKeys: boolean = trimsSelectors(pnpmVersion);
  const recorded: Map<string, [string, string]> = new Map();
  for (const [key, value] of entries) {
    const lockfileKey: string = trimKeys ? key.trim() : key;
    const previous: [string, string] | undefined = recorded.get(lockfileKey);
    if (previous && previous[1] !== value) {
      throw new Error(
        `The override selectors "${previous[0]}" and "${key}" are both recorded as "${lockfileKey}" ` +
          `in the PNPM ${pnpmVersion} lockfile, which cannot record which value applies. Remove one of them.`
      );
    }
    recorded.set(lockfileKey, [key, value]);
  }
  return Object.fromEntries(Array.from(recorded, ([lockfileKey, [, value]]) => [lockfileKey, value]));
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

type ReleasePoint = [number, number, number];
type PrereleasePoint = (string | number)[];
type Compare<T> = (a: T, b: T) => number;

interface IInterval<T> {
  low: T;
  // An undefined upper bound is unbounded.
  high: T | undefined;
}

interface ISemverIntervals {
  release: IInterval<ReleasePoint>[];
  prerelease: Map<string, IInterval<PrereleasePoint>[]>;
}

// undefined matches every version, and a string is a non-semver range that covers only itself.
type SelectorRange = ISemverIntervals | string | undefined;

const compareRelease: Compare<ReleasePoint> = (a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2];

function comparePrerelease(a: PrereleasePoint, b: PrereleasePoint): number {
  for (let i: number = 0; i < Math.min(a.length, b.length); i++) {
    const difference: number = semver.compareIdentifiers(String(a[i]), String(b[i]));
    if (difference) {
      return difference;
    }
  }
  return a.length - b.length;
}

function maxOf<T>(a: T | undefined, b: T, compare: Compare<T>): T {
  return a !== undefined && compare(a, b) >= 0 ? a : b;
}

function minOf<T>(a: T | undefined, b: T, compare: Compare<T>): T {
  return a !== undefined && compare(a, b) <= 0 ? a : b;
}

function getReleaseInterval(comparators: readonly semver.Comparator[]): IInterval<ReleasePoint> | undefined {
  let low: ReleasePoint = [0, 0, 0];
  let high: ReleasePoint | undefined;
  for (const { operator, semver: version, value } of comparators) {
    if (!value) {
      continue;
    }
    const isRelease: boolean = version.prerelease.length === 0;
    const point = (delta: number): ReleasePoint => [version.major, version.minor, version.patch + delta];
    if (operator === '' || operator === '=') {
      if (!isRelease) {
        return undefined;
      }
      low = maxOf(low, point(0), compareRelease);
      high = minOf(high, point(1), compareRelease);
    } else if (operator.startsWith('>')) {
      low = maxOf(low, point(operator === '>' && isRelease ? 1 : 0), compareRelease);
    } else {
      high = minOf(high, point(operator === '<=' && isRelease ? 1 : 0), compareRelease);
    }
  }
  return high === undefined || compareRelease(low, high) < 0 ? { low, high } : undefined;
}

// A prerelease satisfies a comparator set only through a comparator with the same release tuple.
function getPrereleaseIntervals(
  comparators: readonly semver.Comparator[]
): [string, IInterval<PrereleasePoint>][] {
  let exclusiveFloor: ReleasePoint | undefined;
  let inclusiveFloor: ReleasePoint | undefined;
  let inclusiveCeiling: ReleasePoint | undefined;
  const boundsByTuple: Map<string, semver.Comparator[]> = new Map();
  for (const comparator of comparators) {
    const { operator, semver: version, value } = comparator;
    if (!value) {
      continue;
    }
    const tuple: ReleasePoint = [version.major, version.minor, version.patch];
    const isPrerelease: boolean = version.prerelease.length > 0;
    if (operator === '' || operator === '=') {
      if (!isPrerelease) {
        return [];
      }
      inclusiveFloor = maxOf(inclusiveFloor, tuple, compareRelease);
      inclusiveCeiling = minOf(inclusiveCeiling, tuple, compareRelease);
    } else if (operator.startsWith('>')) {
      if (isPrerelease) {
        inclusiveFloor = maxOf(inclusiveFloor, tuple, compareRelease);
      } else {
        exclusiveFloor = maxOf(exclusiveFloor, tuple, compareRelease);
      }
    } else {
      inclusiveCeiling = minOf(inclusiveCeiling, tuple, compareRelease);
    }
    if (isPrerelease) {
      const key: string = tuple.join('.');
      boundsByTuple.set(key, [...(boundsByTuple.get(key) ?? []), comparator]);
    }
  }

  const intervals: [string, IInterval<PrereleasePoint>][] = [];
  for (const [key, bounds] of boundsByTuple) {
    const { major, minor, patch } = bounds[0].semver;
    const tuple: ReleasePoint = [major, minor, patch];
    if (
      (exclusiveFloor && compareRelease(tuple, exclusiveFloor) <= 0) ||
      (inclusiveFloor && compareRelease(tuple, inclusiveFloor) < 0) ||
      (inclusiveCeiling && compareRelease(tuple, inclusiveCeiling) > 0)
    ) {
      continue;
    }
    let low: PrereleasePoint = [0];
    let high: PrereleasePoint | undefined;
    for (const { operator, semver: version } of bounds) {
      const current: PrereleasePoint = [...version.prerelease];
      const next: PrereleasePoint = [...current, 0];
      if (operator === '' || operator === '=') {
        low = maxOf(low, current, comparePrerelease);
        high = minOf(high, next, comparePrerelease);
      } else if (operator.startsWith('>')) {
        low = maxOf(low, operator === '>' ? next : current, comparePrerelease);
      } else {
        high = minOf(high, operator === '<=' ? next : current, comparePrerelease);
      }
    }
    if (high === undefined || comparePrerelease(low, high) < 0) {
      intervals.push([key, { low, high }]);
    }
  }
  return intervals;
}

function coalesce<T>(intervals: IInterval<T>[], compare: Compare<T>): IInterval<T>[] {
  const merged: IInterval<T>[] = [];
  for (const { low, high } of [...intervals].sort((a, b) => compare(a.low, b.low))) {
    const current: IInterval<T> | undefined = merged[merged.length - 1];
    if (current && (current.high === undefined || compare(low, current.high) <= 0)) {
      if (current.high !== undefined && (high === undefined || compare(high, current.high) > 0)) {
        current.high = high;
      }
    } else {
      merged.push({ low, high });
    }
  }
  return merged;
}

function intervalsCover<T>(outer: IInterval<T>[], inner: IInterval<T>[], compare: Compare<T>): boolean {
  let index: number = 0;
  return inner.every(({ low, high }) => {
    while (index < outer.length && outer[index].high !== undefined && compare(outer[index].high!, low) <= 0) {
      index++;
    }
    const candidate: IInterval<T> | undefined = outer[index];
    return (
      !!candidate &&
      compare(candidate.low, low) <= 0 &&
      (candidate.high === undefined || (high !== undefined && compare(high, candidate.high) <= 0))
    );
  });
}

// Like PNPM, coalesce the branches of a union so that jointly covering branches count as broader.
function parseSelectorRange(range: string | undefined): SelectorRange {
  const trimmed: string | undefined = range?.trim();
  if (!trimmed) {
    return undefined;
  }
  if (semver.validRange(trimmed) === null) {
    return trimmed;
  }
  const release: IInterval<ReleasePoint>[] = [];
  const prerelease: Map<string, IInterval<PrereleasePoint>[]> = new Map();
  for (const comparators of new semver.Range(trimmed).set) {
    const interval: IInterval<ReleasePoint> | undefined = getReleaseInterval(comparators);
    if (interval) {
      release.push(interval);
    }
    for (const [key, prereleaseInterval] of getPrereleaseIntervals(comparators)) {
      prerelease.set(key, [...(prerelease.get(key) ?? []), prereleaseInterval]);
    }
  }
  for (const [key, intervals] of prerelease) {
    prerelease.set(key, coalesce(intervals, comparePrerelease));
  }
  return { release: coalesce(release, compareRelease), prerelease };
}

function rangeCovers(broad: SelectorRange, narrow: SelectorRange): boolean {
  if (broad === undefined || narrow === undefined) {
    return broad === undefined;
  }
  if (typeof broad === 'string' || typeof narrow === 'string') {
    return broad === narrow;
  }
  return (
    intervalsCover(broad.release, narrow.release, compareRelease) &&
    Array.from(narrow.prerelease).every(([key, intervals]) => {
      const outer: IInterval<PrereleasePoint>[] | undefined = broad.prerelease.get(key);
      return !!outer && intervalsCover(outer, intervals, comparePrerelease);
    })
  );
}

// Each override's parent and target ranges, parsed once per override set.
const selectorRanges: WeakMap<IOverride, [SelectorRange, SelectorRange]> = new WeakMap();

function getSelectorRanges(override: IOverride): [SelectorRange, SelectorRange] {
  let ranges: [SelectorRange, SelectorRange] | undefined = selectorRanges.get(override);
  if (!ranges) {
    ranges = [parseSelectorRange(override.parent?.range), parseSelectorRange(override.target.range)];
    selectorRanges.set(override, ranges);
  }
  return ranges;
}

function covers(broad: IOverride, narrow: IOverride): boolean {
  const [broadParent, broadTarget] = getSelectorRanges(broad);
  const [narrowParent, narrowTarget] = getSelectorRanges(narrow);
  return rangeCovers(broadParent, narrowParent) && rangeCovers(broadTarget, narrowTarget);
}

function prefersNarrowerRanges(version: string): boolean {
  return semver.gte(version, semver.gte(version, '12.0.0') ? '12.22.0' : '11.28.13');
}

// Disjoint semver ranges can both match a broad request, but tags match only by exact spelling.
function targetsCanCompete(a: string | undefined, b: string | undefined): boolean {
  return !a || !b || a === b || (!!semver.validRange(a) && !!semver.validRange(b));
}

/**
 * For otherwise equal override maps, check the relative order of selectors that can compete even
 * when no importer declares the target.
 */
export function hasReorderedOverrides(
  configured: Record<string, string>,
  recorded: ReadonlyMap<string, string>,
  pnpmVersion: string
): boolean {
  const keys: string[] = Object.keys(configured);
  const positions: Map<string, number> = new Map(Array.from(recorded.keys(), (key, index) => [key, index]));
  if (keys.every((key, index) => positions.get(key) === index)) {
    return false;
  }
  const trim: boolean = trimsSelectors(pnpmVersion);
  const groups: boolean = supportsGroupsAndWildcards(pnpmVersion);
  const narrower: boolean = prefersNarrowerRanges(pnpmVersion);
  const rules: IOverride[] = keys.map((key) => parseOverride(key, configured[key], trim, groups));
  return rules.some((a, i) =>
    rules.some(
      (b, j) =>
        j < i &&
        positions.get(keys[j])! > positions.get(keys[i])! &&
        a.value !== b.value &&
        a.dependencyType === b.dependencyType &&
        namesCanTie(a.target, b.target) &&
        namesCanTie(a.parent, b.parent) &&
        targetsCanCompete(a.target.range, b.target.range) &&
        (!a.parent?.range || !b.parent?.range || matchesRange(a.parent.range, b.parent.range, false)) &&
        (!narrower || covers(a, b) === covers(b, a))
    )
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

function isPeerRange(specifier: string): boolean {
  return !!semver.validRange(specifier) || specifier.includes('workspace:') || specifier.includes('catalog:');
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

  /** The group PNPM installs this edge in, or undefined if it was removed. */
  public getDependencyType(
    { dependencyType }: PackageJsonDependency,
    override: string | undefined
  ): DependencyType | undefined {
    if (override === '-' && semver.gte(this.#pnpmVersion, '9.12.0')) {
      return undefined;
    }
    // PNPM 10.2 through 12.16 promotes non-range peer overrides even without autoInstallPeers.
    if (
      dependencyType === DependencyType.Peer &&
      override !== undefined &&
      semver.satisfies(this.#pnpmVersion, '>=10.2.0 <12.17.0') &&
      !isPeerRange(override)
    ) {
      return DependencyType.Regular;
    }
    return dependencyType;
  }

  public forProject(
    manifest: Pick<IPackageJson, 'name' | 'version'>,
    catalogs: PnpmCatalogs | undefined
  ): ResolvePnpmOverride {
    const pnpmVersion: string = this.#pnpmVersion;
    const isPnpm12: boolean = semver.gte(pnpmVersion, '12.0.0');
    const useSubset: boolean = semver.lt(pnpmVersion, '8.6.12');
    const resolveCatalogs: boolean = semver.gte(pnpmVersion, isPnpm12 ? '12.20.0' : '11.28.12');
    const preferNarrower: boolean = prefersNarrowerRanges(pnpmVersion);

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
        // An empty range ("pkg@") is a fallback pin, not an unconditional override. Only the last pin counts.
        if (target.range === '' && semver.gte(pnpmVersion, '11.13.0')) {
          convergence = semver.satisfies(value, version, true) ? value : undefined;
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
      let selected: string | undefined;
      if (matches.length <= 1) {
        selected = matches[0]?.value ?? convergence;
      } else if (preferNarrower) {
        // Keep the first match for which no other (parent, target) pair is strictly narrower.
        selected = matches.find(
          (candidate) => !matches.some((other) => covers(candidate, other) && !covers(other, candidate))
        )?.value;
      } else {
        // Older JS releases sort intersecting selectors last-declared first. Early PNPM 12
        // treats mutual intersections as ties and keeps declaration order instead.
        selected = matches.sort(({ target: a }, { target: b }) => {
          if (!matchesRange(b.range, a.range ?? '', useSubset)) {
            return 1;
          }
          return isPnpm12 && matchesRange(a.range, b.range ?? '', useSubset) ? 0 : -1;
        })[0].value;
      }

      // From 12.17 PNPM leaves the original peer in place when the winning override is not a peer range.
      if (
        dependencyType === DependencyType.Peer &&
        selected !== undefined &&
        selected !== '-' &&
        semver.gte(pnpmVersion, '12.17.0') &&
        !isPeerRange(selected)
      ) {
        return undefined;
      }
      return selected;
    };
  }
}
