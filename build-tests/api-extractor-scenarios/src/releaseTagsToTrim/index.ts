// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

/**
 * With `releaseTagsToTrim: []`, the doc model should keep the members of every release tag.
 * @public
 */
export class PublicClass {
  /** @internal */
  public _internalMethod(): void {}

  /** @alpha */
  public alphaMethod(): void {}

  /** @internal */
  public _internalProperty: string = '';

  /** @public */
  public publicMethod(): void {}
}

/** @internal */
export function _internalFunction(): void {}
