// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import { replaceTextInPnpmOutput } from '../pnpmOutputUtilities';

describe(replaceTextInPnpmOutput.name, () => {
  // The warning box as PNPM prints it.
  const pnpmBox: string =
    '╭ Warning ─────────────────────────────────────────────────────────────────────╮\n' +
    '│                                                                              │\n' +
    '│   Ignored build scripts: rs-module-lexer@2.8.0.                              │\n' +
    '│   Run "pnpm approve-builds" to pick which dependencies should be allowed     │\n' +
    '│   to run scripts.                                                            │\n' +
    '│                                                                              │\n' +
    '╰──────────────────────────────────────────────────────────────────────────────╯\n';

  // The same box after the replacement, with the long row wrapped to keep the box's width.
  const expectedBox: string =
    '╭ Warning ─────────────────────────────────────────────────────────────────────╮\n' +
    '│                                                                              │\n' +
    '│   Ignored build scripts: rs-module-lexer@2.8.0.                              │\n' +
    '│   Run "rush-pnpm --subspace default approve-builds" to pick which            │\n' +
    '│   dependencies should be allowed to run scripts.                             │\n' +
    '│                                                                              │\n' +
    '╰──────────────────────────────────────────────────────────────────────────────╯\n';

  it('leaves output without the search text unchanged', () => {
    const chunk: string = 'Done in 735ms\n';
    expect(replaceTextInPnpmOutput(chunk, 'pnpm approve-builds', 'rush-pnpm approve-builds')).toEqual(chunk);
  });

  it('replaces text outside a box', () => {
    const chunk: string = 'Run "pnpm approve-builds" now\n';
    expect(replaceTextInPnpmOutput(chunk, 'pnpm approve-builds', 'rush-pnpm approve-builds')).toEqual(
      'Run "rush-pnpm approve-builds" now\n'
    );
  });

  it('keeps the width of a box row when the new text fits', () => {
    const chunk: string =
      '│   Run "pnpm approve-builds" to pick which dependencies should be allowed     │\n';
    expect(replaceTextInPnpmOutput(chunk, 'pnpm approve-builds', 'rush-pnpm approve-builds')).toEqual(
      '│   Run "rush-pnpm approve-builds" to pick which dependencies should be allowed│\n'
    );
  });

  it('wraps a box row when the new text does not fit', () => {
    expect(
      replaceTextInPnpmOutput(pnpmBox, 'pnpm approve-builds', 'rush-pnpm --subspace default approve-builds')
    ).toEqual(expectedBox);
  });

  it('keeps the color codes around the borders of a box', () => {
    const colorBorders = (box: string): string => box.replaceAll('│', '\u001b[33m│\u001b[39m');

    expect(
      replaceTextInPnpmOutput(
        colorBorders(pnpmBox),
        'pnpm approve-builds',
        'rush-pnpm --subspace default approve-builds'
      )
    ).toEqual(colorBorders(expectedBox));
  });

  it('keeps Windows line endings', () => {
    const useWindowsLineEndings = (box: string): string => box.replaceAll('\n', '\r\n');
    expect(
      replaceTextInPnpmOutput(
        useWindowsLineEndings(pnpmBox),
        'pnpm approve-builds',
        'rush-pnpm --subspace default approve-builds'
      )
    ).toEqual(useWindowsLineEndings(expectedBox));
  });

  it('does a plain replacement in a box row that is cut off at the end of the chunk', () => {
    const chunk: string =
      '│   Ignored build scripts: rs-module-lexer@2.8.0.                              │\n' +
      '│   Run "pnpm approve-builds" to pick which depen';

    expect(
      replaceTextInPnpmOutput(chunk, 'pnpm approve-builds', 'rush-pnpm --subspace default approve-builds')
    ).toEqual(
      '│   Ignored build scripts: rs-module-lexer@2.8.0.                              │\n' +
        '│   Run "rush-pnpm --subspace default approve-builds" to pick which depen'
    );
  });
});
