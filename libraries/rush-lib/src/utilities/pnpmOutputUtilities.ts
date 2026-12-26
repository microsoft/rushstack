// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import {
  AnsiEscape,
  Colorize,
  PrintUtilities,
  StringBufferTerminalProvider,
  Terminal
} from '@rushstack/terminal';

interface ILine {
  text: string;
  ending: string;
}

interface IBoxRow {
  left: string; // the left border, e.g. '│'
  inner: string; // everything between the borders, e.g. '   Run "pnpm approve-builds" ...     '
  right: string; // the right border, e.g. '│'
}

interface IBoxRange {
  firstLineIndex: number;
  lastLineIndex: number;
}

function splitLines(chunk: string): ILine[] {
  const parts: string[] = chunk.split(/(\r?\n)/);
  const lines: ILine[] = [];

  for (let i: number = 0; i < parts.length; i += 2) {
    lines.push({ text: parts[i], ending: parts[i + 1] ?? '' });
  }

  return lines;
}

// A row of a box that PNPM draws, such as "│   Some text   │". Each border may be wrapped in color
// codes. Group 1 is the left border, group 2 is the text between the borders (which must not contain
// color codes, so that its length matches its width on screen), and group 3 is the right border.
const BOX_ROW_REGEXP: RegExp =
  // eslint-disable-next-line no-control-regex
  /^((?:\u001b\[[0-9;]*m)*│(?:\u001b\[[0-9;]*m)*)([^\u001b]*)((?:\u001b\[[0-9;]*m)*│(?:\u001b\[[0-9;]*m)*)$/;

function tryParseBoxRow(text: string): IBoxRow | undefined {
  const match: RegExpExecArray | null = BOX_ROW_REGEXP.exec(text);
  if (!match) {
    return undefined;
  }

  return {
    left: match[1],
    inner: match[2],
    right: match[3]
  };
}

// find the first complete box at or after startIndex. returns undefined if there is no box, or if
// box is incomplete
function tryFindBox(lines: ILine[], startIndex: number): IBoxRange | undefined {
  // find top line
  let firstLineIndex: number | undefined;
  for (let i: number = startIndex; i < lines.length; i++) {
    if (AnsiEscape.removeCodes(lines[i].text).startsWith('╭')) {
      firstLineIndex = i;
      break;
    }
  }

  if (firstLineIndex === undefined) return undefined;

  //find bottom line
  for (let i: number = firstLineIndex + 1; i < lines.length; i++) {
    if (AnsiEscape.removeCodes(lines[i].text).startsWith('╰')) return { firstLineIndex, lastLineIndex: i };

    if (!tryParseBoxRow(lines[i].text)) return undefined;
  }

  return undefined;
}

function unboxText(lines: ILine[], box: IBoxRange): string {
  const sentence: string[] = [];
  for (let i: number = box.firstLineIndex + 1; i < box.lastLineIndex; i++) {
    const row: IBoxRow | undefined = tryParseBoxRow(lines[i].text);
    if (!row) {
      continue;
    }
    const text: string = row.inner.trim();
    if (text === '') {
      continue;
    }

    if (sentence.length === 0 || sentence[sentence.length - 1].endsWith('.')) {
      sentence.push(text);
    } else {
      sentence[sentence.length - 1] += ' ' + text;
    }
  }

  return sentence.join('\n');
}

function printBox(lines: ILine[], box: IBoxRange, message: string): string {
  //get width from top line and check after removing ANSI to see if color was included
  const topLine: string = lines[box.firstLineIndex].text;
  const boxWidth: number = AnsiEscape.removeCodes(topLine).length;
  const hasColor: boolean = AnsiEscape.removeCodes(topLine) !== topLine;

  const terminalProvider: StringBufferTerminalProvider = new StringBufferTerminalProvider(hasColor);
  const terminal: Terminal = new Terminal(terminalProvider);

  PrintUtilities.printMessageInBox(`Warning\n\n${message}`, terminal, {
    boxWidth,
    borderColor: Colorize.yellow
  });

  return terminalProvider.getOutput({ normalizeSpecialCharacters: false });
}

// Replaces every occurrence of searchValue in a chunk of PNPM output. In a box row, the row keeps its
// width so that the right border stays in line (https://github.com/microsoft/rushstack/issues/5682).
export function replaceTextInPnpmOutput(chunk: string, searchValue: string, replaceValue: string): string {
  if (!chunk.includes(searchValue)) {
    return chunk;
  }

  const lines: ILine[] = splitLines(chunk);
  const output: string[] = [];
  // Plain replacement, for lines that aren't part of a box being reprinted.
  const pushReplacedLines = (fromIndex: number, toIndex: number): void => {
    for (let j: number = fromIndex; j < toIndex; j++) {
      output.push(lines[j].text.replaceAll(searchValue, replaceValue) + lines[j].ending);
    }
  };

  let i: number = 0;
  while (i < lines.length) {
    const box: IBoxRange | undefined = tryFindBox(lines, i);
    if (!box) {
      break;
    }

    // The lines before the box.
    pushReplacedLines(i, box.firstLineIndex);

    const message: string = unboxText(lines, box);
    if (message.includes(searchValue)) {
      const printedLines: string[] = printBox(
        lines,
        box,
        message.replaceAll(searchValue, replaceValue)
      ).split('\n');
      printedLines.pop(); // the empty string after the last '\n'

      // Use the original box's line endings, since printBox() always uses '\n'.
      output.push(printedLines.join(lines[box.firstLineIndex].ending) + lines[box.lastLineIndex].ending);
    } else {
      // A box without the search text is left as it is.
      pushReplacedLines(box.firstLineIndex, box.lastLineIndex + 1);
    }

    // Look for another box after this one.
    i = box.lastLineIndex + 1;
  }

  // The lines after the last box, or the whole chunk if there was no complete box.
  pushReplacedLines(i, lines.length);

  return output.join('');
}
