// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import * as tar from 'tar';

import type { RushConfiguration } from '../../api/RushConfiguration';
import type { RushConfigurationProject } from '../../api/RushConfigurationProject';
import type { Subspace } from '../../api/Subspace';
import { TempProjectHelper } from '../TempProjectHelper';

describe(TempProjectHelper.name, () => {
  let tempFolder: string;

  beforeEach(() => {
    tempFolder = fs.mkdtempSync(path.join(os.tmpdir(), 'rush-temp-project-helper-'));
  });

  afterEach(() => {
    fs.rmSync(tempFolder, { recursive: true, force: true });
  });

  function createTarball(noChmodFieldInTarHeaderNormalization: boolean): {
    path: string;
    mode: number | undefined;
    content: string;
  }[] {
    const rushConfiguration: RushConfiguration = {
      experimentsConfiguration: { configuration: { noChmodFieldInTarHeaderNormalization } }
    } as unknown as RushConfiguration;
    const subspace: Subspace = {
      getSubspaceTempFolderPath: () => tempFolder
    } as unknown as Subspace;
    const project: RushConfigurationProject = {
      unscopedTempProjectName: 'example'
    } as unknown as RushConfigurationProject;

    const helper: TempProjectHelper = new TempProjectHelper(rushConfiguration, subspace);
    const projectFolder: string = helper.getTempProjectFolder(project);
    fs.mkdirSync(projectFolder, { recursive: true });
    const packageJsonPath: string = path.join(projectFolder, 'package.json');
    fs.writeFileSync(packageJsonPath, '{"name":"@rush-temp/example","version":"0.0.0"}');
    // Windows does not support every POSIX mode, but tar reports 0o644 on every platform
    fs.chmodSync(packageJsonPath, 0o644);

    helper.createTempProjectTarball(project);

    const entries: { path: string; mode: number | undefined; content: string }[] = [];
    tar.listSync({
      file: helper.getTarballFilePath(project),
      onEntry: (entry) => {
        entries.push({ path: entry.path, mode: entry.mode, content: entry.text() });
      }
    });
    return entries;
  }

  it('creates a tarball with a normalized package.json mode', () => {
    expect(createTarball(false)).toEqual([
      {
        path: 'package/package.json',
        mode: 0o755,
        content: '{"name":"@rush-temp/example","version":"0.0.0"}'
      }
    ]);
  });

  it('keeps the file mode when noChmodFieldInTarHeaderNormalization is enabled', () => {
    expect(createTarball(true)).toEqual([
      {
        path: 'package/package.json',
        mode: 0o644,
        content: '{"name":"@rush-temp/example","version":"0.0.0"}'
      }
    ]);
  });
});
