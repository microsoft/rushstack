// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

// This file is ported from @pnpm/lockfile-file@8.1.8 (src/experiments/inlineSpecifiersLockfileConverters.ts),
// which is licensed under the MIT license:
//   Copyright (c) 2015-2016 Rico Sta. Cruz and other contributors
//   Copyright (c) 2016-2024 Zoltan Kochan and other contributors
// See the LICENSE file in the project root for the full license text.

import { indexOfPeersSuffix } from '@pnpm/dependency-path-pnpm-v8';
import type {
  Lockfile,
  PackageSnapshot,
  ProjectSnapshot,
  ResolvedDependencies
} from '@pnpm/lockfile-types-pnpm-lock-v6';

const INLINE_SPECIFIERS_FORMAT_LOCKFILE_VERSION_SUFFIX: string = '-inlineSpecifiers';

interface ISpecifierAndResolution {
  specifier: string;
  version: string;
}

type InlineSpecifiersResolvedDependencies = Record<string, ISpecifierAndResolution>;

interface IInlineSpecifiersProjectSnapshot
  extends Omit<ProjectSnapshot, 'specifiers' | 'dependencies' | 'devDependencies' | 'optionalDependencies'> {
  dependencies?: InlineSpecifiersResolvedDependencies;
  devDependencies?: InlineSpecifiersResolvedDependencies;
  optionalDependencies?: InlineSpecifiersResolvedDependencies;
}

/**
 * The lockfile format where each specifier is stored next to its resolved version, instead of in a
 * separate "specifiers" dictionary. Lockfile version 6 uses this format.
 */
export interface IInlineSpecifiersLockfile extends Omit<Lockfile, 'lockfileVersion' | 'importers'> {
  lockfileVersion: string;
  importers: Record<string, IInlineSpecifiersProjectSnapshot>;
}

function isExperimentalInlineSpecifiersFormat(
  lockfile: IInlineSpecifiersLockfile | Lockfile
): lockfile is IInlineSpecifiersLockfile {
  const { lockfileVersion } = lockfile;
  return (
    lockfileVersion.toString().startsWith('6.') ||
    (typeof lockfileVersion === 'string' &&
      lockfileVersion.endsWith(INLINE_SPECIFIERS_FORMAT_LOCKFILE_VERSION_SUFFIX))
  );
}

/**
 * Converts a lockfile from the inline specifiers format to the format with a separate "specifiers"
 * dictionary, if necessary.
 */
export function revertFromInlineSpecifiersFormatIfNecessary(
  lockfile: Lockfile | IInlineSpecifiersLockfile
): Lockfile {
  return isExperimentalInlineSpecifiersFormat(lockfile) ? revertFromInlineSpecifiersFormat(lockfile) : lockfile;
}

