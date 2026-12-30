// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import { createHash } from 'node:crypto';

import { Sort } from '@rushstack/node-core-library';

export function createObjectChecksumLegacy(obj: Record<string, unknown>): string {
  return createHash('md5')
    .update(JSON.stringify(Sort.sortKeys(obj)))
    .digest('hex');
}

export async function createObjectChecksumAsync(obj: Record<string, unknown>): Promise<string> {
  const { default: hash } = await import('object-hash');
  return `sha256-${hash(obj, {
    respectType: false,
    algorithm: 'sha256',
    encoding: 'base64',
    unorderedArrays: true,
    unorderedObjects: true,
    unorderedSets: true
  })}`;
}
