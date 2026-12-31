// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

jest.mock('../OperationStateFile');
// Mock project log file creation to avoid filesystem writes.
jest.mock('../ProjectLogWritable', () => {
  const actual: typeof import('../ProjectLogWritable') = jest.requireActual('../ProjectLogWritable');
  const { TerminalWritable } =
    jest.requireActual<typeof import('@rushstack/terminal')>('@rushstack/terminal');
  class MockTerminalWritable extends TerminalWritable {
    protected onWriteChunk(): void {
      /* noop */
    }
  }
  return {
    ...actual,
    initializeProjectLogFilesAsync: jest.fn(async () => new MockTerminalWritable())
  };
});

import { MockWritable } from '@rushstack/terminal';

import type { IPhase } from '../../../api/CommandLineConfiguration';
import type { RushConfigurationProject } from '../../../api/RushConfigurationProject';
import type { IInputsSnapshot } from '../../incremental/InputsSnapshot';
import { Operation } from '../Operation';
import { OperationGraph } from '../OperationGraph';
import { OperationStatus } from '../OperationStatus';
import { MockOperationRunner } from './MockOperationRunner';

const mockPhase: IPhase = {
  name: 'phase',
  allowWarningsOnSuccess: false,
  associatedParameters: new Set(),
  dependencies: {
    self: new Set(),
    upstream: new Set()
  },
  isSynthetic: false,
  logFilenameIdentifier: 'phase',
  missingScriptBehavior: 'silent'
};

