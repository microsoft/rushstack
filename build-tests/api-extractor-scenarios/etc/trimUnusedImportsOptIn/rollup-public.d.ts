/// <reference types="api-extractor-lib3-test/lib/augmentLib1" />

import type { Lib1Class } from 'api-extractor-lib1-test';
import { Lib4Enum } from 'api-extractor-lib4-test/lib/index';
import * as modes from 'api-extractor-lib4-test/lib/index';

/** @public */
export declare type CodecVersion = Lib1Class['codecVersion'];

/** @public */
export declare const defaultMode = modes.Lib4Enum.Foo;

/** @public */
export declare type Format = 'OptionalCodec';

/* Excluded from this release type: _InternalCodec */

/* Excluded from this release type: _InternalMode */

/** @public */
export declare const otherMode = Lib4Enum.Bar;

/* Excluded from this release type: _PrivateCodec */

export { }
