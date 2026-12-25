// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

/** @public */
export default function <T>(x: T): T;
/** @public */
export default function (x: string, y: string): string;
export default function (x: unknown, y?: unknown): unknown {
  return x;
}
