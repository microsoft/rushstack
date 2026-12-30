// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import * as semver from 'semver';

import { FileSystem, JsonFile, JsonSchema } from '@rushstack/node-core-library';

import { type IChangeRequests, PublishUtilities } from './PublishUtilities';
import { type IChangeInfo, ChangeType } from '../api/ChangeManagement';
import type {
  IChangelog,
  IChangeLogEntry,
  IChangeLogComment,
  IChangeLogEntryComments
} from '../api/Changelog';
import type { RushConfigurationProject } from '../api/RushConfigurationProject';
import type { RushConfiguration } from '../api/RushConfiguration';
import schemaJson from '../schemas/changelog.schema.json';

const CHANGELOG_JSON: string = 'CHANGELOG.json';
const CHANGELOG_MD: string = 'CHANGELOG.md';
const EOL: string = '\n';

export interface IChangelogPaths {
  jsonFilePath: string;
  markdownFilePath: string;
}

export class ChangelogGenerator {
  /**
   * The JSON Schema for Changelog file (changelog.schema.json).
   */
  public static readonly jsonSchema: JsonSchema = JsonSchema.fromLoadedObject(schemaJson);

  public static getChangelogPaths(projectFolder: string): IChangelogPaths {
    return {
      jsonFilePath: `${projectFolder}/${CHANGELOG_JSON}`,
      markdownFilePath: `${projectFolder}/${CHANGELOG_MD}`
    };
  }

  /**
   * Updates the appropriate changelogs with the given changes.
   */
  public static updateChangelogs(
    allChanges: IChangeRequests,
    allProjects: ReadonlyMap<string, RushConfigurationProject>,
    rushConfiguration: RushConfiguration,
    shouldCommit: boolean
  ): IChangelog[] {
    return [
      ...ChangelogGenerator.updateChangelogsByProject(
        allChanges,
        allProjects,
        rushConfiguration,
        shouldCommit
      ).values()
    ];
  }

  public static updateChangelogsByProject(
    allChanges: IChangeRequests,
    allProjects: ReadonlyMap<string, RushConfigurationProject>,
    rushConfiguration: RushConfiguration,
    shouldCommit: boolean
  ): Map<RushConfigurationProject, IChangelog> {
    const updatedChangeLogs: Map<RushConfigurationProject, IChangelog> = new Map();

    allChanges.packageChanges.forEach((change, packageName) => {
      const project: RushConfigurationProject | undefined = allProjects.get(packageName);

      if (project && _shouldUpdateChangeLog(project, allChanges)) {
        const changeLog: IChangelog | undefined = ChangelogGenerator.updateIndividualChangelog(
          change,
          project.projectFolder,
          shouldCommit,
          rushConfiguration,
          project.versionPolicy && project.versionPolicy.isLockstepped,
          project.isMainProject
        );

        if (changeLog) {
          updatedChangeLogs.set(project, changeLog);
        }
      }
    });
    return updatedChangeLogs;
  }

  /**
   * Fully regenerate the markdown files based on the current json files.
   */
  public static regenerateChangelogs(
    allProjects: ReadonlyMap<string, RushConfigurationProject>,
    rushConfiguration: RushConfiguration
  ): void {
    allProjects.forEach((project) => {
      const { markdownFilePath: markdownPath, jsonFilePath: markdownJSONPath } =
        ChangelogGenerator.getChangelogPaths(project.projectFolder);

      if (FileSystem.exists(markdownPath)) {
        // eslint-disable-next-line no-console
        console.log('Found: ' + markdownPath);
        if (!FileSystem.exists(markdownJSONPath)) {
          throw new Error('A CHANGELOG.md without json: ' + markdownPath);
        }

        const changelog: IChangelog = _getChangelog(project.packageName, project.projectFolder);

        FileSystem.writeFile(markdownPath, _translateToMarkdown(changelog, rushConfiguration));
      }
    });
  }

