// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';

import { Executable, Path, type IExecutableSpawnOptions } from '@rushstack/node-core-library';

import type { RushConfiguration } from '../../api/RushConfiguration';
import { ChangelogGenerator } from '../ChangelogGenerator';
import { Git } from '../Git';
import { PublishGit, type IGeneratedVersionChanges } from '../PublishGit';
import { Utilities, type IExecuteCommandOptions } from '../../utilities/Utilities';
import type { IUntrackedGitStatusEntry } from '../GitStatusParser';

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
      versionPolicyConfigurationFilePath: `${rushFolder}/common/config/rush/version-policies.json`,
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

  it('indexes large release sets without scanning owned paths for every status entry', async () => {
    const projects = Array.from({ length: 64 }, (unused, index) => ({
      ...configuration.projects[0],
      projectFolder: `${configuration.rushJsonFolder}/packages/project-${index}`
    }));
    const largeConfiguration: RushConfiguration = { ...configuration, projects } as RushConfiguration;
    const manifests: string[] = projects.map(({ projectFolder }) => `${projectFolder}/package.json`);
    const changelogs: string[] = projects.map(({ projectFolder }) => `${projectFolder}/CHANGELOG.md`);
    const sources: string[] = projects.map(({ projectFolder }) => `${projectFolder}/src/index.ts`);
    const relative = (filePath: string): string => path.relative(root, filePath).split(path.sep).join('/');
    const status = (files: string[]): IUntrackedGitStatusEntry[] =>
      files.map((filePath) => ({ kind: 'untracked', path: relative(filePath) }));
    const equalitySpy = jest.spyOn(Path, 'isEqual');
    const statusSpy = jest
      .spyOn(git, 'getGitStatusAsync')
      .mockResolvedValue(status([...manifests, ...changelogs, ...sources]));
    try {
      const changes: IGeneratedVersionChanges = await PublishGit.getGeneratedChangesAsync(
        git,
        largeConfiguration,
        new Set([...manifests, ...changelogs]),
        new Set(changelogs)
      );

      expect(changes.packageChanges).toEqual(manifests.map(relative));
      expect(changes.changelogChanges).toEqual(changelogs.map(relative));
      expect(equalitySpy.mock.calls.length).toBeLessThan(manifests.length * 4);

      let comparisonsBeforeStatus: number = 0;
      statusSpy.mockImplementation(async () => {
        comparisonsBeforeStatus = equalitySpy.mock.calls.length;
        return status(sources);
      });
      await expect(
        PublishGit.assertCleanVersionInputsAsync(git, largeConfiguration)
      ).resolves.toBeUndefined();
      expect(equalitySpy.mock.calls.length - comparisonsBeforeStatus).toBeLessThan(sources.length * 4);
    } finally {
      statusSpy.mockRestore();
      equalitySpy.mockRestore();
    }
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
      versionPolicyConfigurationFilePath: remap(configuration.versionPolicyConfigurationFilePath),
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
          getSubspacePnpmPatchesFolderPath: () => path.join(configFolder, 'pnpm-patches'),
          getCommittedShrinkwrapFilePath: () => path.join(configFolder, 'pnpm-lock.yaml'),
          getRepoStateFilePath: () => path.join(configFolder, 'repo-state.json'),
          getPnpmConfigFilePath: () => `${configFolder}/pnpm-config.json`,
          getCommonVersionsFilePath: () => `${configFolder}/common-versions.json`,
          getPnpmfilePath: () => `${configFolder}/.pnpmfile.cjs`
        }
      ]
    } as unknown as RushConfiguration;

    await expect(
      PublishGit.assertCleanVersionInputsAsync(new Git(splitConfiguration), splitConfiguration)
    ).rejects.toThrow('pre-existing edits');
  });

  it.each([false, true])('guards PNPM patch files (subspaces=%s)', async (subspaces) => {
    const configFolder: string = subspaces
      ? path.join(configuration.rushJsonFolder, 'common/config/subspaces/default')
      : configuration.commonRushConfigFolder;
    const patchesFolder: string = subspaces
      ? path.join(configFolder, 'pnpm-patches')
      : path.join(configuration.rushJsonFolder, 'common/pnpm-patches');
    await fs.mkdir(patchesFolder, { recursive: true });
    await fs.writeFile(path.join(patchesFolder, 'external.patch'), 'modified patch\n');
    const patchConfiguration: RushConfiguration = {
      ...configuration,
      subspaces: [
        {
          getSubspaceConfigFolderPath: () => configFolder,
          getSubspacePnpmPatchesFolderPath: () => patchesFolder,
          getCommittedShrinkwrapFilePath: () => path.join(configFolder, 'pnpm-lock.yaml'),
          getRepoStateFilePath: () => path.join(configFolder, 'repo-state.json'),
          getPnpmConfigFilePath: () => `${configFolder}/pnpm-config.json`,
          getCommonVersionsFilePath: () => `${configFolder}/common-versions.json`,
          getPnpmfilePath: () => `${configFolder}/.pnpmfile.cjs`
        }
      ]
    } as unknown as RushConfiguration;

    await expect(
      PublishGit.assertCleanVersionInputsAsync(new Git(patchConfiguration), patchConfiguration)
    ).rejects.toThrow('pre-existing edits');
  });

  (process.platform === 'win32' ? it : it.skip)(
    'matches Windows path casing without changing Git path spelling',
    async () => {
      await fs.writeFile(packagePath, '{"version":"1.0.1"}\n');
      const configuredPath: string = packagePath.replace(
        `${path.sep}packages${path.sep}`,
        `${path.sep}Packages${path.sep}`
      );
      const windowsConfiguration: RushConfiguration = {
        ...configuration,
        projects: [{ projectFolder: path.dirname(configuredPath) }]
      } as unknown as RushConfiguration;
      const windowsGit: Git = new Git(windowsConfiguration);
      const changes: IGeneratedVersionChanges = await PublishGit.getGeneratedChangesAsync(
        windowsGit,
        windowsConfiguration,
        new Set([configuredPath])
      );

      expect(changes.packageChanges).toEqual([path.relative(root, packagePath).split(path.sep).join('/')]);
      await expect(
        PublishGit.assertCleanVersionInputsAsync(windowsGit, windowsConfiguration)
      ).rejects.toThrow('pre-existing edits');
    }
  );

  it('cleans inherited hook environment for status and staging', async () => {
    await fs.writeFile(packagePath, '{"version":"1.0.1"}\n');
    const previousDir: string | undefined = process.env.GIT_DIR;
    const previousWorkTree: string | undefined = process.env.GIT_WORK_TREE;
    const capture: jest.SpyInstance = jest.spyOn(Utilities, 'executeCommandAndCaptureOutputAsync');
    const spawn: jest.SpyInstance = jest.spyOn(Executable, 'spawn');
    process.env.GIT_DIR = path.join(root, '.git');
    process.env.GIT_WORK_TREE = root;
    try {
      const changes: IGeneratedVersionChanges = await PublishGit.getGeneratedChangesAsync(
        git,
        configuration,
        new Set([packagePath])
      );
      await new PublishGit(git, 'main').addFilesAsync(changes.packageChanges, changes.gitRoot);

      expect(changes.packageChanges).toEqual([path.relative(root, packagePath).split(path.sep).join('/')]);
      const statusOptions: IExecuteCommandOptions = capture.mock.calls.find(
        ([options]) => options.args[0] === 'status'
      )![0];
      expect(statusOptions.keepEnvironment).toBeUndefined();
      expect(statusOptions.environment).not.toHaveProperty('GIT_DIR');
      expect(statusOptions.environment).not.toHaveProperty('GIT_WORK_TREE');
      const stageOptions: IExecutableSpawnOptions = spawn.mock.calls.find(
        ([, args]) => args[0] === 'add'
      )![2];
      expect(stageOptions.environment).not.toHaveProperty('GIT_DIR');
      expect(stageOptions.environment).not.toHaveProperty('GIT_WORK_TREE');
    } finally {
      if (previousDir === undefined) {
        delete process.env.GIT_DIR;
      } else {
        process.env.GIT_DIR = previousDir;
      }
      if (previousWorkTree === undefined) {
        delete process.env.GIT_WORK_TREE;
      } else {
        process.env.GIT_WORK_TREE = previousWorkTree;
      }
      capture.mockRestore();
      spawn.mockRestore();
    }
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

  it('permits project source nested inside a guarded config folder while guarding release inputs', async () => {
    const projectFolder: string = `${configuration.commonRushConfigFolder}/tool`;
    const source: string = `${projectFolder}/src/index.ts`;
    const nestedConfiguration: RushConfiguration = {
      ...configuration,
      projects: [...configuration.projects, { projectFolder }]
    } as unknown as RushConfiguration;
    await fs.mkdir(path.dirname(source), { recursive: true });
    await fs.writeFile(source, 'export {};\n');

    await expect(
      PublishGit.assertCleanVersionInputsAsync(new Git(nestedConfiguration), nestedConfiguration)
    ).resolves.toBeUndefined();
    await fs.writeFile(`${projectFolder}/package.json`, '{"name":"tool"}\n');
    await expect(
      PublishGit.assertCleanVersionInputsAsync(new Git(nestedConfiguration), nestedConfiguration)
    ).rejects.toThrow('pre-existing edits');
  });

  it('uses the innermost config folder when exempting nested project source', async () => {
    const projectFolder: string = `${configuration.commonRushConfigFolder}/tool`;
    const configFolder: string = `${projectFolder}/config`;
    const innerProjectFolder: string = `${configFolder}/inner`;
    const nestedConfiguration: RushConfiguration = {
      ...configuration,
      projects: [...configuration.projects, { projectFolder }, { projectFolder: innerProjectFolder }],
      subspaces: [
        {
          getSubspaceConfigFolderPath: () => configFolder,
          getSubspacePnpmPatchesFolderPath: () => `${configFolder}/pnpm-patches`,
          getCommittedShrinkwrapFilePath: () => `${configFolder}/pnpm-lock.yaml`,
          getRepoStateFilePath: () => `${configFolder}/repo-state.json`,
          getPnpmConfigFilePath: () => `${configFolder}/pnpm-config.json`,
          getCommonVersionsFilePath: () => `${configFolder}/common-versions.json`,
          getPnpmfilePath: () => `${configFolder}/.pnpmfile.cjs`
        }
      ]
    } as unknown as RushConfiguration;
    const status = (filePath: string): IUntrackedGitStatusEntry => ({
      kind: 'untracked',
      path: path.relative(root, filePath).split(path.sep).join('/')
    });
    const statusSpy = jest
      .spyOn(git, 'getGitStatusAsync')
      .mockResolvedValue([
        status(`${projectFolder}/src/index.ts`),
        status(`${innerProjectFolder}/src/index.ts`)
      ]);
    try {
      await expect(
        PublishGit.assertCleanVersionInputsAsync(git, nestedConfiguration)
      ).resolves.toBeUndefined();
      statusSpy.mockResolvedValue([status(`${configFolder}/extra.json`)]);
      await expect(PublishGit.assertCleanVersionInputsAsync(git, nestedConfiguration)).rejects.toThrow(
        'pre-existing edits'
      );
    } finally {
      statusSpy.mockRestore();
    }
  });

  it.each(['rush', 'project'])(
    'selects created and deleted release files through a %s symlink',
    async (kind) => {
      const alias: string = `${root}/alias`;
      const target: string = kind === 'rush' ? configuration.rushJsonFolder : path.dirname(packagePath);
      await fs.symlink(target, alias, process.platform === 'win32' ? 'junction' : 'dir');
      const remap = (filePath: string): string =>
        `${alias}/${path.relative(target, filePath).split(path.sep).join('/')}`;
      const linkedConfiguration: RushConfiguration = {
        ...configuration,
        ...(kind === 'rush'
          ? {
              rushJsonFolder: alias,
              rushJsonFile: remap(configuration.rushJsonFile),
              versionPolicyConfigurationFilePath: remap(configuration.versionPolicyConfigurationFilePath),
              commonRushConfigFolder: remap(configuration.commonRushConfigFolder),
              changesFolder: remap(configuration.changesFolder)
            }
          : {}),
        projects: [{ projectFolder: remap(path.dirname(packagePath)) }]
      } as unknown as RushConfiguration;
      const manifest: string = remap(packagePath);
      const newChange: string = `${linkedConfiguration.changesFolder}/new/deep/change.json`;
      await fs.writeFile(manifest, '{"version":"1.0.1"}\n');
      await fs.unlink(changePath);
      await fs.mkdir(path.dirname(newChange), { recursive: true });
      await fs.writeFile(newChange, '{}\n');
      const deletedChange: string = kind === 'rush' ? remap(changePath) : changePath;
      const linkedGit: Git = new Git(linkedConfiguration);
      const changes: IGeneratedVersionChanges = await PublishGit.getGeneratedChangesAsync(
        linkedGit,
        linkedConfiguration,
        new Set([manifest, newChange, deletedChange])
      );

      expect(changes.packageChanges.sort()).toEqual(
        [
          path.relative(root, packagePath).split(path.sep).join('/'),
          path.relative(root, changePath).split(path.sep).join('/'),
          `${path.relative(root, configuration.changesFolder).split(path.sep).join('/')}/new/deep/change.json`
        ].sort()
      );
      await expect(PublishGit.assertCleanVersionInputsAsync(linkedGit, linkedConfiguration)).rejects.toThrow(
        'pre-existing edits'
      );
    }
  );

  it.each(['dirty', 'all'])('rejects clean and dirty submodule inputs despite ignore=%s', async (ignore) => {
    const projectFolder: string = path.dirname(packagePath);
    runGit('rm', '--cached', '-r', '--', projectFolder);
    runGit('-C', projectFolder, 'init', '--initial-branch', 'main');
    runGit('-C', projectFolder, 'add', '.');
    runGit('-C', projectFolder, 'commit', '-m', 'Module files');
    runGit('add', '--', projectFolder);
    runGit('commit', '-m', 'Register module');
    const modulePath: string = path.relative(root, projectFolder).split(path.sep).join('/');
    await fs.writeFile(
      `${root}/.gitmodules`,
      `[submodule "release"]\n\tpath = ${modulePath}\n\tignore = ${ignore}\n`
    );
    runGit('add', '.gitmodules');
    runGit('commit', '-m', 'Submodule ignore');
    await expect(PublishGit.assertCleanVersionInputsAsync(git, configuration)).rejects.toThrow(
      'Git submodule'
    );
    expect(await fs.readFile(packagePath, 'utf8')).toBe('{}\n');
    await fs.writeFile(packagePath, '{"version":"1.0.1"}\n');

    await expect(PublishGit.assertCleanVersionInputsAsync(git, configuration)).rejects.toThrow(
      'Git submodule'
    );
    await expect(
      PublishGit.getGeneratedChangesAsync(git, configuration, new Set([packagePath]))
    ).rejects.toThrow('Git submodule');
  });

  it.each([
    { kind: 'changes', nested: false },
    { kind: 'patches', nested: false },
    { kind: 'changes', nested: true },
    { kind: 'patches', nested: true }
  ])('rejects a clean submodule in the $kind input directory (nested=$nested)', async ({ kind, nested }) => {
    const parentFolder: string =
      kind === 'changes'
        ? configuration.changesFolder
        : `${configuration.rushJsonFolder}/common/pnpm-patches`;
    const folder: string = nested ? `${parentFolder}/nested` : parentFolder;
    await fs.mkdir(folder, { recursive: true });
    await fs.writeFile(`${folder}/input.txt`, 'before\n');
    runGit('add', '.');
    runGit('commit', '-m', 'Release input');
    runGit('rm', '--cached', '-r', '--', folder);
    runGit('-C', folder, 'init', '--initial-branch', 'main');
    runGit('-C', folder, 'add', '.');
    runGit('-C', folder, 'commit', '-m', 'Input module');
    runGit('add', '--', folder);
    runGit('commit', '-m', 'Register input module');
    const moduleConfiguration: RushConfiguration = {
      ...configuration,
      subspaces: [
        {
          getSubspaceConfigFolderPath: () => configuration.commonRushConfigFolder,
          getSubspacePnpmPatchesFolderPath: () => `${configuration.rushJsonFolder}/common/pnpm-patches`,
          getCommittedShrinkwrapFilePath: () => `${configuration.commonRushConfigFolder}/pnpm-lock.yaml`,
          getRepoStateFilePath: () => `${configuration.commonRushConfigFolder}/repo-state.json`,
          getPnpmConfigFilePath: () => `${configuration.commonRushConfigFolder}/pnpm-config.json`,
          getCommonVersionsFilePath: () => `${configuration.commonRushConfigFolder}/common-versions.json`,
          getPnpmfilePath: () => `${configuration.commonRushConfigFolder}/.pnpmfile.cjs`
        }
      ]
    } as unknown as RushConfiguration;
    await expect(
      PublishGit.assertCleanVersionInputsAsync(new Git(moduleConfiguration), moduleConfiguration)
    ).rejects.toThrow('Git submodule');
    expect(await fs.readFile(`${folder}/input.txt`, 'utf8')).toBe('before\n');
  });

  it('rejects a clean submodule containing only a linked manifest target before writes', async () => {
    const folder: string = `${root}/release-targets`;
    const target: string = `${folder}/manifest.json`;
    await fs.mkdir(folder);
    await fs.writeFile(target, '{}\n');
    runGit('-C', folder, 'init', '--initial-branch', 'main');
    runGit('-C', folder, 'add', '.');
    runGit('-C', folder, 'commit', '-m', 'Manifest target');
    await fs.unlink(packagePath);
    await fs.symlink(target, packagePath);
    runGit('add', '.');
    runGit('commit', '-m', 'Linked release target module');
    expect(runGit('status', '--porcelain')).toBe('');

    await expect(PublishGit.assertCleanVersionInputsAsync(git, configuration)).rejects.toThrow(
      'Git submodule'
    );
    expect(await fs.readFile(target, 'utf8')).toBe('{}\n');
  });

  it('rejects a dangling changelog link rather than treating it as a new output', async () => {
    const { markdownFilePath } = ChangelogGenerator.getChangelogPaths(path.dirname(packagePath));
    const target: string = `${root}/../${path.basename(root)}-missing.md`;
    await fs.symlink(target, markdownFilePath);
    runGit('add', '.');
    runGit('commit', '-m', 'Dangling changelog link');

    await expect(PublishGit.assertCleanVersionInputsAsync(git, configuration)).rejects.toThrow(
      'dangling release link'
    );
    await expect(fs.access(target)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('rejects chained manifest links, including retargeted intermediate entries', async () => {
    const intermediate: string = `${root}/manifest-link.json`;
    const oldTarget: string = `${root}/old.json`;
    const newTarget: string = `${root}/new.json`;
    await fs.writeFile(oldTarget, '{}\n');
    await fs.writeFile(newTarget, '{}\n');
    await fs.symlink(oldTarget, intermediate);
    await fs.unlink(packagePath);
    await fs.symlink(intermediate, packagePath);
    runGit('add', '.');
    runGit('commit', '-m', 'Chained manifest link');

    await expect(PublishGit.assertCleanVersionInputsAsync(git, configuration)).rejects.toThrow(
      'chained release link'
    );
    await fs.unlink(intermediate);
    await fs.symlink(newTarget, intermediate);
    await expect(PublishGit.assertCleanVersionInputsAsync(git, configuration)).rejects.toThrow(
      'chained release link'
    );
    expect(await fs.readFile(oldTarget, 'utf8')).toBe('{}\n');
    expect(await fs.readFile(newTarget, 'utf8')).toBe('{}\n');
  });

  it.each(['change', 'subspaces'])('guards the target of a linked %s input', async (kind) => {
    const target: string = `${root}/linked-input.json`;
    const link: string =
      kind === 'change' ? changePath : `${configuration.commonRushConfigFolder}/subspaces.json`;
    await fs.mkdir(path.dirname(link), { recursive: true });
    if (kind === 'change') {
      await fs.unlink(changePath);
    }

    await fs.writeFile(target, '{}\n');
    await fs.symlink(target, link);
    runGit('add', '.');
    runGit('commit', '-m', 'Linked release input');
    await fs.writeFile(target, '{"modified":true}\n');

    await expect(PublishGit.assertCleanVersionInputsAsync(git, configuration)).rejects.toThrow(
      'pre-existing edits'
    );
  });

  it('guards directory links in a release file link target path', async () => {
    const oldFolder: string = `${root}/old-manifests`;
    const newFolder: string = `${root}/new-manifests`;
    const alias: string = `${root}/manifest-directory`;
    for (const folder of [oldFolder, newFolder]) {
      await fs.mkdir(folder);
      await fs.writeFile(`${folder}/manifest.json`, '{}\n');
    }

    await fs.symlink(oldFolder, alias, process.platform === 'win32' ? 'junction' : 'dir');
    await fs.unlink(packagePath);
    await fs.symlink(`${alias}/manifest.json`, packagePath);
    runGit('add', '.');
    runGit('commit', '-m', 'Manifest target directory link');
    await expect(PublishGit.assertCleanVersionInputsAsync(git, configuration)).resolves.toBeUndefined();
    await fs.unlink(alias);
    await fs.symlink(newFolder, alias, process.platform === 'win32' ? 'junction' : 'dir');

    await expect(PublishGit.assertCleanVersionInputsAsync(git, configuration)).rejects.toThrow(
      'pre-existing edits'
    );
    expect(await fs.readFile(`${newFolder}/manifest.json`, 'utf8')).toBe('{}\n');
  });

  it('rejects change requests discovered through an external directory link', async () => {
    const outside: string = await fs.mkdtemp(`${os.tmpdir()}/rush-outside-changes-`);
    try {
      const target: string = `${outside}/change.json`;
      await fs.writeFile(target, '{}\n');
      await fs.symlink(
        outside,
        `${configuration.changesFolder}/linked`,
        process.platform === 'win32' ? 'junction' : 'dir'
      );
      runGit('add', '.');
      runGit('commit', '-m', 'External change directory link');

      await expect(PublishGit.assertCleanVersionInputsAsync(git, configuration)).rejects.toThrow(
        'outside the Git worktree'
      );
      expect(await fs.readFile(target, 'utf8')).toBe('{}\n');
    } finally {
      await fs.rm(outside, { recursive: true, force: true });
    }
  });

  it.each(['project', 'parent'])(
    'rejects a retargeted tracked %s directory link before writes',
    async (kind) => {
      const projectFolder: string = path.dirname(packagePath);
      const originalTarget: string = kind === 'project' ? projectFolder : path.dirname(projectFolder);
      const alias: string = `${root}/release-link`;
      const replacement: string = `${root}/replacement`;
      const relativeProject: string = kind === 'project' ? '' : `/${path.basename(projectFolder)}`;
      await fs.mkdir(`${replacement}${relativeProject}`, { recursive: true });
      await fs.writeFile(`${replacement}${relativeProject}/package.json`, '{}\n');
      await fs.symlink(originalTarget, alias, 'dir');
      runGit('add', '.');
      runGit('commit', '-m', 'Release directory link');
      const linked: RushConfiguration = {
        ...configuration,
        projects: [{ projectFolder: `${alias}${relativeProject}` }]
      } as unknown as RushConfiguration;
      await expect(
        PublishGit.assertCleanVersionInputsAsync(new Git(linked), linked)
      ).resolves.toBeUndefined();
      await fs.unlink(alias);
      await fs.symlink(replacement, alias, 'dir');
      await expect(PublishGit.assertCleanVersionInputsAsync(new Git(linked), linked)).rejects.toThrow(
        'pre-existing edits'
      );
      expect(await fs.readFile(`${replacement}${relativeProject}/package.json`, 'utf8')).toBe('{}\n');
    }
  );

  it.each(['manifest', 'policy', 'project'])(
    'rejects a release %s resolving outside the worktree before writes',
    async (kind) => {
      const outside: string = await fs.mkdtemp(`${os.tmpdir()}/rush-outside-release-`);
      try {
        await fs.writeFile(`${outside}/package.json`, '{}\n');
        let external: RushConfiguration = configuration;
        if (kind === 'project') {
          const alias: string = `${root}/outside-project`;
          await fs.symlink(outside, alias, process.platform === 'win32' ? 'junction' : 'dir');
          external = {
            ...configuration,
            projects: [{ projectFolder: alias }]
          } as unknown as RushConfiguration;
        } else {
          const filePath: string =
            kind === 'manifest' ? packagePath : configuration.versionPolicyConfigurationFilePath;
          await fs.mkdir(path.dirname(filePath), { recursive: true });
          if (kind === 'manifest') {
            await fs.unlink(filePath);
          }
          await fs.symlink(`${outside}/package.json`, filePath);
        }
        await expect(PublishGit.assertCleanVersionInputsAsync(new Git(external), external)).rejects.toThrow(
          'outside the Git worktree'
        );
        expect(await fs.readFile(`${outside}/package.json`, 'utf8')).toBe('{}\n');
      } finally {
        await fs.rm(outside, { recursive: true, force: true });
      }
    }
  );

  (process.platform === 'win32' ? it.skip : it)(
    'keeps literal POSIX backslashes distinct from separators',
    async () => {
      const unrelatedPath: string = `${path.dirname(packagePath)}\\package.json`;
      await fs.writeFile(unrelatedPath, '{}\n');
      const changes: IGeneratedVersionChanges = await PublishGit.getGeneratedChangesAsync(
        git,
        configuration,
        new Set([packagePath])
      );
      expect(changes.packageChanges).toEqual([]);
      await expect(PublishGit.assertCleanVersionInputsAsync(git, configuration)).resolves.toBeUndefined();
    }
  );

  it('does not select an unowned file symlink to an updated manifest', async () => {
    await fs.writeFile(packagePath, '{"version":"1.0.1"}\n');
    await fs.symlink(packagePath, `${root}/unowned.json`);
    const changes: IGeneratedVersionChanges = await PublishGit.getGeneratedChangesAsync(
      git,
      configuration,
      new Set([packagePath])
    );
    expect(changes.packageChanges).toEqual([path.relative(root, packagePath).split(path.sep).join('/')]);
  });

  it('selects targets of owned manifest, changelog and policy links without selecting unowned aliases', async () => {
    const { markdownFilePath } = ChangelogGenerator.getChangelogPaths(path.dirname(packagePath));
    const policyPath: string = configuration.versionPolicyConfigurationFilePath;
    const links: string[] = [packagePath, markdownFilePath, policyPath];
    const targets: string[] = ['manifest', 'changelog', 'policy'].map((name) => `${root}/${name}.txt`);
    await fs.mkdir(path.dirname(policyPath), { recursive: true });
    await fs.unlink(packagePath);
    for (let index: number = 0; index < links.length; index++) {
      await fs.writeFile(targets[index], 'before\n');
      await fs.symlink(targets[index], links[index]);
    }
    runGit('add', '.');
    runGit('commit', '-m', 'Owned links');
    for (const link of links) {
      await fs.writeFile(link, 'after\n');
    }
    await fs.symlink(targets[0], `${root}/unowned-alias.json`);
    const changes: IGeneratedVersionChanges = await PublishGit.getGeneratedChangesAsync(
      git,
      configuration,
      new Set(links),
      new Set([markdownFilePath])
    );

    expect(changes.packageChanges.sort()).toEqual(['manifest.txt', 'policy.txt']);
    expect(changes.changelogChanges).toEqual(['changelog.txt']);
    await new PublishGit(git, 'main').addFilesAsync(
      [...changes.packageChanges, ...changes.changelogChanges],
      changes.gitRoot
    );
    expect(runGit('diff', '--cached', '--name-only').split('\n').sort()).toEqual([
      'changelog.txt',
      'manifest.txt',
      'policy.txt'
    ]);
  });

  it('guards both a symlinked policy target and an unstaged config symlink retarget', async () => {
    const policyTarget: string = `${root}/policy.json`;
    const npmrcTarget: string = `${root}/npmrc.txt`;
    await fs.mkdir(configuration.commonRushConfigFolder, { recursive: true });
    await fs.writeFile(policyTarget, '[]\n');
    await fs.writeFile(npmrcTarget, 'before\n');
    await fs.symlink(policyTarget, configuration.versionPolicyConfigurationFilePath);
    const npmrcPath: string = `${configuration.commonRushConfigFolder}/.npmrc`;
    await fs.symlink(npmrcTarget, npmrcPath);
    runGit('add', '.');
    runGit('commit', '-m', 'Config links');
    await fs.writeFile(policyTarget, '[{}]\n');
    await expect(PublishGit.assertCleanVersionInputsAsync(git, configuration)).rejects.toThrow(
      'pre-existing edits'
    );
    await fs.writeFile(policyTarget, '[]\n');
    await fs.unlink(npmrcPath);
    await fs.symlink(policyTarget, npmrcPath);
    await expect(PublishGit.assertCleanVersionInputsAsync(git, configuration)).rejects.toThrow(
      'pre-existing edits'
    );
  });

  it.each([
    '.npmrc',
    'pnpm-config.json',
    'variants/release/common-versions.json',
    'variants/release/.pnpmfile.cjs'
  ])(
    'guards actual %s inputs when a project occupies its subspace config folder',
    async (relativePath: string) => {
      const configFolder: string = `${configuration.rushJsonFolder}/common/config/subspaces/example`;
      const configFile: string = `${configFolder}/${relativePath}`;
      await fs.mkdir(path.dirname(configFile), { recursive: true });
      await fs.writeFile(configFile, '{}\n');
      const overlapping: RushConfiguration = {
        ...configuration,
        projects: [...configuration.projects, { projectFolder: configFolder }],
        subspaces: [
          {
            getSubspaceConfigFolderPath: () => configFolder,
            getSubspacePnpmPatchesFolderPath: () => `${configFolder}/pnpm-patches`,
            getCommittedShrinkwrapFilePath: () => `${configFolder}/variants/release/pnpm-lock.yaml`,
            getRepoStateFilePath: () => `${configFolder}/repo-state.json`,
            getPnpmConfigFilePath: () => `${configFolder}/pnpm-config.json`,
            getCommonVersionsFilePath: () => `${configFolder}/variants/release/common-versions.json`,
            getPnpmfilePath: () => `${configFolder}/variants/release/.pnpmfile.cjs`
          }
        ]
      } as unknown as RushConfiguration;
      await expect(
        PublishGit.assertCleanVersionInputsAsync(new Git(overlapping), overlapping, 'release')
      ).rejects.toThrow('pre-existing edits');
    }
  );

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
});
