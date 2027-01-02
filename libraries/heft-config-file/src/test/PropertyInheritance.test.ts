// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import { FileSystem, JsonFile } from '@rushstack/node-core-library';
import { StringBufferTerminalProvider, Terminal } from '@rushstack/terminal';

import { NonProjectConfigurationFile } from '../NonProjectConfigurationFile';

it('merges only own properties, including keys named like Object.prototype members', () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'heft-config-inheritance-'));
  try {
    const filename = path.join(folder, 'child.json');
    const inherited = { constructor: false, hasOwnProperty: true, ['__proto__']: false };
    JsonFile.save({ toString: 'parent', rules: inherited }, path.join(folder, 'base.json'));
    JsonFile.save(
      {
        extends: './base.json',
        toString: 'child',
        '$rules.inheritanceType': 'merge',
        rules: { local: true }
      },
      filename
    );
    const loader = new NonProjectConfigurationFile<{ toString: string; rules: Record<string, boolean> }>({
      jsonSchemaObject: { type: 'object' }
    });
    const config = loader.loadConfigurationFile(new Terminal(new StringBufferTerminalProvider()), filename);
    expect(config.toString).toBe('child');
    expect(Object.fromEntries(Object.entries(config.rules))).toEqual({ ...inherited, local: true });
    for (const [propertyName, value] of Object.entries(inherited)) {
      expect(loader.getPropertyOriginalValue({ parentObject: config.rules, propertyName })).toBe(value);
    }
  } finally {
    FileSystem.deleteFolder(folder);
  }
});
