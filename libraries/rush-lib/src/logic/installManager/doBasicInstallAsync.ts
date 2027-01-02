// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import type { ITerminal } from '@rushstack/terminal';

import type { RushConfiguration } from '../../api/RushConfiguration';
import type { RushGlobalFolder } from '../../api/RushGlobalFolder';
import type { BaseInstallManager } from '../base/BaseInstallManager';
import type { IInstallManagerOptions } from '../base/BaseInstallManagerTypes';
import { InstallManagerFactory } from '../InstallManagerFactory';
import { SetupChecks } from '../SetupChecks';
import { PurgeManager } from '../PurgeManager';
import { VersionMismatchFinder } from '../versionMismatch/VersionMismatchFinder';
import type { Subspace } from '../../api/Subspace';

/**
 * Orders subspaces so that each one installs after the subspaces of the projects it depends on.
 * PNPM can run a project's lifecycle scripts while it installs a subspace, and a script that loads a
 * non-injected project from another subspace needs that subspace's dependencies to be installed.
 * So the order also includes the subspaces of dependencies that weren't selected, for every project
 * of each subspace that it installs.
 *
 * Subspaces that depend on each other (a cycle) cannot all install after their providers. Rush ignores
 * the dependency that closes a cycle, in selection order, and keeps every dependency outside the cycle.
 */
export function getSubspaceInstallOrder(subspaces: ReadonlySet<Subspace>): Subspace[] {
  const ordered: Set<Subspace> = new Set();
  const visiting: Set<Subspace> = new Set();
  const visit = (subspace: Subspace): void => {
    if (ordered.has(subspace) || visiting.has(subspace)) {
      return;
    }
    visiting.add(subspace);
    for (const project of subspace.getProjects()) {
      for (const { subspace: provider } of project.dependencyProjects) {
        if (provider !== subspace) {
          visit(provider);
        }
      }
    }
    visiting.delete(subspace);
    ordered.add(subspace);
  };
  for (const subspace of subspaces) {
    visit(subspace);
  }
  return Array.from(ordered);
}

export interface IRunInstallOptions {
  afterInstallAsync?: IInstallManagerOptions['afterInstallAsync'];
  beforeInstallAsync?: IInstallManagerOptions['beforeInstallAsync'];
  rushConfiguration: RushConfiguration;
  rushGlobalFolder: RushGlobalFolder;
  isDebug: boolean;
  terminal: ITerminal;
  variant: string | undefined;
  subspaces: ReadonlySet<Subspace>;
}

export async function doBasicInstallAsync(options: IRunInstallOptions): Promise<void> {
  const {
    rushConfiguration,
    rushGlobalFolder,
    isDebug,
    variant,
    terminal,
    beforeInstallAsync,
    afterInstallAsync,
    subspaces
  } = options;

  const orderedSubspaces: Subspace[] = getSubspaceInstallOrder(subspaces);
  for (const subspace of orderedSubspaces) {
    VersionMismatchFinder.ensureConsistentVersions(rushConfiguration, terminal, { variant, subspace });
  }
  SetupChecks.validate(rushConfiguration);

  const purgeManager: typeof PurgeManager.prototype = new PurgeManager(rushConfiguration, rushGlobalFolder);

  try {
    let remainingSubspaces: number = orderedSubspaces.length;
    for (const subspace of orderedSubspaces) {
      const installManager: BaseInstallManager = await InstallManagerFactory.getInstallManagerAsync(
        rushConfiguration,
        rushGlobalFolder,
        purgeManager,
        {
          debug: isDebug,
          allowShrinkwrapUpdates: false,
          checkOnly: false,
          bypassPolicy: false,
          noLink: false,
          fullUpgrade: false,
          recheckShrinkwrap: false,
          offline: false,
          collectLogFile: false,
          pnpmFilterArgumentValues: [],
          selectedProjects: new Set(subspace.getProjects()),
          maxInstallAttempts: 1,
          networkConcurrency: undefined,
          subspace,
          terminal,
          variant,
          skipVariantUpdate: --remainingSubspaces > 0,
          afterInstallAsync,
          beforeInstallAsync
        }
      );
      await installManager.doInstallAsync();
    }
  } finally {
    await purgeManager.startDeleteAllAsync();
  }
}
