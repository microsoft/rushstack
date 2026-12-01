// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import type { Lib1Class, Lib1GenericType, Lib1Interface } from 'api-extractor-lib1-test';
import type DefaultClass from 'api-extractor-lib2-test';
import type * as ExternalNamespace from 'api-extractor-lib3-test';

export { Lib1Namespace as DirectExternalExport } from 'api-extractor-lib1-test';
export * as exportedNamespace from './reexports';

/**
 * Imports must be retained for emitted references, not according to the imported symbol's release tag.
 * @public
 */
export interface PublicApi {
  /** @internal */
  _internalNamed: Lib1Class;

  /** @internal */
  _internalDefault: DefaultClass;

  /** @alpha */
  alphaNamespace: ExternalNamespace.Lib3Class;

  /** @beta */
  betaGeneric: Lib1GenericType<number, string>;

  /** @public */
  publicLessVisible: Lib1Interface;

  /** @public */
  importType: import('api-extractor-lib2-test').Lib2Class;
}

/** @internal */
export function _internalFunction(value: Lib1Class): void {}

/** @alpha */
export function overloaded(value: Lib1Class): Lib1Class;
/** @public */
export function overloaded(value: string): string;
export function overloaded(value: Lib1Class | string): Lib1Class | string {
  return value;
}
