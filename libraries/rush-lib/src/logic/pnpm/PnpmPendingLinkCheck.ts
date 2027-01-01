// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import * as path from 'node:path';

import { FileSystem } from '@rushstack/node-core-library';
import type { ITerminal } from '@rushstack/terminal';

import type { RushConfiguration } from '../../api/RushConfiguration';
import type { Subspace } from '../../api/Subspace';
import {
  captureLinkIdentitiesAsync,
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

  private constructor(filePath: string, previous: IPendingLinkCheck | undefined) {
    this.filePath = filePath;
    this.previous = previous;
  }

  public static async loadAsync(subspace: Subspace, terminal: ITerminal): Promise<PnpmPendingLinkCheck> {
    const filePath: string = path.join(subspace.getSubspaceTempFolderPath(), 'rush-pnpm-link-check.pending');
    let previous: IPendingLinkCheck | undefined;
    try {
      const contents: string = await FileSystem.readFileAsync(filePath);
      // An empty legacy marker is not proof of link ownership.
      previous = contents ? JSON.parse(contents) : { added: [], interrupted: true, retry: false };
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
    return new PnpmPendingLinkCheck(filePath, previous);
  }

  public async runAsync(
    installAsync: () => Promise<void>,
    projectFolders: readonly string[],
    terminal: ITerminal
  ): Promise<void> {
    const previous: IPendingLinkCheck = this.previous ?? { added: [], interrupted: false, retry: false };
    // A hard interruption leaves no end snapshot. Report ambiguous links instead of guessing ownership.
    await saveLinkStateAsync(this.filePath, { ...previous, interrupted: true });
    let before: Set<string> | undefined;
    try {
      before = await captureLinkIdentitiesAsync(projectFolders);
    } catch (error) {
      terminal.writeWarningLine(
        `Rush could not identify existing project links: ${(error as Error).message}`
      );
    }
    try {
      await installAsync();
    } finally {
      // A successful PNPM invocation can still be rejected before Rush records the installed links.
      if (before) {
        try {
          const added: Set<string> = new Set(previous.added);
          for (const identity of await captureLinkIdentitiesAsync(projectFolders)) {
            if (!before.has(identity)) {
              added.add(identity);
            }
          }
          await saveLinkStateAsync(this.filePath, { ...previous, added: [...added], interrupted: false });
        } catch (captureError) {
          // Never hide PNPM's original error.
          terminal.writeWarningLine(
            `Rush could not record new project links: ${(captureError as Error).message}`
          );
        }
      }
    }
  }

  public async finishAsync(retry: boolean | undefined): Promise<void> {
    if (retry === undefined) {
      await FileSystem.deleteFileAsync(this.filePath);
    } else {
      await saveLinkStateAsync(this.filePath, { ...this.previous, interrupted: false, retry });
    }
  }
}

/**
 * After an installation that didn't finish, removes each project's links to Rush projects that neither its
 * transformed manifest nor the wanted lockfile declares, if the failed install created them.
 * @param installedProjectFolders - The projects that PNPM installed. A filtered installation
 * doesn't repair the other projects, so a later installation checks them.
 * @returns undefined if Rush checked every link. Otherwise, whether an I/O failure warrants running PNPM
 * on the next installation even if nothing else changed.
 */
export async function removeUndeclaredProjectLinksAfterInstallAsync(
  rushConfiguration: RushConfiguration,
  subspace: Subspace,
  previous: IPendingLinkCheck,
  dependencyNames: ReadonlyMap<string, ReadonlySet<string>>,
  installedProjectFolders: ReadonlySet<string>,
  terminal: ITerminal
): Promise<boolean | undefined> {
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
  return redirected.length || failed.length || declarations.size < dependencyNames.size
    ? failed.length > 0
    : undefined;
}
