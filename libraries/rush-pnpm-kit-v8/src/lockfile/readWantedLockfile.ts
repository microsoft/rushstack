// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

// This file is ported from @pnpm/lockfile-file@8.1.8 (src/read.ts, src/lockfileName.ts,
// src/gitBranchLockfile.ts and src/errors/LockfileBreakingChangeError.ts), which is licensed under the MIT license:
//   Copyright (c) 2015-2016 Rico Sta. Cruz and other contributors
//   Copyright (c) 2016-2024 Zoltan Kochan and other contributors
// See the LICENSE file in the project root for the full license text.
//
// Only the code that reads a wanted lockfile is ported.  The original package also writes lockfiles,
// which brings in dependencies that Rush does not need.

import { promises as fs } from 'node:fs';
import path from 'node:path';

import yaml from 'js-yaml';
import semver from 'semver';
import comverToSemver from 'comver-to-semver';
import { PnpmError } from '@pnpm/error-pnpm-v8';
import { getCurrentBranch } from '@pnpm/git-utils-pnpm-v8';
import type { Lockfile, ProjectSnapshot } from '@pnpm/lockfile-types-pnpm-lock-v6';
import { logger } from '@pnpm/logger';
import { mergeLockfileChanges } from '@pnpm/merge-lockfile-changes-pnpm-v8';

import { autofixMergeConflicts, isDiff } from './gitMergeFile';
import { revertFromInlineSpecifiersFormatIfNecessary } from './inlineSpecifiersLockfileConverters';

const WANTED_LOCKFILE: 'pnpm-lock.yaml' = 'pnpm-lock.yaml';
const DEPENDENCIES_FIELDS: readonly ['optionalDependencies', 'dependencies', 'devDependencies'] = [
  'optionalDependencies',
  'dependencies',
  'devDependencies'
];

interface IReadWantedLockfileOptions {
  wantedVersions?: string[];
  ignoreIncompatible: boolean;
  useGitBranchLockfile?: boolean;
  mergeGitBranchLockfiles?: boolean;
}

interface IReadOptions {
  autofixMergeConflicts?: boolean;
  wantedVersions?: string[];
  ignoreIncompatible: boolean;
}

interface IReadResult {
  // eslint-disable-next-line @rushstack/no-new-null
  lockfile: Lockfile | null;
  hadConflicts: boolean;
}

type LockfileFile = Omit<Lockfile, 'importers'> &
  Partial<ProjectSnapshot> &
  Partial<Pick<Lockfile, 'importers'>>;

const lockfileLogger: ReturnType<typeof logger> = logger('lockfile');

class LockfileBreakingChangeError extends PnpmError {
  public filename: string;

  public constructor(filename: string) {
    super('LOCKFILE_BREAKING_CHANGE', `Lockfile ${filename} not compatible with current pnpm`);
    this.filename = filename;
  }
}

/**
 * Reads the "pnpm-lock.yaml" file in the specified folder, in the same way as the `readWantedLockfile()`
 * function of `@pnpm/lockfile-file@8`.
 *
 * @public
 */
export async function readWantedLockfile(
  pkgPath: string,
  opts: {
    wantedVersions?: string[];
    ignoreIncompatible: boolean;
    useGitBranchLockfile?: boolean;
    mergeGitBranchLockfiles?: boolean;
  }
  // eslint-disable-next-line @rushstack/no-new-null
): Promise<Lockfile | null> {
  const lockfileNames: string[] = [WANTED_LOCKFILE];
  if (opts.useGitBranchLockfile) {
    const gitBranchLockfileName: string = await getWantedLockfileNameAsync(opts);
    if (gitBranchLockfileName !== WANTED_LOCKFILE) {
      lockfileNames.unshift(gitBranchLockfileName);
    }
  }

  let result: IReadResult = { lockfile: null, hadConflicts: false };
  for (const lockfileName of lockfileNames) {
    result = await readAsync(path.join(pkgPath, lockfileName), pkgPath, {
      ...opts,
      autofixMergeConflicts: true
    });
    if (result.lockfile) {
      if (opts.mergeGitBranchLockfiles) {
        result.lockfile = await mergeGitBranchLockfilesAsync(result.lockfile, pkgPath, pkgPath, opts);
      }
      break;
    }
  }
  return result.lockfile;
}

