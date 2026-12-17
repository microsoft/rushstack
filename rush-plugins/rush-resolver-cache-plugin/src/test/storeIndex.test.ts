// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';

import { tryFindNestedPackageJsonDirsOnDiskAsync } from '../findNestedPackageJsonDirsOnDiskAsync';
import { getNestedPackageJsonDirsFromJsonIndex, type IPnpmStoreIndex } from '../pnpm/store/common';
import { decodeMsgpackr } from '../pnpm/store/msgpackr';
import type { ISqliteDatabase, ISqliteStatement } from '../pnpm/store/nodeSqlite';
import { createStoreIndex as createV3StoreIndex } from '../pnpm/store/v3';
import {
  createStoreIndex as createV11StoreIndex,
  FilesStoreIndex,
  getNestedPackageJsonDirsFromIndexEntry,
  SqliteStoreIndex
} from '../pnpm/store/v11';
import type { IResolverContext } from '../types';

interface IStoreIndexEntryFixture {
  key: string;
  data: string;
  nestedPackageJsonDirs: string[];
}

interface IStoreIndexEntry {
  key: string;
  integrity: string;
  name: string;
  version: string;
  data: Uint8Array;
  nestedPackageJsonDirs: string[];
}

// Entries copied from the index.db of a store that pnpm 12 created
const STORE_INDEX_ENTRIES: IStoreIndexEntry[] = (
  JSON.parse(
    readFileSync(path.resolve(__dirname, '../../test-collateral/pnpm-store-index-entries.json'), 'utf8')
  ) as IStoreIndexEntryFixture[]
).map(({ key, data, nestedPackageJsonDirs }) => {
  const [integrity, packageId] = key.split('\t');
  const versionIndex: number = packageId.lastIndexOf('@');
  return {
    key,
    integrity,
    name: packageId.slice(0, versionIndex),
    version: packageId.slice(versionIndex + 1),
    data: Buffer.from(data, 'base64'),
    nestedPackageJsonDirs
  };
});

function makeContext(name: string, version: string | undefined): IResolverContext {
  return {
    descriptionFileRoot: `/$root/node_modules/.pnpm/${name}@${version}/node_modules/${name}`,
    descriptionFileHash: undefined,
    name,
    version,
    deps: new Map(),
    isProject: false,
    ordinal: 0
  };
}

function makeEntryContext(entry: IStoreIndexEntry): IResolverContext {
  return makeContext(entry.name, entry.version);
}

let tempFolders: string[] = [];

function createTempFolder(): string {
  const folder: string = mkdtempSync(path.join(tmpdir(), 'rush-resolver-cache-plugin-'));
  tempFolders.push(folder);
  return folder;
}

afterEach(() => {
  for (const folder of tempFolders) {
    rmSync(folder, { recursive: true, force: true });
  }
  tempFolders = [];
});

