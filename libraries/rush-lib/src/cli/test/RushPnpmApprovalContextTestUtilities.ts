// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import { execFileSync } from 'node:child_process';

import { FileSystem, LockFile } from '@rushstack/node-core-library';

import { WorkspaceInstallManager } from '../../logic/installManager/WorkspaceInstallManager';

export class PrepareOnlyInstallManager extends WorkspaceInstallManager {
  public override async doInstallAsync(): Promise<void> {
    const { subspace } = this.options;
    await this.prepareCommonTempAsync(subspace, undefined);
    await subspace.getRepoState().refreshStateAsync(this.rushConfiguration, subspace);
  }
}

// Like BaseRushAction, exit without releasing the lock so the next owner sees a native command.
export function tryNativeCommand(commonTempFolder: string): boolean {
  const script =
    `const { LockFile } = require(${JSON.stringify(require.resolve('@rushstack/node-core-library'))});` +
    `const lock = LockFile.tryAcquire(${JSON.stringify(commonTempFolder)}, 'rush');` +
    `process.stdout.write(lock ? 'acquired' : 'busy');`;
  const result = execFileSync(process.execPath, ['-e', script], { encoding: 'utf8' });
  expect(['acquired', 'busy']).toContain(result);
  return result === 'acquired';
}

export function expectLockReleased(commonTempFolder: string, dirty: boolean): void {
  // Unix identifies a native command by its PID file once the process exits. Check it before
  // reacquiring in this same process, which would overwrite that file.
  for (const filename of LockFile.getLockFilePaths(commonTempFolder, 'rush')) {
    expect(FileSystem.exists(filename)).toBe(dirty);
  }
  const next = LockFile.tryAcquire(commonTempFolder, 'rush');
  expect(next).toBeDefined();
  next?.release();
}
