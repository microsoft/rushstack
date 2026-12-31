// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

/** @public */
const externalValue = 42;
export { externalValue as 'module.exports' };

/** @public */
class ExternalClass {
  /** @public */
  public readonly marker: 7 = 7;
}
export { ExternalClass as 'number' };
