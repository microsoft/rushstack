// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import * as path from 'node:path';
import type { ChildProcess } from 'node:child_process';

import { getRepoRoot } from '@rushstack/package-deps-hash';
import { getCleanGitEnvironment } from '@rushstack/package-deps-hash/lib/getRepoState';
import { Executable, FileConstants, FileSystem, Path } from '@rushstack/node-core-library';
import { LookupByPath, type IPrefixMatch } from '@rushstack/lookup-by-path';

import { PublishUtilities } from './PublishUtilities';
import { Utilities } from '../utilities/Utilities';
import type { RushConfigurationProject } from '../api/RushConfigurationProject';
import type { Git } from './Git';
import type { RushConfiguration } from '../api/RushConfiguration';
import { ChangelogGenerator } from './ChangelogGenerator';
import type { IGitStatusEntry } from './GitStatusParser';
import { RushConstants } from './RushConstants';
import { ChangeFiles } from './ChangeFiles';

const DUMMY_BRANCH_NAME: string = '-branch-name-';

function getVersionLinkTarget(filePath: string): string | undefined {
  try {
    if (!FileSystem.getLinkStatistics(filePath).isSymbolicLink()) {
      return undefined;
    }
  } catch (error) {
    if (!FileSystem.isNotExistError(error as Error)) {
      throw error;
    }

    return undefined;
  }

  const target: string = path.resolve(path.dirname(filePath), FileSystem.readLink(filePath));
  try {
    if (FileSystem.getLinkStatistics(target).isSymbolicLink()) {
      throw new Error(
        `Cannot automatically commit version changes through chained release link "${filePath}".`
      );
    }
  } catch (error) {
    if (!FileSystem.isNotExistError(error as Error)) {
      throw error;
    }

    throw new Error(
      `Cannot automatically commit version changes through dangling release link "${filePath}".`
    );
  }

  return target;
}

function resolveVersionPath(filePath: string, preserveLeaf: boolean = false): string {
  let ancestor: string = path.resolve(filePath);
  const suffix: string[] = [];
  if (preserveLeaf) {
    suffix.push(path.basename(ancestor));
    ancestor = path.dirname(ancestor);
  }
  // Deleted and newly created paths still need their existing symlinked ancestors resolved.
  for (;;) {
    try {
      getVersionLinkTarget(ancestor);
      return [FileSystem.getRealPath(ancestor), ...suffix].join('/');
    } catch (error) {
      if (!FileSystem.isNotExistError(error as Error)) {
        throw error;
      }

      const parent: string = path.dirname(ancestor);
      if (parent === ancestor) {
        throw error;
      }

      suffix.unshift(path.basename(ancestor));
      ancestor = parent;
    }
  }
}

function createVersionPathLookup(paths: Iterable<string>): LookupByPath<true> {
  const lookup: LookupByPath<true> = new LookupByPath(undefined, path.sep);
  for (const filePath of paths) {
    lookup.setItem(Path.getComparisonKey(filePath), true);
  }

  return lookup;
}

function assertNotSubmoduleInput(
  entry: IGitStatusEntry,
  comparisonKey: string,
  ownedFiles: LookupByPath<true>
): void {
  if (
    'isInSubmodule' in entry &&
    entry.isInSubmodule &&
    ownedFiles.size > 0 &&
    ownedFiles.getNodeAtPrefix(comparisonKey)
  ) {
    throw new Error(
      `Cannot automatically commit version changes inside Git submodule "${entry.path}". ` +
        'Commit release changes from the submodule repository instead.'
    );
  }
}

export interface IGeneratedVersionChanges {
  gitRoot: string;
  packageChanges: string[];
  changelogChanges: string[];
}

export class PublishGit {
  readonly #targetBranch: string | undefined;
  readonly #gitPath: string;
  readonly #gitTagSeparator: string;

  public constructor(git: Git, targetBranch: string | undefined) {
    this.#targetBranch = targetBranch;
    this.#gitPath = git.getGitPathOrThrow();
    this.#gitTagSeparator = git.getTagSeparator();
  }