function revertFromInlineSpecifiersFormat(lockfile: IInlineSpecifiersLockfile): Lockfile {
  const { lockfileVersion, importers, ...rest } = lockfile;

  const originalVersionStr: string = lockfileVersion.replace(
    INLINE_SPECIFIERS_FORMAT_LOCKFILE_VERSION_SUFFIX,
    ''
  );
  const originalVersion: number = Number(originalVersionStr);
  if (isNaN(originalVersion)) {
    throw new Error(
      `Unable to revert lockfile from inline specifiers format. Invalid version parsed: ${originalVersionStr}`
    );
  }

  let revertedImporters: Record<string, ProjectSnapshot> = mapValues(importers, revertProjectSnapshot);
  let packages: Lockfile['packages'] = lockfile.packages;
  if (originalVersionStr.startsWith('6.')) {
    revertedImporters = Object.fromEntries(
      Object.entries(revertedImporters ?? {}).map(
        ([importerId, projectSnapshot]: [string, ProjectSnapshot]): [string, ProjectSnapshot] => {
          const newSnapshot: ProjectSnapshot = { ...projectSnapshot };
          if (newSnapshot.dependencies) {
            newSnapshot.dependencies = mapValues(newSnapshot.dependencies, convertNewRefToOldRef);
          }
          if (newSnapshot.optionalDependencies) {
            newSnapshot.optionalDependencies = mapValues(
              newSnapshot.optionalDependencies,
              convertNewRefToOldRef
            );
          }
          if (newSnapshot.devDependencies) {
            newSnapshot.devDependencies = mapValues(newSnapshot.devDependencies, convertNewRefToOldRef);
          }
          return [importerId, newSnapshot];
        }
      )
    );
    packages = Object.fromEntries(
      Object.entries(lockfile.packages ?? {}).map(
        ([depPath, packageSnapshot]: [string, PackageSnapshot]): [string, PackageSnapshot] => {
          const newSnapshot: PackageSnapshot = { ...packageSnapshot };
          if (newSnapshot.dependencies) {
            newSnapshot.dependencies = mapValues(newSnapshot.dependencies, convertNewRefToOldRef);
          }
          if (newSnapshot.optionalDependencies) {
            newSnapshot.optionalDependencies = mapValues(
              newSnapshot.optionalDependencies,
              convertNewRefToOldRef
            );
          }
          return [convertLockfileV6DepPathToV5DepPath(depPath), newSnapshot];
        }
      )
    );
  }

  const newLockfile: Lockfile = {
    ...rest,
    lockfileVersion: lockfileVersion.endsWith(INLINE_SPECIFIERS_FORMAT_LOCKFILE_VERSION_SUFFIX)
      ? originalVersion
      : lockfileVersion,
    packages,
    importers: revertedImporters
  };
  if (originalVersionStr.startsWith('6.') && newLockfile.time) {
    newLockfile.time = Object.fromEntries(
      Object.entries(newLockfile.time).map(([depPath, time]: [string, string]): [string, string] => [
        convertLockfileV6DepPathToV5DepPath(depPath),
        time
      ])
    );
  }
  return newLockfile;
}

function convertLockfileV6DepPathToV5DepPath(newDepPath: string): string {
  if (!newDepPath.includes('@', 2) || newDepPath.startsWith('file:')) {
    return newDepPath;
  }
  const index: number = newDepPath.indexOf('@', newDepPath.indexOf('/@') + 2);
  if (newDepPath.includes('(') && index > indexOfPeersSuffix(newDepPath)) {
    return newDepPath;
  }
  return `${newDepPath.substring(0, index)}/${newDepPath.substring(index + 1)}`;
}

function convertNewRefToOldRef(oldRef: string): string {
  if (oldRef.startsWith('link:') || oldRef.startsWith('file:')) {
    return oldRef;
  }
  if (oldRef.includes('@')) {
    return convertLockfileV6DepPathToV5DepPath(oldRef);
  }
  return oldRef;
}

function revertProjectSnapshot(from: IInlineSpecifiersProjectSnapshot): ProjectSnapshot {
  const specifiers: ResolvedDependencies = {};

  function moveSpecifiers(dependencies: InlineSpecifiersResolvedDependencies): ResolvedDependencies {
    const resolvedDependencies: ResolvedDependencies = {};
    for (const [depName, { specifier, version }] of Object.entries(dependencies)) {
      const existingValue: string | undefined = specifiers[depName];
      if (existingValue !== undefined && existingValue !== null && existingValue !== specifier) {
        throw new Error(
          `Project snapshot lists the same dependency more than once with conflicting versions: ${depName}`
        );
      }

      specifiers[depName] = specifier;
      resolvedDependencies[depName] = version;
    }
    return resolvedDependencies;
  }

  const dependencies: ResolvedDependencies | undefined = from.dependencies
    ? moveSpecifiers(from.dependencies)
    : from.dependencies;
  const devDependencies: ResolvedDependencies | undefined = from.devDependencies
    ? moveSpecifiers(from.devDependencies)
    : from.devDependencies;
  const optionalDependencies: ResolvedDependencies | undefined = from.optionalDependencies
    ? moveSpecifiers(from.optionalDependencies)
    : from.optionalDependencies;

  return {
    ...from,
    specifiers,
    dependencies,
    devDependencies,
    optionalDependencies
  };
}

function mapValues<T, U>(obj: Record<string, T>, mapper: (val: T, key: string) => U): Record<string, U> {
  const result: Record<string, U> = {};
  for (const [key, value] of Object.entries(obj)) {
    result[key] = mapper(value, key);
  }
  return result;
}
