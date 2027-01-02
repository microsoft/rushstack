// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import type { RushConfiguration } from '../../api/RushConfiguration';
import type { Subspace } from '../../api/Subspace';

function getCommand(
  commandName: 'install' | 'update',
  rushConfiguration: RushConfiguration,
  subspace: Subspace,
  variant: string | undefined
): string {
  const subspaceParameter: string = rushConfiguration.subspacesFeatureEnabled
    ? ` --subspace ${subspace.subspaceName}`
    : '';
  const variantParameter: string = variant ? ` --variant ${variant}` : '';
  return `rush ${commandName}${subspaceParameter}${variantParameter}`;
}

/**
 * Returns the "rush update" command that refreshes the lockfile of one subspace and variant. A bare
 * "rush update" can refresh a different lockfile and leave this one stale.
 */
export function getRushUpdateCommand(
  rushConfiguration: RushConfiguration,
  subspace: Subspace,
  variant: string | undefined
): string {
  return getCommand('update', rushConfiguration, subspace, variant);
}

/**
 * Returns the "rush install" command that installs one subspace and variant. A bare "rush install" can be
 * rejected, if it cannot select every subspace, or install a different variant.
 */
export function getRushInstallCommand(
  rushConfiguration: RushConfiguration,
  subspace: Subspace,
  variant: string | undefined
): string {
  return getCommand('install', rushConfiguration, subspace, variant);
}
