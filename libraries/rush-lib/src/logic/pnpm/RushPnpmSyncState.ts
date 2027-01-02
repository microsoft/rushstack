// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import * as path from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { lstatSync, readlinkSync, realpathSync, type Stats } from 'node:fs';
import { chmod, link, open, rename, symlink } from 'node:fs/promises';

import * as semver from 'semver';

import {
  Async,
  FileConstants,
  FileSystem,
  type FolderItem,
  InternalError,
  JsonFile,
  type JsonNull,
  LockFile,
  Path
} from '@rushstack/node-core-library';
import type { ITerminal } from '@rushstack/terminal';

import { FlagFile } from '../../api/FlagFile';
import { LastInstallFlag } from '../../api/LastInstallFlag';
import type { Subspace } from '../../api/Subspace';
import { RushConstants } from '../RushConstants';
import {
  getEffectiveAllowBuilds,
  getEffectivePatchedDependencies,
  mergePnpmCatalogs,
  type PnpmCatalogs
} from './EffectivePnpmOptions';
import { formatPnpmCatalogSpecifier } from './PnpmCatalogReference';
import { checkForInterruptedPnpmSave, tryPublishPnpmFile } from './PnpmFilePublication';
import { normalizePatchedDependencies, type PnpmOptionsConfiguration } from './PnpmOptionsConfiguration';
import { PNPM_WORKSPACE_YAML_FORMAT } from './PnpmYamlCommon';

/**
 * PNPM keeps the edit folders and state of `pnpm patch` here, under the subspace's node_modules.
 * Rush never moves or deletes them; only PNPM and the user do.
 */
export const PNPM_PATCH_EDITS_FOLDER_NAME: string = '.pnpm_patches';

/**
 * The folder, with links resolved, that a link named `.pnpm_patches` in a node_modules folder points to,
 * or `undefined` if the edits are not behind a link.
 */
export function getPatchEditsLinkTarget(nodeModulesFolder: string): string | undefined {
  const edits: string = path.join(nodeModulesFolder, PNPM_PATCH_EDITS_FOLDER_NAME);
  return FileSystem.getLinkStatistics(edits).isSymbolicLink() ? realpathSync.native(edits) : undefined;
}

const MAX_LINK_HOPS: number = 40;

/**
 * The links that the one named `.pnpm_patches` goes through to reach the edits, as they are located in the file
 * system, or nothing if the edits are not behind a link. Deleting one of them leaves `.pnpm_patches` pointing
 * at nothing, although the edits survive.
 */
export function getPatchEditsLinkChain(nodeModulesFolder: string): string[] {
  const edits: string = path.join(nodeModulesFolder, PNPM_PATCH_EDITS_FOLDER_NAME);
  if (!FileSystem.getLinkStatistics(edits).isSymbolicLink()) {
    return [];
  }
  const links: string[] = [];
  const pending: string[] = [];
  // Name by name, so that a ".." after a link is relative to its target. A backslash is part of a name on POSIX.
  const separator: RegExp = process.platform === 'win32' ? /[\\/]+/ : /\/+/;
  const follow = (directory: string, linkPath: string): string => {
    const target: string = readlinkSync(linkPath);
    const { root } = path.parse(target);
    pending.unshift(...target.slice(root.length).split(separator).filter(Boolean));
    return root || directory;
  };
  let resolved: string = follow(realpathSync.native(nodeModulesFolder), edits);
  for (let hops: number = 0; pending.length > 0; ) {
    const name: string = pending.shift()!;
    if (name === '..') {
      resolved = path.dirname(resolved);
    } else if (name !== '.') {
      const candidate: string = path.join(resolved, name);
      if (lstatSync(candidate, { throwIfNoEntry: false })?.isSymbolicLink()) {
        if (++hops > MAX_LINK_HOPS) {
          throw new Error(`Too many links lead from "${edits}" to the unfinished "pnpm patch" edits.`);
        }
        links.push(candidate);
        resolved = follow(resolved, candidate);
      } else {
        resolved = candidate;
      }
    }
  }
  return links;
}

/**
 * The items to keep when emptying a node_modules folder that has unfinished `pnpm patch` edits. Rush can't
 * keep the edits behind a link that points into the folder it empties, since that would take the edits along.
 * Such edits, and links that lead to them, must be moved out first.
 */
export function getPatchEditsItemsToKeep(nodeModulesFolder: string): string[] {
  const target: string | undefined = getPatchEditsLinkTarget(nodeModulesFolder);
  if (target !== undefined) {
    const emptied: string = realpathSync.native(nodeModulesFolder);
    const editsLink: string = path.join(nodeModulesFolder, PNPM_PATCH_EDITS_FOLDER_NAME);
    if (Path.isUnderOrEqual(target, emptied)) {
      throw new Error(
        `Emptying "${nodeModulesFolder}" would delete the unfinished "pnpm patch" edits that the link` +
          ` "${editsLink}" points to: "${target}".` +
          ` Move them outside the Rush temp folder, or delete them, then try again.`
      );
    }
    const deleted: string | undefined = getPatchEditsLinkChain(nodeModulesFolder).find((hop) =>
      Path.isUnderOrEqual(hop, emptied)
    );
    if (deleted !== undefined) {
      throw new Error(
        `Emptying "${nodeModulesFolder}" would delete the link "${deleted}" that "${editsLink}" goes through to` +
          ` reach the unfinished "pnpm patch" edits in "${target}". Link "${editsLink}" to them directly, or` +
          ` delete them, then try again.`
      );
    }
  }
  return [PNPM_PATCH_EDITS_FOLDER_NAME];
}

/**
 * The generated PNPM inputs that a `rush-pnpm` command had before PNPM changed them. It exists only
 * until Rush has saved the result, so that an interrupted command can be retried from the same state.
 */
export const RUSH_PNPM_ROLLBACK_FILENAME: string = 'rush-pnpm-rollback.json';

/**
 * `rush-pnpm`, installs and purges share this lock in the common temp folder, including automatic installs
 * of commands that can run without the repository lock.
 */
export const RUSH_PNPM_LOCK_NAME: string = 'rush-pnpm';

/**
 * While a process holds the `rush-pnpm` lock, this file in the lock's folder has a token that is unique to that
 * acquisition. Processes that the holder starts inherit the token, so they can tell if the lock is still held for them.
 */
export const RUSH_PNPM_LOCK_OWNER_FILENAME: string = 'rush-pnpm.owner';

// Identifies the Rush processes that hold the lock, in this or another repository, to the processes they start.
const RUSH_PNPM_LOCK_OWNER: string = '_RUSH_PNPM_LOCK_OWNER';

