// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import * as path from 'node:path';

import { FileSystem } from '@rushstack/node-core-library';
import type { ITerminal } from '@rushstack/terminal';

import type { RushConfiguration } from '../../api/RushConfiguration';
import type { Subspace } from '../../api/Subspace';
import type { FinalizeInstallAsync } from '../base/BaseInstallManagerTypes';
import {
  captureLinkIdentitiesAsync,
  getRealFoldersAsync,
  removeUndeclaredProjectLinksAsync,
  saveLinkStateAsync
} from './PnpmDirectLinks';
import { type IPnpmShrinkwrapImporterYaml, PnpmShrinkwrapFile } from './PnpmShrinkwrapFile';

interface IPendingLinkCheck {
  added: string[];
  interrupted: boolean;
  retry: boolean;
}

/**
 * A failed installation can leave links that neither the lockfile nor the current hooks declare. Record
 * only the links that appeared while PNPM ran, separately from the last successful installation's receipt.
 */
export class PnpmPendingLinkCheck {
  public readonly filePath: string;
  public readonly previous: IPendingLinkCheck | undefined;
  readonly #rushProjectFolders: readonly string[];

  private constructor(
    filePath: string,
    previous: IPendingLinkCheck | undefined,
    rushProjectFolders: readonly string[]
  ) {
    this.filePath = filePath;
    this.previous = previous;
    this.#rushProjectFolders = rushProjectFolders;
  }

  public static async loadAsync(
    rushConfiguration: RushConfiguration,
    subspace: Subspace,
    terminal: ITerminal
  ): Promise<PnpmPendingLinkCheck> {
    const filePath: string = path.join(subspace.getSubspaceTempFolderPath(), 'rush-pnpm-link-check.pending');
    let previous: IPendingLinkCheck | undefined;
    try {
      const contents: string = await FileSystem.readFileAsync(filePath);
      // Legacy markers were empty or listed absolute paths with I/O errors, one per line.
      previous =
        !contents || (path.isAbsolute(contents) && contents.endsWith(')\n'))
          ? { added: [], interrupted: true, retry: !!contents }
          : JSON.parse(contents);
      if (
        !Array.isArray(previous?.added) ||
        !previous.added.every((identity) => typeof identity === 'string') ||
        typeof previous.interrupted !== 'boolean' ||
        typeof previous.retry !== 'boolean'
      ) {
        throw new SyntaxError('Invalid link check state');
      }
    } catch (error) {
      if (error instanceof SyntaxError) {
        terminal.writeWarningLine(
          `Rush could not parse "${filePath}". It will report undeclared project links instead of removing them.`
        );
        previous = { added: [], interrupted: true, retry: true };
      } else if (!FileSystem.isNotExistError(error)) {
        throw error;
      }
    }
    return new PnpmPendingLinkCheck(
      filePath,
      previous,
      rushConfiguration.projects.map(({ projectFolder }) => projectFolder)
    );
  }

