// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import * as path from 'node:path';
import { randomBytes } from 'node:crypto';
import { open, rename } from 'node:fs/promises';

import * as semver from 'semver';

import { FileConstants, FileSystem, type FolderItem, JsonFile, Path } from '@rushstack/node-core-library';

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

/**
 * `rush-pnpm` holds this lock, in the common temp folder, in addition to the repository lock. Automatic
 * installs of commands that run without the repository lock take it while they regenerate PNPM's inputs.
 */
export const RUSH_PNPM_LOCK_NAME: string = 'rush-pnpm';

// Identifies the rush-pnpm process that holds the lock to the processes that PNPM starts for it.
const RUSH_PNPM_LOCK_OWNER: string = '_RUSH_PNPM_LOCK_OWNER';

export interface IRushPnpmRollback {
  // Generated files relative to the subspace temp folder.
  files: Record<string, string>;
  absentFiles?: string[];
  patchFiles?: Record<string, string>;
  // Committed patch files being added, changed or removed. Those no mapping refers to are discarded.
  publishingPatchFiles?: string[];
  // Patch files outside the generated folder that mappings referred to, by absolute path. PNPM deletes
  // the file of a patch that it removes, which Rush restores while its configuration still uses it.
  protectedPatchFiles?: Record<string, string>;
  // Decisions being saved, to distinguish an interrupted save from an interrupted install.
  allowBuilds?: Record<string, boolean>;
  onlyBuiltDependencies?: string[];
  ignoredBuiltDependencies?: string[];
}

const TEMPORARY_FILE_SUFFIX: RegExp = /^\.[0-9a-f]{16}\.tmp$/;

/** Whether `name` is a temporary file that {@link writeFileAtomicallyAsync} created for `target`. */
export function isTemporaryFileFor(name: string, target: string): boolean {
  return name.startsWith(target) && TEMPORARY_FILE_SUFFIX.test(name.slice(target.length));
}

/** Readers see either the previous contents or the new contents, never a partial write. */
export async function writeFileAtomicallyAsync(file: string, contents: string): Promise<void> {
  await FileSystem.ensureFolderAsync(path.dirname(file));
  // Other files in the folder, including patch files that a mapping refers to, can have any name.
  const temporary: string = `${file}.${randomBytes(8).toString('hex')}.tmp`;
  await (await open(temporary, 'wx')).close();
  try {
    await FileSystem.writeFileAsync(temporary, contents);
    await rename(temporary, file);
  } catch (error) {
    await FileSystem.deleteFileAsync(temporary);
    throw error;
  }
}

/** Only publishes a complete record. */
export async function saveRushPnpmRollbackAsync(folder: string, rollback: IRushPnpmRollback): Promise<void> {
  const file: string = `${folder}/${RUSH_PNPM_ROLLBACK_FILENAME}`;
  await JsonFile.saveAsync(rollback, `${file}.tmp`, { ensureFolderExists: true });
  await rename(`${file}.tmp`, file);
}

/** Lets a Rush command that PNPM starts for `rush-pnpm` recognize the lock that `rush-pnpm` holds. */
export function setRushPnpmLockOwner(environment: NodeJS.ProcessEnv, folder: string): void {
  environment[RUSH_PNPM_LOCK_OWNER] = `${process.pid}:${folder}`;
}

/**
 * Identifies this process as the holder of the `rush-pnpm` lock to every process that it starts, including
 * lifecycle scripts and hooks of an install, until the returned function is called.
 */
export function markRushPnpmLockOwner(folder: string): () => void {
  const previous: string | undefined = process.env[RUSH_PNPM_LOCK_OWNER];
  setRushPnpmLockOwner(process.env, folder);
  return () => {
    if (previous === undefined) {
      delete process.env[RUSH_PNPM_LOCK_OWNER];
    } else {
      process.env[RUSH_PNPM_LOCK_OWNER] = previous;
    }
  };
}

/**
 * Whether a Rush process that started this process holds the `rush-pnpm` lock. That process waits for this
 * one to exit before releasing the lock, so waiting for the lock would never end.
 */
