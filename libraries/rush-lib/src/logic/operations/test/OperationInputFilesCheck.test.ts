// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

const mockCalls: string[] = [];
let mockFilesRewrittenInPlace: string[] = [];
let mockFilesWithChangedSignatures: string[] = [];
let mockHaveNewInputFiles: boolean = false;

jest.mock('../InputFilesStatSignature', () => ({
  getInputFilesRewrittenInPlace: jest.fn(() => {
    mockCalls.push('rewritten');
    return mockFilesRewrittenInPlace;
  }),
  haveNewInputFiles: jest.fn(() => {
    mockCalls.push('new-inputs');
    return mockHaveNewInputFiles;
  }),
  getInputFilesWithChangedSignatures: jest.fn(() => {
    mockCalls.push('signatures');
    return mockFilesWithChangedSignatures;
  }),
  haveSnapshotHashesChangedAsync: jest.fn(async () => {
    mockCalls.push('hash');
    return false;
  })
}));

import {
  haveNewInputFiles,
  getInputFilesRewrittenInPlace,
  getInputFilesWithChangedSignatures,
  haveSnapshotHashesChangedAsync,
  type IInputFilesState
} from '../InputFilesStatSignature';
import { getInputFilesChangeKindSinceSnapshotAsync } from '../OperationInputFilesCheck';

describe(getInputFilesChangeKindSinceSnapshotAsync.name, () => {
  const inputFilesState: IInputFilesState = {
    rootDirectory: 'repo',
    filePaths: [],
    fileStats: new Map(),
    folderEntries: new Map(),
    filesChangedDuringSnapshot: ['src/index.ts'],
    filesDeletedDuringSnapshot: []
  };

  beforeEach(() => {
    mockCalls.length = 0;
    mockFilesRewrittenInPlace = [];
    mockFilesWithChangedSignatures = [];
    mockHaveNewInputFiles = false;
    jest.mocked(getInputFilesRewrittenInPlace).mockClear();
    jest.mocked(getInputFilesWithChangedSignatures).mockClear();
    jest.mocked(haveNewInputFiles).mockClear();
    jest.mocked(haveSnapshotHashesChangedAsync).mockClear();
  });

  it('re-hashes snapshot-window files before comparing stats', async () => {
    await expect(
      getInputFilesChangeKindSinceSnapshotAsync({
        inputFilesState,
        snapshotHashes: new Map([['src/index.ts', 'hash']]),
        getGitPath: () => 'git',
        isNewInput: () => false
      })
    ).resolves.toBe('none');

    expect(mockCalls).toEqual(['hash', 'rewritten', 'signatures', 'new-inputs']);
  });

  it('does not compare stats after a snapshot-window hash changes', async () => {
    jest.mocked(haveSnapshotHashesChangedAsync).mockImplementationOnce(async () => {
      mockCalls.push('hash');
      return true;
    });

    await expect(
      getInputFilesChangeKindSinceSnapshotAsync({
        inputFilesState,
        snapshotHashes: new Map([['src/index.ts', 'hash']]),
        getGitPath: () => 'git',
        isNewInput: () => false
      })
    ).resolves.toBe('snapshot-hashes');

    expect(mockCalls).toEqual(['hash']);
  });

  it('does not report a file that was rewritten in place with its snapshot content', async () => {
    mockFilesRewrittenInPlace = ['src/generated.ts'];

    await expect(
      getInputFilesChangeKindSinceSnapshotAsync({
        inputFilesState,
        snapshotHashes: new Map([
          ['src/index.ts', 'hash'],
          ['src/generated.ts', 'same-content-hash']
        ]),
        getGitPath: () => 'git',
        isNewInput: () => false
      })
    ).resolves.toBe('none');

    // The snapshot-window files are hashed first, then the files whose stats changed
    expect(jest.mocked(haveSnapshotHashesChangedAsync).mock.calls).toEqual([
      [
        'git',
        'repo',
        ['src/index.ts'],
        new Map([
          ['src/index.ts', 'hash'],
          ['src/generated.ts', 'same-content-hash']
        ])
      ],
      [
        'git',
        'repo',
        ['src/generated.ts'],
        new Map([
          ['src/index.ts', 'hash'],
          ['src/generated.ts', 'same-content-hash']
        ])
      ]
    ]);
  });

  it('reports a file that was rewritten in place with different content', async () => {
    mockFilesRewrittenInPlace = ['src/generated.ts'];
    jest
      .mocked(haveSnapshotHashesChangedAsync)
      .mockImplementation(async (gitPath, rootDirectory, filePaths) => {
        mockCalls.push('hash');
        return filePaths.length === 1 && filePaths[0] === 'src/generated.ts';
      });

    await expect(
      getInputFilesChangeKindSinceSnapshotAsync({
        inputFilesState,
        snapshotHashes: new Map([
          ['src/index.ts', 'hash'],
          ['src/generated.ts', 'stale-hash']
        ]),
        getGitPath: () => 'git',
        isNewInput: () => false
      })
    ).resolves.toBe('file-state');
  });

  it('reports a file that was replaced or resized although it still has its snapshot hash', async () => {
    // E.g. a file that an editor saved by renaming a temporary file over it
    mockFilesWithChangedSignatures = ['src/replaced.ts'];

    await expect(
      getInputFilesChangeKindSinceSnapshotAsync({
        inputFilesState,
        snapshotHashes: new Map([
          ['src/index.ts', 'hash'],
          ['src/replaced.ts', 'same-content-hash']
        ]),
        getGitPath: () => 'git',
        isNewInput: () => false
      })
    ).resolves.toBe('file-state');
  });

  it('reports a new input file', async () => {
    mockHaveNewInputFiles = true;

    await expect(
      getInputFilesChangeKindSinceSnapshotAsync({
        inputFilesState,
        snapshotHashes: new Map([['src/index.ts', 'hash']]),
        getGitPath: () => 'git',
        isNewInput: () => true
      })
    ).resolves.toBe('file-state');
  });

  it('reports a file deleted during the snapshot without hashing', async () => {
    await expect(
      getInputFilesChangeKindSinceSnapshotAsync({
        inputFilesState: { ...inputFilesState, filesDeletedDuringSnapshot: ['src/deleted.ts'] },
        snapshotHashes: new Map([['src/index.ts', 'hash']]),
        getGitPath: () => 'git',
        isNewInput: () => false
      })
    ).resolves.toBe('file-state');

    expect(mockCalls).toEqual([]);
  });
});
