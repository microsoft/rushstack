// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import { StringBufferTerminalProvider, Terminal } from '@rushstack/terminal';

import type { RushConfiguration } from '../../api/RushConfiguration';
import type { Subspace } from '../../api/Subspace';
import { checkPnpmCommandAsync } from '../RushPnpmUsageChecks';

describe(checkPnpmCommandAsync.name, () => {
  async function checkAsync(pnpmArgs: string[]): Promise<StringBufferTerminalProvider> {
    const terminalProvider: StringBufferTerminalProvider = new StringBufferTerminalProvider();
    await checkPnpmCommandAsync({
      commandName: pnpmArgs[0],
      pnpmArgs,
      commandIndex: 0,
      rushConfiguration: { packageManagerToolVersion: '10.34.10' } as unknown as RushConfiguration,
      subspace: {} as unknown as Subspace,
      terminal: new Terminal(terminalProvider),
      approvalInputs: undefined
    });
    return terminalProvider;
  }

  // PNPM rewrites the generated lockfile and installation, which Rush does not save.
  it.each([
    ['dedupe'],
    ['dedupe --dry-run'],
    ['dedupe --check --no-check'],
    ['dedupe --check -- --no-check'],
    ['update'],
    ['remove a']
  ])('warns that "%s" may invalidate the workspace state', async (command) => {
    expect((await checkAsync(command.split(' '))).getWarningOutput()).toContain('may invalidate Rush');
  });

  it.each([['dedupe --check'], ['list'], ['ll']])('does not warn about "%s"', async (command) => {
    expect((await checkAsync(command.split(' '))).getAllOutput(true)).toEqual({});
  });
});
