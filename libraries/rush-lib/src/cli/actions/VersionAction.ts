// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import * as path from 'node:path';

import * as semver from 'semver';

import { type IPackageJson, Enum, FileSystem } from '@rushstack/node-core-library';
import type { CommandLineFlagParameter, CommandLineStringParameter } from '@rushstack/ts-command-line';

import { BumpType, type LockStepVersionPolicy } from '../../api/VersionPolicy';
import type { VersionPolicyConfiguration } from '../../api/VersionPolicyConfiguration';
import { RushConfiguration } from '../../api/RushConfiguration';
import { VersionMismatchFinder } from '../../logic/versionMismatch/VersionMismatchFinder';
import type { RushCommandLineParser } from '../RushCommandLineParser';
import * as PolicyValidator from '../../logic/policy/PolicyValidator';
import { BaseRushAction } from './BaseRushAction';
import { PublishGit } from '../../logic/PublishGit';
import { Git } from '../../logic/Git';
import { RushConstants } from '../../logic/RushConstants';
import type * as VersionManagerType from '../../logic/VersionManager';

export const DEFAULT_PACKAGE_UPDATE_MESSAGE: string = 'Bump versions [skip ci]';
export const DEFAULT_CHANGELOG_UPDATE_MESSAGE: string = 'Update changelogs [skip ci]';

export class VersionAction extends BaseRushAction {
  readonly #ensureVersionPolicy: CommandLineFlagParameter;
  readonly #overrideVersion: CommandLineStringParameter;
  readonly #bumpVersion: CommandLineFlagParameter;
  readonly #versionPolicy: CommandLineStringParameter;
  readonly #bypassPolicy: CommandLineFlagParameter;
  readonly #targetBranch: CommandLineStringParameter;
  readonly #overwriteBump: CommandLineStringParameter;
  readonly #prereleaseIdentifier: CommandLineStringParameter;
  readonly #ignoreGitHooksParameter: CommandLineFlagParameter;

