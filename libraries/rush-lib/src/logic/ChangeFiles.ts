// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import { Async, FileSystem, JsonFile, JsonSchema } from '@rushstack/node-core-library';
import type { ITerminal } from '@rushstack/terminal';

import type { IChangeInfo } from '../api/ChangeManagement';
import type { IChangelog } from '../api/Changelog';
import type { RushConfiguration } from '../api/RushConfiguration';
import type { RushConfigurationProject } from '../api/RushConfigurationProject';
import { type LockStepVersionPolicy, VersionPolicyDefinitionName } from '../api/VersionPolicy';
import schemaJson from '../schemas/change-file.schema.json';

export interface IValidateOptions {
  terminal: ITerminal;
  filesToValidate: Iterable<string>;
  changedProjectNames: Iterable<string>;
  /**
   * Optional set of project names that were removed from rush.json.
   * When provided, produces a more specific error message for these projects.
   */
  deletedProjectNames?: ReadonlySet<string>;
}

/**
 * This class represents the collection of change files existing in the repo and provides operations
 * for those change files.
 */
export class ChangeFiles {
  public readonly deletedFiles: Set<string> = new Set();

  /**
   * Change file path relative to changes folder.
   */
  #files: string[] | undefined;
  readonly #rushConfiguration: RushConfiguration;
  readonly #changesPath: string;

  public constructor(rushConfiguration: RushConfiguration) {
    this.#rushConfiguration = rushConfiguration;
    this.#changesPath = rushConfiguration.changesFolder;
  }

  /**
   * Validate if the newly added change files match the changed packages.
   */
  public async validateAsync(options: IValidateOptions): Promise<void> {
    const { terminal, filesToValidate, changedProjectNames, deletedProjectNames } = options;
    const schema: JsonSchema = JsonSchema.fromLoadedObject(schemaJson);
    const rushConfiguration: RushConfiguration = this.#rushConfiguration;
    const {
      hotfixChangeEnabled,
      experimentsConfiguration: {
        configuration: { strictChangefileValidation }
      }
    } = rushConfiguration;

    const projectsWithChangeDescriptions: Set<string> = new Set();
    const changefilesByProjectName: Map<string, string[]> = new Map();
    await Async.forEachAsync(
      filesToValidate,
      async (filePath) => {
        terminal.writeLine(`Found change file: ${filePath}`);

        const changeFile: IChangeInfo = JsonFile.loadAndValidate(filePath, schema);

        if (hotfixChangeEnabled) {
          if (changeFile && changeFile.changes) {
            for (const change of changeFile.changes) {
              if (change.type !== 'none' && change.type !== 'hotfix') {
                throw new Error(
                  `Change file ${filePath} specifies a type of '${change.type}' ` +
                    `but only 'hotfix' and 'none' change types may be used in a branch with 'hotfixChangeEnabled'.`
                );
              }
            }
          }
        }

        if (changeFile && changeFile.changes) {
          for (const { packageName } of changeFile.changes) {
            projectsWithChangeDescriptions.add(packageName);
            let files: string[] | undefined = changefilesByProjectName.get(packageName);
            if (!files) {
              files = [];
              changefilesByProjectName.set(packageName, files);
            }

            files.push(filePath);
          }
        } else {
          throw new Error(`Invalid change file: ${filePath}`);
        }
      },
      { concurrency: 50 }
    );

    if (strictChangefileValidation) {
      const errors: string[] = [];

      for (const packageName of projectsWithChangeDescriptions) {
        const affectedFiles: string[] = changefilesByProjectName.get(packageName) ?? [];
        const fileList: string = affectedFiles.map((f) => `  - ${f}`).join('\n');
        const project: RushConfigurationProject | undefined = rushConfiguration.getProjectByName(packageName);

        if (!project) {
          if (deletedProjectNames?.has(packageName)) {
            errors.push(
              `The project "${packageName}" was removed from rush.json, but the following change ` +
                `files still reference it. Please delete them:\n${fileList}`
            );
          } else {
            errors.push(
              `Change file(s) reference a project "${packageName}" that does not exist in the Rush ` +
                `configuration:\n${fileList}`
            );
          }
          continue;
        }

        if (project.versionPolicy?.definitionName === VersionPolicyDefinitionName.lockStepVersion) {
          const { mainProject }: LockStepVersionPolicy = project.versionPolicy as LockStepVersionPolicy;
          if (mainProject && mainProject !== packageName) {
            errors.push(
              `Change file(s) reference the project "${packageName}" which belongs to lockstepped ` +
                `version policy "${project.versionPolicy.policyName}". Change files should be ` +
                `created for the policy's main project "${mainProject}" instead:\n${fileList}`
            );
          }
        }
      }

      if (errors.length > 0) {
        throw new Error(errors.join('\n'));
      }
    }

    const projectsMissingChangeDescriptions: Set<string> = new Set(changedProjectNames);
    for (const name of projectsWithChangeDescriptions) {
      projectsMissingChangeDescriptions.delete(name);
    }

    if (projectsMissingChangeDescriptions.size > 0) {
      const projectsMissingChangeDescriptionsArray: string[] = Array.from(
        projectsMissingChangeDescriptions
      ).sort();
      throw new Error(
        [
          'The following projects have been changed and require change descriptions, but change descriptions were not ' +
            'detected for them:',
          ...projectsMissingChangeDescriptionsArray.map((projectName) => `- ${projectName}`),
          'To resolve this error, run "rush change". This will generate change description files that must be ' +
            'committed to source control.'
        ].join('\n')
      );
    }
  }