  public static async assertCleanVersionInputsAsync(
    git: Git,
    configuration: RushConfiguration,
    variant?: string
  ): Promise<void> {
    const managed: Set<string> = new Set([
      configuration.rushJsonFile,
      configuration.versionPolicyConfigurationFilePath,
      `${configuration.commonRushConfigFolder}/${RushConstants.subspacesConfigFilename}`,
      `${configuration.commonRushConfigFolder}/.npmrc`,
      `${configuration.commonRushConfigFolder}/${RushConstants.pnpmConfigFilename}`,
      ...(await new ChangeFiles(configuration).getAllChangeFilesAsync())
    ]);
    for (const project of configuration.projects) {
      managed.add(`${project.projectFolder}/${FileConstants.PackageJson}`);
      for (const filePath of Object.values(ChangelogGenerator.getChangelogPaths(project.projectFolder))) {
        managed.add(filePath);
      }
    }

    for (const subspace of configuration.subspaces) {
      managed.add(subspace.getCommittedShrinkwrapFilePath(variant));
      managed.add(subspace.getRepoStateFilePath());
      managed.add(`${subspace.getSubspaceConfigFolderPath()}/.npmrc`);
      managed.add(subspace.getPnpmConfigFilePath());
      managed.add(subspace.getCommonVersionsFilePath(variant));
      managed.add(subspace.getPnpmfilePath(variant));
    }
    const configFolders: LookupByPath<true> = createVersionPathLookup([
      resolveVersionPath(configuration.commonRushConfigFolder),
      ...[...configuration.subspaces].map((subspace) =>
        resolveVersionPath(subspace.getSubspaceConfigFolderPath())
      )
    ]);
    const patchFolders: LookupByPath<true> = createVersionPathLookup(
      [...configuration.subspaces].map((subspace) =>
        resolveVersionPath(subspace.getSubspacePnpmPatchesFolderPath())
      )
    );
    const projectFolders: LookupByPath<true> = createVersionPathLookup(
      configuration.projects.map(({ projectFolder }) => resolveVersionPath(projectFolder))
    );
    const resolvedManaged: string[] = [...managed].flatMap((filePath) => [
      resolveVersionPath(filePath, true),
      resolveVersionPath(filePath)
    ]);
    const normalizedManaged: LookupByPath<true> = createVersionPathLookup(resolvedManaged);
    const changesFolder: string = resolveVersionPath(configuration.changesFolder);
    const gitRoot: string = getRepoRoot(configuration.rushJsonFolder, git.getGitPathOrThrow());
    const physicalRoot: string = resolveVersionPath(gitRoot);
    for (const filePath of managed) {
      if (!Path.isUnderOrEqual(resolveVersionPath(filePath), physicalRoot)) {
        throw new Error(`Cannot automatically commit release input "${filePath}" outside the Git worktree.`);
      }
    }
    const directoryInputs: Set<string> = new Set([
      configuration.rushJsonFolder,
      configuration.commonRushConfigFolder,
      configuration.changesFolder,
      ...configuration.projects.map(({ projectFolder }) => projectFolder),
      ...[...configuration.subspaces].flatMap((subspace) => [
        subspace.getSubspaceConfigFolderPath(),
        subspace.getSubspacePnpmPatchesFolderPath()
      ])
    ]);
    for (const filePath of managed) {
      directoryInputs.add(path.dirname(filePath));
      const target: string | undefined = getVersionLinkTarget(filePath);
      if (target !== undefined) {
        directoryInputs.add(path.dirname(target));
      }
    }

    const directoryEntries: Set<string> = new Set();
    for (const input of directoryInputs) {
      if (!Path.isUnderOrEqual(resolveVersionPath(input), physicalRoot)) {
        throw new Error(`Cannot automatically commit release directory "${input}" outside the Git worktree.`);
      }
      let folder: string = path.resolve(input);
      while (!Path.isEqual(folder, path.dirname(folder))) {
        directoryEntries.add(Path.getComparisonKey(resolveVersionPath(folder, true)));
        const target: string | undefined = getVersionLinkTarget(folder);
        if (target !== undefined && Path.isUnderOrEqual(resolveVersionPath(folder), physicalRoot)) {
          directoryInputs.add(target);
        }

        folder = path.dirname(folder);
      }
    }
    const guardedInputs: LookupByPath<true> = createVersionPathLookup(resolvedManaged);
    for (const folder of directoryInputs) {
      guardedInputs.setItem(Path.getComparisonKey(resolveVersionPath(folder)), true);
    }

    for (const gitlink of await git.getGitlinkPathsAsync()) {
      const absolute: string = resolveVersionPath(`${gitRoot}/${gitlink}`);
      const comparisonKey: string = Path.getComparisonKey(absolute);
      if (
        guardedInputs.getNodeAtPrefix(comparisonKey) ||
        patchFolders.findChildPath(comparisonKey) ||
        Path.isUnderOrEqual(absolute, changesFolder)
      ) {
        throw new Error(
          `Cannot automatically commit version changes inside Git submodule "${gitlink}". ` +
            'Commit release changes from the submodule repository instead.'
        );
      }
    }
    for (const entry of await git.getGitStatusAsync(true)) {
      const filePath: string = entry.path;
      const absolute: string = resolveVersionPath(
        `${gitRoot}/${filePath}`,
        !('isInSubmodule' in entry && entry.isInSubmodule)
      );
      const comparisonKey: string = Path.getComparisonKey(absolute);
      assertNotSubmoduleInput(entry, comparisonKey, normalizedManaged);
      if ('stagedChangeType' in entry && entry.stagedChangeType !== undefined) {
        throw new Error(
          `Cannot automatically commit version changes with pre-existing staged edits to "${filePath}". ` +
            'Commit or unstage those changes before using --target-branch.'
        );
      }
      const configMatch: IPrefixMatch<true> | undefined = configFolders.findLongestPrefixMatch(comparisonKey);
      const projectMatch: IPrefixMatch<true> | undefined =
        projectFolders.findLongestPrefixMatch(comparisonKey);
      // A project exempts source files only when it is inside the innermost matching config folder.
      const isConfigInput: boolean =
        configMatch !== undefined &&
        configMatch.index < comparisonKey.length &&
        (projectMatch === undefined ||
          projectMatch.index < configMatch.index ||
          projectMatch.index === comparisonKey.length);
      if (
        normalizedManaged.has(comparisonKey) ||
        directoryEntries.has(comparisonKey) ||
        isConfigInput ||
        patchFolders.findChildPath(comparisonKey) ||
        Path.isUnderOrEqual(absolute, changesFolder)
      ) {
        throw new Error(
          `Cannot automatically commit version changes with pre-existing edits to "${filePath}". ` +
            'Commit or stash release inputs before using --target-branch.'
        );
      }
    }
  }