describe('OperationGraph overlapping inputs snapshots', () => {
  interface ISnapshotRequest {
    resolve: (snapshot: IInputsSnapshot | undefined) => void;
    reject: (error: Error) => void;
  }

  const olderSnapshot: IInputsSnapshot = createSnapshot('older');
  const newerSnapshot: IInputsSnapshot = createSnapshot('newer');

  let graph: OperationGraph;
  let upstream: Operation;
  let downstream: Operation;
  // The snapshots that the graph is waiting for, in the order that it asked for them
  let snapshotRequests: ISnapshotRequest[];
  let plannedSnapshots: (IInputsSnapshot | undefined)[];
  let executedSnapshots: (IInputsSnapshot | undefined)[];
  let upstreamStarted: Promise<void>;
  let finishUpstream: () => void;

  function createSnapshot(hash: string): IInputsSnapshot {
    return {
      hashes: new Map(),
      rootDirectory: '/repo',
      hasUncommittedChanges: false,
      getTrackedFileHashesForOperation: () => new Map(),
      getOperationOwnStateHash: () => hash
    };
  }

  function createOperation(name: string, action?: () => Promise<OperationStatus>): Operation {
    return new Operation({
      runner: new MockOperationRunner(name, action),
      phase: mockPhase,
      project: { packageName: name } as unknown as RushConfigurationProject,
      logFilenameIdentifier: name
    });
  }

  beforeEach(() => {
    snapshotRequests = [];
    plannedSnapshots = [];
    executedSnapshots = [];

    let onUpstreamStarted: () => void;
    upstreamStarted = new Promise((resolve) => {
      onUpstreamStarted = resolve;
    });
    const upstreamFinished: Promise<void> = new Promise((resolve) => {
      finishUpstream = resolve;
    });
    upstream = createOperation('upstream', async () => {
      onUpstreamStarted();
      await upstreamFinished;
      return OperationStatus.Success;
    });
    downstream = createOperation('downstream');
    downstream.addDependency(upstream);

    graph = new OperationGraph(new Set([upstream, downstream]), {
      quietMode: true,
      debugMode: false,
      parallelism: 1,
      allowOversubscription: true,
      destinations: [new MockWritable()],
      abortController: new AbortController(),
      isWatch: true,
      getInputsSnapshotAsync: () =>
        new Promise((resolve, reject) => {
          snapshotRequests.push({ resolve, reject });
        })
    });
    graph.hooks.configureIteration.tap('test', (records, lastStates, { inputsSnapshot }) => {
      plannedSnapshots.push(inputsSnapshot);
    });
    graph.hooks.beforeExecuteIterationAsync.tapPromise('test', async (records, { inputsSnapshot }) => {
      executedSnapshots.push(inputsSnapshot);
    });
  });

  afterEach(() => {
    finishUpstream();
    graph.abortController.abort();
  });

  it('does not abort an iteration when an older snapshot completes while it executes', async () => {
    const olderPromise: Promise<boolean> = graph.scheduleIterationAsync({});
    const newerPromise: Promise<boolean> = graph.scheduleIterationAsync({});
    snapshotRequests[1].resolve(newerSnapshot);
    expect(await newerPromise).toBe(true);
    const executionPromise: Promise<boolean> = graph.executeScheduledIterationAsync();
    await upstreamStarted;

    snapshotRequests[0].resolve(olderSnapshot);
    expect(await olderPromise).toBe(false);
    expect(graph.hasScheduledIteration).toBe(false);
    // A caller that executes the scheduled iteration without checking the result does not abort it either
    expect(await graph.executeScheduledIterationAsync()).toBe(false);

    finishUpstream();
    await executionPromise;
    expect(plannedSnapshots).toEqual([newerSnapshot]);
    expect(executedSnapshots).toEqual([newerSnapshot]);
    expect(graph.resultByOperation.get(upstream)?.status).toBe(OperationStatus.Success);
    expect(graph.resultByOperation.get(downstream)?.status).toBe(OperationStatus.Success);
  });

  it('does not replace a scheduled iteration when an older snapshot completes', async () => {
    graph.pauseNextIteration = true;
    const olderPromise: Promise<boolean> = graph.scheduleIterationAsync({});
    const newerPromise: Promise<boolean> = graph.scheduleIterationAsync({});
    snapshotRequests[1].resolve(newerSnapshot);
    expect(await newerPromise).toBe(true);

    snapshotRequests[0].resolve(olderSnapshot);
    // The newer iteration is still waiting, and it serves the older request
    expect(await olderPromise).toBe(true);
    expect(graph.hasScheduledIteration).toBe(true);

    finishUpstream();
    expect(await graph.executeScheduledIterationAsync()).toBe(true);
    expect(plannedSnapshots).toEqual([newerSnapshot]);
    expect(executedSnapshots).toEqual([newerSnapshot]);
  });

  it('does not schedule an iteration from an older snapshot if a newer one found no work', async () => {
    graph.setEnabledStates(graph.operations, false, 'unsafe');
    const olderPromise: Promise<boolean> = graph.scheduleIterationAsync({});
    const newerPromise: Promise<boolean> = graph.scheduleIterationAsync({});
    snapshotRequests[1].resolve(newerSnapshot);
    expect(await newerPromise).toBe(false);

    snapshotRequests[0].resolve(olderSnapshot);
    expect(await olderPromise).toBe(false);
    expect(plannedSnapshots).toEqual([newerSnapshot]);
    expect(graph.hasScheduledIteration).toBe(false);
  });

  it('replaces a scheduled iteration when a newer snapshot completes', async () => {
    graph.pauseNextIteration = true;
    const olderPromise: Promise<boolean> = graph.scheduleIterationAsync({});
    const newerPromise: Promise<boolean> = graph.scheduleIterationAsync({});
    snapshotRequests[0].resolve(olderSnapshot);
    expect(await olderPromise).toBe(true);
    snapshotRequests[1].resolve(newerSnapshot);
    expect(await newerPromise).toBe(true);

    finishUpstream();
    await graph.executeScheduledIterationAsync();
    expect(plannedSnapshots).toEqual([olderSnapshot, newerSnapshot]);
    expect(executedSnapshots).toEqual([newerSnapshot]);
  });

  it('schedules an iteration from an older snapshot if the newer one failed', async () => {
    graph.pauseNextIteration = true;
    const olderPromise: Promise<boolean> = graph.scheduleIterationAsync({});
    const newerPromise: Promise<boolean> = graph.scheduleIterationAsync({});
    snapshotRequests[1].reject(new Error('Snapshot failed'));
    await expect(newerPromise).rejects.toThrow('Snapshot failed');

    snapshotRequests[0].resolve(olderSnapshot);
    expect(await olderPromise).toBe(true);
    expect(plannedSnapshots).toEqual([olderSnapshot]);
    expect(graph.hasScheduledIteration).toBe(true);
  });
});