describe(decodeMsgpackr.name, () => {
  it('decodes the records that pnpm writes to the store index', () => {
    const entry: IStoreIndexEntry = STORE_INDEX_ENTRIES[0];
    const value: Record<string, unknown> = decodeMsgpackr(entry.data) as Record<string, unknown>;
    expect(Object.keys(value)).toEqual(['algo', 'requiresBuild', 'manifest', 'files', 'tarIntegrity']);
    expect(value.algo).toBe('sha512');
    expect(value.requiresBuild).toBe(false);
    expect(value.manifest).toMatchObject({ name: entry.name, version: entry.version });

    const files: Map<string, Record<string, unknown>> = value.files as Map<string, Record<string, unknown>>;
    expect(files).toBeInstanceOf(Map);
    const packageJson: Record<string, unknown> | undefined = files.get('package.json');
    expect(Object.keys(packageJson!).sort()).toEqual(['checkedAt', 'digest', 'mode', 'size']);
    expect(packageJson!.digest).toMatch(/^[0-9a-f]{128}$/);
    expect(typeof packageJson!.checkedAt).toBe('number');
  });

  it('decodes standard MessagePack values', () => {
    expect(
      decodeMsgpackr(
        Buffer.from([
          // fixmap with 6 entries
          0x86,
          // "a": positive fixint 1
          0xa1, 0x61, 0x01,
          // "b": negative fixint -1
          0xa1, 0x62, 0xff,
          // "c": uint 16 300
          0xa1, 0x63, 0xcd, 0x01, 0x2c,
          // "d": [nil, true, false]
          0xa1, 0x64, 0x93, 0xc0, 0xc3, 0xc2,
          // "e": str 8 "xyz"
          0xa1, 0x65, 0xd9, 0x03, 0x78, 0x79, 0x7a,
          // "f": undefined (msgpackr extension)
          0xa1, 0x66, 0xd4, 0x00, 0x00
        ])
      )
    ).toEqual(
      new Map<string, unknown>([
        ['a', 1],
        ['b', -1],
        ['c', 300],
        ['d', [null, true, false]],
        ['e', 'xyz'],
        ['f', undefined]
      ])
    );
  });

  it('decodes repeated records', () => {
    expect(
      decodeMsgpackr(
        Buffer.from([
          // fixarray with 2 entries
          0x92,
          // record definition in slot 0x40 with the field "x", and its first instance
          0xd4, 0x72, 0x40, 0x91, 0xa1, 0x78, 0xcc, 0x41,
          // second instance of the record in slot 0x40
          0x40, 0x02
        ])
      )
    ).toEqual([{ x: 0x41 }, { x: 2 }]);
  });

  it('rejects malformed data', () => {
    expect(() => decodeMsgpackr(Buffer.from([0xd9, 0x05, 0x61]))).toThrow('Unexpected end');
    expect(() => decodeMsgpackr(Buffer.from([0x01, 0x02]))).toThrow('Unexpected data');
    expect(() => decodeMsgpackr(Buffer.from([0xd4, 0x72, 0x40, 0x91, 0xa1, 0x78, 0x01, 0x41]))).toThrow(
      'Unexpected data'
    );
    expect(() => decodeMsgpackr(Buffer.from([0x92, 0xd4, 0x72, 0x40, 0x90, 0x41]))).toThrow('unknown record');
  });
});

describe(getNestedPackageJsonDirsFromIndexEntry.name, () => {
  it('finds the nested package.json folders', () => {
    for (const entry of STORE_INDEX_ENTRIES) {
      expect(getNestedPackageJsonDirsFromIndexEntry(entry.data)).toEqual(entry.nestedPackageJsonDirs);
    }
  });
});

describe(getNestedPackageJsonDirsFromJsonIndex.name, () => {
  it('finds the nested package.json folders of a pnpm 8, 9, or 10 index file', () => {
    const indexContent: string = JSON.stringify({
      name: 'foo',
      version: '1.0.0',
      files: {
        'package.json': { integrity: 'sha512-a', mode: 420, size: 1 },
        'esm/package.json': { integrity: 'sha512-b', mode: 420, size: 1 },
        'node_modules/bar/package.json': { integrity: 'sha512-c', mode: 420, size: 1 },
        'index.js': { integrity: 'sha512-d', mode: 420, size: 1 }
      }
    });
    expect(getNestedPackageJsonDirsFromJsonIndex(indexContent, 'index.json')).toEqual([
      'node_modules/bar',
      'esm'
    ]);
  });
});

describe('pnpm 8 and 9 store index', () => {
  it('reads the JSON index files of the v3 store', async () => {
    const storeDir: string = createTempFolder();
    const integrity: string = STORE_INDEX_ENTRIES[0].integrity;
    const hash: string = Buffer.from(integrity.slice(integrity.indexOf('-') + 1), 'base64').toString('hex');
    mkdirSync(`${storeDir}/files/${hash.slice(0, 2)}`, { recursive: true });
    writeFileSync(
      `${storeDir}/files/${hash.slice(0, 2)}/${hash.slice(2)}-index.json`,
      JSON.stringify({ files: { 'package.json': {}, 'lib/package.json': {} } })
    );

    const storeIndex: IPnpmStoreIndex = createV3StoreIndex(storeDir);
    const context: IResolverContext = makeContext('foo', '1.0.0');
    expect(await storeIndex.tryGetNestedPackageJsonDirsAsync(context, integrity)).toEqual(['lib']);
    expect(
      await storeIndex.tryGetNestedPackageJsonDirsAsync(context, STORE_INDEX_ENTRIES[1].integrity)
    ).toBeUndefined();
  });
});

class FakeStatement implements ISqliteStatement {
  public readonly calls: string[][] = [];
  readonly #get: (...parameters: string[]) => Record<string, unknown> | undefined;

  public constructor(get: (...parameters: string[]) => Record<string, unknown> | undefined) {
    this.#get = get;
  }

  public get(...parameters: string[]): Record<string, unknown> | undefined {
    this.calls.push(parameters);
    return this.#get(...parameters);
  }
}

