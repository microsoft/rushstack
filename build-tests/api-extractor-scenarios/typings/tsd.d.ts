// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

// Simulate legacy-style Definitely Typed typings
interface IAmbientInterfaceExample {
  member: number;
}

// Only the producer sees this optional peer; it is not installed for consumers of the rollup.
declare module 'scenario-optional-peer' {
  export interface OptionalCodec {
    name: string;
  }
}