// LockFile includes the process ID in the filename on Linux and macOS, but not on Windows.
const PACK_LOCK_FILE: RegExp = /^(rush-pnpm-pack-[a-f0-9]{32})(?:#\d+)?\.lock$/;

// Serializes a pack's registration with an install's check for running packs.
export const PACK_ENTRY_LOCK_NAME: string = 'rush-pnpm-pack-entry';

// How often an install that waits for another one tries again to take the lock, as `LockFile.acquireAsync` does.
const LOCK_RETRY_INTERVAL_MS: number = 100;

// The tokens of the `rush-pnpm` locks that this process holds, by folder identity.
const _rushPnpmLockTokens: Map<string, string> = new Map();

export interface IProtectedPatchFileAttributes {
  // The permissions of a file, which its contents do not show. Not recorded on Windows.
  mode?: number;
  // What a link to the patch file leads to, as written in the link. PNPM unlinks a link and keeps its target.
  linkTarget?: string;
}

export interface IRushPnpmRollback {
  // Generated files relative to the subspace temp folder. A catalog command records only the workspace file.
  files: Record<string, string>;
  absentFiles?: string[];
  patchFiles?: Record<string, string>;
  // Committed patch files being added, changed or removed. Those no mapping refers to are discarded.
  publishingPatchFiles?: string[];
  // The hashes of the contents that Rush publishes or removes. Only a file that still has them is discarded.
  publishingPatchFileHashes?: Record<string, string>;
  // Patch files outside the generated folder that mappings referred to, by absolute path. PNPM deletes
  // the file of a patch that it removes, which Rush restores while its configuration still uses it.
  protectedPatchFiles?: Record<string, string>;
  // How to restore a protected file as it was, by the same paths. Journals from older versions have none.
  protectedPatchFileAttributes?: Record<string, IProtectedPatchFileAttributes>;
  // Committed patch files that existed before and are being rewritten. A mapping saved concurrently
  // may no longer refer to them, but they are never discarded.
  changedPatchFiles?: string[];
  // Whether the command is done saving its patch mappings. Until then, recovery restores every protected file
  // that PNPM deleted, since the mappings may have been changed by someone else and not by this command.
  patchMappingsSaved?: boolean;
  // Decisions being saved, to distinguish an interrupted save from an interrupted install.
  allowBuilds?: Record<string, boolean>;
  onlyBuiltDependencies?: string[];
  ignoredBuiltDependencies?: string[];
}

/**
 * Publish complete contents, never a partial write. The contents of a link go to the file that it leads to, which
 * keeps the link.
 *
 * @param shouldReplace - Receives the current contents, if any, after the new contents are staged, which can take
 * long enough for an editor to save the file. The file is replaced only if it returns true, and it can throw to stop.
 */
export async function writeFileAtomicallyAsync(
  file: string,
  contents: string,
  shouldReplace?: (current: string | undefined) => boolean
): Promise<void> {
  await FileSystem.ensureFolderAsync(path.dirname(file));
  // The staged copy is linked into place, so it must be in the file system of the file that it replaces.
  const target: string = _resolveFileLink(file);
  // Other files in the folder, including patch files that a mapping refers to, can have any name.
  const temporary: string = `${target}.${randomBytes(8).toString('hex')}.tmp`;
  // A replacement gets the permissions of its file, but nobody else can read its contents while it is staged, since
  // the file may be private. A new file gets the default permissions.
  const permissions: number | undefined = _tryGetPermissions(target);
  await (await open(temporary, 'wx', permissions === undefined ? undefined : 0o600)).close();
  try {
    await FileSystem.writeFileAsync(temporary, contents);
    if (permissions !== undefined) await chmod(temporary, permissions);
    if (shouldReplace) {
      const current: string | undefined = _tryReadFile(file);
      if (shouldReplace(current)) {
        if (current === undefined) {
          await link(temporary, file);
        } else if (
          // A link that leads elsewhere now was changed, and its contents are not the ones that were checked.
          !Path.isEqual(_resolveFileLink(file), target) ||
          !tryPublishPnpmFile(target, current, temporary)
        ) {
          _throwPatchFileChanged(path.dirname(file), path.basename(file));
        }
      }
      await FileSystem.deleteFileAsync(temporary);
      return;
    }
    await rename(temporary, target);
  } catch (error) {
    await FileSystem.deleteFileAsync(temporary);
    throw error;
  }
}

// A link that leads nowhere has no file to replace.
function _resolveFileLink(file: string): string {
  if (!lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink()) return file;
  try {
    return realpathSync.native(file);
  } catch (error) {
    if (FileSystem.isNotExistError(error)) return file;
    throw error;
  }
}

// On Windows, the permission bits only tell whether the file is read-only.
function _tryGetPermissions(file: string): number | undefined {
  if (process.platform === 'win32') return undefined;
  const stats: Stats | undefined = lstatSync(file, { throwIfNoEntry: false });
  // eslint-disable-next-line no-bitwise
  return stats?.isFile() ? stats.mode & 0o777 : undefined;
}

function _tryReadFile(file: string): string | undefined {
  try {
    return FileSystem.readFile(file);
  } catch (error) {
    if (FileSystem.isNotExistError(error)) return undefined;
    throw error;
  }
}

/**
 * Writes the file only if it does not exist, without ever replacing one that another process creates meanwhile.
 * Returns whether it wrote the file.
 *
 * @param permissions - The permission bits of the new file. Nobody else can read the contents while it is staged.
 */
export async function writeFileIfAbsentAsync(
  file: string,
  contents: string,
  permissions?: number
): Promise<boolean> {
  // Staging a copy would fail in a read-only folder, even though an existing file needs no write.
  if (await FileSystem.existsAsync(file)) return false;
  await FileSystem.ensureFolderAsync(path.dirname(file));
  const temporary: string = `${file}.${randomBytes(8).toString('hex')}.tmp`;
  await (await open(temporary, 'wx', permissions === undefined ? undefined : 0o600)).close();
  try {
    await FileSystem.writeFileAsync(temporary, contents);
    if (permissions !== undefined) await chmod(temporary, permissions);
    try {
      // Unlike a rename, a link fails instead of replacing an existing file.
      await link(temporary, file);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') return false;
      // An interrupted copy would leave an incomplete file, which a retry then keeps as an edit.
      throw new Error(
        `Cannot restore "${file}": ${(error as Error).message}.` +
          '  Restore the file, for example from Git, then run the command again.'
      );
    }
    return true;
  } finally {
    await FileSystem.deleteFileAsync(temporary);
  }
}

/**
 * Only publishes a complete record. It holds the contents of protected patch files, so only its owner can read it,
 * also while it is staged and if an earlier process left a staged copy that others can read.
 */
export async function saveRushPnpmRollbackAsync(folder: string, rollback: IRushPnpmRollback): Promise<void> {
  const file: string = `${folder}/${RUSH_PNPM_ROLLBACK_FILENAME}`;
  const temporary: string = `${file}.tmp`;
  await FileSystem.ensureFolderAsync(folder);
  await FileSystem.deleteFileAsync(temporary);
  await (await open(temporary, 'wx', 0o600)).close();
  try {
    await JsonFile.saveAsync(rollback, temporary);
    await rename(temporary, file);
  } catch (error) {
    await FileSystem.deleteFileAsync(temporary);
    throw error;
  }
}

// The same folder can be reached through different paths, such as a junction or a symbolic link.
function _getFolderIdentity(folder: string): string {
  let resolved: string = path.resolve(folder);
  try {
    resolved = realpathSync.native(resolved);
  } catch {
    // Compare a missing folder by its path.
  }
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function _readRushPnpmLockOwners(environment: NodeJS.ProcessEnv): [number, string, string][] {
  const value: string | undefined = environment[RUSH_PNPM_LOCK_OWNER];
  if (!value) return [];
  try {
    const owners: unknown = JSON.parse(value);
    if (Array.isArray(owners)) {
      return owners.filter(
        (owner: unknown): owner is [number, string, string] =>
          Array.isArray(owner) &&
          typeof owner[0] === 'number' &&
          typeof owner[1] === 'string' &&
          typeof owner[2] === 'string'
      );
    }
  } catch {
    // Not a list of owners.
  }
  return [];
}

/**
 * Lets a Rush command that this process starts recognize the lock that this process holds. Each Rush process
 * in a chain of nested commands, possibly in different repositories, adds itself to the owners it inherited.
 */
export function setRushPnpmLockOwner(
  environment: NodeJS.ProcessEnv,
  folder: string,
  packToken?: string
): void {
  const identity: string = _getFolderIdentity(folder);
  const token: string | undefined = packToken ?? _rushPnpmLockTokens.get(identity);
  if (token === undefined) {
    throw new InternalError(`This process does not hold the "${RUSH_PNPM_LOCK_NAME}" lock in ${folder}`);
  }
  const owners: [number, string, string][] = _readRushPnpmLockOwners(environment).filter(
    ([pid, owned]) => pid !== process.pid || owned !== identity
  );
  owners.push([process.pid, identity, token]);
  environment[RUSH_PNPM_LOCK_OWNER] = JSON.stringify(owners);
}

/**
 * Identifies this process as the holder of the `rush-pnpm` lock to every process that it starts, including
 * lifecycle scripts and hooks of an install, until the returned function is called.
 */
function _markRushPnpmLockOwner(folder: string): () => void {
  setRushPnpmLockOwner(process.env, folder);
  const [markedPid, markedFolder, markedToken]: [number, string, string] = _readRushPnpmLockOwners(
    process.env
  ).at(-1)!;
  return () => {
    // Remove only this hold's entry. Holds for other repositories can overlap in this process and end in any order.
    const owners: [number, string, string][] = _readRushPnpmLockOwners(process.env).filter(
      ([pid, owned, token]) => pid !== markedPid || owned !== markedFolder || token !== markedToken
    );
    if (owners.length) {
      process.env[RUSH_PNPM_LOCK_OWNER] = JSON.stringify(owners);
    } else {
      delete process.env[RUSH_PNPM_LOCK_OWNER];
    }
  };
}

function _tryReadRushPnpmLockToken(folder: string): string | undefined {
  try {
    return FileSystem.readFile(path.join(folder, RUSH_PNPM_LOCK_OWNER_FILENAME));
  } catch (error) {
    if (FileSystem.isNotExistError(error)) return undefined;
    throw error;
  }
}

/**
 * Whether a Rush process that started this process, directly or through other commands, holds the `rush-pnpm`
 * lock. That process waits for this one to exit before releasing the lock, so waiting for the lock would never end.
 */
export function isRushPnpmLockHeldByParent(folder: string, environment: NodeJS.ProcessEnv): boolean {
  const identity: string = _getFolderIdentity(folder);
  let currentToken: string | undefined | null = null;
  return _readRushPnpmLockOwners(environment).some(([pid, owned, token]) => {
    // Within one process, such as a long-running one, another operation releases the lock independently.
    if (pid === process.pid || _getFolderIdentity(owned) !== identity) return false;
    // A process that outlived the hold during which it started, or that started during an earlier hold,
    // inherited another token. Its parent does not wait for it.
    if (/^rush-pnpm-pack-[a-f0-9]{32}$/.test(token)) {
      if (!FileSystem.exists(LockFile.getLockFilePath(folder, token, pid))) return false;
    } else {
      if (currentToken === null) currentToken = _tryReadRushPnpmLockToken(folder);
      if (token !== currentToken) return false;
    }
    try {
      // The holder may also have ended without releasing the lock.
      process.kill(pid, 0);
      return true;
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === 'EPERM';
    }
  });
}

/** Register a reader while holding the install lock. Only registration, not packing, serializes siblings. */
export async function withPhasedPackLockAsync(
  folder: string,
  action: (token: string) => Promise<void>
): Promise<void> {
  const token: string = `rush-pnpm-pack-${randomBytes(16).toString('hex')}`;
  const registration: LockFile = await LockFile.acquireAsync(folder, PACK_ENTRY_LOCK_NAME);
  let reader: LockFile | undefined;
  try {
    try {
      const lock: LockFile | undefined = LockFile.tryAcquire(folder, RUSH_PNPM_LOCK_NAME);
      if (!lock) throw new Error('Another Rush command is installing dependencies in this repository.');
      try {
        reader = LockFile.tryAcquire(folder, token);
        if (!reader) throw new Error('Cannot register rush-pnpm pack.');
      } finally {
        lock.release();
      }
    } finally {
      registration.release();
    }
    await action(token);
  } finally {
    reader?.release();
  }
}

/** A terminated pack can leave a lock file, but not a live reader. Called under the pack registration lock. */
function _getActivePack(folder: string): string | undefined {
  for (const file of FileSystem.readFolderItemNames(folder)) {
    const name: string | undefined = PACK_LOCK_FILE.exec(file)?.[1];
    if (name) {
      const abandoned: LockFile | undefined = LockFile.tryAcquire(folder, name);
      if (!abandoned) return name;
      abandoned.release();
    }
  }
}

/**
 * Takes the install lock under the pack registration lock, so that a pack that starts meanwhile waits for the
 * check to end instead of failing because this holds the install lock. Returns the lock, or the pack that is
 * running, or neither if another command holds the install lock.
 */
async function _tryAcquireInstallLockAsync(folder: string): Promise<{ lock?: LockFile; pack?: string }> {
  const registration: LockFile = await LockFile.acquireAsync(folder, PACK_ENTRY_LOCK_NAME);
  try {
    const lock: LockFile | undefined = LockFile.tryAcquire(folder, RUSH_PNPM_LOCK_NAME);
    if (!lock) return {};
    let pack: string | undefined;
    try {
      pack = _getActivePack(folder);
    } catch (error) {
      lock.release();
      throw error;
    }
    if (!pack) return { lock };
    lock.release();
    return { pack };
  } finally {
    registration.release();
  }
}

/** Only an automatic install without the repository lock may wait for the install lock. */
export async function withRushPnpmLockAsync(
  folder: string,
  action: () => Promise<void>,
  waitTerminal?: ITerminal
): Promise<void> {
  let acquired: { lock?: LockFile; pack?: string } = await _tryAcquireInstallLockAsync(folder);
  let announced: boolean = false;
  while (!acquired.lock) {
    if (!waitTerminal) {
      throw new Error(
        'Another Rush command is installing dependencies in this repository. Wait for it to finish.'
      );
    }
    if (isRushPnpmLockHeldByParent(folder, process.env)) {
      throw new Error(
        'This command cannot install dependencies while the Rush command that started it is running' +
          ' "rush-pnpm" or installing dependencies. Run it after that command finishes.'
      );
    }
    if (!announced) {
      waitTerminal.writeLine('Waiting for another Rush command to finish installing dependencies...');
      announced = true;
    }
    // Let sibling packs register while we wait. Holding the install lock, even briefly and without the
    // registration lock, would make a pack that registers at that moment fail. Check again under the
    // registration lock before starting.
    if (acquired.pack) {
      (await LockFile.acquireAsync(folder, acquired.pack)).release();
    } else {
      await Async.sleepAsync(LOCK_RETRY_INTERVAL_MS);
    }
    acquired = await _tryAcquireInstallLockAsync(folder);
  }
  const { lock } = acquired;
  try {
    const identity: string = _getFolderIdentity(folder);
    const ownerFile: string = path.join(folder, RUSH_PNPM_LOCK_OWNER_FILENAME);
    // Replaces the token of an earlier holder that ended without deleting it.
    const token: string = randomBytes(16).toString('hex');
    await FileSystem.writeFileAsync(ownerFile, token, { ensureFolderExists: true });
    _rushPnpmLockTokens.set(identity, token);
    try {
      const unmarkLockOwner: () => void = _markRushPnpmLockOwner(folder);
      try {
        await action();
      } finally {
        unmarkLockOwner();
      }
    } finally {
      _rushPnpmLockTokens.delete(identity);
      try {
        await FileSystem.deleteFileAsync(ownerFile);
      } catch {
        // The next holder replaces the token.
      }
    }
  } finally {
    lock.release();
  }
}

// A mapping can reach a patch file through another folder path, such as a junction to the patches folder,
// or through a link to the file itself. The file itself may have been deleted, which leaves a link to it
// dangling, but the link still names it.
function _getPathKey(file: string): string {
  let resolved: string = path.resolve(file);
  for (let hops: number = 0; hops <= MAX_LINK_HOPS; hops++) {
    try {
      const real: string = realpathSync.native(resolved);
      return process.platform === 'win32' ? real.toLowerCase() : real;
    } catch {
      // A missing file is compared by the folder it is in, and a dangling link by the file it points to.
    }
    try {
      resolved = path.resolve(_getFolderIdentity(path.dirname(resolved)), readlinkSync(resolved));
    } catch {
      break;
    }
  }
  const name: string = path.basename(resolved);
  return path.join(
    _getFolderIdentity(path.dirname(resolved)),
    process.platform === 'win32' ? name.toLowerCase() : name
  );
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
 * How to restore the protected patch files as they are now: the permissions of a file that is private, and where a
 * link to a patch file leads, since PNPM unlinks a link and keeps the file that it leads to.
 */
export function readProtectedPatchFileAttributes(
  protectedFiles: Record<string, string> | undefined
): Record<string, IProtectedPatchFileAttributes> | undefined {
  let attributes: Record<string, IProtectedPatchFileAttributes> | undefined;
  for (const file of Object.keys(protectedFiles ?? {})) {
    if (lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink()) {
      (attributes ??= {})[file] = { linkTarget: readlinkSync(file) };
    } else {
      const mode: number | undefined = _tryGetPermissions(file);
      if (mode !== undefined) (attributes ??= {})[file] = { mode };
    }
  }
  return attributes;
}

/**
 * Restores a link where PNPM unlinked it, or otherwise the file. A link that cannot be created, as on Windows
 * without the privilege to create links, is restored as a file with the same contents.
 */
async function _restoreProtectedFileAsync(
  file: string,
  contents: string,
  attributes: IProtectedPatchFileAttributes | undefined
): Promise<boolean> {
  if (typeof attributes?.linkTarget === 'string') {
    // Whatever exists now, even a link that leads nowhere, is kept.
    if (lstatSync(file, { throwIfNoEntry: false })) return false;
    try {
      await FileSystem.ensureFolderAsync(path.dirname(file));
      await symlink(attributes.linkTarget, file, 'file');
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') return false;
    }
  }
  return await writeFileIfAbsentAsync(
    file,
    contents,
    // eslint-disable-next-line no-bitwise
    typeof attributes?.mode === 'number' ? attributes.mode & 0o777 : undefined
  );
}

/**
 * Restores the protected patch files that PNPM deleted while these mappings, as saved, still refer to them.
 * A generated patch refers to the committed file that Rush copies to the generated folder.
 * A file that still exists may contain newer edits, so it is kept.
 *
 * @param variants - If specified, a protected file that changed, which is kept, marks the lockfiles of the default
 * variant and these variants for a patch refresh. PNPM 8 lockfiles cannot show their patches to be outdated.
 * @param restoreUnreferenced - Whether to restore every deleted file, also those that no saved mapping refers to.
 * PNPM can take mappings from an included configuration, which can refer to any of the files, and a command that
 * has not saved its mappings cannot have removed them on purpose.
 * @param attributes - How to restore the files, which their contents do not show.
 * @returns The files that were restored although no saved mapping refers to them.
 */
export async function restoreProtectedPatchFilesAsync(
  tempFolder: string,
  committedFolder: string,
  protectedFiles: Record<string, string> | undefined,
  patchedDependencies: Record<string, string> | undefined,
  variants?: Iterable<string>,
  restoreUnreferenced: boolean = false,
  attributes?: Record<string, IProtectedPatchFileAttributes>
): Promise<string[]> {
  if (!protectedFiles) return [];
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
  const restoredUnreferenced: string[] = [];
  for (const [file, contents] of Object.entries(protectedFiles)) {
    const fileAttributes: IProtectedPatchFileAttributes | undefined =
      attributes && Object.hasOwn(attributes, file) ? attributes[file] : undefined;
    if (referenced.has(_getPathKey(file))) {
      // A file that exists, including one created meanwhile, may contain newer edits.
      await _restoreProtectedFileAsync(file, contents, fileAttributes);
    } else if (restoreUnreferenced && (await _restoreProtectedFileAsync(file, contents, fileAttributes))) {
      restoredUnreferenced.push(file);
    }
  }
  if (variants && (await _getChangedProtectedFilesAsync(protectedFiles)).size) {
    await markPnpmPatchRefreshPendingAsync(tempFolder, variants);
  }
  return restoredUnreferenced;
}

/**
 * PNPM 12 can take patch mappings from an included configuration or the environment, which Rush does not read or
 * cannot resolve, and which can refer to any committed patch file. Keeps these files that Rush would delete by
 * adding them to the referenced ones, and reports those that exist.
 */
export async function keepIncludedPatchFilesAsync(
  terminal: ITerminal,
  committedFolder: string,
  names: Iterable<string>,
  referenced: Set<string>
): Promise<void> {
  const kept: string[] = [];
  for (const name of names) {
    const key: string = getPatchFileKey(name);
    if (referenced.has(key)) continue;
    referenced.add(key);
    const file: string = path.resolve(committedFolder, name);
    if (await FileSystem.existsAsync(file)) kept.push(file);
  }
  reportIncludedPatchFiles(terminal, kept);
}

/** Reports the patch files that Rush kept or restored only because PNPM settings that it does not read may use them. */
export function reportIncludedPatchFiles(terminal: ITerminal, files: string[]): void {
  if (files.length) {
    terminal.writeWarningLine(
      `Rush kept ${files.map((file) => `"${file}"`).join(', ')}, which PNPM settings that Rush does not read, ` +
        'such as an included configuration, may refer to. Delete them if they are not needed.'
    );
  }
}

/** Reports the patch files that Rush restored because PNPM deleted them in a command that saved no mappings. */
function _reportRestoredPatchFiles(terminal: ITerminal, files: string[]): void {
  if (files.length) {
    terminal.writeWarningLine(
      `Rush restored ${files.map((file) => `"${file}"`).join(', ')}, which PNPM deleted during a "rush-pnpm" ` +
        'command that did not finish. No saved patch mapping refers to them. Delete them if they are not needed.'
    );
  }
}

async function _getChangedProtectedFilesAsync(
  protectedFiles: Record<string, string> | undefined
): Promise<Set<string>> {
  const changed: Set<string> = new Set();
  for (const [file, contents] of Object.entries(protectedFiles ?? {})) {
    if ((await tryReadFileAsync(file)) !== contents) changed.add(_getPathKey(file));
  }
  return changed;
}

/** A direct mapping can keep its path even though PNPM rewrote its patch. */
export async function getChangedProtectedPatchKeysAsync(
  folder: string,
  protectedFiles: Record<string, string> | undefined,
  mappings: Record<string, string> | undefined
): Promise<Set<string>> {
  const changed: Set<string> = await _getChangedProtectedFilesAsync(protectedFiles);
  const keys: Set<string> = new Set();
  if (changed.size) {
    for (const [key, file] of Object.entries(mappings ?? {})) {
      if (changed.has(_getPathKey(path.resolve(folder, file)))) keys.add(key);
    }
  }
  return keys;
}

/** Identifies a patch file by its path relative to the generated or committed patches folder. */
export function getPatchFileKey(name: string): string {
  const key: string = name.replace(/\\/g, '/');
  return process.platform === 'win32' ? key.toLowerCase() : key;
}

/**
 * The committed patch files that these mappings refer to, directly or through their generated copies.
 *
 * @param directOnly - Whether to omit the generated copies. PNPM deletes the file that a removed mapping refers to.
 */
export function getReferencedPatchFiles(
  tempFolder: string,
  committedFolder: string,
  patchedDependencies: Record<string, string> | undefined,
  directOnly: boolean = false
): Set<string> {
  const generated: string[] = directOnly ? [] : [path.join(tempFolder, RushConstants.pnpmPatchesFolderName)];
  const folders: string[] = [...generated, committedFolder].map(_getFolderIdentity);
  const referenced: Set<string> = new Set();
  for (const value of Object.values(patchedDependencies ?? {})) {
    const file: string = _getPathKey(path.resolve(tempFolder, value));
    const folder: string | undefined = folders.find((candidate) => Path.isUnder(file, candidate));
    if (folder) referenced.add(getPatchFileKey(path.relative(folder, file)));
  }
  return referenced;
}

// PNPM 9 uses the same unpadded base32 digest as the resolver-cache plugin's depPath/hash.ts.
export function getPnpm9PatchHash(contents: string): string {
  const alphabet: string = 'abcdefghijklmnopqrstuvwxyz234567';
  let result: string = '';
  let bits: number = 0;
  let buffer: number = 0;
  for (const byte of createHash('md5').update(contents).digest()) {
    // eslint-disable-next-line no-bitwise
    buffer = (buffer << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      // eslint-disable-next-line no-bitwise
      result += alphabet[(buffer >> bits) & 31];
    }
  }
  if (bits) {
    // eslint-disable-next-line no-bitwise
    result += alphabet[(buffer << (5 - bits)) & 31];
  }
  return result;
}

export function getPatchFileHash(contents: string): string {
  return createHash('sha256').update(contents).digest('hex');
}

/**
 * Rush publishes committed patch files before the mappings that refer to them, and deletes files only afterward.
 * Discards the added or removed files of an interrupted publication that no saved mapping refers to. Rewritten files
 * that existed before are kept, as are files edited since. Returns the edited files.
 *
 * @remarks
 * A process killed during a write can leave its temporary file beside the patch file. Rush keeps it, since a
 * matching name does not prove that Rush created it.
 */
export async function discardUnpublishedPatchFilesAsync(
  committedFolder: string,
  rollback: IRushPnpmRollback,
  referenced: ReadonlySet<string>
): Promise<string[]> {
  const kept: string[] = [];
  const changed: Set<string> = new Set(rollback.changedPatchFiles?.map(getPatchFileKey));
  for (const name of rollback.publishingPatchFiles ?? []) {
    const key: string = getPatchFileKey(name);
    if (!referenced.has(key) && !changed.has(key)) {
      const file: string = `${committedFolder}/${name}`;
      const contents: string | undefined = await tryReadFileAsync(file);
      if (contents === undefined) continue;
      // A file without the contents that Rush recorded was edited after the interruption.
      const hash: string | undefined = rollback.publishingPatchFileHashes?.[name];
      if (hash === undefined || getPatchFileHash(contents) !== hash || !tryPublishPnpmFile(file, contents)) {
        kept.push(name);
      }
    }
  }
  return kept;
}

/** Reports the unpublished or removed patch files that were edited, which Rush kept. */
export function reportKeptPatchFiles(
  terminal: ITerminal,
  committedFolder: string,
  kept: string[],
  when: string = 'after an interrupted "rush-pnpm" command'
): void {
  if (kept.length) {
    terminal.writeWarningLine(
      `Rush kept ${kept.map((name) => `"${name}"`).join(', ')} in ${committedFolder}, which changed ${when}.` +
        ' No patch mapping refers to them. Delete them if they are not needed.'
    );
  }
}

/**
 * Discards the files of an interrupted publication that no saved mapping refers to, and restores the protected files
 * that PNPM deleted while a saved mapping still refers to them. A command that did not finish saving its mappings
 * may have had them changed by someone else, so it restores every deleted file, and reports those that no saved
 * mapping refers to.
 *
 * @param patchedDependencies - The mappings that PNPM may read, which Rush keeps the files of. Only their files
 * matter, not their keys.
 * @param includesPatches - Whether PNPM settings that Rush does not read, such as an included configuration, may
 * refer to any of the files, so that Rush must keep and restore them all.
 */
export async function recoverInterruptedPatchFilesAsync(
  terminal: ITerminal,
  tempFolder: string,
  committedFolder: string,
  interrupted: IRushPnpmRollback,
  patchedDependencies: Record<string, string> | undefined,
  includesPatches: boolean,
  variants?: Iterable<string>
): Promise<void> {
  for (const name of interrupted.publishingPatchFiles ?? []) {
    checkForInterruptedPnpmSave(path.join(committedFolder, name));
  }
  const referenced: Set<string> = getReferencedPatchFiles(tempFolder, committedFolder, patchedDependencies);
  if (includesPatches) {
    // Rewritten files are never discarded.
    const changed: Set<string> = new Set(interrupted.changedPatchFiles?.map(getPatchFileKey));
    const names: string[] = (interrupted.publishingPatchFiles ?? []).filter(
      (name) => !changed.has(getPatchFileKey(name))
    );
    await keepIncludedPatchFilesAsync(terminal, committedFolder, names, referenced);
  }
  const kept: string[] = await discardUnpublishedPatchFilesAsync(committedFolder, interrupted, referenced);
  reportKeptPatchFiles(terminal, committedFolder, kept);
  const restored: string[] = await restoreProtectedPatchFilesAsync(
    tempFolder,
    committedFolder,
    interrupted.protectedPatchFiles,
    patchedDependencies,
    variants,
    includesPatches || !interrupted.patchMappingsSaved,
    interrupted.protectedPatchFileAttributes
  );
  if (interrupted.patchMappingsSaved) {
    reportIncludedPatchFiles(terminal, restored);
  } else {
    _reportRestoredPatchFiles(terminal, restored);
  }
}

export async function restoreRushPnpmRollbackAsync(
  folder: string,
  rollback: IRushPnpmRollback
): Promise<void> {
  for (const name of rollback.absentFiles ?? []) {
    await FileSystem.deleteFileAsync(`${folder}/${name}`);
  }
  for (const [name, contents] of Object.entries(rollback.files)) {
    const file: string = `${folder}/${name}`;
    if ((await tryReadFileAsync(file)) !== contents) {
      await FileSystem.writeFileAsync(file, contents, { ensureFolderExists: true });
    }
  }
  if (rollback.patchFiles) {
    const patches: string = `${folder}/${RushConstants.pnpmPatchesFolderName}`;
    const current: Record<string, string> | undefined = await readPatchFilesAsync(patches);
    await deletePatchFilesAsync(patches, current, rollback.patchFiles);
    await writePatchFilesAsync(patches, current, rollback.patchFiles);
    await _deleteGeneratedPatchFoldersAsync(patches);
  }
}

// Rush generates only files, but PNPM can write patches to a subfolder, which an install cannot copy over.
async function _deleteGeneratedPatchFoldersAsync(folder: string): Promise<void> {
  if (!(await FileSystem.existsAsync(folder))) return;
  for (const item of await FileSystem.readFolderItemsAsync(folder)) {
    if (item.isDirectory()) await FileSystem.deleteFolderAsync(`${folder}/${item.name}`);
  }
}

export async function tryReadFileAsync(file: string): Promise<string | undefined> {
  try {
    return await FileSystem.readFileAsync(file);
  } catch (error) {
    if (FileSystem.isNotExistError(error)) {
      return undefined;
    }
    throw error;
  }
}

export async function readPatchFilesAsync(folder: string): Promise<Record<string, string> | undefined> {
  if (!(await FileSystem.existsAsync(folder))) {
    return undefined;
  }
  const files: Record<string, string> = {};
  for (const item of await FileSystem.readFolderItemsAsync(folder)) {
    const itemPath: string = `${folder}/${item.name}`;
    if (item.isDirectory()) {
      for (const [name, contents] of Object.entries((await readPatchFilesAsync(itemPath)) ?? {})) {
        files[`${item.name}/${name}`] = contents;
      }
    } else {
      files[item.name] = await FileSystem.readFileAsync(itemPath);
    }
  }
  return files;
}

/**
 * @param existing - The files that the folder had. A file that no longer has these contents was edited meanwhile,
 * so it is kept.
 * @returns The files that were kept because they were edited.
 */
export async function deletePatchFilesAsync(
  folder: string,
  before: Record<string, string> = {},
  after: Record<string, string> = {},
  referenced?: ReadonlySet<string>,
  existing?: Record<string, string>
): Promise<string[]> {
  const kept: string[] = [];
  for (const name of Object.keys(before)) {
    if (!Object.prototype.hasOwnProperty.call(after, name) && !referenced?.has(getPatchFileKey(name))) {
      const file: string = `${folder}/${name}`;
      if (existing) {
        const contents: string | undefined = await tryReadFileAsync(file);
        if (contents === undefined) continue;
        if (
          !Object.hasOwn(existing, name) ||
          contents !== existing[name] ||
          !tryPublishPnpmFile(file, contents)
        ) {
          kept.push(name);
        }
      } else {
        // Generated files are owned by Rush, not user edits.
        await FileSystem.deleteFileAsync(file);
      }
    }
  }
  return kept;
}

function _throwPatchFileChanged(folder: string, name: string): never {
  throw new Error(
    `The patch files "${name}" changed in ${folder} while "rush-pnpm" was running. Run the command again.`
  );
}

/**
 * @param existing - The files that the folder had. A file that no longer has these contents was edited meanwhile,
 * and others are only created, so that an edit or a file that another process creates meanwhile is never replaced.
 */
export async function writePatchFilesAsync(
  folder: string,
  before: Record<string, string> = {},
  after: Record<string, string> = {},
  existing?: Record<string, string>
): Promise<void> {
  for (const [name, contents] of Object.entries(after)) {
    if (before[name] === contents) continue;
    const file: string = `${folder}/${name}`;
    // A mapping may refer to the committed file, which must never be left incomplete.
    if (!existing) {
      await writeFileAtomicallyAsync(file, contents);
    } else if (Object.hasOwn(existing, name)) {
      const previous: string = existing[name];
      const shouldReplace = (current: string | undefined): boolean => {
        if (current !== contents && current !== previous) _throwPatchFileChanged(folder, name);
        return current !== contents;
      };
      // Check before staging to avoid needless writes, and again before replacing the file.
      if (shouldReplace(await tryReadFileAsync(file))) {
        await writeFileAtomicallyAsync(file, contents, shouldReplace);
      }
    } else if (
      !(await writeFileIfAbsentAsync(file, contents)) &&
      (await tryReadFileAsync(file)) !== contents
    ) {
      _throwPatchFileChanged(folder, name);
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
 * A locked install reads the installed layout and copies the committed patches first, which an interrupted
 * command may have left unreadable, partially published or deleted.
 *
 * @param includesPatches - Whether PNPM settings that Rush does not read, such as an included configuration, may
 * refer to any committed patch file.
 * @returns Whether an interrupted command left its state, after which the installation can't be trusted.
 */
export async function restorePendingBuildsBeforeInstallAsync(
  subspace: Subspace,
  options: PnpmOptionsConfiguration,
  patchedDependencies: Record<string, string> | undefined,
  variants: Iterable<string>,
  terminal: ITerminal,
  includesPatches: boolean = false
): Promise<boolean> {
  const folder: string = subspace.getSubspaceTempFolderPath();
  const interrupted: IRushPnpmRollback | undefined = await readRushPnpmRollbackAsync(folder);
  if (!interrupted) return false;
  await _restorePendingBuildsAsync(folder, interrupted, options);
  // Only an approval records PNPM's metadata, which is not restored once its decisions are saved.
  await _discardUnreadablePnpmMetadataAsync(folder);
  await _deleteGeneratedPatchFoldersAsync(path.join(folder, RushConstants.pnpmPatchesFolderName));
  // The install keeps a patch that PNPM rewrote.
  await recoverInterruptedPatchFilesAsync(
    terminal,
    folder,
    subspace.getSubspacePnpmPatchesFolderPath(),
    interrupted,
    patchedDependencies,
    includesPatches,
    variants
  );
  return true;
}

/**
 * PNPM rewrites its metadata in place, so a process that stops meanwhile can leave it unreadable. Reading the
 * installed layout would then stop the next install before it can replace the installation.
 */
async function _discardUnreadablePnpmMetadataAsync(folder: string): Promise<void> {
  const file: string = `${folder}/${RushConstants.nodeModulesFolderName}/${RushConstants.pnpmModulesFilename}`;
  const contents: string | undefined = await tryReadFileAsync(file);
  if (contents === undefined) return;
  const yaml: typeof import('js-yaml') = await import('js-yaml');
  let manifest: unknown;
  try {
    manifest = yaml.load(contents);
  } catch {
    manifest = undefined;
  }
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
    await FileSystem.deleteFileAsync(file);
  }
}

/**
 * PNPM may have changed the installation before its command stopped, even if the command failed, for example by running
 * build scripts. Like an interrupted install, this removes the flags of the last successful one, so that the next install
 * runs PNPM instead of accepting the installation, and then discards PNPM's metadata if it is unreadable.
 */
export async function invalidateInstallationAsync(tempFolder: string): Promise<void> {
  await new LastInstallFlag(tempFolder).clearAsync();
  await new FlagFile(tempFolder, RushConstants.lastLinkFlagFilename, {}).clearAsync();
  await _discardUnreadablePnpmMetadataAsync(tempFolder);
}

/** Deletes the record of an interrupted command only after the installation that it may have changed is invalidated. */
export async function retireInterruptedCommandAsync(folder: string): Promise<void> {
  await invalidateInstallationAsync(folder);
  await FileSystem.deleteFileAsync(`${folder}/${RUSH_PNPM_ROLLBACK_FILENAME}`);
}

export const RUSH_PNPM_INSTALLED_VARIANT_FILENAME: string = 'rush-pnpm-installed-variant.json';

/**
 * Invalidating the installation deletes its last-install flag, which is the only record of the variant that the
 * subspace has installed, and another subspace may have installed a different variant last. Before a command that
 * can invalidate the installation starts, this keeps the variant for the update that follows the next command,
 * which must refresh the lockfile of the variant that is installed. Older flags omit the variant, and null
 * identifies the default.
 */
export async function recordInstalledVariantAsync(tempFolder: string): Promise<void> {
  const variant: string | null | undefined = (await new LastInstallFlag(tempFolder).tryLoadStateAsync())
    ?.variant;
  if (variant !== undefined) {
    await JsonFile.saveAsync({ variant }, `${tempFolder}/${RUSH_PNPM_INSTALLED_VARIANT_FILENAME}`, {
      onlyIfChanged: true
    });
  }
}

/** The variant that {@link recordInstalledVariantAsync} kept, or undefined if there is none. Null identifies the default. */
export async function tryGetRecordedInstalledVariantAsync(
  tempFolder: string
): Promise<string | JsonNull | undefined> {
  let record: { variant?: unknown } | undefined;
  try {
    record = await JsonFile.loadAsync(`${tempFolder}/${RUSH_PNPM_INSTALLED_VARIANT_FILENAME}`);
  } catch {
    // A missing record, or one that a stopped process left incomplete, identifies no variant.
    return undefined;
  }
  const variant: unknown = record?.variant;
  return typeof variant === 'string' || variant === null ? variant : undefined;
}

/** Deletes the variant that {@link recordInstalledVariantAsync} kept, once an installation of the subspace replaces it. */
export async function clearRecordedInstalledVariantAsync(tempFolder: string): Promise<void> {
  await FileSystem.deleteFileAsync(`${tempFolder}/${RUSH_PNPM_INSTALLED_VARIANT_FILENAME}`);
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
  await retireInterruptedCommandAsync(folder);
}

/**
 * Rush regenerates these inputs from the current configuration, which replaces PNPM's unsaved changes. Records them
 * for an interrupted command first, which must never restore its older inputs over the newer settings.
 *
 * A catalog command records only the workspace file. Its catalogs are the baseline with which a retry of the command
 * compares PNPM's changes, so they are kept until the retry, including when the command's follow-up install or an
 * install that does not take over the record regenerates the inputs.
 *
 * @param generateAsync - Writes the inputs to the paths that it receives for their names.
 */
export async function publishRegeneratedInputsAsync(
  folder: string,
  generateAsync: (getFilePath: (name: string) => string) => Promise<void>
): Promise<void> {
  const interrupted: IRushPnpmRollback | undefined = await readRushPnpmRollbackAsync(folder);
  const names: string[] = [RushConstants.pnpmWorkspaceFileName, FileConstants.PackageJson].filter(
    (name) => interrupted && (name in interrupted.files || interrupted.absentFiles?.includes(name))
  );
  const suffix: string = `.${randomBytes(8).toString('hex')}.tmp`;
  const getStagedFile = (name: string): string => `${folder}/${name}${names.includes(name) ? suffix : ''}`;
  try {
    await generateAsync(getStagedFile);
    if (!interrupted || !names.length) return;
    let changed: boolean = false;
    const staged: Map<string, string> = new Map();
    const recordedFiles: string[] = Object.keys(interrupted.files);
    const catalogs: string | undefined =
      recordedFiles.length === 1 && !interrupted.absentFiles?.length
        ? interrupted.files[RushConstants.pnpmWorkspaceFileName]
        : undefined;
    for (const name of names) {
      const contents: string | undefined = await tryReadFileAsync(getStagedFile(name));
      if (contents === undefined) continue;
      staged.set(name, contents);
      const record: string =
        catalogs !== undefined && name === RushConstants.pnpmWorkspaceFileName
          ? await _withRecordedCatalogsAsync(contents, catalogs)
          : contents;
      if (interrupted.files[name] !== record) {
        interrupted.files[name] = record;
        if (interrupted.absentFiles) {
          interrupted.absentFiles = interrupted.absentFiles.filter((file) => file !== name);
        }
        changed = true;
      }
    }
    if (changed) await saveRushPnpmRollbackAsync(folder, interrupted);
    for (const [name, contents] of staged) {
      // Don't update the timestamp of an unchanged file, since "rush install" considers it.
      if ((await tryReadFileAsync(`${folder}/${name}`)) !== contents) {
        await rename(getStagedFile(name), `${folder}/${name}`);
      }
    }
  } finally {
    for (const name of names) {
      await FileSystem.deleteFileAsync(getStagedFile(name));
    }
  }
}

interface IPnpmWorkspaceYamlCatalogs {
  catalog?: Record<string, string>;
  catalogs?: PnpmCatalogs;
}

/**
 * Rush writes "catalogs", but PNPM may add default catalog entries to the top-level "catalog" field.
 */
export async function readWorkspaceCatalogsAsync(contents: string): Promise<PnpmCatalogs | undefined> {
  const yaml: typeof import('js-yaml') = await import('js-yaml');
  const { catalog, catalogs } = (yaml.load(contents) ?? {}) as IPnpmWorkspaceYamlCatalogs;
  if (!catalog) {
    return catalogs;
  }

  return { ...catalogs, default: { ...catalogs?.default, ...catalog } };
}

function _getCatalogEntry(catalogs: PnpmCatalogs | undefined, name: string, pkg: string): string | undefined {
  const entries: Record<string, string> | undefined =
    catalogs && Object.prototype.hasOwnProperty.call(catalogs, name) ? catalogs[name] : undefined;
  return entries && Object.prototype.hasOwnProperty.call(entries, pkg) ? entries[pkg] : undefined;
}

/**
 * Applies the entries that PNPM changed in the workspace's catalogs, from `before` to `after`, to the `current`
 * catalogs of pnpm-config.json. If other subspaces share them (`shared`), entries that PNPM removed are kept.
 * Throws instead of replacing an entry that pnpm-config.json changed since PNPM read it.
 */
export function applyWorkspaceCatalogChanges(
  current: PnpmCatalogs | undefined,
  before: PnpmCatalogs | undefined,
  after: PnpmCatalogs | undefined,
  shared: boolean
): PnpmCatalogs | undefined {
  const result: PnpmCatalogs = mergePnpmCatalogs(undefined, current) ?? Object.create(null);
  const conflicts: string[] = [];
  const apply = (name: string, pkg: string, version: string | undefined): void => {
    const previous: string | undefined = _getCatalogEntry(before, name, pkg);
    const existing: string | undefined = _getCatalogEntry(current, name, pkg);
    if (existing === version) return;
    if (existing !== previous) {
      conflicts.push(
        `  ${formatPnpmCatalogSpecifier(name)} ${pkg}: ${previous ?? '(new entry)'} -> ${version ?? '(removed)'}` +
          ` (now ${existing ?? 'no entry'})`
      );
    } else if (version === undefined) {
      delete result[name][pkg];
    } else {
      const entries: Record<string, string> = (result[name] ??= Object.create(null));
      entries[pkg] = version;
    }
  };
  for (const [name, entries] of Object.entries(after ?? {})) {
    for (const [pkg, version] of Object.entries(entries)) {
      if (_getCatalogEntry(before, name, pkg) !== version) apply(name, pkg, version);
    }
  }
  if (!shared) {
    for (const [name, entries] of Object.entries(before ?? {})) {
      for (const pkg of Object.keys(entries)) {
        if (_getCatalogEntry(after, name, pkg) === undefined) apply(name, pkg, undefined);
      }
      if (Object.prototype.hasOwnProperty.call(result, name) && Object.keys(result[name]).length === 0) {
        delete result[name];
      }
    }
  }
  if (conflicts.length) {
    // The workspace file can also be out of date, if the settings changed after the last install.
    throw new Error(
      `Rush did not save the catalog changes of PNPM, because ${RushConstants.pnpmConfigFilename} has other ` +
        `values for these entries than PNPM started with:\n${conflicts.join('\n')}\n` +
        'Run "rush update" to apply the current settings, then run the command again.'
    );
  }
  return Object.keys(result).length > 0 ? result : undefined;
}

async function _withRecordedCatalogsAsync(regenerated: string, recorded: string): Promise<string> {
  const yaml: typeof import('js-yaml') = await import('js-yaml');
  const workspace: Record<string, unknown> = { ...(yaml.load(regenerated) as object) };
  const { catalog, catalogs } = (yaml.load(recorded) ?? {}) as IPnpmWorkspaceYamlCatalogs;
  delete workspace.catalog;
  delete workspace.catalogs;
  if (catalog) workspace.catalog = catalog;
  if (catalogs) workspace.catalogs = catalogs;
  return yaml.dump(workspace, PNPM_WORKSPACE_YAML_FORMAT);
}

// PNPM selects the exact key first, then a matching range, then the package-wide patch.
function _getRemovedPatchKey(
  edit: string,
  patchKeys: readonly string[],
  removed: ReadonlySet<string>
): string | undefined {
  const separator: number = edit.indexOf('@', 1);
  if (separator < 0) return undefined;
  // PNPM records canonical versions, such as 1.0.0 for v1.0.0 or 1.0.0+build.
  const version: string | null = semver.valid(edit.slice(separator + 1));
  if (!version) return undefined;
  const pkg: string = edit.slice(0, separator);
  for (const exact of new Set([edit, `${pkg}@${version}`])) {
    if (patchKeys.includes(exact)) return removed.has(exact) ? exact : undefined;
  }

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
      // changed. PNPM names other folders after the specifier, such as "demo@1" or "demo@v1.0.0" for a
      // GitHub dependency.
      const separator: number = name.indexOf('@', 1);
      const suffix: string | undefined = separator < 0 ? undefined : name.slice(separator + 1);
      if (created.has(name) && (suffix === undefined || semver.valid(suffix) !== suffix)) {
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

/** PNPM 10 and older also read mappings from "unsupportedPackageJsonSettings", which take precedence. */
export function checkPatchOverrides(
  options: PnpmOptionsConfiguration,
  pnpmMajor: number,
  tempFolder: string,
  previous: Record<string, string> | undefined,
  next: Record<string, string> | undefined
): void {
  if (pnpmMajor >= 11) return;
  const { unsupportedPackageJsonSettings } = options;
  const overrides: Record<string, string> | undefined = normalizePatchedDependencies(
    getEffectivePatchedDependencies(
      { globalPatchedDependencies: undefined, unsupportedPackageJsonSettings },
      pnpmMajor
    ),
    tempFolder
  );
  const overridden: string[] = Object.keys({ ...previous, ...next }).filter(
    (key) =>
      previous?.[key] !== next?.[key] &&
      overrides !== undefined &&
      Object.hasOwn(overrides, key) &&
      overrides[key] !== next?.[key]
  );
  if (overridden.length) {
    throw new Error(
      `"unsupportedPackageJsonSettings" in ${options.jsonFilename ?? RushConstants.pnpmConfigFilename} sets ` +
        `the patches of ${overridden.map((key) => `"${key}"`).join(', ')}, which would override this change. ` +
        'Change them there instead, then run "rush update".'
    );
  }
}

/** Records that a patch change has not been applied to the lockfile of a variant, in the subspace's temp folder. */
export const PNPM_PATCH_REFRESH_FLAG_NAME: string = '.pnpm-patch-refresh';

// Edits are shared, but each variant publishes a different lockfile.
export function getPnpmPatchRefreshFlag(tempFolder: string, variant: string | undefined): FlagFile {
  return new FlagFile(
    tempFolder,
    `${PNPM_PATCH_REFRESH_FLAG_NAME}${variant ? `-${encodeURIComponent(variant)}` : ''}`,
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