/**
 * Simulates the index.db of a pnpm store, with keys compared by code unit like SQLite's BINARY collation.
 */
class FakeStoreDatabase implements ISqliteDatabase {
  public readonly statements: Map<string, FakeStatement> = new Map();
  public closed: boolean = false;
  readonly #entries: Map<string, Uint8Array>;
  readonly #aliases: Map<string, string> | undefined;

  public constructor(entries: Map<string, Uint8Array>, aliases?: Map<string, string>) {
    this.#entries = entries;
    this.#aliases = aliases;
  }

  public prepare(sql: string): ISqliteStatement {
    let statement: FakeStatement;
    if (sql.startsWith('SELECT data FROM package_index WHERE key >= ?')) {
      statement = new FakeStatement((lowerBound: string, upperBound: string) => {
        const key: string | undefined = Array.from(this.#entries.keys())
          .sort()
          .find((k) => k >= lowerBound && k < upperBound);
        return key === undefined ? undefined : { data: this.#entries.get(key) };
      });
    } else if (sql.startsWith('SELECT data FROM package_index WHERE key = ?')) {
      statement = new FakeStatement((key: string) => {
        const data: Uint8Array | undefined = this.#entries.get(key);
        return data && { data };
      });
    } else if (sql.startsWith('SELECT target FROM package_index_alias')) {
      const aliases: Map<string, string> | undefined = this.#aliases;
      if (!aliases) {
        throw new Error('no such table: package_index_alias');
      }
      statement = new FakeStatement((lowerBound: string, upperBound: string) => {
        const key: string | undefined = Array.from(aliases.keys())
          .sort()
          .find((k) => k >= lowerBound && k < upperBound);
        return key === undefined ? undefined : { target: aliases.get(key) };
      });
    } else {
      throw new Error(`Unexpected SQL: ${sql}`);
    }
    this.statements.set(sql, statement);
    return statement;
  }

  public close(): void {
    this.closed = true;
  }
}

describe(SqliteStoreIndex.name, () => {
  it('looks up packages by integrity', async () => {
    const database: FakeStoreDatabase = new FakeStoreDatabase(
      new Map(STORE_INDEX_ENTRIES.map((entry) => [entry.key, entry.data]))
    );
    const storeIndex: SqliteStoreIndex = new SqliteStoreIndex(database);
    for (const entry of STORE_INDEX_ENTRIES) {
      expect(
        await storeIndex.tryGetNestedPackageJsonDirsAsync(makeEntryContext(entry), entry.integrity)
      ).toEqual(entry.nestedPackageJsonDirs);
    }

    // The package id is not needed
    const { integrity, nestedPackageJsonDirs } = STORE_INDEX_ENTRIES[0];
    expect(
      await storeIndex.tryGetNestedPackageJsonDirsAsync(makeContext('alias', '1.0.0'), integrity)
    ).toEqual(nestedPackageJsonDirs);

    // Missing packages
    expect(
      await storeIndex.tryGetNestedPackageJsonDirsAsync(makeContext('missing', '1.0.0'), 'sha512-missing')
    ).toBeUndefined();

    storeIndex.dispose();
    expect(database.closed).toBe(true);
  });

  it('follows aliases', async () => {
    const [target, other] = STORE_INDEX_ENTRIES;
    const aliasIntegrity: string = 'sha512-tar';
    const database: FakeStoreDatabase = new FakeStoreDatabase(
      new Map([
        [target.key, target.data],
        [other.key, other.data]
      ]),
      new Map([[`${aliasIntegrity}\t${target.name}@${target.version}`, target.key]])
    );
    const storeIndex: SqliteStoreIndex = new SqliteStoreIndex(database);
    expect(
      await storeIndex.tryGetNestedPackageJsonDirsAsync(makeEntryContext(target), aliasIntegrity)
    ).toEqual(target.nestedPackageJsonDirs);
    expect(
      await storeIndex.tryGetNestedPackageJsonDirsAsync(makeEntryContext(target), 'sha512-missing')
    ).toBeUndefined();
  });

  it('supports stores without the alias table', async () => {
    const [entry] = STORE_INDEX_ENTRIES;
    const storeIndex: SqliteStoreIndex = new SqliteStoreIndex(
      new FakeStoreDatabase(new Map([[entry.key, entry.data]]))
    );
    expect(
      await storeIndex.tryGetNestedPackageJsonDirsAsync(makeEntryContext(entry), entry.integrity)
    ).toEqual(entry.nestedPackageJsonDirs);
    expect(
      await storeIndex.tryGetNestedPackageJsonDirsAsync(makeEntryContext(entry), 'sha512-missing')
    ).toBeUndefined();
  });

  it('only matches keys for the exact integrity', async () => {
    const [entry] = STORE_INDEX_ENTRIES;
    const database: FakeStoreDatabase = new FakeStoreDatabase(new Map([[entry.key, entry.data]]));
    const storeIndex: SqliteStoreIndex = new SqliteStoreIndex(database);
    // A prefix of the integrity must not match
    const truncatedIntegrity: string = entry.integrity.slice(0, -4);
    expect(
      await storeIndex.tryGetNestedPackageJsonDirsAsync(makeEntryContext(entry), truncatedIntegrity)
    ).toBeUndefined();
    const statement: FakeStatement = database.statements.get(
      'SELECT data FROM package_index WHERE key >= ? AND key < ? ORDER BY key LIMIT 1'
    )!;
    expect(statement.calls).toEqual([[`${truncatedIntegrity}\t`, `${truncatedIntegrity}\n`]]);
  });
});

function writeFilesIndexEntry(storeDir: string, folderName: string, key: string, data: Uint8Array): void {
  const hash: string = createHash('sha256').update(key).digest('hex');
  const keyBytes: Buffer = Buffer.from(key, 'utf8');
  const keyLength: Buffer = Buffer.alloc(4);
  keyLength.writeUInt32LE(keyBytes.length, 0);
  mkdirSync(`${storeDir}/${folderName}/${hash.slice(0, 2)}`, { recursive: true });
  writeFileSync(
    `${storeDir}/${folderName}/${hash.slice(0, 2)}/${hash.slice(2)}`,
    Buffer.concat([keyLength, keyBytes, data])
  );
}

describe(FilesStoreIndex.name, () => {
  it('reads a store index that has one file per entry', async () => {
    const storeDir: string = createTempFolder();
    for (const entry of STORE_INDEX_ENTRIES) {
      writeFilesIndexEntry(storeDir, 'index', entry.key, entry.data);
    }

    const storeIndex: IPnpmStoreIndex = createV11StoreIndex(storeDir);
    expect(storeIndex).toBeInstanceOf(FilesStoreIndex);
    for (const entry of STORE_INDEX_ENTRIES) {
      expect(
        await storeIndex.tryGetNestedPackageJsonDirsAsync(makeEntryContext(entry), entry.integrity)
      ).toEqual(entry.nestedPackageJsonDirs);
    }
    expect(
      await storeIndex.tryGetNestedPackageJsonDirsAsync(makeEntryContext(STORE_INDEX_ENTRIES[0]), 'sha512-x')
    ).toBeUndefined();
  });

  it('follows aliases and uses tarball URLs as package ids', async () => {
    const storeDir: string = createTempFolder();
    const [entry] = STORE_INDEX_ENTRIES;
    const tarballUrl: string = `https://registry.example.com/${entry.name}/-/${entry.name}-${entry.version}.tgz`;
    writeFilesIndexEntry(storeDir, 'index', `${entry.integrity}\t${tarballUrl}`, entry.data);
    writeFilesIndexEntry(
      storeDir,
      'index-aliases',
      `sha512-tar\t${entry.name}@${entry.version}`,
      Buffer.from(entry.key, 'utf8')
    );
    writeFilesIndexEntry(storeDir, 'index', entry.key, entry.data);

    const storeIndex: IPnpmStoreIndex = new FilesStoreIndex(storeDir);
    expect(
      await storeIndex.tryGetNestedPackageJsonDirsAsync(makeContext(entry.name, tarballUrl), entry.integrity)
    ).toEqual(entry.nestedPackageJsonDirs);
    expect(await storeIndex.tryGetNestedPackageJsonDirsAsync(makeEntryContext(entry), 'sha512-tar')).toEqual(
      entry.nestedPackageJsonDirs
    );
  });

  it('ignores entries for other keys', async () => {
    const storeDir: string = createTempFolder();
    const [entry, other] = STORE_INDEX_ENTRIES;
    // Write the data of another key to the file of this key
    const hash: string = createHash('sha256').update(entry.key).digest('hex');
    const otherKey: Buffer = Buffer.from(other.key, 'utf8');
    const keyLength: Buffer = Buffer.alloc(4);
    keyLength.writeUInt32LE(otherKey.length, 0);
    mkdirSync(`${storeDir}/index/${hash.slice(0, 2)}`, { recursive: true });
    writeFileSync(
      `${storeDir}/index/${hash.slice(0, 2)}/${hash.slice(2)}`,
      Buffer.concat([keyLength, otherKey, other.data])
    );

    const storeIndex: IPnpmStoreIndex = new FilesStoreIndex(storeDir);
    expect(
      await storeIndex.tryGetNestedPackageJsonDirsAsync(makeEntryContext(entry), entry.integrity)
    ).toBeUndefined();
  });
});

// Node.js 22 prints a warning when node:sqlite is loaded, which the plugin hides in Rush but cannot hide
// inside of a Jest sandbox.
const nodeMajorVersion: number = parseInt(process.versions.node, 10);
const describeWithNodeSqlite: jest.Describe = nodeMajorVersion >= 24 ? describe : describe.skip;

describeWithNodeSqlite('node:sqlite store index', () => {
  interface IWritableSqliteDatabase {
    exec(sql: string): void;
    prepare(sql: string): { run(...parameters: unknown[]): void };
    close(): void;
  }

  it('reads the index.db of a pnpm 11 or 12 store', async () => {
    const { DatabaseSync } = (
      process as unknown as { getBuiltinModule(id: string): unknown }
    ).getBuiltinModule('node:sqlite') as { DatabaseSync: new (path: string) => IWritableSqliteDatabase };

    const storeDir: string = createTempFolder();
    const [entry, aliasTarget] = STORE_INDEX_ENTRIES;
    const database: IWritableSqliteDatabase = new DatabaseSync(`${storeDir}/index.db`);
    database.exec('CREATE TABLE package_index (key TEXT PRIMARY KEY, data BLOB NOT NULL) WITHOUT ROWID');
    database.exec(
      'CREATE TABLE package_index_alias (key TEXT PRIMARY KEY, target TEXT NOT NULL) WITHOUT ROWID'
    );
    const insert: { run(...parameters: unknown[]): void } = database.prepare(
      'INSERT INTO package_index (key, data) VALUES (?, ?)'
    );
    insert.run(entry.key, entry.data);
    insert.run(aliasTarget.key, aliasTarget.data);
    database
      .prepare('INSERT INTO package_index_alias (key, target) VALUES (?, ?)')
      .run(`sha512-tar\t${aliasTarget.name}@${aliasTarget.version}`, aliasTarget.key);
    database.close();

    const storeIndex: IPnpmStoreIndex = createV11StoreIndex(storeDir);
    try {
      expect(storeIndex).toBeInstanceOf(SqliteStoreIndex);
      expect(
        await storeIndex.tryGetNestedPackageJsonDirsAsync(makeEntryContext(entry), entry.integrity)
      ).toEqual(entry.nestedPackageJsonDirs);
      expect(
        await storeIndex.tryGetNestedPackageJsonDirsAsync(makeEntryContext(aliasTarget), 'sha512-tar')
      ).toEqual(aliasTarget.nestedPackageJsonDirs);
      expect(
        await storeIndex.tryGetNestedPackageJsonDirsAsync(
          makeEntryContext(entry),
          entry.integrity.slice(0, -4)
        )
      ).toBeUndefined();
    } finally {
      storeIndex.dispose();
    }
  });

  it('fails if the store has no index', () => {
    expect(() => createV11StoreIndex(createTempFolder())).toThrow();
  });
});

describe(tryFindNestedPackageJsonDirsOnDiskAsync.name, () => {
  it('finds the nested package.json folders in an installed package', async () => {
    const packageRoot: string = createTempFolder();
    for (const filePath of [
      'package.json',
      'index.js',
      'esm/package.json',
      'esm/index.js',
      'lib/utils/package.json',
      'node_modules/bundled/package.json',
      'node_modules/bundled/node_modules/nested/package.json'
    ]) {
      mkdirSync(path.dirname(`${packageRoot}/${filePath}`), { recursive: true });
      writeFileSync(`${packageRoot}/${filePath}`, '{}');
    }

    expect((await tryFindNestedPackageJsonDirsOnDiskAsync(packageRoot))!.sort()).toEqual([
      'esm',
      'lib/utils',
      'node_modules/bundled',
      'node_modules/bundled/node_modules/nested'
    ]);
    expect(await tryFindNestedPackageJsonDirsOnDiskAsync(`${packageRoot}/missing`)).toBeUndefined();
  });
});
