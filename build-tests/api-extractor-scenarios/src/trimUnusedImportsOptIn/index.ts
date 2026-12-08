// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

/// <reference types="api-extractor-lib3-test/lib/augmentLib1" preserve="true" />

import { Lib4Enum as AliasedMode } from 'api-extractor-lib4-test/lib/index';
import type { OptionalCodec } from 'scenario-optional-peer';

export * from '../trimUnusedImportsDefault';

/** @public */
export const otherMode = AliasedMode.Bar;

/** @internal */
export type _PrivateCodec = OptionalCodec;

/** @public */
export type Format = 'OptionalCodec';
