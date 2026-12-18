// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import * as fs from 'node:fs';
import * as path from 'node:path';
import { gunzipSync } from 'node:zlib';

import * as tar from 'tar';

import type { RushConfiguration } from '../../api/RushConfiguration';
import type { RushConfigurationProject } from '../../api/RushConfigurationProject';
import type { Subspace } from '../../api/Subspace';
import { TempProjectHelper } from '../TempProjectHelper';

describe(TempProjectHelper.name, () => {
  it.each([
    { description: 'by default', configuration: {}, expectedMode: 0o755 },
    {
      description: 'with noChmodFieldInTarHeaderNormalization enabled',
      configuration: { noChmodFieldInTarHeaderNormalization: true },
      expectedMode: 0o644
    }
  ])('creates a reproducible npm tarball $description', ({ configuration, expectedMode }) => {
    const tempFolder: string = fs.mkdtempSync(path.join(__dirname, 'rush-temp-project-'));
    try {
      const helper: TempProjectHelper = new TempProjectHelper(
        { experimentsConfiguration: { configuration } } as RushConfiguration,
        { getSubspaceTempFolderPath: () => tempFolder } as Subspace
      );
      const project: RushConfigurationProject = {
        unscopedTempProjectName: 'example'
      } as RushConfigurationProject;
      const projectFolder: string = helper.getTempProjectFolder(project);
      const packageJsonPath: string = path.join(projectFolder, 'package.json');
      const packageJson: string = '{"name":"@rush-temp/example","version":"0.0.0"}';
      fs.mkdirSync(projectFolder, { recursive: true });
      fs.writeFileSync(packageJsonPath, packageJson);
      fs.chmodSync(packageJsonPath, 0o644);

      function createTarball(mtimeSeconds: number): Buffer {
        fs.utimesSync(packageJsonPath, mtimeSeconds, mtimeSeconds);
        helper.createTempProjectTarball(project);
        return fs.readFileSync(helper.getTarballFilePath(project));
      }

      const tarball: Buffer = createTarball(1_600_000_000);
      expect(
        Array.from(tar.entriesSync(gunzipSync(tarball)), (entry) => ({
          path: entry.path,
          mode: entry.mode,
          content: entry.text()
        }))
      ).toEqual([{ path: 'package/package.json', mode: expectedMode, content: packageJson }]);
      expect(createTarball(1_700_000_000)).toEqual(tarball);
    } finally {
      fs.rmSync(tempFolder, { recursive: true, force: true });
    }
  });
});