  public static async getGeneratedChangesAsync(
    git: Git,
    configuration: RushConfiguration,
    updatedFiles: ReadonlySet<string>,
    changelogCommitFiles?: ReadonlySet<string>
  ): Promise<IGeneratedVersionChanges> {
    const gitRoot: string = getRepoRoot(configuration.rushJsonFolder, git.getGitPathOrThrow());
    const normalizedFiles: LookupByPath<true> = createVersionPathLookup(
      [...updatedFiles].flatMap((filePath) => [
        resolveVersionPath(filePath, true),
        resolveVersionPath(filePath)
      ])
    );
    const normalizedChangelogs: LookupByPath<true> = createVersionPathLookup(
      [...(changelogCommitFiles ?? [])].flatMap((filePath) => [
        resolveVersionPath(filePath, true),
        resolveVersionPath(filePath)
      ])
    );
    const packageChanges: string[] = [];
    const changelogChanges: string[] = [];
    for (const entry of await git.getGitStatusAsync(true)) {
      const filePath: string = entry.path;
      const absolute: string = resolveVersionPath(
        `${gitRoot}/${filePath}`,
        !('isInSubmodule' in entry && entry.isInSubmodule)
      );
      const comparisonKey: string = Path.getComparisonKey(absolute);
      assertNotSubmoduleInput(entry, comparisonKey, normalizedFiles);
      if (normalizedFiles.has(comparisonKey)) {
        (normalizedChangelogs.has(comparisonKey) ? changelogChanges : packageChanges).push(filePath);
      }
    }
    return { gitRoot, packageChanges, changelogChanges };
  }

  public async checkoutAsync(branchName: string | undefined, createBranch: boolean = false): Promise<void> {
    const args: string[] = ['checkout'];
    if (createBranch) {
      args.push('-b');
    }

    args.push(branchName || DUMMY_BRANCH_NAME);

    await PublishUtilities.execCommandAsync({
      shouldExecute: !!this.#targetBranch,
      command: this.#gitPath,
      args
    });
  }

  public async mergeAsync(branchName: string, verify: boolean = false): Promise<void> {
    await PublishUtilities.execCommandAsync({
      shouldExecute: !!this.#targetBranch,
      command: this.#gitPath,
      args: ['merge', branchName, '--no-edit', ...(verify ? [] : ['--no-verify'])]
    });
  }

  public async deleteBranchAsync(
    branchName: string | undefined,
    hasRemote: boolean = true,
    verify: boolean = false
  ): Promise<void> {
    if (!branchName) {
      branchName = DUMMY_BRANCH_NAME;
    }

    await PublishUtilities.execCommandAsync({
      shouldExecute: !!this.#targetBranch,
      command: this.#gitPath,
      args: ['branch', '-d', branchName]
    });
    if (hasRemote) {
      await PublishUtilities.execCommandAsync({
        shouldExecute: !!this.#targetBranch,
        command: this.#gitPath,
        args: ['push', 'origin', '--delete', branchName, ...(verify ? [] : ['--no-verify'])]
      });
    }
  }

