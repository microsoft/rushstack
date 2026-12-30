// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import { Text } from '@rushstack/node-core-library';

import type { ITerminal } from './ITerminal';

/**
 * Options for {@link PrintUtilities.(printMessageInBox:1)}.
 *
 * @public
 */
export interface IPrintMessageInBoxOptions {
  /**
   * The width of the box in characters. Defaults to half of the console width.
   */
  boxWidth?: number;

  /**
   * A function to apply styling to the box border characters.
   *
   * @example
   * ```typescript
   * import { Colorize } from '@rushstack/terminal';
   * PrintUtilities.printMessageInBox('Hello!', terminal, { borderColor: Colorize.cyan })
   * ```
   */
  borderColor?: (text: string) => string;

  /**
   * A function to apply styling to the message text inside the box.
   *
   * @example
   * ```typescript
   * import { Colorize } from '@rushstack/terminal';
   * PrintUtilities.printMessageInBox('Hello!', terminal, { messageColor: Colorize.bold })
   * ```
   */
  messageColor?: (text: string) => string;
}

/**
 * A sensible fallback column width for consoles.
 *
 * @public
 */
export const DEFAULT_CONSOLE_WIDTH: number = 80;

/**
 * A collection of utilities for printing messages to the console.
 *
 * @public
 */
export class PrintUtilities {
  /**
   * Returns the width of the console, measured in columns
   */
  public static getConsoleWidth(): number | undefined {
    return process.stdout?.columns;
  }

  /**
   * Applies word wrapping.
   *
   * @param text - The text to wrap
   * @param maxLineLength - The maximum length of a line, defaults to the console width
   * @param indent - The number of spaces to indent the wrapped lines, defaults to 0
   */
  public static wrapWords(text: string, maxLineLength?: number, indent?: number): string;
  /**
   * Applies word wrapping.
   *
   * @param text - The text to wrap
   * @param maxLineLength - The maximum length of a line, defaults to the console width
   * @param linePrefix - The string to prefix each line with, defaults to ''
   */
  public static wrapWords(text: string, maxLineLength?: number, linePrefix?: string): string;
  /**
   * Applies word wrapping.
   *
   * @param text - The text to wrap
   * @param maxLineLength - The maximum length of a line, defaults to the console width
   * @param indentOrLinePrefix - The number of spaces to indent the wrapped lines or the string to prefix
   * each line with, defaults to no prefix
   */
  public static wrapWords(text: string, maxLineLength?: number, indentOrLinePrefix?: number | string): string;
  public static wrapWords(
    text: string,
    maxLineLength?: number,
    indentOrLinePrefix?: number | string
  ): string {
    const wrappedLines: string[] = PrintUtilities.wrapWordsToLines(
      text,
      maxLineLength,
      indentOrLinePrefix as string | undefined // TS is confused by the overloads
    );
    return wrappedLines.join('\n');
  }

  /**
   * Applies word wrapping and returns an array of lines.
   *
   * @param text - The text to wrap
   * @param maxLineLength - The maximum length of a line, defaults to the console width
   * @param indent - The number of spaces to indent the wrapped lines, defaults to 0
   */
  public static wrapWordsToLines(text: string, maxLineLength?: number, indent?: number): string[];
  /**
   * Applies word wrapping and returns an array of lines.
   *
   * @param text - The text to wrap
   * @param maxLineLength - The maximum length of a line, defaults to the console width
   * @param linePrefix - The string to prefix each line with, defaults to ''
   */
  public static wrapWordsToLines(text: string, maxLineLength?: number, linePrefix?: string): string[];
  /**
   * Applies word wrapping and returns an array of lines.
   *
   * @param text - The text to wrap
   * @param maxLineLength - The maximum length of a line, defaults to the console width
   * @param indentOrLinePrefix - The number of spaces to indent the wrapped lines or the string to prefix
   * each line with, defaults to no prefix
   */
  public static wrapWordsToLines(
    text: string,
    maxLineLength?: number,
    indentOrLinePrefix?: number | string
  ): string[];
  public static wrapWordsToLines(
    text: string,
    maxLineLength?: number,
    indentOrLinePrefix?: number | string
  ): string[] {
    let linePrefix: string;
    switch (typeof indentOrLinePrefix) {
      case 'number':
        linePrefix = ' '.repeat(indentOrLinePrefix);
        break;
      case 'string':
        linePrefix = indentOrLinePrefix;
        break;
      default:
        linePrefix = '';
        break;
    }

    const linePrefixLength: number = linePrefix.length;

    if (!maxLineLength) {
      maxLineLength = PrintUtilities.getConsoleWidth() || DEFAULT_CONSOLE_WIDTH;
    }

    // Apply word wrapping and the provided line prefix, while also respecting existing newlines
    // and prefix spaces that may exist in the text string already.
    const lines: string[] = Text.splitByNewLines(text);

    const wrappedLines: string[] = [];
    for (const line of lines) {
      if (line.length + linePrefixLength <= maxLineLength) {
        wrappedLines.push(linePrefix + line);
      } else {
        const lineAdditionalPrefix: string = line.match(/^\s*/)?.[0] || '';
        const fullPrefix: string = linePrefix + lineAdditionalPrefix;
        const maxContentLength: number = maxLineLength - fullPrefix.length;
        const wordRegexp: RegExp = /\S+/g;
        let currentWordMatch: RegExpExecArray | null = null;
        let currentLineStartIndex: number = lineAdditionalPrefix.length;
        let previousWordEndIndex: number = currentLineStartIndex;
        while ((currentWordMatch = wordRegexp.exec(line)) !== null) {
          const currentWordEndIndex: number = currentWordMatch.index + currentWordMatch[0].length;
          // Break before this word if it doesn't fit, unless it is the first word on the line. A word that is
          // longer than the maximum length gets its own line.
          if (
            currentWordEndIndex - currentLineStartIndex > maxContentLength &&
            previousWordEndIndex > currentLineStartIndex
          ) {
            wrappedLines.push(fullPrefix + line.substring(currentLineStartIndex, previousWordEndIndex));
            currentLineStartIndex = currentWordMatch.index;
          }

          previousWordEndIndex = currentWordEndIndex;
        }

        if (previousWordEndIndex > currentLineStartIndex) {
          // Keep the whitespace at the end of the text if it fits
          const lastLineEndIndex: number =
            line.length - currentLineStartIndex <= maxContentLength ? line.length : previousWordEndIndex;
          wrappedLines.push(fullPrefix + line.substring(currentLineStartIndex, lastLineEndIndex));
        }
      }
    }

    return wrappedLines;
  }

