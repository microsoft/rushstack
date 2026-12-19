// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import { randomUUID } from 'node:crypto';

import { FileSystem, LockFile } from '@rushstack/node-core-library';

import type { IOperationGraph } from './IOperationGraph';

const LOCK_FOLDER: string = '_RUSH_PHASED_COMMAND_LOCK_FOLDER';
const LOCK_ID: string = '_RUSH_PHASED_COMMAND_LOCK_ID';
const activeExecutions: WeakMap<IOperationGraph, () => string> = new WeakMap();

/** Scope the proof of ownership to one CLI execution or daemon lease, not the graph's lifetime. */
export function beginPhasedExecution(graph: IOperationGraph, folder: string): () => void {
  const id: string = `${process.pid}-${randomUUID()}`;
  let proof: LockFile | undefined;
  activeExecutions.set(graph, () => {
    proof ??= LockFile.tryAcquire(folder, `rush-pack-${id}`);
    if (!proof) throw new Error('Could not establish the phased command lock for rush-pnpm pack.');
    return id;
  });
  return () => {
    activeExecutions.delete(graph);
    proof?.release();
  };
}

export function setPhasedCommandEnvironment(
  graph: IOperationGraph,
  folder: string,
  environment: NodeJS.ProcessEnv
): void {
  const id: string | undefined = activeExecutions.get(graph)?.();
  if (id) {
    environment[LOCK_FOLDER] = folder;
    environment[LOCK_ID] = id;
  }
}

export function clearPhasedCommandEnvironment(environment: NodeJS.ProcessEnv): void {
  for (const key of Object.keys(environment)) {
    const name: string = process.platform === 'win32' ? key.toUpperCase() : key;
    if (name === LOCK_FOLDER || name === LOCK_ID) delete environment[key];
  }
}

export function hasActivePhasedCommand(folder: string): boolean {
  const id: string | undefined = process.env[LOCK_ID];
  if (!id || process.env[LOCK_FOLDER] !== folder || process.env.INIT_CWD !== folder) return false;
  const match: RegExpExecArray | null = /^(\d+)-[a-f0-9-]{36}$/.exec(id);
  if (!match) return false;
  const name: string = `rush-pack-${id}`;
  // A stale environment or an abandoned lock file is not sufficient. The same execution
  // must still hold the companion lock in this repository.
  if (!FileSystem.exists(LockFile.getLockFilePath(folder, name, Number(match[1])))) return false;
  const probe: LockFile | undefined = LockFile.tryAcquire(folder, name);
  if (!probe) return true;
  probe.release();
  return false;
}
