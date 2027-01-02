// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import * as fs from 'node:fs';
import * as path from 'node:path';

import { AsyncRecycler } from '../AsyncRecycler';

describe(AsyncRecycler.name, () => {
  let folder: string;

  beforeEach(() => {
    folder = fs.realpathSync.native(fs.mkdtempSync(path.join(__dirname, 'recycler-')));
  });

  afterEach(() => {
    fs.rmSync(folder, { recursive: true, force: true });
  });

  // A pattern with one of these flags keeps the end of its previous match for the next name.
  it.each([/^keep/y, /^keep/g])('keeps every item whose name matches the pattern %s', (pattern) => {
    const target: string = path.join(folder, 'target');
    const recycler: string = path.join(folder, 'recycler');
    fs.mkdirSync(recycler);
    for (const name of ['keep-dir', 'drop-dir']) {
      fs.mkdirSync(path.join(target, name), { recursive: true });
    }
    for (const name of ['keep-a', 'keep-b', 'keep-c', 'drop-a']) {
      fs.writeFileSync(path.join(target, name), '');
    }

    new AsyncRecycler(recycler).moveAllItemsInFolder(target, [pattern]);

    expect(fs.readdirSync(target).sort()).toEqual(['keep-a', 'keep-b', 'keep-c', 'keep-dir']);
  });
});
