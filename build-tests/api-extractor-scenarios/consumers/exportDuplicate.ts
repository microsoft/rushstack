// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import { 'module.exports' as foo, X, 'X"Y' as quotedAlias, Y, 𐐀 } from '../temp/etc/exportDuplicate/rollup';

export const value: 'bar' = foo;
export const aliases: [typeof X, typeof X, typeof X] = [quotedAlias, Y, 𐐀];
