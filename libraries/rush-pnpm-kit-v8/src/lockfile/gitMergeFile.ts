// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

// This file is ported from @pnpm/lockfile-file@8.1.8 (src/gitMergeFile.ts),
// which is licensed under the MIT license:
//   Copyright (c) 2015-2016 Rico Sta. Cruz and other contributors
//   Copyright (c) 2016-2024 Zoltan Kochan and other contributors
// See the LICENSE file in the project root for the full license text.

import yaml from 'js-yaml';
import type { Lockfile } from '@pnpm/lockfile-types-pnpm-lock-v6';
import { mergeLockfileChanges } from '@pnpm/merge-lockfile-changes-pnpm-v8';

import { revertFromInlineSpecifiersFormatIfNecessary } from './inlineSpecifiersLockfileConverters';

const MERGE_CONFLICT_PARENT: string = '|||||||';
const MERGE_CONFLICT_END: string = '>>>>>>>';
const MERGE_CONFLICT_THEIRS: string = '=======';
const MERGE_CONFLICT_OURS: string = '<<<<<<<';

/**
 * Merges both sides of a lockfile that has Git merge conflict markers.
 */
export function autofixMergeConflicts(fileContent: string): Lockfile {
  const { ours, theirs } = parseMergeFile(fileContent);
  return mergeLockfileChanges(
    revertFromInlineSpecifiersFormatIfNecessary(yaml.load(ours) as Lockfile),
    revertFromInlineSpecifiersFormatIfNecessary(yaml.load(theirs) as Lockfile)
  );
}

function parseMergeFile(fileContent: string): { ours: string; theirs: string } {
  const lines: string[] = fileContent.split(/[\n\r]+/g);
  let state: 'top' | 'ours' | 'theirs' | 'parent' = 'top';
  const ours: string[] = [];
  const theirs: string[] = [];
  for (const line of lines) {
    if (line.startsWith(MERGE_CONFLICT_PARENT)) {
      state = 'parent';
      continue;
    }
    if (line.startsWith(MERGE_CONFLICT_OURS)) {
      state = 'ours';
      continue;
    }
    if (line === MERGE_CONFLICT_THEIRS) {
      state = 'theirs';
      continue;
    }
    if (line.startsWith(MERGE_CONFLICT_END)) {
      state = 'top';
      continue;
    }
    if (state === 'top' || state === 'ours') {
      ours.push(line);
    }
    if (state === 'top' || state === 'theirs') {
      theirs.push(line);
    }
  }
  return { ours: ours.join('\n'), theirs: theirs.join('\n') };
}

/**
 * Returns true if the file content has Git merge conflict markers.
 */
export function isDiff(fileContent: string): boolean {
  return (
    fileContent.includes(MERGE_CONFLICT_OURS) &&
    fileContent.includes(MERGE_CONFLICT_THEIRS) &&
    fileContent.includes(MERGE_CONFLICT_END)
  );
}
