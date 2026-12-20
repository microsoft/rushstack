// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

// Based on \@pnpm/dependency-path\@2.1.8 (pnpm v8.15.9).
// https://github.com/pnpm/pnpm/blob/afe8ecef1f24812845b699c141d52643d1524079/packages/dependency-path/src/index.ts
//
// PNPM 8 has a fixed 120-character maximum and uses the same hashing as PNPM 9.

import { createDepPathToFilename, DEFAULT_VIRTUAL_STORE_DIR_MAX_LENGTH } from './common';
import { createBase32Hash } from './hash';

const encodeFilename: (depPath: string) => string = createDepPathToFilename(
  {
    specialCharsRegex: /[\\/:*?"<>|]/g,
    hashLength: 26,
    hashFn: createBase32Hash
  },
  DEFAULT_VIRTUAL_STORE_DIR_MAX_LENGTH
);

function getHostedTarballPath(depPath: string, fromLockfile: boolean): string {
  // Registry keys in v6 already use /name@version. Hosted tarballs keep PNPM 8's
  // internal path, where the last slash before the peer suffix becomes an '@'.
  if (!depPath.startsWith('/') && !depPath.startsWith('file:')) {
    const peerIndex: number = depPath.indexOf('(');
    const end: number = peerIndex === -1 ? depPath.length : peerIndex;
    const slash: number = depPath.lastIndexOf('/', end - 1);
    // When reading a v6 lockfile, PNPM treats an '@' in the filename as the version
    // separator. When resolving the URL for the first time it uses the slash instead.
    if (slash > 0 && (!fromLockfile || depPath.lastIndexOf('@', end - 1) < slash)) {
      return `${depPath.slice(0, slash)}@${depPath.slice(slash + 1)}`;
    }
  }
  return depPath;
}

export function depPathToFilename(depPath: string): string {
  return encodeFilename(getHostedTarballPath(depPath, true));
}

export function getDepPathToFilenameCandidates(depPath: string): string[] {
  const resolvedPath: string = getHostedTarballPath(depPath, false);
  return resolvedPath === getHostedTarballPath(depPath, true) ? [] : [encodeFilename(resolvedPath)];
}
