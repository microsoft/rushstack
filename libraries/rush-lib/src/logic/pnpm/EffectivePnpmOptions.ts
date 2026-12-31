// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import type { RushConfiguration } from '../../api/RushConfiguration';
import type { Subspace } from '../../api/Subspace';
import { merge } from '../../utilities/objectUtilities';
import { RushConstants } from '../RushConstants';
import type { PnpmOptionsConfiguration } from './PnpmOptionsConfiguration';

/**
 * Catalog name to package name to version. The default catalog uses the key `default`.
 */
export type PnpmCatalogs = Record<string, Record<string, string>>;

export interface IPnpmPatchSettings {
  /** A PNPM 12 override, including an explicit empty map. */
  readonly overrides?: Record<string, string>;
  /** A hook or a configuration dependency can supply settings that Rush cannot read. */
  readonly unknown: boolean;
}

export interface IEffectivePnpmOptions {
  readonly pnpmOptions: PnpmOptionsConfiguration;
  /**
   * The file `pnpmOptions` came from. It might not exist if rush.json uses the legacy `pnpmOptions` field.
   */
  readonly pnpmConfigFilePath: string;
  /**
   * True if the subspace has no pnpm-config.json of its own and uses the common one.
   */
  readonly isFallback: boolean;
}

/**
 * Returns the subspace's own pnpm-config.json settings if it has one, otherwise the common ones.
 * This is the rule install uses, so every other reader of a subspace's PNPM settings must use it too.
 */
export function getEffectivePnpmOptions(
  subspace: Subspace,
  rushConfiguration: RushConfiguration
): IEffectivePnpmOptions {
  const subspacePnpmOptions: PnpmOptionsConfiguration | undefined = subspace.getPnpmOptions();
  if (subspacePnpmOptions) {
    return {
      pnpmOptions: subspacePnpmOptions,
      pnpmConfigFilePath: subspace.getPnpmConfigFilePath(),
      isFallback: false
    };
  }

  return {
    pnpmOptions: rushConfiguration.pnpmOptions,
    pnpmConfigFilePath: getCommonPnpmConfigFilePath(rushConfiguration),
    isFallback: true
  };
}

/**
 * The catalogs that install writes to the subspace's pnpm-workspace.yaml, or `undefined` if there are none.
 */
export function getEffectivePnpmCatalogs(
  subspace: Subspace,
  rushConfiguration: RushConfiguration
): PnpmCatalogs | undefined {
  if (!rushConfiguration.isPnpm) {
    return undefined;
  }

  const { globalCatalogs } = getEffectivePnpmOptions(subspace, rushConfiguration).pnpmOptions;
  if (!globalCatalogs || Object.keys(globalCatalogs).length === 0) {
    return undefined;
  }

  return globalCatalogs;
}

/** PNPM 11+ reads the workspace file, but older versions read the merged package.json. */
export function getEffectivePatchedDependencies(
  {
    globalPatchedDependencies,
    unsupportedPackageJsonSettings
  }: Pick<PnpmOptionsConfiguration, 'globalPatchedDependencies' | 'unsupportedPackageJsonSettings'>,
  pnpmMajor: number
): Record<string, string> | undefined {
  if (pnpmMajor >= 11 || !unsupportedPackageJsonSettings) return globalPatchedDependencies;
  const manifest: { pnpm: { patchedDependencies?: Record<string, string> } } = {
    pnpm: { patchedDependencies: globalPatchedDependencies && { ...globalPatchedDependencies } }
  };
  merge(manifest, unsupportedPackageJsonSettings);
  return manifest.pnpm?.patchedDependencies;
}

/**
 * During recovery any included configuration may refer to committed patches, even if its local files
 * have changed or are no longer available for validation.
 */
export function mayIncludePatchedDependencies(
  { pnpmWorkspaceSettings }: Pick<PnpmOptionsConfiguration, 'pnpmWorkspaceSettings'>,
  pnpmMajor: number
): boolean {
  const include: unknown = pnpmWorkspaceSettings?.include;
  return (
    pnpmMajor >= 12 &&
    typeof include === 'object' &&
    include !== null &&
    !Array.isArray(include) &&
    Object.values(include).some(
      (keys) => keys === '*' || (Array.isArray(keys) && keys.includes('patchedDependencies'))
    )
  );
}

/** PNPM 11 replaces the two legacy build lists with per-package decisions. */
export function getEffectiveAllowBuilds({
  globalAllowBuilds,
  globalOnlyBuiltDependencies,
  globalNeverBuiltDependencies
}: PnpmOptionsConfiguration): Record<string, boolean> | undefined {
  if (globalAllowBuilds || (!globalOnlyBuiltDependencies && !globalNeverBuiltDependencies)) {
    return globalAllowBuilds;
  }
  // A legacy denial wins if the package is in both lists.
  return Object.fromEntries([
    ...(globalOnlyBuiltDependencies ?? []).map((pkg) => [pkg, true]),
    ...(globalNeverBuiltDependencies ?? []).map((pkg) => [pkg, false])
  ]);
}

/**
 * Returns the other subspaces that read their settings from the same pnpm-config.json as `subspace`.
 */
export function getOtherSubspacesSharingPnpmConfig(
  subspace: Subspace,
  rushConfiguration: RushConfiguration
): Subspace[] {
  const { pnpmConfigFilePath } = getEffectivePnpmOptions(subspace, rushConfiguration);
  const result: Subspace[] = [];
  if (!rushConfiguration.subspacesFeatureEnabled) {
    return result;
  }

  for (const otherSubspace of rushConfiguration.subspaces) {
    if (
      otherSubspace !== subspace &&
      getEffectivePnpmOptions(otherSubspace, rushConfiguration).pnpmConfigFilePath === pnpmConfigFilePath
    ) {
      result.push(otherSubspace);
    }
  }

  return result;
}

export function getCommonPnpmConfigFilePath(rushConfiguration: RushConfiguration): string {
  return `${rushConfiguration.commonRushConfigFolder}/${RushConstants.pnpmConfigFilename}`;
}

/**
 * Adds and updates entries from `catalogsToAdd` without removing anything from `existingCatalogs`.
 * Neither input is modified.
 */
export function mergePnpmCatalogs(
  existingCatalogs: PnpmCatalogs | undefined,
  catalogsToAdd: PnpmCatalogs | undefined
): PnpmCatalogs | undefined {
  const result: PnpmCatalogs = Object.create(null);
  for (const catalogs of [existingCatalogs, catalogsToAdd]) {
    for (const [catalogName, packages] of Object.entries(catalogs ?? {})) {
      const mergedPackages: Record<string, string> = (result[catalogName] ??= Object.create(null));
      // Not object spread, which would copy heft-config-file's annotation symbols
      for (const [packageName, version] of Object.entries(packages)) {
        mergedPackages[packageName] = version;
      }
    }
  }

  return Object.keys(result).length > 0 ? result : existingCatalogs;
}
