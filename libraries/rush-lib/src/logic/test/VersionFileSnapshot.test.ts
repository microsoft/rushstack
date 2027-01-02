// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import * as path from 'node:path';

import { FileSystem, JsonFile } from '@rushstack/node-core-library';

import { VersionFileSnapshot } from '../VersionFileSnapshot';
import { ChangelogGenerator } from '../ChangelogGenerator';
import {
  createVersionBumpFixture,
  updateFixturePackage,
  type IVersionBumpFixture
} from '../pnpm/test/PnpmVersionBumpTestRepo';

describe(VersionFileSnapshot.name, () => {
  const folders: string[] = [];

  afterEach(() => {
    for (const folder of folders.splice(0)) {
      FileSystem.deleteFolder(folder);
    }
  });

  it('restores version-owned edits, deletions and new files without restoring unrelated source files', async () => {
    const fixture: IVersionBumpFixture = await createVersionBumpFixture(folders);
    const oldChange: string = path.join(fixture.configuration.changesFolder, 'plugin', 'old.json');
    const newChange: string = path.join(fixture.configuration.changesFolder, 'new folder', 'new.json');
    const manifest: string = path.join(fixture.folder, 'tool', 'package.json');
    const { jsonFilePath, markdownFilePath } = ChangelogGenerator.getChangelogPaths(
      path.join(fixture.folder, 'tool')
    );
    const unrelated: string = path.join(fixture.folder, 'unrelated.ts');
    const contents: string = '{"changes":[]}\n';
    FileSystem.writeFile(oldChange, contents, { ensureFolderExists: true });
    const snapshot: VersionFileSnapshot = await VersionFileSnapshot.createAsync(fixture.configuration);
    updateFixturePackage(fixture, 'tool', (packageJson) => {
      packageJson.version = '1.0.1';
    });
    FileSystem.deleteFile(oldChange);
    FileSystem.writeFile(newChange, '{}\n', { ensureFolderExists: true });
    FileSystem.writeFile(unrelated, 'keep this user edit\n');
    FileSystem.writeFile(jsonFilePath, '{"entries":[]}\n');
    FileSystem.writeFile(markdownFilePath, '# Generated changelog\n');

    await snapshot.restoreAsync(
      [manifest, oldChange, newChange, unrelated, jsonFilePath, markdownFilePath].map((filePath) =>
        filePath.split(path.sep).join('/')
      )
    );

    expect(JsonFile.load(manifest).version).toBe('1.0.0');
    expect(FileSystem.readFile(oldChange)).toBe(contents);
    expect(FileSystem.exists(newChange)).toBe(false);
    expect(FileSystem.readFile(unrelated)).toBe('keep this user edit\n');
    expect(FileSystem.exists(jsonFilePath)).toBe(false);
    expect(FileSystem.exists(markdownFilePath)).toBe(false);
  });
});
