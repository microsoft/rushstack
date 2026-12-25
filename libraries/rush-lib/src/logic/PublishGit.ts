// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import * as path from 'node:path';
import type { ChildProcess } from 'node:child_process';

import { getRepoRoot } from '@rushstack/package-deps-hash';
import { Executable, type IWaitForExitResult } from '@rushstack/node-core-library';

import { PublishUtilities } from './PublishUtilities';
import { Utilities } from '../utilities/Utilities';
import type { RushConfigurationProject } from '../api/RushConfigurationProject';
import type { Git } from './Git';
import type { RushConfiguration } from '../api/RushConfiguration';
import { ChangelogGenerator } from './ChangelogGenerator';

const DUMMY_BRANCH_NAME: string = '-branch-name-';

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

  public static async assertTargetBranchAvailableAsync(
    git: Git,
    configuration: RushConfiguration,
    targetBranch: string
  ): Promise<void> {
    const gitPath: string = git.getGitPathOrThrow();
    const read = async (args: string[], allowDetached: boolean = false): Promise<string> => {
      const child: ChildProcess = Executable.spawn(gitPath, args, {
        currentWorkingDirectory: configuration.rushJsonFolder,
        stdio: 'pipe'
      });
      const result: IWaitForExitResult<string> = await Executable.waitForExitAsync(child, {
        encoding: 'utf8',
        throwOnNonZeroExitCode: !allowDetached,
        throwOnSignal: true
      });
      if (allowDetached && result.exitCode !== 0 && result.exitCode !== 1) {
        throw new Error('Cannot determine the current Git branch before committing version changes.');
      }
      return result.stdout.trim();
    };
    const targetRef: string = `refs/heads/${targetBranch}`;
    const worktrees: string = await read(['worktree', 'list', '--porcelain']);
    if (worktrees.split(/\r?\n/).includes(`branch ${targetRef}`)) {
      const currentRef: string = await read(['symbolic-ref', '--quiet', 'HEAD'], true);
      if (currentRef !== targetRef) {
        throw new Error(
          `The target branch "${targetBranch}" is checked out in another Git worktree. ` +
            'Run the release operation from its owning worktree.'
        );
      }
    }
  }

  public static async assertCleanVersionInputsAsync(
    git: Git,
    configuration: RushConfiguration,
    variant?: string
  ): Promise<void> {
    const managed: Set<string> = new Set([configuration.rushJsonFile]);
    for (const project of configuration.projects) {
      managed.add(path.join(project.projectFolder, 'package.json'));
      for (const filePath of Object.values(ChangelogGenerator.getChangelogPaths(project.projectFolder))) {
        managed.add(filePath);
      }
    }
    for (const subspace of configuration.subspaces) {
      managed.add(subspace.getCommittedShrinkwrapFilePath(variant));
      managed.add(subspace.getRepoStateFilePath());
    }
    const configFolders: string[] = [
      path.resolve(configuration.commonRushConfigFolder) + path.sep,
      ...[...configuration.subspaces].map(
        (subspace) => path.resolve(subspace.getSubspaceConfigFolderPath()) + path.sep
      )
    ];
    const normalizedManaged: Set<string> = new Set([...managed].map((filePath) => path.resolve(filePath)));
    const gitRoot: string = getRepoRoot(configuration.rushJsonFolder, git.getGitPathOrThrow());
    for (const entry of await git.getGitStatusAsync(true)) {
      const filePath: string = entry.path;
      if ('stagedChangeType' in entry && entry.stagedChangeType !== undefined) {
        throw new Error(
          `Cannot automatically commit version changes with pre-existing staged edits to "${filePath}". ` +
            'Commit or unstage those changes before using --target-branch.'
        );
      }
      const absolute: string = path.resolve(gitRoot, filePath);
      if (
        normalizedManaged.has(absolute) ||
        configFolders.some((folder) => absolute.startsWith(folder)) ||
        absolute.startsWith(path.resolve(configuration.changesFolder) + path.sep)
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
    const normalizedFiles: Set<string> = new Set([...updatedFiles].map((filePath) => path.resolve(filePath)));
    const normalizedChangelogs: Set<string> = new Set(
      [...(changelogCommitFiles ?? [])].map((filePath) => path.resolve(filePath))
    );
    const packageChanges: string[] = [];
    const changelogChanges: string[] = [];
    for (const filePath of await git.getUncommittedChangesAsync(true)) {
      const absolute: string = path.resolve(gitRoot, filePath);
      if (normalizedFiles.has(absolute)) {
        (normalizedChangelogs.has(absolute) ? changelogChanges : packageChanges).push(filePath);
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
