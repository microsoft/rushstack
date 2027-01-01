// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import * as path from 'node:path';
import * as child_process from 'node:child_process';


import type {
  CommandLineFlagParameter,
  CommandLineStringParameter,
  CommandLineChoiceParameter
} from '@rushstack/ts-command-line';
import { FileSystem, JsonFile, AlreadyReportedError } from '@rushstack/node-core-library';
import { Colorize } from '@rushstack/terminal';
import { getRepoRoot } from '@rushstack/package-deps-hash';

import type { RushConfigurationProject } from '../../api/RushConfigurationProject';
import type { IRushConfigurationJson } from '../../api/RushConfiguration';
import { type IChangeFile, type IChangeInfo, ChangeType } from '../../api/ChangeManagement';
import { ChangeFile } from '../../api/ChangeFile';
import { BaseRushAction } from './BaseRushAction';
import type { RushCommandLineParser } from '../RushCommandLineParser';
import { ChangeFiles } from '../../logic/ChangeFiles';
import {
  type VersionPolicy,
  type IndividualVersionPolicy,
  type LockStepVersionPolicy,
  VersionPolicyDefinitionName
} from '../../api/VersionPolicy';
import { ProjectChangeAnalyzer } from '../../logic/ProjectChangeAnalyzer';
import { Git } from '../../logic/Git';
import { RushConstants } from '../../logic/RushConstants';

const BULK_LONG_NAME: string = '--bulk';
const BULK_MESSAGE_LONG_NAME: string = '--message';
const BULK_BUMP_TYPE_LONG_NAME: string = '--bump-type';

export class ChangeAction extends BaseRushAction {
  readonly #git: Git;
  readonly #verifyParameter: CommandLineFlagParameter;
  readonly #verifyAllParameter: CommandLineFlagParameter;
  readonly #noFetchParameter: CommandLineFlagParameter;
  readonly #targetBranchParameter: CommandLineStringParameter;
  readonly #changeEmailParameter: CommandLineStringParameter;
  readonly #bulkChangeParameter: CommandLineFlagParameter;
  readonly #bulkChangeMessageParameter: CommandLineStringParameter;
  readonly #bulkChangeBumpTypeParameter: CommandLineChoiceParameter;
  readonly #overwriteFlagParameter: CommandLineFlagParameter;
  readonly #commitChangesFlagParameter: CommandLineFlagParameter;
  readonly #commitChangesMessageStringParameter: CommandLineStringParameter;

  #targetBranchName: string | undefined;