  public constructor(parser: RushCommandLineParser) {
    super({
      actionName: 'version',
      summary: 'Manage package versions in the repo.',
      documentation:
        'Use this command to ensure version policies and bump versions. Applied PNPM workspace changes ' +
        'also reconcile local lockfile metadata and repo-state.json without selecting new dependency versions. ' +
        'If the locked resolutions cannot satisfy the new requirements, the command fails instead of ' +
        'running a dependency update.',
      parser
    });

    this.#targetBranch = this.defineStringParameter({
      parameterLongName: '--target-branch',
      parameterShortName: '-b',
      argumentName: 'BRANCH',
      description: 'If this flag is specified, changes will be committed and merged into the target branch.'
    });
    this.#ensureVersionPolicy = this.defineFlagParameter({
      parameterLongName: '--ensure-version-policy',
      description: 'Updates package versions if needed to satisfy version policies.'
    });
    this.#overrideVersion = this.defineStringParameter({
      parameterLongName: '--override-version',
      argumentName: 'NEW_VERSION',
      description:
        'Override the version in the specified --version-policy. ' +
        'This setting only works for lock-step version policy and when --ensure-version-policy is specified.'
    });
    this.#bumpVersion = this.defineFlagParameter({
      parameterLongName: '--bump',
      description: 'Bumps package version based on version policies.'
    });
    this.#bypassPolicy = this.defineFlagParameter({
      parameterLongName: RushConstants.bypassPolicyFlagLongName,
      description: 'Overrides "gitPolicy" enforcement (use honorably!)'
    });
    this.#versionPolicy = this.defineStringParameter({
      parameterLongName: '--version-policy',
      argumentName: 'POLICY',
      description: 'The name of the version policy'
    });
    this.#overwriteBump = this.defineStringParameter({
      parameterLongName: '--override-bump',
      argumentName: 'BUMPTYPE',
      description:
        'Overrides the bump type in the version-policy.json for the specified version policy. ' +
        'Valid BUMPTYPE values include: prerelease, patch, preminor, minor, major. ' +
        'This setting only works for lock-step version policy in bump action.'
    });
    this.#prereleaseIdentifier = this.defineStringParameter({
      parameterLongName: '--override-prerelease-id',
      argumentName: 'ID',
      description:
        'Overrides the prerelease identifier in the version value of version-policy.json ' +
        'for the specified version policy. ' +
        'This setting only works for lock-step version policy. ' +
        'This setting increases to new prerelease id when "--bump" is provided but only replaces the ' +
        'prerelease name when "--ensure-version-policy" is provided.'
    });
    this.#ignoreGitHooksParameter = this.defineFlagParameter({
      parameterLongName: '--ignore-git-hooks',
      description: `Skips execution of all git hooks. Make sure you know what you are skipping.`
    });
  }

  protected async runAsync(): Promise<void> {
    const currentlyInstalledVariant: string | undefined =
      await this.rushConfiguration.getCurrentlyInstalledVariantAsync();
    for (const subspace of this.rushConfiguration.subspaces) {
      await PolicyValidator.validatePolicyAsync(this.rushConfiguration, subspace, currentlyInstalledVariant, {
        bypassPolicyAllowed: true,
        bypassPolicy: this.#bypassPolicy.value
      });
    }
    const git: Git = new Git(this.rushConfiguration);
    const userEmail: string = await git.getGitEmailAsync();

    this.#validateInput();
    if (this.#targetBranch.value) {
      await PublishGit.assertCleanVersionInputsAsync(git, this.rushConfiguration, currentlyInstalledVariant);
    }
    const versionManagerModule: typeof VersionManagerType = await import(
      /* webpackChunkName: 'VersionManager' */
      '../../logic/VersionManager'
    );
    const versionManager: VersionManagerType.VersionManager = new versionManagerModule.VersionManager(
      this.rushConfiguration,
      userEmail,
      this.rushConfiguration.versionPolicyConfiguration,
      currentlyInstalledVariant
    );

    if (this.#ensureVersionPolicy.value) {
      const tempBranch: string = 'version/ensure-' + new Date().getTime();
      const overridingPolicy: boolean = !!this.#overrideVersion.value || !!this.#prereleaseIdentifier.value;
      const policyPath: string = this.rushConfiguration.versionPolicyConfigurationFilePath;
      const originalPolicy: string | undefined =
        overridingPolicy && FileSystem.exists(policyPath) ? FileSystem.readFile(policyPath) : undefined;
      try {
        this.#overwritePolicyVersionIfNeeded();
        versionManager.ensure(this.#versionPolicy.value, true, overridingPolicy);
      } catch (error) {
        if (originalPolicy !== undefined) FileSystem.writeFile(policyPath, originalPolicy);
        throw error;
      }

      const updatedPackages: Map<string, IPackageJson> = versionManager.updatedProjects;
      if (this.#overrideVersion.value || this.#prereleaseIdentifier.value) {
        versionManager.updatedFiles.add(this.rushConfiguration.versionPolicyConfigurationFilePath);
      }
      if (updatedPackages.size > 0) {
        // eslint-disable-next-line no-console
        console.log(`${updatedPackages.size} packages are getting updated.`);
      }
      await this.#gitProcessAsync(
        tempBranch,
        this.#targetBranch.value,
        currentlyInstalledVariant,
        versionManager.updatedFiles
      );
    } else if (this.#bumpVersion.value) {
      const tempBranch: string = 'version/bump-' + new Date().getTime();
      await versionManager.bumpAsync(
        this.terminal,
        this.#versionPolicy.value,
        this.#overwriteBump.value ? Enum.getValueByKey(BumpType, this.#overwriteBump.value) : undefined,
        this.#prereleaseIdentifier.value,
        true
      );
      await this.#gitProcessAsync(
        tempBranch,
        this.#targetBranch.value,
        currentlyInstalledVariant,
        versionManager.updatedFiles
      );
    }
  }

  #overwritePolicyVersionIfNeeded(): void {
    if (!this.#overrideVersion.value && !this.#prereleaseIdentifier.value) {
      // No need to overwrite policy version
      return;
    }
    if (this.#overrideVersion.value && this.#prereleaseIdentifier.value) {
      throw new Error(
        `The parameters "--override-version" and "--override-prerelease-id" cannot be used together.`
      );
    }

    if (this.#versionPolicy.value) {
      const versionConfig: VersionPolicyConfiguration = this.rushConfiguration.versionPolicyConfiguration;
      const policy: LockStepVersionPolicy = versionConfig.getVersionPolicy(
        this.#versionPolicy.value
      ) as LockStepVersionPolicy;
      if (!policy || !policy.isLockstepped) {
        throw new Error(`The lockstep version policy "${policy.policyName}" is not found.`);
      }
      let newVersion: string | undefined = undefined;
      if (this.#overrideVersion.value) {
        newVersion = this.#overrideVersion.value;
      } else if (this.#prereleaseIdentifier.value) {
        const newPolicyVersion: semver.SemVer = new semver.SemVer(policy.version);
        if (newPolicyVersion.prerelease.length) {
          // Update 1.5.0-alpha.10 to 1.5.0-beta.10
          // For example, if we are parsing "1.5.0-alpha.10" then the newPolicyVersion.prerelease array
          // would contain [ "alpha", 10 ], so we would replace "alpha" with "beta"
          newPolicyVersion.prerelease = [
            this.#prereleaseIdentifier.value,
            ...newPolicyVersion.prerelease.slice(1)
          ];
        } else {
          // Update 1.5.0 to 1.5.0-beta
          // Since there is no length, we can just set to a new array
          newPolicyVersion.prerelease = [this.#prereleaseIdentifier.value];
        }
        newVersion = newPolicyVersion.format();
      }

      if (newVersion) {
        versionConfig.update(this.#versionPolicy.value, newVersion, true);
      }
    } else {
      throw new Error(
        'Missing --version-policy parameter to specify which version policy should be overwritten.'
      );
    }
  }

  #validateInput(): void {
    if (this.#bumpVersion.value && this.#ensureVersionPolicy.value) {
      throw new Error('Please choose --bump or --ensure-version-policy but not together.');
    }

    if (this.#overwriteBump.value && !Enum.tryGetValueByKey(BumpType, this.#overwriteBump.value)) {
      throw new Error(
        'The value of override-bump is not valid.  ' +
          'Valid values include prerelease, patch, preminor, minor, and major'
      );
    }
  }

  #validateResult(variant: string | undefined): void {
    // Load the config from file to avoid using inconsistent in-memory data.
    const rushConfig: RushConfiguration = RushConfiguration.loadFromConfigurationFile(
      this.rushConfiguration.rushJsonFile
    );

    // Validate result of all subspaces
    for (const subspace of rushConfig.subspaces) {
      // Respect the `ensureConsistentVersions` field in rush.json
      if (!subspace.shouldEnsureConsistentVersions(variant)) {
        continue;
      }

      const mismatchFinder: VersionMismatchFinder = VersionMismatchFinder.getMismatches(rushConfig, {
        subspace,
        variant
      });
      if (mismatchFinder.numberOfMismatches) {
        throw new Error(
          'Unable to finish version bump because inconsistencies were encountered. ' +
            'Run "rush check" to find more details.'
        );
      }
    }
  }

  async #gitProcessAsync(
    tempBranch: string,
    targetBranch: string | undefined,
    variant: string | undefined,
    updatedFiles: ReadonlySet<string>
  ): Promise<void> {
    // Validate the result before commit.
    this.#validateResult(variant);

    const git: Git = new Git(this.rushConfiguration);
    const publishGit: PublishGit = new PublishGit(git, targetBranch);

    const uncommittedChanges: ReadonlyArray<string> = await git.getUncommittedChangesAsync(true);
    const root: string = git.getGitInfo()?.root ?? this.rushConfiguration.rushJsonFolder;
    const releaseChanges: string[] = uncommittedChanges.filter((filePath) =>
      updatedFiles.has(path.resolve(root, filePath))
    );
    if (releaseChanges.length === 0) {
      return;
    }

    await publishGit.checkoutAsync(tempBranch, true);

    const changelogChanges: string[] = releaseChanges.filter(
      (filePath) =>
        /^CHANGELOG\.(json|md)$/.test(path.basename(filePath)) ||
        path.resolve(root, filePath).startsWith(this.rushConfiguration.changesFolder + path.sep)
    );
    const changelogSet: ReadonlySet<string> = new Set(changelogChanges);
    const packageChanges: string[] = releaseChanges.filter((filePath) => !changelogSet.has(filePath));

    if (changelogChanges.length > 0) {
      for (const filePath of changelogChanges) {
        await publishGit.addChangesAsync(`:(top,literal)${filePath}`, root);
      }
      await publishGit.commitAsync(
        this.rushConfiguration.gitChangeLogUpdateCommitMessage || DEFAULT_CHANGELOG_UPDATE_MESSAGE,
        !this.#ignoreGitHooksParameter.value
      );
    }

    if (packageChanges.length > 0) {
      for (const filePath of packageChanges) {
        await publishGit.addChangesAsync(`:(top,literal)${filePath}`, root);
      }
      await publishGit.commitAsync(
        this.rushConfiguration.gitVersionBumpCommitMessage || DEFAULT_PACKAGE_UPDATE_MESSAGE,
        !this.#ignoreGitHooksParameter.value
      );
    }

    if (changelogChanges.length > 0 || packageChanges.length > 0) {
      await publishGit.pushAsync(tempBranch, !this.#ignoreGitHooksParameter.value, false);

      // Now merge to target branch.
      await publishGit.fetchAsync();
      await publishGit.checkoutAsync(targetBranch);
      await publishGit.pullAsync(!this.#ignoreGitHooksParameter.value);
      await publishGit.mergeAsync(tempBranch, !this.#ignoreGitHooksParameter.value);
      await publishGit.pushAsync(targetBranch, !this.#ignoreGitHooksParameter.value, false);
      await publishGit.deleteBranchAsync(tempBranch, true, !this.#ignoreGitHooksParameter.value);
    } else {
      // skip commits
      await publishGit.fetchAsync();
      await publishGit.checkoutAsync(targetBranch);
      await publishGit.deleteBranchAsync(tempBranch, false, !this.#ignoreGitHooksParameter.value);
    }
  }
}
