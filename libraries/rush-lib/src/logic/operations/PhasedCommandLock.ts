// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import { randomUUID } from 'node:crypto';

import { FileSystem, LockFile } from '@rushstack/node-core-library';

import type { IOperationGraph } from './IOperationGraph';

const LOCK_FOLDER: string = '_RUSH_PHASED_COMMAND_LOCK_FOLDER';
const LOCK_ID: string = '_RUSH_PHASED_COMMAND_LOCK_ID';
// Long enough for the other side to finish a brief check of the same lock.
const PROOF_WAIT_MS: number = 10000;
const graphIds: WeakMap<IOperationGraph, string> = new WeakMap();

/**
 * Persistent workers keep the environment of the lease that started them, so the identity belongs to
 * the graph. The proof of ownership is held only during one CLI execution or daemon lease.
 */
export async function beginPhasedExecutionAsync(graph: IOperationGraph, folder: string): Promise<() => void> {
  let id: string | undefined = graphIds.get(graph);
  if (!id) {
    id = `${process.pid}-${randomUUID()}`;
    graphIds.set(graph, id);
  }
  let proof: LockFile;
  try {
    // A concurrent check can briefly hold the proof after the previous lease ended.
    proof = await LockFile.acquireAsync(folder, `rush-pack-${id}`, PROOF_WAIT_MS);
  } catch (error) {
    throw new Error(`Could not establish the phased command lock for rush-pnpm pack: ${error}`);
  }
  return () => proof.release();
}

export function setPhasedCommandEnvironment(
  graph: IOperationGraph,
  folder: string,
  environment: NodeJS.ProcessEnv
): void {
  const id: string | undefined = graphIds.get(graph);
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

export async function hasActivePhasedCommandAsync(folder: string): Promise<boolean> {
  const id: string | undefined = process.env[LOCK_ID];
  // Don't compare INIT_CWD, which a nested "npm run" in an operation replaces with its own folder.
  if (!id || process.env[LOCK_FOLDER] !== folder) return false;
  const match: RegExpExecArray | null = /^(\d+)-[a-f0-9-]{36}$/.exec(id);
  if (!match) return false;
  const name: string = `rush-pack-${id}`;
  // A stale environment or an abandoned lock file is not sufficient. The same execution
  // must still hold the companion lock in this repository.
  if (!FileSystem.exists(LockFile.getLockFilePath(folder, name, Number(match[1])))) return false;
  let serialized: LockFile;
  try {
    // Another check that briefly holds an abandoned proof must not look like its owner.
    serialized = await LockFile.acquireAsync(folder, `rush-pack-probe-${id}`, PROOF_WAIT_MS);
  } catch {
    return false;
  }
  try {
    const probe: LockFile | undefined = LockFile.tryAcquire(folder, name);
    if (!probe) return true;
    probe.release();
    return false;
  } finally {
    serialized.release();
  }
}