  /**
   * Updates an individual changelog for a single project.
   */
  public static updateIndividualChangelog(
    change: IChangeInfo,
    projectFolder: string,
    shouldCommit: boolean,
    rushConfiguration: RushConfiguration,
    isLockstepped: boolean = false,
    isMain: boolean = true
  ): IChangelog | undefined {
    if (isLockstepped && !isMain) {
      // Early return if the project is lockstepped and does not host change logs
      return undefined;
    }
    const changelog: IChangelog = _getChangelog(change.packageName, projectFolder);

    if (!changelog.entries.some((entry) => entry.version === change.newVersion)) {
      const changelogEntry: IChangeLogEntry = {
        version: change.newVersion!,
        tag: PublishUtilities.createTagname(
          change.packageName,
          change.newVersion!,
          rushConfiguration.gitTagSeparator
        ),
        date: new Date().toUTCString(),
        comments: {}
      };

      change.changes!.forEach((individualChange) => {
        if (individualChange.comment) {
          // Initialize the comments array only as necessary.
          const changeTypeString: keyof IChangeLogEntryComments = ChangeType[
            individualChange.changeType!
          ] as keyof IChangeLogEntryComments;

          changelogEntry.comments[changeTypeString] = changelogEntry.comments[changeTypeString] || [];
          const comments: IChangeLogComment[] = changelogEntry.comments[changeTypeString]!;

          const changeLogComment: IChangeLogComment = {
            comment: individualChange.comment
          };
          if (individualChange.author) {
            changeLogComment.author = individualChange.author;
          }
          if (individualChange.commit) {
            changeLogComment.commit = individualChange.commit;
          }
          if (individualChange.customFields) {
            changeLogComment.customFields = individualChange.customFields;
          }
          comments.push(changeLogComment);
        }
      });

      // Add the changelog entry to the start of the list.
      changelog.entries.unshift(changelogEntry);

      const { jsonFilePath, markdownFilePath } = ChangelogGenerator.getChangelogPaths(projectFolder);

      // eslint-disable-next-line no-console
      console.log(
        `${EOL}* ${shouldCommit ? 'APPLYING' : 'DRYRUN'}: ` +
          `Changelog update for "${change.packageName}@${change.newVersion}".`
      );

      if (shouldCommit) {
        // Write markdown transform.
        JsonFile.save(changelog, jsonFilePath);

        FileSystem.writeFile(markdownFilePath, _translateToMarkdown(changelog, rushConfiguration));
      }
      return changelog;
    }
    // change log not updated.
    return undefined;
  }
}

/**
 * Loads the changelog json from disk, or creates a new one if there isn't one.
 */
function _getChangelog(packageName: string, projectFolder: string): IChangelog {
  const { jsonFilePath: changelogFilename } = ChangelogGenerator.getChangelogPaths(projectFolder);
  let changelog: IChangelog | undefined = undefined;

  // Try to read the existing changelog.
  if (FileSystem.exists(changelogFilename)) {
    changelog = JsonFile.loadAndValidate(changelogFilename, ChangelogGenerator.jsonSchema);
  }

  if (!changelog) {
    changelog = {
      name: packageName,
      entries: []
    };
  } else {
    // Force the changelog name to be same as package name.
    // In case the package has been renamed but change log name is not updated.
    changelog.name = packageName;
  }

  return changelog;
}

/**
 * Translates the given changelog json object into a markdown string.
 */
function _translateToMarkdown(changelog: IChangelog, rushConfiguration: RushConfiguration): string {
  let markdown: string = [
    `# Change Log - ${changelog.name}`,
    '',
    `This log was last generated on ${new Date().toUTCString()} and should not be manually modified.`,
    '',
    ''
  ].join(EOL);

  changelog.entries.forEach((entry, index) => {
    markdown += `## ${entry.version}${EOL}`;

    if (entry.date) {
      markdown += `${entry.date}${EOL}`;
    }

    markdown += EOL;

    let comments: string = '';

    comments += _getChangeComments('Breaking changes', entry.comments.major);

    comments += _getChangeComments('Minor changes', entry.comments.minor);

    comments += _getChangeComments('Patches', entry.comments.patch);

    comments += _getChangeComments('Updates', entry.comments.none);

    if (rushConfiguration.hotfixChangeEnabled) {
      comments += _getChangeComments('Hotfixes', entry.comments.hotfix);
    }

    if (!comments) {
      markdown +=
        (changelog.entries.length === index + 1 ? '_Initial release_' : '_Version update only_') + EOL + EOL;
    } else {
      markdown += comments;
    }
  });

  return markdown;
}

/**
 * Helper to return the comments string to be appends to the markdown content.
 */
function _getChangeComments(title: string, commentsArray: IChangeLogComment[] | undefined): string {
  let comments: string = '';

  if (commentsArray) {
    comments = `### ${title}${EOL + EOL}`;
    commentsArray.forEach((comment) => {
      comments += `- ${comment.comment}${EOL}`;
    });
    comments += EOL;
  }

  return comments;
}

/**
 * Changelogs should only be generated for publishable projects.
 * Do not update changelog or delete the change files for prerelease. Save them for the official release.
 * Unless the package is a hotfix, in which case do delete the change files.
 *
 * @param project
 * @param allChanges
 */
function _shouldUpdateChangeLog(project: RushConfigurationProject, allChanges: IChangeRequests): boolean {
  return (
    project.shouldPublish &&
    (!semver.prerelease(project.packageJson.version) ||
      allChanges.packageChanges.get(project.packageName)?.changeType === ChangeType.hotfix)
  );
}
