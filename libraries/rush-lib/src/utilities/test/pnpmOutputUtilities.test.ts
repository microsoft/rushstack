// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import { replaceTextInPnpmOutput } from '../pnpmOutputUtilities';

describe(replaceTextInPnpmOutput.name, () => {
  const searchValue: string = 'pnpm approve-builds';
  const replaceValue: string = 'rush-pnpm --subspace default approve-builds';

  // The warning box as PNPM prints it.
  const pnpmBox: string =
    '╭ Warning ─────────────────────────────────────────────────────────────────────╮\n' +
    '│                                                                              │\n' +
    '│   Ignored build scripts: rs-module-lexer@2.8.0.                              │\n' +
    '│   Run "pnpm approve-builds" to pick which dependencies should be allowed     │\n' +
    '│   to run scripts.                                                            │\n' +
    '│                                                                              │\n' +
    '╰──────────────────────────────────────────────────────────────────────────────╯\n';

  // The same box after the replacement, reprinted by PrintUtilities.printMessageInBox()
  const expectedBox: string =
    ' ╔══════════════════════════════════════════════════════════════════════════════╗\n' +
    ' ║                                   Warning                                    ║\n' +
    ' ║                                                                              ║\n' +
    ' ║                Ignored build scripts: rs-module-lexer@2.8.0.                 ║\n' +
    ' ║       Run "rush-pnpm --subspace default approve-builds" to pick which        ║\n' +
    ' ║                dependencies should be allowed to run scripts.                ║\n' +
    ' ╚══════════════════════════════════════════════════════════════════════════════╝\n';

  it('leaves output without the search text unchanged', () => {
    const chunk: string = 'Done in 735ms\n';
    expect(replaceTextInPnpmOutput(chunk, searchValue, replaceValue)).toEqual(chunk);
  });

  it('replaces text outside a box', () => {
    const chunk: string = 'Run "pnpm approve-builds" now\n';
    expect(replaceTextInPnpmOutput(chunk, searchValue, replaceValue)).toEqual(
      'Run "rush-pnpm --subspace default approve-builds" now\n'
    );
  });

  it('leaves a box without the search text unchanged', () => {
    const otherBox: string =
      '╭ Info ──────────╮\n' +
      '│                │\n' +
      '│   Hello there. │\n' +
      '│                │\n' +
      '╰────────────────╯\n';
    const chunk: string = otherBox + 'Run "pnpm approve-builds" now\n';

    expect(replaceTextInPnpmOutput(chunk, searchValue, replaceValue)).toEqual(
      otherBox + 'Run "rush-pnpm --subspace default approve-builds" now\n'
    );
  });

  it('reprints a box that contains the search text', () => {
    expect(replaceTextInPnpmOutput(pnpmBox, searchValue, replaceValue)).toEqual(expectedBox);
  });

  it('keeps the box colored when PNPM printed it in color', () => {
    // Colors the borders yellow, the way both PNPM and printMessageInBox() do: the top and bottom lines
    // from corner to corner, and each side border on its own.
    const colorBox = (box: string): string =>
      box.replace(/[╭╰╔╚][^\n]*[╮╯╗╝]|[│║]/g, (border: string) => `\u001b[33m${border}\u001b[39m`);

    expect(replaceTextInPnpmOutput(colorBox(pnpmBox), searchValue, replaceValue)).toEqual(
      colorBox(expectedBox)
    );
  });

  it('keeps Windows line endings', () => {
    const useWindowsLineEndings = (box: string): string => box.replaceAll('\n', '\r\n');

    expect(replaceTextInPnpmOutput(useWindowsLineEndings(pnpmBox), searchValue, replaceValue)).toEqual(
      useWindowsLineEndings(expectedBox)
    );
  });

  it('does a plain replacement in a box that is cut off at the end of the chunk', () => {
    const chunk: string =
      '╭ Warning ─────────────────────────────────────────────────────────────────────╮\n' +
      '│   Run "pnpm approve-builds" to pick which depen';

    expect(replaceTextInPnpmOutput(chunk, searchValue, replaceValue)).toEqual(
      '╭ Warning ─────────────────────────────────────────────────────────────────────╮\n' +
        '│   Run "rush-pnpm --subspace default approve-builds" to pick which depen'
    );
  });
});
