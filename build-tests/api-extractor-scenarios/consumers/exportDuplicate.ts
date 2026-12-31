// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import {
  'direct.name' as directValue,
  'external.literal' as externalValue,
  type FooValue,
  'imported.name' as importedValue,
  'module.exports' as foo,
  ordinaryBarrel,
  'namespace.name' as directNamespace,
  'barrel.namespace' as barrelNamespace,
  type PublicType,
  'string' as StringAlias,
  'symbol' as ExternalClass,
  X,
  'X"Y' as quotedAlias,
  Y,
  𐐀
} from '../temp/etc/exportDuplicate/rollup';

export const value: 'bar' = foo;
export const referencedValue: FooValue = value;
export const external: 42 = externalValue;
export const direct: 17 = directValue;
export const imported: 19 = importedValue;
export const ordinary: 23 = ordinaryBarrel;
export const instance: StringAlias = new StringAlias();
export const externalInstance: PublicType = new ExternalClass();
export const aliases: [typeof X, typeof X, typeof X] = [quotedAlias, Y, 𐐀];

export function externalMarker(value: PublicType): 7 {
  return value.marker;
}

export const directNamespaceValue: 31 = directNamespace.namespaceLiteralDirectValue;
export const barrelNamespaceValue: 32 = barrelNamespace.namespaceLiteralIndirectValue;
export const directNamespaceType: directNamespace.NamespaceLiteralDirectType = {
  marker: directNamespaceValue
};
export const barrelNamespaceType: barrelNamespace.NamespaceLiteralIndirectType = {
  marker: barrelNamespaceValue
};
