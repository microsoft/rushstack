// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

// npm-packlist does not ship typings, and @types/npm-packlist describes an older API.
declare module 'npm-packlist' {
  /**
   * The subset of an Arborist tree node that npm-packlist reads.
   */
  interface INpmPacklistTree {
    path: string;
    package: Record<string, unknown>;
    isProjectRoot: boolean;
    edgesOut: Map<string, unknown>;
  }

  function packlist(tree: INpmPacklistTree): Promise<string[]>;

  export = packlist;
}
