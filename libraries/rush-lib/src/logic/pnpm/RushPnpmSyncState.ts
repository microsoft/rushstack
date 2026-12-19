// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import * as path from 'node:path';

import * as semver from 'semver';

import { FileSystem, type FolderItem, JsonFile, Objects } from '@rushstack/node-core-library';

import { FlagFile } from '../../api/FlagFile';
import type { Subspace } from '../../api/Subspace';
import { RushConstants } from '../RushConstants';
import { getEffectiveAllowBuilds } from './EffectivePnpmOptions';
import type { PnpmOptionsConfiguration } from './PnpmOptionsConfiguration';

/**
 * PNPM keeps the edit folders and state of `pnpm patch` here, under the subspace's node_modules.
 * Rush never moves or deletes them; only PNPM and the user do.
 */
export const PNPM_PATCH_EDITS_FOLDER_NAME: string = '.pnpm_patches';

/**
 * The generated PNPM inputs that a `rush-pnpm` command had before PNPM changed them. It exists only
 * until Rush has saved the result, so that an interrupted command can be retried from the same state.
 */
export const RUSH_PNPM_ROLLBACK_FILENAME: string = 'rush-pnpm-rollback.json';

export interface IRushPnpmRollback {
  // Generated files relative to the subspace temp folder.
  files: Record<string, string>;
  absentFiles?: string[];
  patchFiles?: Record<string, string>;
  // Decisions being saved, to distinguish an interrupted save from an interrupted install.
  allowBuilds?: Record<string, boolean>;
  onlyBuiltDependencies?: string[];
}

export async function readRushPnpmRollbackAsync(folder: string): Promise<IRushPnpmRollback | undefined> {
  const file: string = `${folder}/${RUSH_PNPM_ROLLBACK_FILENAME}`;
  let interrupted: IRushPnpmRollback;
  try {
    interrupted = await JsonFile.loadAsync(file);
  } catch (error) {
    if (FileSystem.isNotExistError(error)) return undefined;
    throw error;
  }
  if (
    !interrupted?.files ||
    typeof interrupted.files !== 'object' ||
    Array.isArray(interrupted.files) ||
    !(
      RushConstants.pnpmWorkspaceFileName in interrupted.files ||
      interrupted.absentFiles?.includes(RushConstants.pnpmWorkspaceFileName)
    )
  ) {
    throw new Error(`Invalid rush-pnpm recovery file: "${file}".`);
  }
  return interrupted;
}

export function wereBuildDecisionsSaved(
  interrupted: IRushPnpmRollback,
  options: PnpmOptionsConfiguration
): boolean {
  if (interrupted.allowBuilds) {
    const decisions: Record<string, boolean> = getEffectiveAllowBuilds(options) ?? {};
    return Object.entries(interrupted.allowBuilds).every(([name, value]) => decisions[name] === value);
  }
  return (
    !!interrupted.onlyBuiltDependencies &&
    Objects.areDeepEqual(interrupted.onlyBuiltDependencies, options.globalOnlyBuiltDependencies)
  );
}

/** A locked install has regenerated the manifests and patches, but not PNPM's pending builds. */
export async function recoverPendingBuildsBeforeInstallAsync(
  subspace: Subspace,
  options: PnpmOptionsConfiguration
): Promise<void> {
  const folder: string = subspace.getSubspaceTempFolderPath();
  const interrupted: IRushPnpmRollback | undefined = await readRushPnpmRollbackAsync(folder);
  if (!interrupted) return;
  const modules: string = `${RushConstants.nodeModulesFolderName}/${RushConstants.pnpmModulesFilename}`;
  if (!wereBuildDecisionsSaved(interrupted, options)) {
    if (interrupted.files[modules] !== undefined) {
      await FileSystem.writeFileAsync(`${folder}/${modules}`, interrupted.files[modules], {
        ensureFolderExists: true
      });
    } else if (interrupted.absentFiles?.includes(modules)) {
      await FileSystem.deleteFileAsync(`${folder}/${modules}`);
    }
  }
  // PNPM can discover different pending builds even when its install subsequently fails.
  await FileSystem.deleteFileAsync(`${folder}/${RUSH_PNPM_ROLLBACK_FILENAME}`);
}

