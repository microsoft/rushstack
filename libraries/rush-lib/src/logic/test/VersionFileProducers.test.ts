// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import * as fs from 'node:fs';
import * as path from 'node:path';

import { FileSystem, JsonFile } from '@rushstack/node-core-library';
import { StringBufferTerminalProvider, Terminal } from '@rushstack/terminal';

import { ChangeFile } from '../../api/ChangeFile';
import { RushConfiguration } from '../../api/RushConfiguration';
import { BumpType } from '../../api/VersionPolicy';
import { ChangeManager } from '../ChangeManager';
import { ChangelogGenerator } from '../ChangelogGenerator';
import { PrereleaseToken } from '../PrereleaseToken';
import { VersionManager } from '../VersionManager';

describe('Version-file producer tracking', () => {
  const folders: string[] = [];

  afterEach(() => {
    jest.restoreAllMocks();
    for (const folder of folders.splice(0)) {
      FileSystem.deleteFolder(folder);
    }
  });

  function normalizePaths(files: Iterable<string>): Set<string> {
    return new Set([...files].map((filePath) => path.resolve(filePath)));
  }

  function createFixture(publishTool: boolean = true): RushConfiguration {
    const folder: string = fs.realpathSync.native(
      fs.mkdtempSync(path.join(__dirname, 'version-file-producers-'))
    );
    folders.push(folder);
    const save = (relativePath: string, value: object): void => {
      JsonFile.save(value, path.join(folder, relativePath), { ensureFolderExists: true });
    };
    save('rush.json', {
      rushVersion: '5.183.0',
      npmVersion: '3.10.8',
      projectFolderMinDepth: 1,
      projects: [
        {
          packageName: 'tool',
          projectFolder: 'tool',
          shouldPublish: publishTool,
          ...(publishTool ? { versionPolicyName: 'tools' } : {})
        },
        { packageName: 'plugin', projectFolder: 'plugin', shouldPublish: true }
      ]
    });
    save(
      'common/config/rush/version-policies.json',
      publishTool
        ? [
            {
              policyName: 'tools',
              definitionName: 'lockStepVersion',
              version: '1.0.1',
              mainProject: 'tool'
            }
          ]
        : []
    );
    save('tool/package.json', { name: 'tool', version: '1.0.0' });
    save('plugin/package.json', {
      name: 'plugin',
      version: '1.0.0',
      dependencies: { tool: '^1.0.0' }
    });
    return RushConfiguration.loadFromConfigurationFile(path.join(folder, 'rush.json'));
  }

  it.each([
    { operation: 'ensure', apply: true },
    { operation: 'bump', apply: true },
    { operation: 'ensure', apply: false },
    { operation: 'bump', apply: false }
  ])('tracks the correct files for $operation (apply=$apply)', async ({ operation, apply }) => {
    const configuration: RushConfiguration = createFixture();
    const manifests: string[] = configuration.projects.map((project) =>
      path.join(project.projectFolder, 'package.json')
    );
    const changelogs: string[] = configuration.projects.flatMap((project) =>
      Object.values(ChangelogGenerator.getChangelogPaths(project.projectFolder))
    );
    const policyPath: string = configuration.versionPolicyConfigurationFilePath;
    const originals: string[] = [...manifests, policyPath].map((filePath) => FileSystem.readFile(filePath));
    const createdChanges: string[] = [];
    const writeChange: typeof ChangeFile.prototype.writeSync = ChangeFile.prototype.writeSync;
    jest.spyOn(ChangeFile.prototype, 'writeSync').mockImplementation(function (this: ChangeFile) {
      const filePath: string = writeChange.call(this);
      createdChanges.push(filePath);
      return filePath;
    });
    const manager: VersionManager = new VersionManager(
      configuration,
      'fixture@example.com',
      configuration.versionPolicyConfiguration
    );

    if (operation === 'ensure') {
      await manager.ensureAsync('tools', apply);
    } else {
      await manager.bumpAsync(
        new Terminal(new StringBufferTerminalProvider()),
        'tools',
        BumpType.patch,
        undefined,
        apply
      );
    }

    if (apply) {
      expect(createdChanges.length).toBeGreaterThan(0);
      const delegated: string[] = operation === 'bump' ? changelogs : [];
      expect(normalizePaths(manager.updatedFiles)).toEqual(
        normalizePaths([
          ...manifests,
          ...createdChanges,
          ...delegated,
          ...(operation === 'bump' ? [policyPath] : [])
        ])
      );
      expect(normalizePaths(manager.changelogCommitFiles)).toEqual(
        normalizePaths([...createdChanges, ...delegated])
      );
      for (const filePath of delegated) {
        expect(FileSystem.exists(filePath)).toBe(true);
      }
    } else {
      expect(manager.updatedFiles).toEqual(new Set());
      expect(manager.changelogCommitFiles).toEqual(new Set());
      expect(createdChanges).toEqual([]);
      expect([...manifests, policyPath].map((filePath) => FileSystem.readFile(filePath))).toEqual(originals);
      expect(changelogs.some((filePath) => FileSystem.exists(filePath))).toBe(false);
    }
  });

  it.each(['apply', 'prerelease', 'dry-run'])(
    'tracks only deleted change files during %s processing',
    async (mode) => {
      const configuration: RushConfiguration = createFixture(false);
      const changePaths: string[] = ['plugin', 'tool'].map((name) => {
        const filePath: string = path.join(configuration.changesFolder, name, 'change.json');
        JsonFile.save(
          {
            packageName: name,
            changes: [{ packageName: name, type: 'patch', comment: `Update ${name}` }]
          },
          filePath,
          { ensureFolderExists: true }
        );
        return filePath;
      });
      const manager: ChangeManager = new ChangeManager(configuration);
      await manager.loadAsync(mode === 'prerelease' ? new PrereleaseToken('dev') : new PrereleaseToken());
      await manager.applyAsync(mode !== 'dry-run');

      await manager.updateChangelogAsync(
        new Terminal(new StringBufferTerminalProvider()),
        mode !== 'dry-run'
      );
      const updatedFiles: Set<string> = normalizePaths(manager.updatedFiles);
      const changelogCommitFiles: Set<string> = normalizePaths(manager.changelogCommitFiles);

      if (mode === 'apply') {
        expect(FileSystem.exists(changePaths[0])).toBe(false);
        expect(updatedFiles).toContain(path.resolve(changePaths[0]));
        expect(changelogCommitFiles).toContain(path.resolve(changePaths[0]));
        for (const filePath of Object.values(
          ChangelogGenerator.getChangelogPaths(configuration.getProjectByName('plugin')!.projectFolder)
        )) {
          expect(updatedFiles).toContain(path.resolve(filePath));
          expect(changelogCommitFiles).toContain(path.resolve(filePath));
        }
      } else {
        expect(FileSystem.exists(changePaths[0])).toBe(true);
        expect(updatedFiles).not.toContain(path.resolve(changePaths[0]));
        expect(manager.changelogCommitFiles).toEqual(new Set());
        if (mode === 'dry-run') {
          expect(manager.updatedFiles).toEqual(new Set());
        }
      }
      expect(FileSystem.exists(changePaths[1])).toBe(true);
      expect(updatedFiles).not.toContain(path.resolve(changePaths[1]));
      expect(changelogCommitFiles).not.toContain(path.resolve(changePaths[1]));
    }
  );
});
