// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import * as path from 'node:path';

import type gitInfo from 'git-repo-info';

import { JsonFile } from '@rushstack/node-core-library';

import type { RushConfiguration } from './RushConfiguration';
import type { IChangeFile, IChangeInfo } from './ChangeManagement';
import { Git } from '../logic/Git';

/**
 * This class represents a single change file.
 */
export class ChangeFile {
  #changeFileData: IChangeFile;
  #rushConfiguration: RushConfiguration;
  readonly #onBeforeWrite: ((filePath: string) => void) | undefined;

  /**
   * @internal
   */
  public constructor(
    changeFileData: IChangeFile,
    rushConfiguration: RushConfiguration,
    onBeforeWrite?: (filePath: string) => void
  ) {
    if (!changeFileData) {
      throw new Error(`changeFileData does not have a value`);
    }

    if (!rushConfiguration) {
      throw new Error(`rushConfiguration does not have a value`);
    }

    this.#changeFileData = changeFileData;
    this.#rushConfiguration = rushConfiguration;
    this.#onBeforeWrite = onBeforeWrite;
  }

  /**
   * Adds a change entry into the change file
   * @param data - change information
   */
  public addChange(data: IChangeInfo): void {
    this.#changeFileData.changes.push(data);
  }

  /**
   * Gets all the change entries about the specified package from the change file.
   * @param packageName - package name
   */
  public getChanges(packageName: string): IChangeInfo[] {
    const changes: IChangeInfo[] = [];
    for (const info of this.#changeFileData.changes) {
      if (info.packageName === packageName) {
        changes.push(info);
      }
    }
    return changes;
  }

  /**
   * Writes the change file to disk in sync mode.
   * Returns the file path.
   * @returns the path to the file that was written (based on generatePath())
   */
  public writeSync(): string {
    const filePath: string = this.generatePath();
    this.#onBeforeWrite?.(filePath);
    JsonFile.save(this.#changeFileData, filePath, {
      ensureFolderExists: true
    });
    return filePath;
  }

  /**
   * Generates a file path for storing the change file to disk.
   * Note that this value may change if called twice in a row,
   * as it is partially based on the current date/time.
   */
  public generatePath(): string {
    let branch: string | undefined = undefined;
    const git: Git = new Git(this.#rushConfiguration);
    const repoInfo: gitInfo.GitRepoInfo | undefined = git.getGitInfo();
    branch = repoInfo && repoInfo.branch;
    if (!branch) {
      // eslint-disable-next-line no-console
      console.log('Could not automatically detect git branch name, using timestamp instead.');
    }

    // The timestamp includes seconds so that running "rush change" more than once
    // in the same minute produces distinct filenames. Without this, the "--overwrite"
    // flag rarely had any effect, and a second invocation would silently clobber the
    // change file written by the first one. See GitHub issue #2195.
    // example filename: yourbranchname_2017-05-01-20-20-30.json
    const timestamp: string | undefined = this.#getTimestamp(true);
    const filename: string = branch
      ? this.#escapeFilename(`${branch}_${timestamp}.json`)
      : `${timestamp}.json`;
    const filePath: string = path.join(
      this.#rushConfiguration.changesFolder,
      ...this.#changeFileData.packageName.split('/'),
      filename
    );
    return filePath;
  }

  /**
   * Gets the current time, formatted as YYYY-MM-DD-HH-MM
   * When useSeconds is true, the seconds are appended as well: YYYY-MM-DD-HH-MM-SS
   */
  #getTimestamp(useSeconds: boolean = false): string | undefined {
    // Create a date string with the current time

    // dateString === "2016-10-19T22:47:49.606Z"
    const dateString: string = new Date().toJSON();

    // Parse out 2 capture groups, the date and the time
    const dateParseRegex: RegExp = /([0-9]{4}-[0-9]{2}-[0-9]{2}).*([0-9]{2}:[0-9]{2}:[0-9]{2})/;

    // matches[1] === "2016-10-19"
    // matches[2] === "22:47:49"
    const matches: RegExpMatchArray | null = dateString.match(dateParseRegex);

    if (matches) {
      // formattedDate === "2016-10-19"
      const formattedDate: string = matches[1];

      let formattedTime: string;
      if (useSeconds) {
        // formattedTime === "22-47-49"
        formattedTime = matches[2].replace(/:/g, '-');
      } else {
        // formattedTime === "22-47"
        const timeParts: string[] = matches[2].split(':');
        formattedTime = `${timeParts[0]}-${timeParts[1]}`;
      }

      return `${formattedDate}-${formattedTime}`;
    }
    return undefined;
  }

  #escapeFilename(filename: string, replacer: string = '-'): string {
    // Removes / ? < > \ : * | ", really anything that isn't a letter, number, '.' '_' or '-'
    const badCharacters: RegExp = /[^a-zA-Z0-9._-]/g;
    return filename.replace(badCharacters, replacer);
  }
}
