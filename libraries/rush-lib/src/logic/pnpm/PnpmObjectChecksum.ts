// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import { createHash } from 'node:crypto';

import { Sort } from '@rushstack/node-core-library';

/**
 * Source: https://github.com/pnpm/pnpm/blob/ba9409ffcef0c36dc1b167d770a023c87444822d/pkg-manager/core/src/install/index.ts#L821-L824
 */
export function createObjectChecksumLegacy(obj: Record<string, unknown>): string {
  const s: string = JSON.stringify(Sort.sortKeys(obj));
  return createHash('md5').update(s).digest('hex');
}

/**
 * Source: https://github.com/pnpm/pnpm/blob/bdbd31aa4fa6546d65b6eee50a79b51879340d40/crypto/object-hasher/src/index.ts#L8-L12
 */
const defaultOptions: import('object-hash').NormalOption = {
  respectType: false,
  algorithm: 'sha256',
  encoding: 'base64'
};

/**
 * https://github.com/pnpm/pnpm/blob/bdbd31aa4fa6546d65b6eee50a79b51879340d40/crypto/object-hasher/src/index.ts#L21-L26
 */
const withSortingOptions: import('object-hash').NormalOption = {
  ...defaultOptions,
  unorderedArrays: true,
  unorderedObjects: true,
  unorderedSets: true
};

/**
 * Source: https://github.com/pnpm/pnpm/blob/bdbd31aa4fa6546d65b6eee50a79b51879340d40/crypto/object-hasher/src/index.ts#L45-L49
 */
export async function createObjectChecksumAsync(obj: Record<string, unknown>): Promise<string> {
  const { default: hash } = await import('object-hash');
  const packageExtensionsChecksum: string = hash(obj, withSortingOptions);
  return `${defaultOptions.algorithm}-${packageExtensionsChecksum}`;
}
