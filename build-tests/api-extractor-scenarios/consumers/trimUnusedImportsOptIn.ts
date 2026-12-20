// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import type { Lib4Enum } from 'api-extractor-lib4-test/lib/index';
import {
  type CodecVersion,
  defaultMode,
  type Format,
  otherMode
} from '../temp/etc/trimUnusedImportsOptIn/rollup-public';

export const version: CodecVersion = 1;
export const modes: [Lib4Enum.Foo, Lib4Enum.Bar] = [defaultMode, otherMode];
export const format: Format = 'OptionalCodec';
