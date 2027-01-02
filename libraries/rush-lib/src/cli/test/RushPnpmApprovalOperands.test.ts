// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import { getApprovalOperands } from '../RushPnpmApprovalOperands';

describe(getApprovalOperands.name, () => {
  it.each([
    ['12.24.0', ['approve-builds', '-Fswr', '--yes'], { operands: [], mayPrompt: true }],
    ['12.30.1', ['approve-builds', '-yFgrid', 'probe'], { operands: ['probe'], mayPrompt: false }],
    ['12.24.0', ['approve-builds', '-rFw', 'probe'], { operands: ['probe'], mayPrompt: false }]
  ])(
    'reads the rest of a PNPM %s short option cluster after F as the filter in %j',
    (version, args, result) => {
      expect(getApprovalOperands(args, 0, version)).toEqual(result);
    }
  );

  it.each([
    ['11.29.1', '-Fswr'],
    ['11.29.1', '-yFswr'],
    ['12.24.0', '-wFswr'],
    ['12.30.1', '-gFgrid'],
    ['12.24.0', '-config.pnpmFile=./hook.cjs']
  ])('still rejects PNPM %s options such as %s that change the workspace or policy', (version, option) => {
    expect(() => getApprovalOperands(['approve-builds', option, 'probe'], 0, version)).toThrow(
      'workspace or its build policy'
    );
  });
});
