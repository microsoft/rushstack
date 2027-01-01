// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import * as fs from 'node:fs';
import * as path from 'node:path';

import { FileSystem, Path } from '@rushstack/node-core-library';

function getBackupFolder(target: string): string {
  return path.join(path.dirname(target), `.${path.basename(target)}.rush-pnpm-backup`);
}

function getRecoveryInstructions(folder: string): string {
  const original: string = path.join(folder, 'original');
  // A crash, or a failure to remove the folder, can leave it without a displaced file.
  return FileSystem.exists(original)
    ? `Compare "${original}" with the current file, restore any missing edits and remove "${folder}" before retrying.`
    : `"${folder}" contains no displaced file. If no other process is saving the file, remove "${folder}" before retrying.`;
}

/** Don't overwrite a displaced file while a previous publication is unresolved. */
export function checkForInterruptedPnpmSave(target: string): void {
  const folder: string = getBackupFolder(target);
  if (FileSystem.exists(folder)) {
    throw new Error(
      `A save of "${target}" is in progress or was interrupted. Wait for any active save to finish. ` +
        `If interrupted, check for a backup. ${getRecoveryInstructions(folder)}`
    );
  }
}

/** Never fall back to inherited settings while a configuration file or its link target is displaced. */
export function checkMissingPnpmConfig(filename: string): void {
  checkForInterruptedPnpmSave(filename);
  if (fs.lstatSync(filename, { throwIfNoEntry: false })?.isSymbolicLink()) {
    throw new Error(`Cannot load the linked configuration "${filename}". Check its target before retrying.`);
  }
}

/**
 * A publication that conflicts with an editor's save can leave a valid published file next to a backup that holds
 * the edit, possibly a denial. Don't apply the published file before that is reconciled. Linked files keep the
 * backup next to their target.
 */
export function checkForUnresolvedPnpmConfigBackup(filename: string): void {
  checkForInterruptedPnpmSave(filename);
  let target: string;
  try {
    target = fs.realpathSync.native(filename);
  } catch {
    // The load reports a file that is missing or unreadable.
    return;
  }
  checkForInterruptedPnpmSave(target);
}

/** Verify the configuration still refers to the file we staged, including through a symlink. */
export function trySavePnpmConfigFile(
  filename: string,
  target: string,
  previousJson: string,
  temporary: string,
  allowHardLink: boolean = false
): boolean {
  try {
    if (
      !Path.isEqual(fs.realpathSync.native(filename), target) ||
      FileSystem.readFile(target) !== previousJson
    ) {
      return false;
    }
  } catch (error) {
    if (FileSystem.isNotExistError(error)) return false;
    throw error;
  }
  return tryPublishPnpmFile(target, previousJson, temporary, allowHardLink);
}

/** Exercise the same publication requirements before PNPM prompts for build decisions. */
export function checkPnpmFilePublication(
  target: string,
  staged: string,
  allowHardLink: boolean = false
): void {
  checkForInterruptedPnpmSave(target);
  if (!allowHardLink) checkNotHardLinked(target);
  // Not the backup folder itself, which another process that loads the unchanged file, for example an automatic
  // install, would take for an unfinished save.
  const folder: string = fs.mkdtempSync(
    path.join(path.dirname(target), `.${path.basename(target)}.rush-pnpm-probe-`)
  );
  try {
    checkHardLinks(folder, staged);
  } finally {
    fs.rmdirSync(folder);
  }
}

// Publishing moves the old file aside and links the new one in its place, so another name for the old file would
// keep the old contents instead of seeing the update, as it would with a write in place.
function checkNotHardLinked(target: string): void {
  if ((fs.lstatSync(target, { throwIfNoEntry: false })?.nlink ?? 1) > 1) {
    throw new Error(
      `Cannot save "${target}" because it is a hard link, and replacing it would leave its other names with the` +
        ` old contents. Replace the hard link with a copy or a symbolic link, then try again.`
    );
  }
}

function checkHardLinks(folder: string, staged: string): void {
  const probe: string = path.join(folder, 'probe');
  fs.linkSync(staged, probe);
  fs.unlinkSync(probe);
}

/**
 * Replace (or retire) a committed file only if the version actually displaced matches the staged edit.
 * A rename over the target would lose an editor save between the last read and the rename. Instead move
 * the target into a private folder and publish with a no-replace link, including when restoring an edit.
 * Returns false if the original changed. The caller owns the staged copy. A file with other hard links is refused
 * unless the caller accepts that the replacement is no longer linked, because the other names keep the old contents.
 */
export function tryPublishPnpmFile(
  target: string,
  expected: string,
  staged?: string,
  allowHardLink: boolean = false
): boolean {
  const folder: string = getBackupFolder(target);
  const original: string = path.join(folder, 'original');
  checkForInterruptedPnpmSave(target);
  fs.mkdirSync(folder);
  let keepOriginal: boolean = false;
  try {
    if (staged) {
      // Fail on filesystems without hard links before moving the original.
      checkHardLinks(folder, staged);
      if (!allowHardLink) checkNotHardLinked(target);
    }
    try {
      fs.renameSync(target, original);
    } catch (error) {
      if (FileSystem.isNotExistError(error)) return false;
      throw error;
    }
    let matches: boolean = false;
    let publicationError: Error | undefined;
    try {
      const matchesOriginal = (): boolean =>
        fs.lstatSync(original).isFile() && FileSystem.readFile(original) === expected;
      if (matchesOriginal()) {
        if (staged) fs.linkSync(staged, target);
        // An editor can still flush through a handle opened before the rename. On conflict restore the
        // retired file, or keep it in the backup if the new version already occupies the target.
        matches = matchesOriginal();
      }
    } catch (error) {
      publicationError = error as Error;
    }
    if (!matches || publicationError) {
      try {
        fs.linkSync(original, target);
      } catch (restoreError) {
        keepOriginal = true;
        throw new AggregateError(
          publicationError ? [publicationError, restoreError] : [restoreError],
          `Cannot save "${target}": ${publicationError?.message ?? 'the file changed'}. ` +
            `Rush kept the displaced file. ${getRecoveryInstructions(folder)} ${(restoreError as Error).message}`
        );
      }
      if (publicationError) throw publicationError;
    }
    return matches;
  } finally {
    if (!keepOriginal) {
      FileSystem.deleteFile(original);
      fs.rmdirSync(folder);
    }
  }
}
