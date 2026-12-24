// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import * as path from 'node:path';

import { FileSystem, type IPackageJson } from '@rushstack/node-core-library';
import type { ITerminal } from '@rushstack/terminal';

import type { IChangeInfo } from '../api/ChangeManagement';
import type { IChangelog } from '../api/Changelog';
import { RushConfiguration } from '../api/RushConfiguration';
import type { RushConfigurationProject } from '../api/RushConfigurationProject';
import type { VersionPolicyConfiguration } from '../api/VersionPolicyConfiguration';
import { PublishUtilities, type IChangeRequests } from './PublishUtilities';
import { ChangeFiles } from './ChangeFiles';
import { PrereleaseToken } from './PrereleaseToken';
import { ChangelogGenerator } from './ChangelogGenerator';
import { PnpmVersionBumpReconciler } from './pnpm/PnpmVersionBumpReconciler';

/**
 * The class manages change files and controls how changes logged by change files
 * can be applied to package.json and change logs.
 */
export class ChangeManager {
  #prereleaseToken!: PrereleaseToken;
  #orderedChanges!: IChangeInfo[];
  #allPackages!: ReadonlyMap<string, RushConfigurationProject>;
  #allChanges!: IChangeRequests;
  #changeFiles!: ChangeFiles;
  #rushConfiguration: RushConfiguration;
  #projectsToExclude: Set<string> | undefined;
  #reconciler: PnpmVersionBumpReconciler | undefined;

  public readonly updatedFiles: Set<string> = new Set();

  public constructor(rushConfiguration: RushConfiguration, projectsToExclude?: Set<string> | undefined) {
    this.#rushConfiguration = rushConfiguration;
    this.#projectsToExclude = projectsToExclude;
  }

  /**
   * Load changes from change files
   * @param prereleaseToken - prerelease token
   * @param includeCommitDetails - whether commit details need to be included in changes
   */
  public async loadAsync(
    prereleaseToken: PrereleaseToken = new PrereleaseToken(),
    includeCommitDetails: boolean = false
  ): Promise<void> {
    this.#allPackages = this.#rushConfiguration.projectsByName;

    this.#prereleaseToken = prereleaseToken;

    this.#changeFiles = new ChangeFiles(this.#rushConfiguration);
    this.#allChanges = await PublishUtilities.findChangeRequestsAsync(
      this.#allPackages,
      this.#rushConfiguration,
      this.#changeFiles,
      includeCommitDetails,
      this.#prereleaseToken,
      this.#projectsToExclude
    );
    this.#orderedChanges = PublishUtilities.sortChangeRequests(this.#allChanges.packageChanges);
  }

  public hasChanges(): boolean {
    return (
      (this.#orderedChanges && this.#orderedChanges.length > 0) ||
      (this.#allChanges && this.#allChanges.versionPolicyChanges.size > 0)
    );
  }

  public get packageChanges(): IChangeInfo[] {
    return this.#orderedChanges;
  }

  public get allPackages(): ReadonlyMap<string, RushConfigurationProject> {
    return this.#allPackages;
  }

  public validateChanges(versionConfig: VersionPolicyConfiguration): void {
    this.#allChanges.packageChanges.forEach((change, projectName) => {
      const projectInfo: RushConfigurationProject | undefined =
        this.#rushConfiguration.getProjectByName(projectName);
      if (projectInfo) {
        if (projectInfo.versionPolicy) {
          projectInfo.versionPolicy.validate(change.newVersion!, projectName);
        }
      }
    });
  }

  /**
   * Apply changes to package.json
   * @param shouldCommit - If the value is true, package.json will be updated.
   * If the value is false, package.json and change logs will not be updated. It will only do a dry-run.
   */
  public apply(
    shouldCommit: boolean,
    reconcileLockfiles: boolean = true,
    variant?: string
  ): Map<string, IPackageJson> | undefined {
    if (!this.hasChanges()) {
      return;
    }

    this.#reconciler =
      shouldCommit && reconcileLockfiles && this.#rushConfiguration.isPnpm
        ? new PnpmVersionBumpReconciler(this.#rushConfiguration, variant)
        : undefined;

    try {
      // Update all the changed version policies
      this.#allChanges.versionPolicyChanges.forEach((versionPolicyChange, versionPolicyName) => {
        this.#rushConfiguration.versionPolicyConfiguration.update(
          versionPolicyName,
          versionPolicyChange.newVersion,
          shouldCommit
        );
        if (shouldCommit) {
          this.updatedFiles.add(this.#rushConfiguration.versionPolicyConfigurationFilePath);
        }
      });

      // Apply all changes to package.json files.
      const updatedPackages: Map<string, IPackageJson> = PublishUtilities.updatePackages(
        this.#allChanges,
        this.#allPackages,
        this.#rushConfiguration,
        shouldCommit,
        this.#prereleaseToken,
        this.#projectsToExclude
      );
      if (shouldCommit) {
        for (const packageName of updatedPackages.keys()) {
          this.updatedFiles.add(path.join(this.#allPackages.get(packageName)!.projectFolder, 'package.json'));
        }
      }
      if (this.#reconciler) {
        const configuration: RushConfiguration = RushConfiguration.loadFromConfigurationFile(
          this.#rushConfiguration.rushJsonFile
        );
        for (const filePath of this.#reconciler.reconcile(configuration)) {
          this.updatedFiles.add(filePath);
        }
      }

      return updatedPackages;
    } catch (error) {
      this.#reconciler?.restoreVersionFiles(this.updatedFiles);
      throw error;
    }
  }

  public async updateChangelogAsync(terminal: ITerminal, shouldCommit: boolean): Promise<void> {
    // Do not update changelog or delete the change files for prerelease.
    // Save them for the official release.
    if (!this.#prereleaseToken.hasValue) {
      // Update changelogs.
      const updatedChangelogs: IChangelog[] = ChangelogGenerator.updateChangelogs(
        this.#allChanges,
        this.#allPackages,
        this.#rushConfiguration,
        shouldCommit
      );

      if (shouldCommit) {
        for (const changelog of updatedChangelogs) {
          const project: RushConfigurationProject = this.#allPackages.get(changelog.name)!;
          this.updatedFiles.add(path.join(project.projectFolder, 'CHANGELOG.json'));
          this.updatedFiles.add(path.join(project.projectFolder, 'CHANGELOG.md'));
        }
      }
      const changeFiles: string[] = shouldCommit ? await this.#changeFiles.getAllChangeFilesAsync() : [];
      // Remove the change request files only if "-a" was provided.
      await this.#changeFiles.deleteAllAsync(terminal, shouldCommit, updatedChangelogs);
      for (const filePath of changeFiles) {
        if (!FileSystem.exists(filePath)) {
          this.updatedFiles.add(filePath);
        }
      }
    }
  }
}