// PNPM selects the exact key first, then a matching range, then the package-wide patch.
function _getRemovedPatchKey(
  edit: string,
  patchKeys: readonly string[],
  removed: ReadonlySet<string>
): string | undefined {
  const separator: number = edit.indexOf('@', 1);
  if (separator < 0) return undefined;
  const version: string = edit.slice(separator + 1);
  if (!semver.valid(version)) return undefined;
  if (patchKeys.includes(edit)) return removed.has(edit) ? edit : undefined;

  const pkg: string = edit.slice(0, separator);
  let fallback: string | undefined;
  let hasMatchingRange: boolean = false;
  for (const key of patchKeys) {
    if (key === pkg) {
      fallback = key;
    } else if (key.startsWith(`${pkg}@`)) {
      const range: string = key.slice(separator + 1).trim();
      if (range === '*') {
        fallback = key;
      } else if (!semver.valid(range) && semver.satisfies(version, range)) {
        // PNPM cannot disambiguate overlapping ranges. Don't let their order hide an occupied edit.
        if (removed.has(key)) return key;
        hasMatchingRange = true;
      }
    }
  }
  return !hasMatchingRange && fallback && removed.has(fallback) ? fallback : undefined;
}

/**
 * PNPM 10 leaves the default edit folder occupied after patch-remove. Like `pnpm patch`, check
 * the folder itself: state.json can outlive a moved edit, and custom edit paths don't block reuse.
 */
export async function checkPnpm10PatchRemovalAsync(
  tempFolder: string,
  patchKeys: readonly string[],
  removed: ReadonlySet<string>
): Promise<void> {
  const edits: string = path.join(
    tempFolder,
    RushConstants.nodeModulesFolderName,
    PNPM_PATCH_EDITS_FOLDER_NAME
  );
  if (!patchKeys.some((key) => removed.has(key)) || !(await FileSystem.existsAsync(edits))) return;

  for (const item of await FileSystem.readFolderItemsAsync(edits)) {
    if (!item.isDirectory() && !item.isSymbolicLink()) continue;
    if (item.name.startsWith('@') && !patchKeys.some((key) => key.startsWith(`${item.name}/`))) continue;
    // PNPM uses <name>@<resolved version> even for a patch applying to every version of <name>.
    const scoped: boolean = item.name.startsWith('@');
    const entries: FolderItem[] = scoped
      ? await FileSystem.readFolderItemsAsync(path.join(edits, item.name))
      : [item];
    for (const entry of entries) {
      if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
      const name: string = scoped ? `${item.name}/${entry.name}` : entry.name;
      const key: string | undefined = _getRemovedPatchKey(name, patchKeys, removed);
      if (!key) continue;
      const folder: string = path.join(edits, name);
      if ((await FileSystem.readFolderItemNamesAsync(folder)).length) {
        throw new Error(
          `Cannot remove "${key}" because PNPM 10 would leave its patch edit folder occupied: "${folder}". ` +
            'Move this folder outside the Rush temp folder to keep your edits, then retry "rush-pnpm patch-remove".'
        );
      }
    }
  }
}

// Edits are shared, but each variant publishes a different lockfile.
export function getPnpmPatchRefreshFlag(tempFolder: string, variant: string | undefined): FlagFile {
  return new FlagFile(
    tempFolder,
    `.pnpm-patch-refresh${variant ? `-${encodeURIComponent(variant)}` : ''}`,
    {}
  );
}

/** Every variant of the subspace uses the same patches, so each of its lockfiles must be refreshed. */
export async function markPnpmPatchRefreshPendingAsync(
  tempFolder: string,
  variants: Iterable<string>
): Promise<void> {
  for (const variant of [undefined, ...variants]) {
    await getPnpmPatchRefreshFlag(tempFolder, variant).createAsync();
  }
}
