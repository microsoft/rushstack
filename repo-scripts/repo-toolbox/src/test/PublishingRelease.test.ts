// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { execFileSync, spawnSync, type SpawnSyncReturns } from 'node:child_process';

import { FileSystem, JsonFile } from '@rushstack/node-core-library';

interface IFixture {
  folder: string;
  sourceSha: string;
  git: (...args: string[]) => string;
  run: (...args: string[]) => SpawnSyncReturns<string>;
}

describe('Publishing release preparation', () => {
  const scriptPath: string = path.resolve(__dirname, '../../../../common/scripts/publish-release.js');
  const cohortScriptPath: string = path.resolve(__dirname, '../../../../common/scripts/publish-cohort.js');
  const folders: string[] = [];

  function createFixture(): IFixture {
    const folder: string = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'rush-release-')));
    folders.push(folder);
    const save = (relativePath: string, value: object): void => {
      JsonFile.save(value, path.join(folder, relativePath), { ensureFolderExists: true });
    };
    const projects: object[] = [
      { name: 'package-a', path: 'packages/package-a', shouldPublish: true, subspaceName: 'default' },
      {
        name: '@microsoft/rush-lib',
        path: 'libraries/rush-lib',
        versionPolicyName: 'rush',
        subspaceName: 'default'
      },
      { name: 'consumer', path: 'build-tests/consumer', subspaceName: 'build-tests-subspace' }
    ];
    FileSystem.writeFile(
      path.join(folder, 'common/scripts/install-run-rush.js'),
      `process.stdout.write(${JSON.stringify(JSON.stringify({ projects }))});\n`,
      { ensureFolderExists: true }
    );
    FileSystem.writeFile(path.join(folder, '.gitignore'), 'artifacts/\n');
    save('packages/package-a/package.json', { name: 'package-a', version: '1.0.0' });
    save('libraries/rush-lib/package.json', {
      name: '@microsoft/rush-lib',
      version: '1.0.0',
      dependencies: { existing: '1.0.0' },
      publishOnlyDependencies: { '@rushstack/rush-http-build-cache-plugin': 'workspace:*' }
    });
    save('build-tests/consumer/package.json', { name: 'consumer', version: '0.0.0', private: true });
    for (const subspace of ['default', 'build-tests-subspace']) {
      save(`common/config/subspaces/${subspace}/repo-state.json`, { hash: 'before' });
      FileSystem.writeFile(
        path.join(folder, `common/config/subspaces/${subspace}/pnpm-lock.yaml`),
        "lockfileVersion: '9.0'\n"
      );
    }
    FileSystem.writeFile(path.join(folder, 'packages/package-a/index.js'), 'module.exports = 1;\n');
    save('common/changes/package-a/none.json', {
      packageName: 'package-a',
      changes: [{ packageName: 'package-a', type: 'none', comment: '' }]
    });
    const git = (...args: string[]): string =>
      execFileSync('git', args, { cwd: folder, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] });
    git('init', '--initial-branch=main');
    git('config', 'user.name', 'Release fixture');
    git('config', 'user.email', 'fixture@example.com');
    git('config', 'core.hooksPath', '.git/no-hooks');
    git('add', '.');
    git('commit', '--message', 'Initial source');
    const sourceSha: string = git('rev-parse', 'HEAD').trim();
    return {
      folder,
      sourceSha,
      git,
      run: (...args) =>
        spawnSync(process.execPath, [scriptPath, ...args, '--repo-path', folder], {
          encoding: 'utf8',
          env: { ...process.env, BUILD_BUILDID: '' }
        })
    };
  }

  function runSuccessfully(fixture: IFixture, ...args: string[]): string {
    const result: SpawnSyncReturns<string> = fixture.run(...args);
    if (result.status !== 0) throw new Error(result.stdout + result.stderr);
    return result.stdout;
  }

  afterEach(() => {
    for (const folder of folders.splice(0)) FileSystem.deleteFolder(folder);
  });

  it.each([10, 12])(
    'commits both subspaces before recording artifact identity for bump pipeline %s',
    (definition) => {
      const fixture: IFixture = createFixture();
      JsonFile.save(
        { name: 'package-a', version: '1.0.1' },
        path.join(fixture.folder, 'packages/package-a/package.json')
      );
      for (const subspace of ['default', 'build-tests-subspace']) {
        JsonFile.save(
          { hash: 'after' },
          path.join(fixture.folder, `common/config/subspaces/${subspace}/repo-state.json`)
        );
      }

      const output: string = runSuccessfully(
        fixture,
        'commit-version-bumps',
        '--source-commit',
        fixture.sourceSha
      );
      const releaseSha: string = fixture.git('rev-parse', 'HEAD').trim();
      expect(releaseSha).not.toBe(fixture.sourceSha);
      expect(output).toContain(`variable=ReleaseCommitSha]${releaseSha}`);
      expect(fixture.git('diff', '--name-only', fixture.sourceSha, releaseSha)).toContain(
        'common/config/subspaces/build-tests-subspace/repo-state.json'
      );
      expect(fixture.git('diff', '--name-only', fixture.sourceSha, releaseSha)).toContain(
        'common/config/subspaces/default/repo-state.json'
      );
      runSuccessfully(fixture, 'verify-release-tree', '--commit-sha', releaseSha);

      const metadataPath: string = path.join(fixture.folder, 'artifacts/metadata/artifact-metadata.json');
      const identity: string[] = [
        '--commit-sha',
        releaseSha,
        '--metadata-path',
        metadataPath,
        '--pipeline-run-id',
        '12345',
        '--pipeline-definition-id',
        String(definition),
        '--pipeline-project',
        'GitHubProjects'
      ];
      runSuccessfully(fixture, 'record-artifact-metadata', ...identity, '--source-commit', fixture.sourceSha);
      const metadata: Record<string, string> = JsonFile.load(metadataPath);
      expect(metadata.sourceCommitSha).toBe(fixture.sourceSha);
      expect(metadata.releaseCommitSha).toBe(releaseSha);
      runSuccessfully(fixture, 'verify-artifact-metadata', ...identity);

      for (const [option, value] of [
        ['--commit-sha', fixture.sourceSha],
        ['--pipeline-run-id', '99999'],
        ['--pipeline-definition-id', definition === 10 ? '12' : '10']
      ]) {
        const wrong: string[] = [...identity];
        wrong[wrong.indexOf(option) + 1] = value;
        const result: SpawnSyncReturns<string> = fixture.run('verify-artifact-metadata', ...wrong);
        expect(result.status).not.toBe(0);
        expect(result.stderr).toContain('mismatch');
      }
    }
  );

  it('keeps no-op and cleanup-only runs distinct after finalizing twice', () => {
    const fixture: IFixture = createFixture();
    expect(runSuccessfully(fixture, 'commit-version-bumps', '--source-commit', fixture.sourceSha)).toContain(
      'variable=HasChanges]false'
    );
    expect(fixture.git('rev-parse', 'HEAD').trim()).toBe(fixture.sourceSha);
    FileSystem.deleteFile(path.join(fixture.folder, 'common/changes/package-a/none.json'));

    expect(runSuccessfully(fixture, 'commit-version-bumps', '--source-commit', fixture.sourceSha)).toContain(
      'variable=HasChanges]true'
    );
    const releaseSha: string = fixture.git('rev-parse', 'HEAD').trim();
    expect(runSuccessfully(fixture, 'commit-version-bumps', '--source-commit', fixture.sourceSha)).toContain(
      'variable=HasChanges]true'
    );
    expect(fixture.git('rev-parse', 'HEAD').trim()).toBe(releaseSha);
    expect(JsonFile.load(path.join(fixture.folder, 'packages/package-a/package.json')).version).toBe('1.0.0');
  });

  it('refuses to stage source edits along with version metadata', () => {
    const fixture: IFixture = createFixture();
    JsonFile.save(
      { name: 'package-a', version: '1.0.1' },
      path.join(fixture.folder, 'packages/package-a/package.json')
    );
    FileSystem.writeFile(path.join(fixture.folder, 'packages/package-a/index.js'), 'module.exports = 2;\n');

    const result: SpawnSyncReturns<string> = fixture.run(
      'commit-version-bumps',
      '--source-commit',
      fixture.sourceSha
    );

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('unexpected release changes');
    expect(fixture.git('rev-parse', 'HEAD').trim()).toBe(fixture.sourceSha);
    expect(fixture.git('diff', '--cached', '--name-only')).toBe('');
  });

  it('rejects source or commit changes after finalization', () => {
    const fixture: IFixture = createFixture();
    FileSystem.writeFile(path.join(fixture.folder, 'packages/package-a/index.js'), 'module.exports = 2;\n');
    expect(fixture.run('verify-release-tree', '--commit-sha', fixture.sourceSha).status).not.toBe(0);
    fixture.git('add', '.');
    fixture.git('commit', '--message', 'Unexpected post-build commit');
    const result: SpawnSyncReturns<string> = fixture.run(
      'verify-release-tree',
      '--commit-sha',
      fixture.sourceSha
    );
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('commit changed after finalization');
  });

  it('allows only the existing rush-lib packaging transformation after building', () => {
    const fixture: IFixture = createFixture();
    const filePath: string = path.join(fixture.folder, 'libraries/rush-lib/package.json');
    const manifest: {
      version: string;
      dependencies: Record<string, string>;
      publishOnlyDependencies?: object;
    } = JsonFile.load(filePath);
    delete manifest.publishOnlyDependencies;
    for (const plugin of ['amazon-s3', 'azure-storage', 'http']) {
      manifest.dependencies[`@rushstack/rush-${plugin}-build-cache-plugin`] = manifest.version;
    }
    JsonFile.save(manifest, filePath);

    runSuccessfully(fixture, 'verify-release-tree', '--commit-sha', fixture.sourceSha, '--allow-packaging');
    expect(fixture.run('verify-release-tree', '--commit-sha', fixture.sourceSha).status).not.toBe(0);
    manifest.dependencies.existing = '2.0.0';
    JsonFile.save(manifest, filePath);
    expect(
      fixture.run('verify-release-tree', '--commit-sha', fixture.sourceSha, '--allow-packaging').status
    ).not.toBe(0);
  });

  it('restores only unconsumed cohort changes without undoing versions', () => {
    const fixture: IFixture = createFixture();
    const changePath: string = path.join(fixture.folder, 'common/changes/mixed.json');
    JsonFile.save(
      {
        packageName: 'package-a',
        changes: [
          { packageName: 'package-a', type: 'patch', comment: 'independent' },
          { packageName: '@microsoft/rush-lib', type: 'patch', comment: 'lockstep' }
        ]
      },
      changePath
    );
    const backupPath: string = path.join(fixture.folder, 'artifacts/excluded');
    execFileSync(
      process.execPath,
      [
        cohortScriptPath,
        'partition-changes',
        '--repo-path',
        fixture.folder,
        '--backup-path',
        backupPath,
        '--cohort',
        'noRush'
      ],
      { stdio: 'pipe' }
    );
    expect(
      JsonFile.load(changePath).changes.map((change: { packageName: string }) => change.packageName)
    ).toEqual(['package-a']);
    FileSystem.deleteFile(changePath);
    JsonFile.save(
      { name: 'package-a', version: '1.0.1' },
      path.join(fixture.folder, 'packages/package-a/package.json')
    );

    execFileSync(
      process.execPath,
      [cohortScriptPath, 'restore-changes', '--repo-path', fixture.folder, '--backup-path', backupPath],
      { stdio: 'pipe' }
    );

    expect(
      JsonFile.load(changePath).changes.map((change: { packageName: string }) => change.packageName)
    ).toEqual(['@microsoft/rush-lib']);
    expect(JsonFile.load(path.join(fixture.folder, 'packages/package-a/package.json')).version).toBe('1.0.1');
  });
});
