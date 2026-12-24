// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';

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
      { encoding: 'utf8' }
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
    runGit('config', 'diff.renames', 'true');
    runGit('add', '.');
    runGit('commit', '-m', 'Initial files');
    git = new Git(configuration);
  });

  afterEach(async () => {
    await fs.rm(root, { recursive: true, force: true });
  });

  it('stages only owned files, including untracked nested paths and deletions, from the Git root', async () => {
    const { markdownFilePath } = ChangelogGenerator.getChangelogPaths(path.dirname(packagePath));
    const newChangePath: string = path.join(configuration.changesFolder, 'new folder', 'new.json');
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
});