  public static getChangeComments(terminal: ITerminal, newChangeFilePaths: string[]): Map<string, string[]> {
    const changes: Map<string, string[]> = new Map<string, string[]>();

    newChangeFilePaths.forEach((filePath) => {
      terminal.writeLine(`Found change file: ${filePath}`);
      const changeRequest: IChangeInfo = JsonFile.load(filePath);
      if (changeRequest && changeRequest.changes) {
        changeRequest.changes!.forEach((change) => {
          if (!changes.get(change.packageName)) {
            changes.set(change.packageName, []);
          }
          if (change.comment && change.comment.length) {
            changes.get(change.packageName)!.push(change.comment);
          }
        });
      } else {
        throw new Error(`Invalid change file: ${filePath}`);
      }
    });
    return changes;
  }

  /**
   * Get the array of absolute paths of change files.
   */
  public async getAllChangeFilesAsync(): Promise<string[]> {
    if (!this.#files) {
      const { default: glob } = await import('fast-glob');
      this.#files = (await glob('**/*.json', { cwd: this.#changesPath, absolute: true })) || [];
    }

    return this.#files;
  }

  /**
   * Get the path of changes folder.
   */
  public getChangesPath(): string {
    return this.#changesPath;
  }

  /**
   * Delete all change files
   */
  public async deleteAllAsync(
    terminal: ITerminal,
    shouldDelete: boolean,
    updatedChangelogs?: IChangelog[]
  ): Promise<number> {
    if (updatedChangelogs) {
      // Skip changes files if the package's change log is not updated.
      const packagesToInclude: Set<string> = new Set<string>();
      updatedChangelogs.forEach((changelog) => {
        packagesToInclude.add(changelog.name);
      });

      const files: string[] = await this.getAllChangeFilesAsync();
      const filesToDelete: string[] = [];
      await Async.forEachAsync(
        files,
        async (filePath) => {
          const changeRequest: IChangeInfo = await JsonFile.loadAsync(filePath);
          let shouldDeleteFile: boolean = true;
          for (const changeInfo of changeRequest.changes!) {
            if (!packagesToInclude.has(changeInfo.packageName)) {
              shouldDeleteFile = false;
              break;
            }
          }

          if (shouldDeleteFile) {
            filesToDelete.push(filePath);
          }
        },
        { concurrency: 5 }
      );

      return await this.#deleteFilesAsync(terminal, filesToDelete, shouldDelete);
    } else {
      // Delete all change files.
      const files: string[] = await this.getAllChangeFilesAsync();
      return await this.#deleteFilesAsync(terminal, files, shouldDelete);
    }
  }

  async #deleteFilesAsync(terminal: ITerminal, files: string[], shouldDelete: boolean): Promise<number> {
    if (files.length) {
      terminal.writeLine(
        `\n* ${shouldDelete ? 'DELETING:' : 'DRYRUN: Deleting'} ${files.length} change file(s).`
      );

      await Async.forEachAsync(
        files.sort(),
        async (filePath) => {
          terminal.writeLine(` - ${filePath}`);
          if (shouldDelete) {
            await FileSystem.deleteFileAsync(filePath);
            this.deletedFiles.add(filePath);
          }
        },
        { concurrency: 5 }
      );
    }

    return files.length;
  }
}
