// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import type { Lib1Class } from 'api-extractor-lib1-test';
import type { Codec } from 'api-extractor-lib3-test/lib/augmentLib1';
import * as modes from 'api-extractor-lib4-test/lib/index';

/** @internal */
export type _InternalCodec = Codec;

/** @public */
export type CodecVersion = Lib1Class['codecVersion'];

/** @internal */
export type _InternalMode = modes.Lib4Enum;

/** @public */
export const defaultMode = modes.Lib4Enum.Foo;
