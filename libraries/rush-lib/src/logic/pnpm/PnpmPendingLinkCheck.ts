// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import * as path from 'node:path';

import { FileSystem } from '@rushstack/node-core-library';
import type { ITerminal } from '@rushstack/terminal';

import type { RushConfiguration } from '../../api/RushConfiguration';
import type { Subspace } from '../../api/Subspace';
import { removeUndeclaredProjectLinksAsync } from './PnpmDirectLinks';
import { type IPnpmShrinkwrapImporterYaml, PnpmShrinkwrapFile } from './PnpmShrinkwrapFile';

/**
 * Marks an installation that may create project links that a pnpmfile hook adds. If PNPM fails or is interrupted,
 * the next installation finds the marker and removes the links even if the hook no longer adds them.
 */
export class PnpmPendingLinkCheck {
  public readonly filePath: string;

  public constructor(subspace: Subspace) {
    this.filePath = path.join(subspace.getSubspaceTempFolderPath(), 'rush-pnpm-link-check.pending');
  }

  /**
   * @returns undefined if no check is pending. Otherwise, the entries that the last check could not read or
   * remove, one per line.
   */
  public async tryReadAsync(): Promise<string | undefined> {
    try {
      return await FileSystem.readFileAsync(this.filePath);
    } catch (error) {
      if (!FileSystem.isNotExistError(error)) {
        throw error;
      }
      return undefined;
    }
  }

  public async writeAsync(): Promise<void> {
    await FileSystem.writeFileAsync(this.filePath, '');
  }

  /**
   * @param remaining - The entries to check again, or undefined if Rush checked every link
   */
  public async finishAsync(remaining: string | undefined): Promise<void> {
    if (remaining === undefined) {
      await FileSystem.deleteFileAsync(this.filePath);
    } else {
      await FileSystem.writeFileAsync(this.filePath, remaining);
    }
  }
}

/**
 * After an installation that didn't finish, removes each project's links to Rush projects that neither its
 * transformed manifest nor the wanted lockfile declares. Only a hook that no longer runs can have added them.
 * @param installedProjectFolders - If specified, the projects that a filtered installation installed. PNPM
 * doesn't repair the other projects, so a later installation checks them.
 * @returns undefined if Rush checked every link. Otherwise, the entries that Rush could not read or remove,
 * which the next installation checks again even if nothing else changed.
 */
export async function removeUndeclaredProjectLinksAfterInstallAsync(
  rushConfiguration: RushConfiguration,
  subspace: Subspace,
  dependencyNames: ReadonlyMap<string, ReadonlySet<string>>,
  installedProjectFolders: ReadonlySet<string> | undefined,
  terminal: ITerminal
): Promise<string | undefined> {
  const wanted: PnpmShrinkwrapFile | undefined = await PnpmShrinkwrapFile.loadFromFileAsync(
    subspace.getTempShrinkwrapFilename(),
    { subspaceHasNoProjects: dependencyNames.size === 0 }
  );
  const workspace: string = subspace.getSubspaceTempFolderPath();
  const declarations: Map<string, Set<string>> = new Map();
  for (const [projectFolder, declared] of dependencyNames) {
    if (installedProjectFolders && !installedProjectFolders.has(projectFolder)) {
      continue;
    }
    const importer: IPnpmShrinkwrapImporterYaml | undefined = wanted?.getImporter(
      wanted.getImporterKeyByPath(workspace, projectFolder)
    );
    declarations.set(
      projectFolder,
      new Set([
        ...declared,
        ...Object.keys(importer?.dependencies ?? {}),
        ...Object.keys(importer?.devDependencies ?? {}),
        ...Object.keys(importer?.optionalDependencies ?? {})
      ])
    );
  }
  const { removed, redirected, failed } = await removeUndeclaredProjectLinksAsync(
    rushConfiguration.rushJsonFolder,
    declarations,
    rushConfiguration.projects.map(({ projectFolder }) => projectFolder)
  );
  for (const link of removed) {
    terminal.writeLine(`Removed "${link}", a link to a Rush project that the installation does not declare.`);
  }
  if (redirected.length) {
    terminal.writeWarningLine(
      'Rush did not remove these links to Rush projects, which an earlier installation may have left, ' +
        'because a folder in their path is redirected. Remove them if no dependency declares them. ' +
        'Rush will check them again during the next installation that runs PNPM:\n' +
        redirected.map((link) => `  ${link}`).join('\n')
    );
  }
  if (failed.length) {
    terminal.writeWarningLine(
      'Rush could not read or remove these entries, which an earlier installation may have left as links ' +
        'to Rush projects. Remove them if no dependency declares them. Rush will check them again during ' +
        'the next installation:\n' +
        failed.map(({ path: entry, reason }) => `  ${entry} (${reason})`).join('\n')
    );
  }
  return redirected.length || failed.length || declarations.size < dependencyNames.size
    ? failed.map(({ path: entry, reason }) => `${entry} (${reason})\n`).join('')
    : undefined;
}
