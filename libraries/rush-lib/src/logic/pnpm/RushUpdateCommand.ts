// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import type { RushConfiguration } from '../../api/RushConfiguration';
import type { Subspace } from '../../api/Subspace';

/**
 * Returns the "rush update" command that refreshes the lockfile of one subspace and variant. A bare
 * "rush update" can refresh a different lockfile and leave this one stale.
 */
export function getRushUpdateCommand(
  rushConfiguration: RushConfiguration,
  subspace: Subspace,
  variant: string | undefined
): string {
  const subspaceParameter: string = rushConfiguration.subspacesFeatureEnabled
    ? ` --subspace ${subspace.subspaceName}`
    : '';
  const variantParameter: string = variant ? ` --variant ${variant}` : '';
  return `rush update${subspaceParameter}${variantParameter}`;
}