async function readAsync(
  lockfilePath: string,
  // Only used for logging
  prefix: string,
  opts: IReadOptions
): Promise<IReadResult> {
  let lockfileRawContent: string;
  try {
    lockfileRawContent = stripBom(await fs.readFile(lockfilePath, 'utf8'));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw err;
    }
    return {
      lockfile: null,
      hadConflicts: false
    };
  }

  let lockfile: Lockfile;
  let hadConflicts: boolean;
  try {
    lockfile = revertFromInlineSpecifiersFormatIfNecessary(
      convertFromLockfileFileMutable(yaml.load(lockfileRawContent) as LockfileFile)
    );
    hadConflicts = false;
  } catch (err) {
    if (!opts.autofixMergeConflicts || !isDiff(lockfileRawContent)) {
      throw new PnpmError(
        'BROKEN_LOCKFILE',
        `The lockfile at "${lockfilePath}" is broken: ${(err as Error).message}`
      );
    }
    hadConflicts = true;
    lockfile = convertFromLockfileFileMutable(autofixMergeConflicts(lockfileRawContent));
    lockfileLogger.info({
      message: `Merge conflict detected in ${WANTED_LOCKFILE} and successfully merged`,
      prefix
    });
  }

  if (lockfile) {
    const lockfileSemver: string = comverToSemver((lockfile.lockfileVersion ?? 0).toString());

    if (
      !opts.wantedVersions ||
      opts.wantedVersions.length === 0 ||
      opts.wantedVersions.some((wantedVersion: string) => {
        if (semver.major(lockfileSemver) !== semver.major(comverToSemver(wantedVersion))) {
          return false;
        }
        if (lockfile.lockfileVersion !== '6.1' && semver.gt(lockfileSemver, comverToSemver(wantedVersion))) {
          lockfileLogger.warn({
            message:
              `Your ${WANTED_LOCKFILE} was generated by a newer version of pnpm. ` +
              `It is a compatible version but it might get downgraded to version ${wantedVersion}`,
            prefix
          });
        }
        return true;
      })
    ) {
      return { lockfile, hadConflicts };
    }
  }

  if (opts.ignoreIncompatible) {
    lockfileLogger.warn({
      message: `Ignoring not compatible lockfile at ${lockfilePath}`,
      prefix
    });
    return { lockfile: null, hadConflicts: false };
  }
  throw new LockfileBreakingChangeError(lockfilePath);
}

async function mergeGitBranchLockfilesAsync(
  lockfile: Lockfile,
  lockfileDir: string,
  prefix: string,
  opts: IReadOptions
): Promise<Lockfile> {
  const lockfileNames: string[] = await getGitBranchLockfileNamesAsync(lockfileDir);
  const gitBranchLockfiles: IReadResult[] = await Promise.all(
    lockfileNames.map((file: string) => readAsync(path.join(lockfileDir, file), prefix, opts))
  );

  let mergedLockfile: Lockfile = lockfile;
  for (const { lockfile: gitBranchLockfile } of gitBranchLockfiles) {
    if (gitBranchLockfile) {
      mergedLockfile = mergeLockfileChanges(mergedLockfile, gitBranchLockfile);
    }
  }
  return mergedLockfile;
}

async function getGitBranchLockfileNamesAsync(lockfileDir: string): Promise<string[]> {
  const files: string[] = await fs.readdir(lockfileDir);
  return files.filter((file: string) => file.match(/^pnpm-lock.(?:.*).yaml$/));
}

async function getWantedLockfileNameAsync(opts: IReadWantedLockfileOptions): Promise<string> {
  if (opts.useGitBranchLockfile && !opts.mergeGitBranchLockfiles) {
    const currentBranchName: string | null = await getCurrentBranch();
    if (currentBranchName) {
      return WANTED_LOCKFILE.replace('.yaml', `.${stringifyBranchName(currentBranchName)}.yaml`);
    }
  }
  return WANTED_LOCKFILE;
}

/**
 * 1. A Git branch name may contain slashes, which are not allowed in file names
 * 2. The file system may be case-insensitive, so convert the branch name to lowercase
 */
function stringifyBranchName(branchName: string): string {
  return branchName.replace(/[^a-zA-Z0-9-_.]/g, '!').toLowerCase();
}

function stripBom(content: string): string {
  return content.charCodeAt(0) === 0xfeff ? content.slice(1) : content;
}

/**
 * Reverts changes from the "forceSharedFormat" write option if necessary.
 */
function convertFromLockfileFileMutable(lockfileFile: LockfileFile): Lockfile {
  if (typeof lockfileFile?.importers === 'undefined') {
    const rootImporter: ProjectSnapshot = {
      specifiers: lockfileFile.specifiers ?? {},
      dependenciesMeta: lockfileFile.dependenciesMeta,
      publishDirectory: lockfileFile.publishDirectory
    };
    lockfileFile.importers = { '.': rootImporter };
    delete lockfileFile.specifiers;
    for (const depType of DEPENDENCIES_FIELDS) {
      if (lockfileFile[depType] !== undefined && lockfileFile[depType] !== null) {
        rootImporter[depType] = lockfileFile[depType];
        delete lockfileFile[depType];
      }
    }
  }
  return lockfileFile as Lockfile;
}
