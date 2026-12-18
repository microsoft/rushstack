// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

// The parts of the `node:sqlite` API (Node.js 22.13.0 and newer) that are used to read the store index of
// pnpm 11 and newer. These are declared here because the `@types/node` version used by this project
// predates `node:sqlite`.

export interface ISqliteStatement {
  get(...parameters: string[]): Record<string, unknown> | undefined;
}

export interface ISqliteDatabase {
  prepare(sql: string): ISqliteStatement;
  close(): void;
}

export interface ISqliteModule {
  DatabaseSync: new (path: string, options?: { readOnly?: boolean }) => ISqliteDatabase;
}

const SQLITE_EXPERIMENTAL_WARNING_PREFIX: string = 'SQLite is an experimental feature';

let sqliteModule: ISqliteModule | false | undefined;

/**
 * Loads the `node:sqlite` module.
 * @returns The module, or `undefined` if this version of Node.js does not provide it
 */
export function tryLoadNodeSqlite(): ISqliteModule | undefined {
  if (sqliteModule === undefined) {
    // Node.js 22 reports that SQLite is an experimental feature when the module loads. That warning is
    // not actionable for Rush users, so drop it.
    const { emitWarning } = process;
    process.emitWarning = function (this: NodeJS.Process, warning: string | Error, ...rest: unknown[]): void {
      const message: unknown = typeof warning === 'string' ? warning : warning?.message;
      if (typeof message === 'string' && message.startsWith(SQLITE_EXPERIMENTAL_WARNING_PREFIX)) {
        return;
      }
      (emitWarning as (...args: unknown[]) => void).call(this, warning, ...rest);
    } as typeof process.emitWarning;
    try {
      // `process.getBuiltinModule` is available in every Node.js version that has `node:sqlite`.
      const { getBuiltinModule } = process as { getBuiltinModule?: (id: string) => unknown };
      sqliteModule = (getBuiltinModule?.call(process, 'node:sqlite') as ISqliteModule | undefined) || false;
    } catch {
      sqliteModule = false;
    } finally {
      process.emitWarning = emitWarning;
    }
  }
  return sqliteModule || undefined;
}