  /**
   * Displays a message in the console wrapped in a box UI.
   *
   * @param message - The message to display.
   * @param terminal - The terminal to write the message to.
   * @param options - Controls the box width and optional styling for the border and message text.
   * {@label WITH_OPTIONS}
   */
  public static printMessageInBox(
    message: string,
    terminal: ITerminal,
    options?: IPrintMessageInBoxOptions
  ): void;
  /**
   * @deprecated Use the {@link PrintUtilities.(printMessageInBox:1)} overload instead.
   * Pass `boxWidth` via the {@link IPrintMessageInBoxOptions.boxWidth} property.
   */
  public static printMessageInBox(message: string, terminal: ITerminal, boxWidth?: number): void;
  public static printMessageInBox(
    message: string,
    terminal: ITerminal,
    optionsOrBoxWidth?: IPrintMessageInBoxOptions | number
  ): void {
    let options: IPrintMessageInBoxOptions;
    if (typeof optionsOrBoxWidth === 'number') {
      options = {
        boxWidth: optionsOrBoxWidth
      };
    } else {
      options = optionsOrBoxWidth ?? {};
    }

    const { borderColor, messageColor, boxWidth: optionsBoxWidth } = options ?? {};
    let boxWidth: number;
    if (!optionsBoxWidth) {
      const consoleWidth: number = PrintUtilities.getConsoleWidth() || DEFAULT_CONSOLE_WIDTH;
      boxWidth = Math.floor(consoleWidth / 2);
    } else {
      boxWidth = optionsBoxWidth;
    }

    const styleBorder = (s: string): string => borderColor?.(s) ?? s;
    const styleMessage = (s: string): string => messageColor?.(s) ?? s;

    const maxLineLength: number = boxWidth - 10;
    const wrappedMessageLines: string[] = PrintUtilities.wrapWordsToLines(message, maxLineLength);
    let longestLineLength: number = 0;
    const trimmedLines: string[] = [];
    for (const line of wrappedMessageLines) {
      const trimmedLine: string = line.trim();
      trimmedLines.push(trimmedLine);
      longestLineLength = Math.max(longestLineLength, trimmedLine.length);
    }

    if (longestLineLength > boxWidth - 2) {
      // If the longest line is longer than the box, print bars above and below the message
      // ═════════════
      //  Message
      // ═════════════
      const headerAndFooter: string = ` ${styleBorder('═'.repeat(boxWidth))}`;
      terminal.writeLine(headerAndFooter);
      for (const line of wrappedMessageLines) {
        terminal.writeLine(` ${styleMessage(line)}`);
      }

      terminal.writeLine(headerAndFooter);
    } else {
      const verticalBorder: string = styleBorder('║');

      // ╔═══════════╗
      // ║  Message  ║
      // ╚═══════════╝
      terminal.writeLine(` ${styleBorder(`╔${'═'.repeat(boxWidth - 2)}╗`)}`);
      for (const trimmedLine of trimmedLines) {
        const padding: number = boxWidth - trimmedLine.length - 2;
        const leftPadding: number = Math.floor(padding / 2);
        const rightPadding: number = padding - leftPadding;
        terminal.writeLine(
          ` ${verticalBorder}${' '.repeat(leftPadding)}${styleMessage(trimmedLine)}${' '.repeat(rightPadding)}${verticalBorder}`
        );
      }
      terminal.writeLine(` ${styleBorder(`╚${'═'.repeat(boxWidth - 2)}╝`)}`);
    }
  }
}
