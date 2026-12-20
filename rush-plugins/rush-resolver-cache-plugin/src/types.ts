// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

export interface IResolverContext {
  descriptionFileRoot: string;
  descriptionFileHash: string | undefined;
  name: string;
  hasDescriptionFile?: boolean;
  version?: string;
  deps: Map<string, string>;
  isProject: boolean;
  ordinal: number;
  parent?: IResolverContext | undefined;
  optional?: boolean;
  /**
   * True if the package is a copy of a local folder, such as an injected workspace project, whose files can
   * change after installation.
   */
  isLocalDirectory?: boolean;
  /**
   * True if pnpm applies a patch to this package after extracting the tarball.
   */
  isPatched?: boolean;
  /**
   * Dependencies linked to directories inside this package, keyed by dependency name.
   */
  packageRootLinks?: Map<string, { target: string; optional: boolean }>;
  nestedPackageDirs?: string[];
}

export type IDependencyEntry =
  | string
  | {
      version: string;
      specifier: string;
    };
