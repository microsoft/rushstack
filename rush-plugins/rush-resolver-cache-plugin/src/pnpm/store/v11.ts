// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

// Store v11 index format (used by pnpm 11 and 12), where {storeDir} is the "v11" folder of the pnpm store.
//
// By default the index is a SQLite database at {storeDir}/index.db:
//   CREATE TABLE package_index (key TEXT PRIMARY KEY, data BLOB NOT NULL) WITHOUT ROWID
// The key is "{integrity}\t{pkgId}", and the data is a msgpackr-encoded object whose "files" map is keyed by
// the paths of the files in the package. pnpm 12 can also make a key an alias of another key in the
// "package_index_alias" table.
//
// pnpm 12 stores the index as one file per key under {storeDir}/index/ instead when the store is created
// with `storeIndexFormat: files`. The file for a key is at {sha256(key)[0:2]}/{sha256(key)[2:]}, and has the
// UTF-8 length of the key as a little-endian 32-bit integer, then the key, then the data. Aliases are files
// in {storeDir}/index-aliases/ whose data is the target key.
//
// https://github.com/pnpm/pnpm/blob/v11.29.0/pnpm11/store/index/src/index.ts
// https://github.com/pnpm/pnpm/blob/v12.24.0/pnpm/crates/store-dir/src/store_index/files.rs

import { createHash } from 'node:crypto';
import { statSync } from 'node:fs';
import { readFile } from 'node:fs/promises';

import type { IResolverContext } from '../../types';
import { isRegistryQualifiedVersion } from '../depPath/ambiguousEscapes';
import { getNestedPackageJsonDirs, type IPnpmStoreIndex, isNotFoundError } from './common';
import { decodeMsgpackr } from './msgpackr';
import {
  type ISqliteDatabase,
  type ISqliteModule,
  type ISqliteStatement,
  tryLoadNodeSqlite
} from './nodeSqlite';

const FILES_INDEX_FOLDER_NAME: 'index' = 'index';
const FILES_INDEX_ALIASES_FOLDER_NAME: 'index-aliases' = 'index-aliases';
const KEY_LENGTH_SIZE: 4 = 4;

/**
 * Finds the nested "package.json" folders in an entry of the store index.
 */
export function getNestedPackageJsonDirsFromIndexEntry(data: Uint8Array): string[] {
  const entry: unknown = decodeMsgpackr(data);
  const files: unknown = (entry as { files?: unknown } | undefined)?.files;
  if (files instanceof Map) {
    return getNestedPackageJsonDirs(files.keys());
  }
  if (files && typeof files === 'object') {
    return getNestedPackageJsonDirs(Object.keys(files));
  }
  throw new Error('The store index entry does not list the files in the package');
}

/**
 * Gets the lower and upper bounds of the keys of the store index entries for an integrity hash.
 */
function getKeyRange(integrity: string): [string, string] {
  // Keys are "{integrity}\t{pkgId}", and '\n' is the character after '\t'.
  return [`${integrity}\t`, `${integrity}\n`];
}

/**
 * Reads a store index that is a SQLite database.
 */
export class SqliteStoreIndex implements IPnpmStoreIndex {
  readonly #database: ISqliteDatabase;
  readonly #getEntryInRange: ISqliteStatement;
  readonly #getEntry: ISqliteStatement;
  readonly #getAliasInRange: ISqliteStatement | undefined;

  public constructor(database: ISqliteDatabase) {
    this.#database = database;
    // Every entry for an integrity hash describes the same tarball, so any of them will do.
    this.#getEntryInRange = database.prepare(
      'SELECT data FROM package_index WHERE key >= ? AND key < ? ORDER BY key LIMIT 1'
    );
    this.#getEntry = database.prepare('SELECT data FROM package_index WHERE key = ?');
    try {
      this.#getAliasInRange = database.prepare(
        'SELECT target FROM package_index_alias WHERE key >= ? AND key < ? ORDER BY key LIMIT 1'
      );
    } catch {
      // Only pnpm 12 creates the alias table.
      this.#getAliasInRange = undefined;
    }
  }

  public async tryGetNestedPackageJsonDirsAsync(
    context: IResolverContext,
    integrity: string
  ): Promise<string[] | undefined> {
    const [lowerBound, upperBound] = getKeyRange(integrity);
    let row: Record<string, unknown> | undefined = this.#getEntryInRange.get(lowerBound, upperBound);
    if (!row && this.#getAliasInRange) {
      const alias: Record<string, unknown> | undefined = this.#getAliasInRange.get(lowerBound, upperBound);
      if (typeof alias?.target === 'string') {
        row = this.#getEntry.get(alias.target);
      }
    }
    const data: unknown = row?.data;
    return data instanceof Uint8Array ? getNestedPackageJsonDirsFromIndexEntry(data) : undefined;
  }

  public dispose(): void {
    this.#database.close();
  }
}

