// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

/** @public */
export interface Codec {
  encode(input: string): string;
}

declare module 'api-extractor-lib1-test' {
  interface Lib1Class {
    readonly codecVersion: number;
  }
}
