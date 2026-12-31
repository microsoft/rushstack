// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import { 'number' as Thing } from 'api-extractor-lib2-test/lib/literalNames';
import { 'im\u0070orted.name' as imported } from './literalNames';

/** @public */
export class X {}
export { X as Y };
export { X as 𐐀 };
export { X as 'X"Y' };

/** @internal */
class A {}
// The underscore warning should get printed next to these export statements, not next to the class declaration
export { A as B };
export { A as C };

/** @public */
const foo = 'bar';
export { foo as 'module.exports' };

/** @public */
export type FooValue = typeof foo;

/** @public */
class Internal {}
export { Internal as 'Public' };

/** @public */
class Local {}
export { Local as 'string' };

export { 'module.exports' as 'external.literal' } from 'api-extractor-lib2-test/lib/literalNames';

/** @public */
export type PublicType = Thing;
export { Thing as 'symbol' };

export { 'direct.name', ordinaryBarrel } from './literalNames';
export { imported as 'imported.name' };

export * as 'namespace.name' from './namespaceLiteralDirect';
export { normalNamespace as 'barrel.namespace' } from './namespaceLiteralBarrel';
