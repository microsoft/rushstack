// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';

import { Executable } from '@rushstack/node-core-library';

import type { RushConfiguration } from '../../api/RushConfiguration';
import { ChangelogGenerator } from '../ChangelogGenerator';
import { Git } from '../Git';
import { PublishGit, type IGeneratedVersionChanges } from '../PublishGit';

describe('Generated version files', () => {
  let root: string;
  let configuration: RushConfiguration;
  let git: Git;
  let packagePath: string;
  let changePath: string;
  const linkedRoots: string[] = [];

  function runGit(...args: string[]): string {
    return execFileSync(
      'git',
      [
        '-c',
        'core.hooksPath=',
        '-c',
        'user.name=Rush test',
        '-c',
        'user.email=rush@example.test',
        '-c',
        'commit.gpgsign=false',
        '-C',
        root,
        ...args
      ],
      { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }
    ).trim();
  }

  beforeEach(async () => {
    root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'rush-publish-git-')));
    const rushFolder: string = path.join(root, 'nested', 'rush');
    const projectFolder: string = path.join(rushFolder, 'packages', 'project (one) [literal]');
    const changesFolder: string = path.join(rushFolder, 'common', 'changes');
    packagePath = path.join(projectFolder, 'package.json');
    changePath = path.join(changesFolder, 'consumed.json');
    configuration = {
      rushJsonFolder: rushFolder,
      rushJsonFile: path.join(rushFolder, 'rush.json'),
      commonRushConfigFolder: path.join(rushFolder, 'common', 'config', 'rush'),
      changesFolder,
      projects: [{ projectFolder }],
      subspaces: [],
      gitTagSeparator: '_v'
    } as unknown as RushConfiguration;
    await fs.mkdir(projectFolder, { recursive: true });
    await fs.mkdir(changesFolder, { recursive: true });
    await fs.writeFile(packagePath, '{}\n');
    await fs.writeFile(changePath, '{}\n');
    await fs.writeFile(path.join(root, 'unrelated.ts'), 'before\n');
    runGit('init', '--initial-branch', 'main');
    runGit('config', 'core.autocrlf', 'false');
    runGit('config', 'diff.renames', 'true');
    runGit('add', '.');
    runGit('commit', '-m', 'Initial files');
    git = new Git(configuration);
  });

  afterEach(async () => {
    for (const linked of linkedRoots.splice(0)) {
      runGit('worktree', 'remove', '--force', linked);
    }
    await fs.rm(root, { recursive: true, force: true });
  });

  it('stages only owned files, including untracked nested paths and deletions, from the Git root', async () => {
    const { markdownFilePath } = ChangelogGenerator.getChangelogPaths(path.dirname(packagePath));
    const newChangePath: string = path.join(configuration.changesFolder, 'new&folder', 'new.json');
    await fs.mkdir(path.dirname(newChangePath), { recursive: true });
    await fs.writeFile(newChangePath, '{}\n');
    await fs.writeFile(markdownFilePath, '# Changes\n');
    await fs.writeFile(packagePath, '{"version":"1.0.1"}\n');
    await fs.unlink(changePath);
    await fs.writeFile(path.join(root, 'unrelated.ts'), 'after\n');
    const changelogFiles: Set<string> = new Set([markdownFilePath, newChangePath, changePath]);
    const changes: IGeneratedVersionChanges = await PublishGit.getGeneratedChangesAsync(
      git,
      configuration,
      new Set([packagePath, ...changelogFiles]),
      changelogFiles
    );
    const relative = (filePath: string): string => path.relative(root, filePath).split(path.sep).join('/');

    expect(changes.packageChanges).toEqual([relative(packagePath)]);
    expect(changes.changelogChanges.sort()).toEqual([...changelogFiles].map(relative).sort());
    const publishGit: PublishGit = new PublishGit(git, 'main');
    await publishGit.addFilesAsync([...changes.packageChanges, ...changes.changelogChanges], changes.gitRoot);

    expect(
      runGit('diff', '--cached', '--no-renames', '--name-only', '-z').split('\0').filter(Boolean).sort()
    ).toEqual([packagePath, ...changelogFiles].map(relative).sort());
    expect(runGit('diff', '--name-only')).toBe('unrelated.ts');
  });

  it('permits unrelated edits but rejects pre-existing release inputs before automatic commits', async () => {
    await fs.writeFile(path.join(root, 'unrelated.ts'), 'after\n');
    await expect(PublishGit.assertCleanVersionInputsAsync(git, configuration)).resolves.toBeUndefined();
    await fs.writeFile(packagePath, '{"version":"1.0.1"}\n');

    await expect(PublishGit.assertCleanVersionInputsAsync(git, configuration)).rejects.toThrow(
      'pre-existing edits'
    );
  });

  it('refuses pre-existing staged source edits rather than including them in a version commit', async () => {
    await fs.writeFile(path.join(root, 'unrelated.ts'), 'already staged\n');
    runGit('add', '--', 'unrelated.ts');

    await expect(PublishGit.assertCleanVersionInputsAsync(git, configuration)).rejects.toThrow(
      'pre-existing staged edits'
    );
    expect(runGit('diff', '--cached', '--name-only')).toBe('unrelated.ts');
  });

  it('uses the linked worktree root and accepts normalized generated-file paths', async () => {
    const linked: string = await fs.realpath(
      await fs.mkdtemp(path.join(os.tmpdir(), 'rush-publish-linked-'))
    );
    runGit('worktree', 'add', '--detach', linked, 'HEAD');
    linkedRoots.push(linked);
    const remap = (filePath: string): string => path.join(linked, path.relative(root, filePath));
    const linkedConfiguration: RushConfiguration = {
      ...configuration,
      rushJsonFolder: remap(configuration.rushJsonFolder),
      rushJsonFile: remap(configuration.rushJsonFile),
      commonRushConfigFolder: remap(configuration.commonRushConfigFolder),
      changesFolder: remap(configuration.changesFolder),
      projects: configuration.projects.map((project) => ({ projectFolder: remap(project.projectFolder) }))
    } as unknown as RushConfiguration;
    const manifest: string = remap(packagePath);
    await fs.writeFile(manifest, '{"version":"1.0.1"}\n');
    const linkedGit: Git = new Git(linkedConfiguration);
    const changes: IGeneratedVersionChanges = await PublishGit.getGeneratedChangesAsync(
      linkedGit,
      linkedConfiguration,
      new Set([manifest.split(path.sep).join('/')])
    );

    expect(path.resolve(changes.gitRoot)).toBe(path.resolve(linked));
    expect(changes.packageChanges).toEqual([path.relative(linked, manifest).split(path.sep).join('/')]);
    await expect(PublishGit.assertCleanVersionInputsAsync(linkedGit, linkedConfiguration)).rejects.toThrow(
      'pre-existing edits'
    );
  });

  it('guards a split-workspace configuration folder outside common/config', async () => {
    const configFolder: string = path.join(path.dirname(packagePath), 'config');
    await fs.mkdir(configFolder, { recursive: true });
    await fs.writeFile(path.join(configFolder, '.npmrc'), 'registry=https://registry.npmjs.org/\n');
    const splitConfiguration: RushConfiguration = {
      ...configuration,
      subspaces: [
        {
          getSubspaceConfigFolderPath: () => configFolder,
          getCommittedShrinkwrapFilePath: () => path.join(configFolder, 'pnpm-lock.yaml'),
          getRepoStateFilePath: () => path.join(configFolder, 'repo-state.json')
        }
      ]
    } as unknown as RushConfiguration;

    await expect(
      PublishGit.assertCleanVersionInputsAsync(new Git(splitConfiguration), splitConfiguration)
    ).rejects.toThrow('pre-existing edits');
  });

  it('does not reject unrelated project source files beneath common/config', async () => {
    const filePath: string = path.join(
      configuration.rushJsonFolder,
      'common',
      'config',
      'project',
      'index.ts'
    );
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    await fs.writeFile(filePath, 'export {};\n');

    await expect(PublishGit.assertCleanVersionInputsAsync(git, configuration)).resolves.toBeUndefined();
  });

  it('rejects a staged rename of a managed input even when its destination is unrelated', async () => {
    await fs.mkdir(path.join(root, 'archive'));
    runGit('mv', '--', changePath, path.join(root, 'archive', 'consumed.json'));

    await expect(PublishGit.assertCleanVersionInputsAsync(git, configuration)).rejects.toThrow(
      'pre-existing staged edits'
    );
  });

  it('stages large generated-file sets in bounded batches', async () => {
    const files: string[] = [];
    for (let index: number = 0; index < 80; index++) {
      const filePath: string = path.join(root, `generated-${index}-${'x'.repeat(60)}.json`);
      await fs.writeFile(filePath, '{}\n');
      files.push(path.relative(root, filePath));
    }
    const spawn: jest.SpyInstance = jest.spyOn(Executable, 'spawn');
    try {
      await new PublishGit(git, 'main').addFilesAsync(files, root);

      expect(spawn.mock.calls.length).toBeGreaterThan(1);
      expect(spawn.mock.calls.length).toBeLessThan(files.length);
      expect(
        runGit('diff', '--cached', '--no-renames', '--name-only', '-z').split('\0').filter(Boolean).length
      ).toBe(files.length);
    } finally {
      spawn.mockRestore();
    }
  });

  it('rejects a target branch owned by another worktree before release side effects', async () => {
    const linked: string = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'rush-target-owner-')));
    runGit('worktree', 'add', '-b', 'release-target', linked, 'HEAD');
    linkedRoots.push(linked);

    await expect(
      PublishGit.assertTargetBranchAvailableAsync(git, configuration, 'main')
    ).resolves.toBeUndefined();
    await expect(
      PublishGit.assertTargetBranchAvailableAsync(git, configuration, 'release-target')
    ).rejects.toThrow('checked out in another Git worktree');
    expect(runGit('branch', '--show-current')).toBe('main');
    expect(runGit('diff', '--name-only')).toBe('');
  });
});