  public async pullAsync(verify: boolean = false): Promise<void> {
    const args: string[] = ['pull', 'origin'];
    if (this.#targetBranch) {
      args.push(this.#targetBranch);
    }
    if (!verify) {
      args.push('--no-verify');
    }

    await PublishUtilities.execCommandAsync({
      shouldExecute: !!this.#targetBranch,
      command: this.#gitPath,
      args
    });
  }

  public async fetchAsync(): Promise<void> {
    await PublishUtilities.execCommandAsync({
      shouldExecute: !!this.#targetBranch,
      command: this.#gitPath,
      args: ['fetch', 'origin']
    });
  }

  public async addChangesAsync(pathspec?: string, workingDirectory?: string): Promise<void> {
    const files: string = pathspec || '.';
    await PublishUtilities.execCommandAsync({
      shouldExecute: !!this.#targetBranch,
      command: this.#gitPath,
      args: ['add', files],
      workingDirectory,
      useShell: false
    });
  }

  public async addFilesAsync(files: Iterable<string>, gitRoot: string): Promise<void> {
    let batch: string[] = [];
    let batchLength: number = 0;
    for (const filePath of files) {
      const pathspec: string = `:(top,literal)${filePath}`;
      if (batch.length > 0 && batchLength + pathspec.length > 4_000) {
        await this.#addFileBatchAsync(batch, gitRoot);
        batch = [];
        batchLength = 0;
      }
      batch.push(pathspec);
      batchLength += pathspec.length + 1;
    }
    if (batch.length > 0) {
      await this.#addFileBatchAsync(batch, gitRoot);
    }
  }

  async #addFileBatchAsync(pathspecs: string[], gitRoot: string): Promise<void> {
    const args: string[] = ['add', '--', ...pathspecs];
    // eslint-disable-next-line no-console
    console.log(`\n* ${this.#targetBranch ? 'EXECUTING' : 'DRYRUN'}: ${this.#gitPath} ${args.join(' ')}`);
    if (this.#targetBranch) {
      const child: ChildProcess = Executable.spawn(this.#gitPath, args, {
        currentWorkingDirectory: gitRoot,
        environment: getCleanGitEnvironment(),
        stdio: 'inherit'
      });
      await Executable.waitForExitAsync(child, {
        throwOnNonZeroExitCode: true,
        throwOnSignal: true
      });
    }
  }

  public async addTagAsync(
    shouldExecute: boolean,
    packageName: string,
    packageVersion: string,
    commitId: string | undefined,
    preReleaseName?: string
  ): Promise<void> {
    // Tagging only happens if we're publishing to real NPM and committing to git.
    const tagName: string = PublishUtilities.createTagname(
      packageName,
      packageVersion,
      this.#gitTagSeparator
    );
    await PublishUtilities.execCommandAsync({
      shouldExecute: !!this.#targetBranch && shouldExecute,
      command: this.#gitPath,
      args: [
        'tag',
        '-a',
        preReleaseName ? `${tagName}-${preReleaseName}` : tagName,
        '-m',
        preReleaseName
          ? `${packageName} v${packageVersion}-${preReleaseName}`
          : `${packageName} v${packageVersion}`,
        ...(commitId ? [commitId] : [])
      ]
    });
  }

  public async hasTagAsync(packageConfig: RushConfigurationProject): Promise<boolean> {
    const tagName: string = PublishUtilities.createTagname(
      packageConfig.packageName,
      packageConfig.packageJson.version,
      this.#gitTagSeparator
    );
    const tagOutput: string = (
      await Utilities.executeCommandAndCaptureOutputAsync({
        command: this.#gitPath,
        args: ['tag', '-l', tagName],
        workingDirectory: packageConfig.projectFolder,
        environment: PublishUtilities.getEnvArgs(),
        keepEnvironment: true
      })
    ).replace(/(\r\n|\n|\r)/gm, '');

    return tagOutput === tagName;
  }

  public async commitAsync(commitMessage: string, verify: boolean = false): Promise<void> {
    await PublishUtilities.execCommandAsync({
      shouldExecute: !!this.#targetBranch,
      command: this.#gitPath,
      args: ['commit', '-m', commitMessage, ...(verify ? [] : ['--no-verify'])]
    });
  }

  public async pushAsync(
    branchName: string | undefined,
    verify: boolean = false,
    followTags: boolean = true
  ): Promise<void> {
    await PublishUtilities.execCommandAsync({
      shouldExecute: !!this.#targetBranch,
      command: this.#gitPath,
      // We append "--no-verify" to prevent Git hooks from running.  For example, people may
      // want to invoke "rush change -v" as a pre-push hook.
      args: [
        'push',
        'origin',
        `HEAD:${branchName || DUMMY_BRANCH_NAME}`,
        ...(followTags ? ['--follow-tags'] : []),
        '--verbose',
        ...(verify ? [] : ['--no-verify'])
      ]
    });
  }
}
