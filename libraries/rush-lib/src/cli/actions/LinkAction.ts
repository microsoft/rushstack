// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import { FileSystem } from '@rushstack/node-core-library';
import type { CommandLineFlagParameter } from '@rushstack/ts-command-line';

import {
  getSubspaceInstallFlag,
  getUnfinishedInstallFlag,
  type ILastInstallFlagJson,
  LastInstallFlag,
  PNPM_RERUN_INSTALL_FLAG_PROPERTIES
} from '../../api/LastInstallFlag';
import type { RushCommandLineParser } from '../RushCommandLineParser';
import type { BaseLinkManager } from '../../logic/base/BaseLinkManager';
import { BaseRushAction } from './BaseRushAction';

export class LinkAction extends BaseRushAction {
  readonly #force: CommandLineFlagParameter;

  public constructor(parser: RushCommandLineParser) {
    super({
      actionName: 'link',
      summary: 'Create node_modules symlinks for all projects',
      documentation:
        'Create node_modules symlinks for all projects.  This operation is normally performed' +
        ' automatically as part of "rush install" or "rush update".  You should only need to use "rush link"' +
        ' if you performed "rush unlink" for some reason, or if you specified the "--no-link" option' +
        ' for "rush install" or "rush update".',
      parser
    });

    this.#force = this.defineFlagParameter({
      parameterLongName: '--force',
      parameterShortName: '-f',
      description:
        'Deletes and recreates all links, even if the filesystem state seems to indicate that this is ' +
        'unnecessary.'
    });
  }

  protected async runAsync(): Promise<void> {
    const { isPnpm, pnpmOptions, defaultSubspace } = this.rushConfiguration;
    if (await FileSystem.existsAsync(getUnfinishedInstallFlag(defaultSubspace).path)) {
      // Rush published the install flag, but stopped before the afterInstall hooks and link recovery finished.
      throw new Error('Cannot link an installation that did not finish. Run "rush install" first.');
    }
    if (isPnpm && !pnpmOptions.useWorkspaces) {
      // Only standalone linking needs this check. During installation the link manager runs
      // before Rush can record success, but already has the newly installed lockfile.
      const flag: LastInstallFlag = new LastInstallFlag(defaultSubspace.getSubspaceTempFolderPath());
      const state: Partial<ILastInstallFlagJson> | undefined = await flag.tryLoadStateAsync();
      if (
        state?.packageManager !== 'pnpm' ||
        state.workspaces ||
        typeof state.packageManagerVersion !== 'string' ||
        !state.packageManagerVersion ||
        typeof state.rushJsonFolder !== 'string' ||
        !state.rushJsonFolder ||
        // Like builds, require an installation for this checkout, PNPM version and store. A copied
        // common/temp folder can link packages that still resolve into the original checkout.
        !(await getSubspaceInstallFlag(
          this.rushConfiguration,
          defaultSubspace,
          undefined
        ).checkValidAndReportStoreIssuesAsync({
          rushVerb: 'install',
          statePropertiesToIgnore: [...PNPM_RERUN_INSTALL_FLAG_PROPERTIES, 'npmrcHash', 'node']
        }))
      ) {
        throw new Error('Cannot link without a completed PNPM installation. Run "rush install" first.');
      }
    }
    const linkManagerFactoryModule: typeof import('../../logic/LinkManagerFactory') = await import(
      /* webpackChunkName: 'LinkManagerFactory' */
      '../../logic/LinkManagerFactory'
    );
    const linkManager: BaseLinkManager = linkManagerFactoryModule.LinkManagerFactory.getLinkManager(
      this.rushConfiguration
    );
    await linkManager.createSymlinksForProjectsAsync(this.#force.value);
  }
}