  public async runAsync(
    installAsync: () => Promise<void>,
    projectFolders: readonly string[],
    terminal: ITerminal
  ): Promise<ReadonlySet<string>> {
    const previous: IPendingLinkCheck = this.previous ?? { added: [], interrupted: false, retry: false };
    const added: Set<string> = new Set(previous.added);
    // A hard interruption leaves no end snapshot. Report ambiguous links instead of guessing ownership.
    await saveLinkStateAsync(this.filePath, { ...previous, interrupted: true });
    let before: Set<string> | undefined;
    let rushProjects: ReadonlySet<string> | undefined;
    try {
      // Recovery removes only links to Rush projects, so only those links are recorded.
      rushProjects = await getRealFoldersAsync(this.#rushProjectFolders);
      before = await captureLinkIdentitiesAsync(projectFolders, rushProjects);
    } catch (error) {
      terminal.writeWarningLine(
        `Rush could not identify existing project links: ${(error as Error).message}`
      );
    }
    try {
      await installAsync();
    } finally {
      // A successful PNPM invocation can still be rejected before Rush records the installed links.
      if (before && rushProjects) {
        try {
          for (const identity of await captureLinkIdentitiesAsync(projectFolders, rushProjects)) {
            if (!before.has(identity)) {
              added.add(identity);
            }
          }
          // A retry's baseline already includes links from an earlier interruption. Only a completed
          // check can clear that interruption, not the snapshot of this PNPM invocation.
          await saveLinkStateAsync(this.filePath, { ...previous, added: [...added] });
        } catch (captureError) {
          // Never hide PNPM's original error.
          terminal.writeWarningLine(
            `Rush could not record new project links: ${(captureError as Error).message}`
          );
        }
      }
    }
    return added;
  }

  /** Repair earlier failures now, but keep this install's snapshot until all subsequent writes succeed. */
  public async reconcileAsync(
    rushConfiguration: RushConfiguration,
    subspace: Subspace,
    dependencyNames: ReadonlyMap<string, ReadonlySet<string>> | undefined,
    installedProjectFolders: readonly string[],
    terminal: ITerminal
  ): Promise<FinalizeInstallAsync> {
    const remaining: IPendingLinkCheck | undefined =
      this.previous && dependencyNames
        ? await removeUndeclaredProjectLinksAfterInstallAsync(
            rushConfiguration,
            subspace,
            this.previous,
            dependencyNames,
            new Set(installedProjectFolders),
            terminal
          )
        : this.previous;
    return () =>
      remaining ? saveLinkStateAsync(this.filePath, remaining) : FileSystem.deleteFileAsync(this.filePath);
  }
}

/**
 * After an installation that didn't finish, removes each project's links to Rush projects that neither its
 * transformed manifest nor the wanted lockfile declares, if the failed install created them.
 * @param installedProjectFolders - The projects that PNPM installed. A filtered installation
 * doesn't repair the other projects, so a later installation checks them.
 * @returns The state to retain for the next installation, or undefined if Rush checked every link.
 */
async function removeUndeclaredProjectLinksAfterInstallAsync(
  rushConfiguration: RushConfiguration,
  subspace: Subspace,
  previous: IPendingLinkCheck,
  dependencyNames: ReadonlyMap<string, ReadonlySet<string>>,
  installedProjectFolders: ReadonlySet<string>,
  terminal: ITerminal
): Promise<IPendingLinkCheck | undefined> {
  const wanted: PnpmShrinkwrapFile | undefined = await PnpmShrinkwrapFile.loadFromFileAsync(
    subspace.getTempShrinkwrapFilename(),
    { subspaceHasNoProjects: dependencyNames.size === 0 }
  );
  const workspace: string = subspace.getSubspaceTempFolderPath();
  const declarations: Map<string, Set<string>> = new Map();
  for (const [projectFolder, declared] of dependencyNames) {
    if (!installedProjectFolders.has(projectFolder)) {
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
  const { removed, unverified, redirected, failed } = await removeUndeclaredProjectLinksAsync(
    rushConfiguration.rushJsonFolder,
    declarations,
    rushConfiguration.projects.map(({ projectFolder }) => projectFolder),
    new Set(previous.added),
    previous.interrupted
  );
  for (const link of removed) {
    terminal.writeLine(`Removed "${link}", a link to a Rush project that the installation does not declare.`);
  }
  if (unverified.length) {
    terminal.writeWarningLine(
      'Rush could not verify whether an interrupted installation created these undeclared project links. ' +
        'Remove them if they are not intentional:\n' +
        unverified.map((link) => `  ${link}`).join('\n')
    );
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
  const skippedProjects: boolean = declarations.size < dependencyNames.size;
  if (redirected.length || failed.length || skippedProjects) {
    // A later check may discover unverified links that were inaccessible during this one.
    return { ...previous, retry: failed.length > 0 };
  }
  return undefined;
}