  public constructor(parser: RushCommandLineParser) {
    const documentation: string = [
      'Asks a series of questions and then generates a <branchname>-<timestamp>.json file ' +
        'in the common folder. The `publish` command will consume these files and perform the proper ' +
        'version bumps. Note these changes will eventually be published in a changelog.md file in each package.',
      '',
      'The possible types of changes are: ',
      '',
      'MAJOR - these are breaking changes that are not backwards compatible. ' +
        'Examples are: renaming a public class, adding/removing a non-optional ' +
        'parameter from a public API, or renaming an variable or function that ' +
        'is exported.',
      '',
      'MINOR - these are changes that are backwards compatible (but not ' +
        'forwards compatible). Examples are: adding a new public API or adding an ' +
        'optional parameter to a public API',
      '',
      'PATCH - these are changes that are backwards and forwards compatible. ' +
        'Examples are: Modifying a private API or fixing a bug in the logic ' +
        'of how an existing API works.',
      '',
      "NONE - these are changes that are backwards and forwards compatible and don't require an immediate release. " +
        'Examples are: Modifying dev tooling configuration like eslint.',
      '',
      'HOTFIX (EXPERIMENTAL) - these are changes that are hotfixes targeting a ' +
        'specific older version of the package. When a hotfix change is added, ' +
        'other changes will not be able to increment the version number. ' +
        `Enable this feature by setting 'hotfixChangeEnabled' in your ${RushConstants.rushJsonFilename}.`,
      ''
    ].join('\n');
    super({
      actionName: 'change',
      summary:
        'Records changes made to projects, indicating how the package version number should be bumped ' +
        'for the next publish.',
      documentation,
      safeForSimultaneousRushProcesses: true,
      parser
    });

    this.#git = new Git(this.rushConfiguration);

    this.#verifyParameter = this.defineFlagParameter({
      parameterLongName: '--verify',
      parameterShortName: '-v',
      description: 'Verify the change file has been generated and that it is a valid JSON file'
    });

    this.#verifyAllParameter = this.defineFlagParameter({
      parameterLongName: '--verify-all',
      description:
        'Validate all change files in the repository, not just those added in the current branch. ' +
        'Reports errors for change files that reference nonexistent projects or target non-main projects ' +
        'in a lockstepped version policy. Requires the "strictChangefileValidation" experiment to be enabled.'
    });

    this.#noFetchParameter = this.defineFlagParameter({
      parameterLongName: '--no-fetch',
      description: 'Skips fetching the baseline branch before running "git diff" to detect changes.'
    });

    this.#targetBranchParameter = this.defineStringParameter({
      parameterLongName: '--target-branch',
      parameterShortName: '-b',
      argumentName: 'BRANCH',
      description:
        'If this parameter is specified, compare the checked out branch with the specified branch to ' +
        'determine which projects were changed. If this parameter is not specified, the checked out branch ' +
        'is compared against the "main" branch.'
    });

    this.#overwriteFlagParameter = this.defineFlagParameter({
      parameterLongName: '--overwrite',
      description:
        `If a changefile already exists, overwrite without prompting ` +
        `(or erroring in ${BULK_LONG_NAME} mode).`
    });

    this.#commitChangesFlagParameter = this.defineFlagParameter({
      parameterLongName: '--commit',
      parameterShortName: '-c',
      description: `If this flag is specified generated changefiles will be commited automatically.`
    });

    this.#commitChangesMessageStringParameter = this.defineStringParameter({
      parameterLongName: '--commit-message',
      argumentName: 'COMMIT_MESSAGE',
      description: `If this parameter is specified generated changefiles will be commited automatically with the specified commit message.`
    });

    this.#changeEmailParameter = this.defineStringParameter({
      parameterLongName: '--email',
      argumentName: 'EMAIL',
      description:
        'The email address to use in changefiles. If this parameter is not provided, the email address ' +
        'will be detected or prompted for in interactive mode.'
    });

    this.#bulkChangeParameter = this.defineFlagParameter({
      parameterLongName: BULK_LONG_NAME,
      description:
        'If this flag is specified, apply the same change message and bump type to all changed projects. ' +
        `The ${BULK_MESSAGE_LONG_NAME} and the ${BULK_BUMP_TYPE_LONG_NAME} parameters must be specified if the ` +
        `${BULK_LONG_NAME} parameter is specified`
    });

    this.#bulkChangeMessageParameter = this.defineStringParameter({
      parameterLongName: BULK_MESSAGE_LONG_NAME,
      argumentName: 'MESSAGE',
      description: `The message to apply to all changed projects if the ${BULK_LONG_NAME} flag is provided.`
    });

    this.#bulkChangeBumpTypeParameter = this.defineChoiceParameter({
      parameterLongName: BULK_BUMP_TYPE_LONG_NAME,
      alternatives: [...Object.keys(this.#getBumpOptions())],
      description: `The bump type to apply to all changed projects if the ${BULK_LONG_NAME} flag is provided.`
    });
  }

  public async runAsync(): Promise<void> {
    if (this.#verifyAllParameter.value) {
      const incompatibleParameters: (
        | CommandLineFlagParameter
        | CommandLineStringParameter
        | CommandLineChoiceParameter
      )[] = [
        this.#verifyParameter,
        this.#bulkChangeParameter,
        this.#bulkChangeMessageParameter,
        this.#bulkChangeBumpTypeParameter,
        this.#overwriteFlagParameter,
        this.#commitChangesFlagParameter
      ];
      const errors: string[] = incompatibleParameters
        .filter((parameter) => parameter.value)
        .map(
          (parameter) =>
            `The ${parameter.longName} parameter cannot be provided with the ` +
            `${this.#verifyAllParameter.longName} parameter`
        );
      if (errors.length > 0) {
        errors.forEach((error) => {
          this.terminal.writeErrorLine(error);
        });
        throw new AlreadyReportedError();
      }

      await this.#validateAllChangeFilesAsync();
      return;
    }

    const targetBranch: string = await this.#getTargetBranchAsync();
    this.terminal.writeLine(`The target branch is ${targetBranch}`);

    if (this.#verifyParameter.value) {
      const incompatibleParameters: (
        | CommandLineFlagParameter
        | CommandLineStringParameter
        | CommandLineChoiceParameter
      )[] = [
        this.#bulkChangeParameter,
        this.#bulkChangeMessageParameter,
        this.#bulkChangeBumpTypeParameter,
        this.#overwriteFlagParameter,
        this.#commitChangesFlagParameter
      ];
      const errors: string[] = incompatibleParameters
        .map((parameter) => {
          return parameter.value
            ? `The ${parameter.longName} parameter cannot be provided with the ` +
                `${this.#verifyParameter.longName} parameter`
            : '';
        })
        .filter((error) => error !== '');
      if (errors.length > 0) {
        errors.forEach((error) => {
          this.terminal.writeErrorLine(error);
        });
        throw new AlreadyReportedError();
      }

      await this.#verifyAsync();
      return;
    }

    const sortedProjectList: string[] = (await this.#getChangedProjectNamesAsync()).sort();
    if (sortedProjectList.length === 0) {
      if (this.rushConfiguration.projects.some((project) => project.shouldPublish)) {
        this.#logNoChangeFileRequired();
      } else {
        this.terminal.writeWarningLine(
          'No projects in rush.json are configured for publishing. Change files apply only to projects ' +
            'with "shouldPublish": true or a "versionPolicyName".'
        );
      }
      await this.#warnUnstagedChangesAsync();
      return;
    }

    await this.#warnUnstagedChangesAsync();

    let changeFileData: Map<string, IChangeFile> = new Map<string, IChangeFile>();
    let interactiveMode: boolean = false;
    if (this.#bulkChangeParameter.value) {
      if (
        !this.#bulkChangeBumpTypeParameter.value ||
        (!this.#bulkChangeMessageParameter.value &&
          this.#bulkChangeBumpTypeParameter.value !== ChangeType[ChangeType.none])
      ) {
        throw new Error(
          `The ${this.#bulkChangeBumpTypeParameter.longName} and ${this.#bulkChangeMessageParameter.longName} ` +
            `parameters must provided if the ${this.#bulkChangeParameter.longName} flag is provided. If the value ` +
            `"${ChangeType[ChangeType.none]}" is provided to the ${
              this.#bulkChangeBumpTypeParameter.longName
            } ` +
            `parameter, the ${this.#bulkChangeMessageParameter.longName} parameter may be omitted.`
        );
      }

      const email: string | undefined = this.#changeEmailParameter.value || this.#detectEmail();
      if (!email) {
        throw new Error(
          "Unable to detect Git email and an email address wasn't provided using the " +
            `${this.#changeEmailParameter.longName} parameter.`
        );
      }

      const errors: string[] = [];

      const comment: string = this.#bulkChangeMessageParameter.value || '';
      const changeType: string = this.#bulkChangeBumpTypeParameter.value;
      for (const packageName of sortedProjectList) {
        const allowedBumpTypes: string[] = Object.keys(this.#getBumpOptions(packageName));
        let projectChangeType: string = changeType;
        if (allowedBumpTypes.length === 0) {
          projectChangeType = ChangeType[ChangeType.none];
        } else if (
          projectChangeType !== ChangeType[ChangeType.none] &&
          allowedBumpTypes.indexOf(projectChangeType) === -1
        ) {
          errors.push(`The "${projectChangeType}" change type is not allowed for package "${packageName}".`);
        }

        changeFileData.set(packageName, {
          changes: [
            {
              comment,
              type: projectChangeType,
              packageName
            } as IChangeInfo
          ],
          packageName,
          email
        });
      }

      if (errors.length > 0) {
        for (const error of errors) {
          this.terminal.writeErrorLine(error);
        }

        throw new AlreadyReportedError();
      }
    } else if (this.#bulkChangeBumpTypeParameter.value || this.#bulkChangeMessageParameter.value) {
      throw new Error(
        `The ${this.#bulkChangeParameter.longName} flag must be provided with the ` +
          `${this.#bulkChangeBumpTypeParameter.longName} and ${this.#bulkChangeMessageParameter.longName} parameters.`
      );
    } else {
      interactiveMode = true;

      const existingChangeComments: Map<string, string[]> = ChangeFiles.getChangeComments(
        this.terminal,
        await this.#getChangeFilesSinceBaseBranchAsync()
      );
      changeFileData = await this.#promptForChangeFileDataAsync(
        sortedProjectList,
        existingChangeComments
      );

      if (this.#isEmailRequired(changeFileData)) {
        const email: string = this.#changeEmailParameter.value
          ? this.#changeEmailParameter.value
          : await this.#detectOrAskForEmailAsync();
        changeFileData.forEach((changeFile: IChangeFile) => {
          changeFile.email = this.rushConfiguration.getProjectByName(changeFile.packageName)?.versionPolicy
            ?.includeEmailInChangeFile
            ? email
            : '';
        });
      }
    }
    let changefiles: string[];
    try {
      changefiles = await this.#writeChangeFilesAsync(
        changeFileData,
        this.#overwriteFlagParameter.value,
        interactiveMode
      );
    } catch (error) {
      throw new Error(`There was an error creating a change file: ${(error as Error).toString()}`);
    }
    if (this.#commitChangesFlagParameter.value || this.#commitChangesMessageStringParameter.value) {
      if (changefiles && changefiles.length !== 0) {
        await this.#git.stageAndCommitGitChangesAsync(
          changefiles,
          this.#commitChangesMessageStringParameter.value ||
            this.rushConfiguration.gitChangefilesCommitMessage ||
            'Rush change',
          this.terminal
        );
      } else {
        this.terminal.writeWarningLine('Warning: No change files generated, nothing to commit.');
      }
    }
  }

  #generateHostMap(): Map<RushConfigurationProject, string> {
    const hostMap: Map<RushConfigurationProject, string> = new Map();
    for (const project of this.rushConfiguration.projects) {
      let hostProjectName: string = project.packageName;
      if (project.versionPolicy?.isLockstepped) {
        const lockstepPolicy: LockStepVersionPolicy = project.versionPolicy as LockStepVersionPolicy;
        hostProjectName = lockstepPolicy.mainProject || project.packageName;
      }

      hostMap.set(project, hostProjectName);
    }

    return hostMap;
  }

  async #verifyAsync(): Promise<void> {
    const changedProjectNames: string[] = await this.#getChangedProjectNamesAsync();
    const strictValidation: boolean | undefined =
      this.rushConfiguration.experimentsConfiguration.configuration.strictChangefileValidation;

    // When strict validation is enabled, validate ALL change files to catch references to
    // deleted or nonexistent projects. Otherwise, only validate change files added on this branch.
    const changeFilesInstance: ChangeFiles = new ChangeFiles(this.rushConfiguration);
    let filesToValidate: string[];
    if (strictValidation) {
      filesToValidate = await changeFilesInstance.getAllChangeFilesAsync();
    } else {
      filesToValidate = await this.#getChangeFilesSinceBaseBranchAsync();
    }

    if (changedProjectNames.length > 0 || filesToValidate.length > 0) {
      const deletedProjectNames: Set<string> | undefined = strictValidation
        ? await this.#getDeletedProjectNamesAsync()
        : undefined;

      await changeFilesInstance.validateAsync({
        terminal: this.terminal,
        filesToValidate,
        changedProjectNames,
        deletedProjectNames
      });
    } else {
      this.#logNoChangeFileRequired();
    }
  }

  async #getTargetBranchAsync(): Promise<string> {
    if (!this.#targetBranchName) {
      this.#targetBranchName =
        this.#targetBranchParameter.value || (await this.#git.getRemoteDefaultBranchAsync());
    }

    return this.#targetBranchName;
  }

  async #getChangedProjectNamesAsync(): Promise<string[]> {
    const projectChangeAnalyzer: ProjectChangeAnalyzer = new ProjectChangeAnalyzer(this.rushConfiguration);
    const changedProjects: Set<RushConfigurationProject> =
      await projectChangeAnalyzer.getChangedProjectsAsync({
        targetBranchName: await this.#getTargetBranchAsync(),
        terminal: this.terminal,
        shouldFetch: !this.#noFetchParameter.value,
        // Lockfile evaluation will expand the set of projects that request change files
        // Not enabling, since this would be a breaking change
        includeExternalDependencies: false,
        // Since install may not have happened, cannot read rush-project.json
        enableFiltering: false,
        // Exclude version bump output to prevent 'rush version --bump' from triggering 'rush change --verify'
        excludeVersionOnlyChanges: true
      });
    const projectHostMap: Map<RushConfigurationProject, string> = this.#generateHostMap();

    const changedProjectNames: Set<string> = new Set<string>();
    for (const changedProject of changedProjects) {
      if (changedProject.shouldPublish && !changedProject.versionPolicy?.exemptFromRushChange) {
        const hostName: string | undefined = projectHostMap.get(changedProject);
        if (hostName) {
          changedProjectNames.add(hostName);
        }
      }
    }

    return Array.from(changedProjectNames);
  }

  async #validateAllChangeFilesAsync(): Promise<void> {
    if (!this.rushConfiguration.experimentsConfiguration.configuration.strictChangefileValidation) {
      throw new Error(
        `The ${this.#verifyAllParameter.longName} parameter requires the ` +
          '"strictChangefileValidation" experiment to be enabled.'
      );
    }

    const changeFiles: ChangeFiles = new ChangeFiles(this.rushConfiguration);
    const allChangeFiles: string[] = await changeFiles.getAllChangeFilesAsync();
    const deletedProjectNames: Set<string> = await this.#getDeletedProjectNamesAsync();
    await changeFiles.validateAsync({
      terminal: this.terminal,
      filesToValidate: allChangeFiles,
      changedProjectNames: [],
      deletedProjectNames
    });
  }

  /**
   * Compares the current rush.json project list against the target branch to find
   * projects that were removed.
   */
  async #getDeletedProjectNamesAsync(): Promise<Set<string>> {
    const repoRoot: string = getRepoRoot(this.rushConfiguration.rushJsonFolder);
    const targetBranch: string = await this.#getTargetBranchAsync();
    const mergeBase: string = await this.#git.getMergeBaseAsync(targetBranch, this.terminal);

    let oldRushJsonContent: string;
    try {
      const rushJsonRelativePath: string = path.relative(repoRoot, this.rushConfiguration.rushJsonFile);
      oldRushJsonContent = await this.#git.getBlobContentAsync({
        blobSpec: `${mergeBase}:${rushJsonRelativePath}`,
        repositoryRoot: repoRoot
      });
    } catch {
      // If rush.json didn't exist on the target branch, no projects were deleted
      return new Set();
    }

    const oldRushJson: IRushConfigurationJson = JsonFile.parseString(oldRushJsonContent);
    const currentProjectsByName: ReadonlyMap<string, RushConfigurationProject> =
      this.rushConfiguration.projectsByName;

    const deletedProjectNames: Set<string> = new Set<string>();
    for (const { packageName } of oldRushJson.projects) {
      if (!currentProjectsByName.has(packageName)) {
        deletedProjectNames.add(packageName);
      }
    }

    return deletedProjectNames;
  }

  async #getChangeFilesSinceBaseBranchAsync(): Promise<string[]> {
    const repoRoot: string = getRepoRoot(this.rushConfiguration.rushJsonFolder);
    const relativeChangesFolder: string = path.relative(repoRoot, this.rushConfiguration.changesFolder);
    const targetBranch: string = await this.#getTargetBranchAsync();
    const changedFiles: string[] = await this.#git.getChangedFilesAsync(
      targetBranch,
      this.terminal,
      true,
      relativeChangesFolder
    );

    const result: string[] = [];
    for (const changedFile of changedFiles) {
      result.push(path.join(repoRoot, changedFile));
    }

    return result;
  }

  /**
   * The main loop which prompts the user for information on changed projects.
   */
  async #promptForChangeFileDataAsync(
    sortedProjectList: string[],
    existingChangeComments: Map<string, string[]>
  ): Promise<Map<string, IChangeFile>> {
    const changedFileData: Map<string, IChangeFile> = new Map<string, IChangeFile>();

    for (const projectName of sortedProjectList) {
      const changeInfo: IChangeInfo | undefined = await this.#askQuestionsAsync(
        projectName,
        existingChangeComments
      );
      if (changeInfo) {
        // Save the info into the change file
        let changeFile: IChangeFile | undefined = changedFileData.get(changeInfo.packageName);
        if (!changeFile) {
          changeFile = {
            changes: [],
            packageName: changeInfo.packageName,
            email: undefined
          };
          changedFileData.set(changeInfo.packageName, changeFile!);
        }

        changeFile!.changes.push(changeInfo);
      }
    }

    return changedFileData;
  }

  /**
   * Asks all questions which are needed to generate changelist for a project.
   */
  async #askQuestionsAsync(
    packageName: string,
    existingChangeComments: Map<string, string[]>
  ): Promise<IChangeInfo | undefined> {
    this.terminal.writeLine(`\n${packageName}`);
    const comments: string[] | undefined = existingChangeComments.get(packageName);
    if (comments) {
      this.terminal.writeLine(`Found existing comments:`);
      comments.forEach((comment) => {
        this.terminal.writeLine(`    > ${comment}`);
      });
      const { default: select } = await import('@inquirer/select');
      const appendComment: 'skip' | 'append' = await select<'skip' | 'append'>({
        message: 'Append to existing comments or skip?',
        default: 'skip',
        choices: [
          {
            name: 'Skip',
            value: 'skip'
          },
          {
            name: 'Append',
            value: 'append'
          }
        ]
      });

      if (appendComment === 'skip') {
        return undefined;
      } else {
        return await this.#promptForCommentsAsync(packageName);
      }
    } else {
      return await this.#promptForCommentsAsync(packageName);
    }
  }

  async #promptForCommentsAsync(
    packageName: string
  ): Promise<IChangeInfo | undefined> {
    const bumpOptions: { [type: string]: string } = this.#getBumpOptions(packageName);
    const { default: input } = await import('@inquirer/input');
    const comment: string = await input({ message: `Describe changes, or ENTER if no changes:` });

    if (Object.keys(bumpOptions).length === 0 || !comment) {
      return {
        packageName: packageName,
        comment: comment || '',
        type: ChangeType[ChangeType.none]
      } as IChangeInfo;
    } else {
      const { default: select } = await import('@inquirer/select');
      const bumpType: string = await select<string>({
        choices: Object.keys(bumpOptions).map((option) => {
          return {
            value: option,
            name: bumpOptions[option]
          };
        }),
        default: 'patch',
        message: 'Select the type of change:'
      });

      return {
        packageName: packageName,
        comment: comment,
        type: bumpType
      } as IChangeInfo;
    }
  }

  #getBumpOptions(packageName?: string): { [type: string]: string } {
    let bumpOptions: { [type: string]: string } =
      this.rushConfiguration && this.rushConfiguration.hotfixChangeEnabled
        ? {
            [ChangeType[ChangeType.hotfix]]:
              'hotfix - for changes that need to be published in a separate hotfix package'
          }
        : {
            [ChangeType[ChangeType.major]]:
              'major - for changes that break compatibility, e.g. removing an API',
            [ChangeType[ChangeType.minor]]: 'minor - for backwards compatible changes, e.g. adding a new API',
            [ChangeType[ChangeType.patch]]:
              'patch - for changes that do not affect compatibility, e.g. fixing a bug',
            [ChangeType[ChangeType.none]]:
              'none - for changes that do not need an immediate release, e.g. eslint config change'
          };

    if (packageName) {
      const project: RushConfigurationProject | undefined =
        this.rushConfiguration.getProjectByName(packageName);
      const versionPolicy: VersionPolicy | undefined = project!.versionPolicy;

      if (versionPolicy) {
        if (versionPolicy.definitionName === VersionPolicyDefinitionName.lockStepVersion) {
          const lockStepPolicy: LockStepVersionPolicy = versionPolicy as LockStepVersionPolicy;
          // No need to ask for bump types if project is lockstep versioned with an explicit nextBump
          if (lockStepPolicy.nextBump !== undefined) {
            bumpOptions = {};
          }
        } else if (versionPolicy.definitionName === VersionPolicyDefinitionName.individualVersion) {
          const individualPolicy: IndividualVersionPolicy = versionPolicy as IndividualVersionPolicy;
          if (individualPolicy.lockedMajor !== undefined) {
            delete bumpOptions[ChangeType[ChangeType.major]];
          }
        }
      }
    }

    return bumpOptions;
  }

  #isEmailRequired(changeFileData: Map<string, IChangeFile>): boolean {
    return [...changeFileData.values()].some(
      (changeFile) =>
        !!this.rushConfiguration.getProjectByName(changeFile.packageName)?.versionPolicy
          ?.includeEmailInChangeFile
    );
  }

  /**
   * Will determine a user's email by first detecting it from their Git config,
   * or will ask for it if it is not found or the Git config is wrong.
   */
  async #detectOrAskForEmailAsync(): Promise<string> {
    return (
      (await this.#detectAndConfirmEmailAsync()) ||
      (await this.#promptForEmailAsync())
    );
  }

  #detectEmail(): string | undefined {
    try {
      return child_process
        .execSync('git config user.email')
        .toString()
        .replace(/(\r\n|\n|\r)/gm, '');
    } catch (err) {
      this.terminal.writeLine('There was an issue detecting your Git email...');
      return undefined;
    }
  }

  /**
   * Detects the user's email address from their Git configuration, prompts the user to approve the
   * detected email. It returns undefined if it cannot be detected.
   */
  async #detectAndConfirmEmailAsync(): Promise<string | undefined> {
    const email: string | undefined = this.#detectEmail();

    if (email) {
      const { default: confirm } = await import('@inquirer/confirm');
      const isCorrectEmail: boolean = await confirm({
        message: `Is your email address ${email}?`,
        default: true
      });
      return isCorrectEmail ? email : undefined;
    } else {
      return undefined;
    }
  }

  /**
   * Asks the user for their email address
   */
  async #promptForEmailAsync(): Promise<string> {
    const { default: input } = await import('@inquirer/input');
    return await input({
      message: 'What is your email address?',
      validate: (value: string) => {
        return true; // @todo should be an email
      }
    });
  }

  async #warnUnstagedChangesAsync(): Promise<void> {
    try {
      const hasUnstagedChanges: boolean = await this.#git.hasUnstagedChangesAsync();
      if (hasUnstagedChanges) {
        this.terminal.writeLine(
          '\n' +
            Colorize.yellow(
              'Warning: You have unstaged changes, which do not trigger prompting for change ' +
                'descriptions.'
            )
        );
      }
    } catch (error) {
      this.terminal.writeLine(`An error occurred when detecting unstaged changes: ${error}`);
    }
  }

  /**
   * Writes change files to the common/changes folder. Will prompt for overwrite if file already exists.
   */
  async #writeChangeFilesAsync(
    changeFileData: Map<string, IChangeFile>,
    overwrite: boolean,
    interactiveMode: boolean
  ): Promise<string[]> {
    const writtenFiles: string[] = [];
    await changeFileData.forEach(async (changeFile: IChangeFile) => {
      const writtenFile: string | undefined = await this.#writeChangeFileAsync(
        changeFile,
        overwrite,
        interactiveMode
      );
      if (writtenFile) {
        writtenFiles.push(writtenFile);
      }
    });
    return writtenFiles;
  }

  async #writeChangeFileAsync(
    changeFileData: IChangeFile,
    overwrite: boolean,
    interactiveMode: boolean
  ): Promise<string | undefined> {
    const output: string = JSON.stringify(changeFileData, undefined, 2);
    const changeFile: ChangeFile = new ChangeFile(changeFileData, this.rushConfiguration);
    const filePath: string = changeFile.generatePath();

    const fileExists: boolean = FileSystem.exists(filePath);
    const shouldWrite: boolean =
      !fileExists ||
      overwrite ||
      (interactiveMode ? await this.#promptForOverwriteAsync(filePath) : false);

    if (!interactiveMode && fileExists && !overwrite) {
      throw new Error(`Changefile ${filePath} already exists`);
    }

    if (shouldWrite) {
      this.#writeFile(filePath, output, shouldWrite && fileExists);
      return filePath;
    }
  }

  async #promptForOverwriteAsync(
    filePath: string
  ): Promise<boolean> {
    const { default: confirm } = await import('@inquirer/confirm');
    const overwrite: boolean = await confirm({
      message: `Overwrite ${filePath}?`
    });

    if (overwrite) {
      return true;
    } else {
      this.terminal.writeLine(`Not overwriting ${filePath}`);
      return false;
    }
  }

  /**
   * Writes a file to disk, ensuring the directory structure up to that point exists
   */
  #writeFile(fileName: string, output: string, isOverwrite: boolean): void {
    FileSystem.writeFile(fileName, output, { ensureFolderExists: true });
    if (isOverwrite) {
      this.terminal.writeLine(`Overwrote file: ${fileName}`);
    } else {
      this.terminal.writeLine(`Created file: ${fileName}`);
    }
  }

  #logNoChangeFileRequired(): void {
    this.terminal.writeLine('No changes were detected to relevant packages on this branch. Nothing to do.');
  }
}