export function isRushPnpmLockHeldByParent(folder: string, environment: NodeJS.ProcessEnv): boolean {
  const match: RegExpExecArray | null = /^(\d+):(.+)$/s.exec(environment[RUSH_PNPM_LOCK_OWNER] ?? '');
  // Within one process, such as a long-running one, another operation releases the lock independently.
  if (!match || match[2] !== folder || Number(match[1]) === process.pid) return false;
  try {
    // The variable outlives the command in processes that keep running after it exits.
    process.kill(Number(match[1]), 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

function _getPathKey(file: string): string {
  const resolved: string = path.resolve(file);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

/** The patch files outside the generated patches folder that these mappings refer to. */
export async function readProtectedPatchFilesAsync(
  tempFolder: string,
  patchedDependencies: Record<string, string> | undefined
): Promise<Record<string, string> | undefined> {
  const generated: string = path.join(tempFolder, RushConstants.pnpmPatchesFolderName);
  let protectedFiles: Record<string, string> | undefined;
  for (const value of Object.values(patchedDependencies ?? {})) {
    const file: string = path.resolve(tempFolder, value);
    if (Path.isUnder(file, generated)) continue;
    try {
      (protectedFiles ??= {})[file] = await FileSystem.readFileAsync(file);
    } catch (error) {
      if (!FileSystem.isNotExistError(error)) throw error;
    }
  }
  return protectedFiles;
}

/**
 * Restores the protected patch files that PNPM deleted while these mappings, as saved, still refer to them.
 * A generated patch refers to the committed file that Rush copies to the generated folder.
 * A file that still exists may contain newer edits, so it is kept.
 */
export async function restoreProtectedPatchFilesAsync(
  tempFolder: string,
  committedFolder: string,
  protectedFiles: Record<string, string> | undefined,
  patchedDependencies: Record<string, string> | undefined
): Promise<void> {
  if (!protectedFiles) return;
  const generated: string = path.join(tempFolder, RushConstants.pnpmPatchesFolderName);
  const referenced: Set<string> = new Set();
  for (const value of Object.values(patchedDependencies ?? {})) {
    const file: string = path.resolve(tempFolder, value);
    referenced.add(
      _getPathKey(
        Path.isUnder(file, generated) ? path.join(committedFolder, path.relative(generated, file)) : file
      )
    );
  }
  for (const [file, contents] of Object.entries(protectedFiles)) {
    if (referenced.has(_getPathKey(file)) && !(await FileSystem.existsAsync(file))) {
      await writeFileAtomicallyAsync(file, contents);
    }
  }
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
  const { onlyBuiltDependencies, ignoredBuiltDependencies } = interrupted;
  if (!onlyBuiltDependencies && !ignoredBuiltDependencies) return false;
  // PNPM 10 only adds names to these lists, and later edits may have added or reordered names.
  const allowed: Set<string> = new Set(options.globalOnlyBuiltDependencies);
  const ignored: unknown = options.pnpmWorkspaceSettings?.ignoredBuiltDependencies;
  const denied: Set<unknown> = new Set(Array.isArray(ignored) ? ignored : []);
  return (
    (onlyBuiltDependencies ?? []).every((name) => allowed.has(name)) &&
    (ignoredBuiltDependencies ?? []).every((name) => denied.has(name))
  );
}

/** Restores PNPM's pending builds as they were before an interrupted command that did not save its decisions. */
async function _restorePendingBuildsAsync(
  folder: string,
  interrupted: IRushPnpmRollback,
  options: PnpmOptionsConfiguration
): Promise<void> {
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
}

/**
 * A locked install reads the installed layout and the configured patches first, which an interrupted
 * command may have left unreadable or deleted.
 */
export async function restorePendingBuildsBeforeInstallAsync(
  subspace: Subspace,
  options: PnpmOptionsConfiguration,
  patchedDependencies: Record<string, string> | undefined
): Promise<void> {
  const folder: string = subspace.getSubspaceTempFolderPath();
  const interrupted: IRushPnpmRollback | undefined = await readRushPnpmRollbackAsync(folder);
  if (!interrupted) return;
  await _restorePendingBuildsAsync(folder, interrupted, options);
  await restoreProtectedPatchFilesAsync(
    folder,
    subspace.getSubspacePnpmPatchesFolderPath(),
    interrupted.protectedPatchFiles,
    patchedDependencies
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
  await _restorePendingBuildsAsync(folder, interrupted, options);
  // PNPM can discover different pending builds even when its install subsequently fails.
  await FileSystem.deleteFileAsync(`${folder}/${RUSH_PNPM_ROLLBACK_FILENAME}`);
}

/**
 * Rush regenerated these inputs from the current configuration, which replaces PNPM's unsaved changes.
 * An interrupted command must not later restore the older inputs over newer settings.
 */
export async function updateInterruptedInputsAsync(subspace: Subspace): Promise<void> {
  const folder: string = subspace.getSubspaceTempFolderPath();
  const interrupted: IRushPnpmRollback | undefined = await readRushPnpmRollbackAsync(folder);
  if (!interrupted) return;
  let changed: boolean = false;
  for (const name of [RushConstants.pnpmWorkspaceFileName, FileConstants.PackageJson]) {
    if (!(name in interrupted.files) && !interrupted.absentFiles?.includes(name)) continue;
    let contents: string;
    try {
      contents = await FileSystem.readFileAsync(`${folder}/${name}`);
    } catch (error) {
      if (FileSystem.isNotExistError(error)) continue;
      throw error;
    }
    if (interrupted.files[name] !== contents) {
      interrupted.files[name] = contents;
      if (interrupted.absentFiles) {
        interrupted.absentFiles = interrupted.absentFiles.filter((file) => file !== name);
      }
      changed = true;
    }
  }
  if (changed) await saveRushPnpmRollbackAsync(folder, interrupted);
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

  // PNPM names a folder after the dependency's specifier, or only its alias for one that isn't a version, such
  // as a GitHub dependency. The patch-commit key comes from the package's manifest, so use that for its folders.
  const created: Set<string> = new Set();
  try {
    const state: Record<string, unknown> = await JsonFile.loadAsync(path.join(edits, 'state.json'));
    for (const editFolder of Object.keys(state ?? {})) {
      const normalized: string = editFolder.replace(/\\/g, '/');
      const marker: string = `/${PNPM_PATCH_EDITS_FOLDER_NAME}/`;
      const index: number = normalized.lastIndexOf(marker);
      if (index >= 0) created.add(normalized.slice(index + marker.length));
    }
  } catch {
    // Without PNPM's record, check the folders by their names.
  }

  for (const item of await FileSystem.readFolderItemsAsync(edits)) {
    if (!item.isDirectory() && !item.isSymbolicLink()) continue;
    const scoped: boolean = item.name.startsWith('@');
    const entries: FolderItem[] = scoped
      ? await FileSystem.readFolderItemsAsync(path.join(edits, item.name))
      : [item];
    for (const entry of entries) {
      if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
      const name: string = scoped ? `${item.name}/${entry.name}` : entry.name;
      const folder: string = path.join(edits, name);
      let id: string = name;
      // A folder named after a version is the one that "pnpm patch" would reuse, even if its manifest
      // changed. PNPM names other folders after the specifier, such as "demo@1" for a GitHub dependency.
      const separator: number = name.indexOf('@', 1);
      if (created.has(name) && (separator < 0 || !semver.valid(name.slice(separator + 1)))) {
        try {
          const manifest: { name?: unknown; version?: unknown } = await JsonFile.loadAsync(
            path.join(folder, FileConstants.PackageJson)
          );
          if (typeof manifest.name === 'string' && typeof manifest.version === 'string') {
            id = `${manifest.name}@${manifest.version}`;
          }
        } catch {
          // Check an unreadable edit by its folder name.
        }
      }
      // PNPM uses <name>@<resolved version> even for a patch applying to every version of <name>.
      const key: string | undefined = _getRemovedPatchKey(id, patchKeys, removed);
      if (!key) continue;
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