/**
 * Gets the package ids that pnpm may have used in the store index key for a package.
 */
function getPackageIds(context: IResolverContext): string[] {
  const { name, version } = context;
  if (!version) {
    return [];
  }
  const packageIds: string[] = [`${name}@${version}`];
  // For tarball and git dependencies, the package id is the resolution.
  if (version.includes(':') && !version.startsWith('runtime:') && !isRegistryQualifiedVersion(version)) {
    packageIds.push(version);
  }
  return packageIds;
}

/**
 * Reads a store index that has one file per entry.
 */
export class FilesStoreIndex implements IPnpmStoreIndex {
  readonly #storeDir: string;

  public constructor(storeDir: string) {
    this.#storeDir = storeDir;
  }

  public async tryGetNestedPackageJsonDirsAsync(
    context: IResolverContext,
    integrity: string
  ): Promise<string[] | undefined> {
    for (const packageId of getPackageIds(context)) {
      const key: string = `${integrity}\t${packageId}`;
      let data: Uint8Array | undefined = await this.#tryReadEntryAsync(FILES_INDEX_FOLDER_NAME, key);
      if (!data) {
        const target: Uint8Array | undefined = await this.#tryReadEntryAsync(
          FILES_INDEX_ALIASES_FOLDER_NAME,
          key
        );
        if (target) {
          data = await this.#tryReadEntryAsync(FILES_INDEX_FOLDER_NAME, Buffer.from(target).toString('utf8'));
        }
      }
      if (data) {
        return getNestedPackageJsonDirsFromIndexEntry(data);
      }
    }
    return undefined;
  }

  public dispose(): void {
    // Nothing to release
  }

  async #tryReadEntryAsync(folderName: string, key: string): Promise<Uint8Array | undefined> {
    const hash: string = createHash('sha256').update(key).digest('hex');
    let content: Buffer;
    try {
      content = await readFile(`${this.#storeDir}/${folderName}/${hash.slice(0, 2)}/${hash.slice(2)}`);
    } catch (error) {
      if (isNotFoundError(error)) {
        return undefined;
      }
      throw error;
    }
    if (content.length < KEY_LENGTH_SIZE) {
      return undefined;
    }
    const dataStart: number = KEY_LENGTH_SIZE + content.readUInt32LE(0);
    // Ignore entries that are incomplete or belong to another key
    if (dataStart > content.length || content.toString('utf8', KEY_LENGTH_SIZE, dataStart) !== key) {
      return undefined;
    }
    return content.subarray(dataStart);
  }
}

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

/**
 * Opens the index of a pnpm 11 or 12 store.
 * @param storeDir - The "v11" folder of the pnpm store
 */
export function createStoreIndex(storeDir: string): IPnpmStoreIndex {
  // Like pnpm, prefer the per-file index if the store has one.
  if (isDirectory(`${storeDir}/${FILES_INDEX_FOLDER_NAME}`)) {
    return new FilesStoreIndex(storeDir);
  }

  const sqlite: ISqliteModule | undefined = tryLoadNodeSqlite();
  if (!sqlite) {
    throw new Error(
      `Reading the store index requires the "node:sqlite" module, which is available in Node.js 22.13.0 and newer.`
    );
  }

  const database: ISqliteDatabase = new sqlite.DatabaseSync(`${storeDir}/index.db`, { readOnly: true });
  try {
    return new SqliteStoreIndex(database);
  } catch (error) {
    database.close();
    throw error;
  }
}
