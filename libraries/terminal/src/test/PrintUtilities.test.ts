// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import { StringBufferTerminalProvider } from '../StringBufferTerminalProvider';
import { Terminal } from '../Terminal';
import { AnsiEscape } from '../AnsiEscape';
import { Colorize } from '../Colorize';
import { PrintUtilities } from '../PrintUtilities';

describe(PrintUtilities.name, () => {
  afterEach(() => {
    jest.resetAllMocks();
  });

  function testWrapWordsToLines(prefix: string | number | undefined): void {
    describe(`with prefix="${prefix}"`, () => {
      it('respects spaces and newlines in a pre-formatted message', () => {
        const userMessage: string = [
          'An error occurred while pushing commits to git remote. Please make sure you have installed and enabled git lfs. The easiest way to do that is run the provided setup script:',
          '',
          '    common/scripts/setup.sh',
          ''
        ].join('\n');

        const result: string[] = PrintUtilities.wrapWordsToLines(userMessage, 50, prefix);
        expect(result).toMatchSnapshot();
      });

      it('handles a line starting with a word longer than the max line length', () => {
        const userMessage: string = [
          'Annnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnn error occurred while pushing commits to git remote. Please make sure you have installed and enabled git lfs. The easiest way to do that is run the provided setup script:',
          '',
          '    common/scripts/setup.sh',
          ''
        ].join('\n');

        const result: string[] = PrintUtilities.wrapWordsToLines(userMessage, 50, prefix);
        expect(result).toMatchSnapshot();
      });

      it('handles a line containing a word longer than the max line length', () => {
        const userMessage: string = [
          'An error occurrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrred while pushing commits to git remote. Please make sure you have installed and enabled git lfs. The easiest way to do that is run the provided setup script:',
          '',
          '    common/scripts/setup.sh',
          ''
        ].join('\n');

        const result: string[] = PrintUtilities.wrapWordsToLines(userMessage, 50, prefix);
        expect(result).toMatchSnapshot();
      });

      it('handles a line starting with two words longer than the max line length', () => {
        const userMessage: string = [
          'Annnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnn errrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrror occurred while pushing commits to git remote. Please make sure you have installed and enabled git lfs. The easiest way to do that is run the provided setup script:',
          '',
          '    common/scripts/setup.sh',
          ''
        ].join('\n');

        const result: string[] = PrintUtilities.wrapWordsToLines(userMessage, 50, prefix);
        expect(result).toMatchSnapshot();
      });

      it('handles a line with only a word longer than the max line length', () => {
        const userMessage: string = ['Annnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnn'].join('\n');

        const result: string[] = PrintUtilities.wrapWordsToLines(userMessage, 50, prefix);
        expect(result).toMatchSnapshot();
      });

      it('applies pre-existing indents on both margins', () => {
        const message: string = [
          'Lorem ipsum dolor sit amet, consectetuer adipiscing elit. Maecenas porttitor congue massa.',
          '',
          '    Lorem ipsum dolor sit amet, consectetuer adipiscing elit. Maecenas porttitor congue massa.',
          '',
          'Lorem ipsum dolor sit amet, consectetuer adipiscing elit. Maecenas porttitor congue massa.'
        ].join('\n');

        const result: string[] = PrintUtilities.wrapWordsToLines(message, 50, prefix);
        expect(result).toMatchSnapshot();
      });
    });
  }

  describe(PrintUtilities.wrapWordsToLines.name, () => {
    testWrapWordsToLines(undefined);
    testWrapWordsToLines(4);
    testWrapWordsToLines('| ');

    it('counts the indentation of the text towards the max line length', () => {
      expect(PrintUtilities.wrapWordsToLines('        aaa bbb ccc ddd eee fff ggg', 20)).toEqual([
        '        aaa bbb ccc',
        '        ddd eee fff',
        '        ggg'
      ]);
    });

    it('does not add a blank line before a word longer than the max line length', () => {
      expect(PrintUtilities.wrapWordsToLines('    supercalifragilistic word', 12)).toEqual([
        '    supercalifragilistic',
        '    word'
      ]);
      expect(PrintUtilities.wrapWordsToLines('extraordinarily supercalifragilistic', 12)).toEqual([
        'extraordinarily',
        'supercalifragilistic'
      ]);
    });

    it('puts a word longer than the max line length on its own line', () => {
      expect(PrintUtilities.wrapWordsToLines('a supercalifragilistic word another', 12)).toEqual([
        'a',
        'supercalifragilistic',
        'word another'
      ]);
    });

    it('keeps the whitespace at the end of the text if it fits', () => {
      expect(PrintUtilities.wrapWordsToLines('aaa bbb ccc  ', 7)).toEqual(['aaa bbb', 'ccc  ']);
      expect(PrintUtilities.wrapWordsToLines('aaa bbb ccc     ', 7)).toEqual(['aaa bbb', 'ccc']);
    });
  });

  describe(PrintUtilities.printMessageInBox.name, () => {
    let terminalProvider: StringBufferTerminalProvider;
    let terminal: Terminal;

    beforeEach(() => {
      terminalProvider = new StringBufferTerminalProvider(true);
      terminal = new Terminal(terminalProvider);
    });

    afterEach(() => {
      expect(terminalProvider.getAllOutputAsChunks({ asLines: true })).toMatchSnapshot();
    });

    function validateOutput(expectedWidth: number): void {
      const outputLines: string[] = terminalProvider
        .getOutput({ normalizeSpecialCharacters: false })
        .split('\n');
      expect(
        outputLines.every((x) => {
          return AnsiEscape.removeCodes(x).length <= expectedWidth;
        })
      );
    }

    const MESSAGE: string =
      'Lorem ipsum dolor sit amet, consectetuer adipiscing elit. Maecenas porttitor congue massa. Fusce posuere, magna sed pulvinar ultricies, purus lectus malesuada libero, sit amet commodo magna eros quis urna.';

    it('prints a long message wrapped in narrow box', () => {
      PrintUtilities.printMessageInBox(MESSAGE, terminal, { boxWidth: 20 });
      validateOutput(20);
    });

    it('prints a long message wrapped in a wide box', () => {
      PrintUtilities.printMessageInBox(MESSAGE, terminal, { boxWidth: 300 });
      validateOutput(300);
    });

    it('prints a long message wrapped in a box using the console width', () => {
      jest.spyOn(PrintUtilities, 'getConsoleWidth').mockReturnValue(65);

      PrintUtilities.printMessageInBox(MESSAGE, terminal);
      validateOutput(32);
    });

    it('respects spaces and newlines in a pre-formatted message', () => {
      const userMessage: string = [
        'An error occurred while pushing commits to git remote. Please make sure you have installed and enabled git lfs. The easiest way to do that is run the provided setup script:',
        '',
        '    common/scripts/setup.sh',
        ''
      ].join('\n');

      PrintUtilities.printMessageInBox(userMessage, terminal, { boxWidth: 50 });
      validateOutput(50);
    });

    it('Handles a case where there is a word longer than the boxwidth', () => {
      const userMessage: string = [
        'Annnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnn error occurred while pushing commits to git remote. Please make sure you have installed and enabled git lfs. The easiest way to do that is run the provided setup script:',
        '',
        '    common/scripts/setup.sh',
        ''
      ].join('\n');

      PrintUtilities.printMessageInBox(userMessage, terminal, { boxWidth: 50 });
      validateOutput(50);
    });

    it('applies borderColor to all box border characters', () => {
      PrintUtilities.printMessageInBox('Hello world', terminal, { boxWidth: 30, borderColor: Colorize.cyan });
      validateOutput(30);
    });

    it('applies messageColor to message text inside the box', () => {
      PrintUtilities.printMessageInBox('Hello world', terminal, {
        boxWidth: 30,
        messageColor: Colorize.bold
      });
      validateOutput(30);
    });

    it('applies borderColor and messageColor together', () => {
      PrintUtilities.printMessageInBox('Hello world', terminal, {
        boxWidth: 30,
        borderColor: Colorize.gray,
        messageColor: Colorize.bold
      });

      validateOutput(30);
    });

    it('applies borderColor in the banner (wide-content) fallback layout', () => {
      PrintUtilities.printMessageInBox('Hello world', terminal, { boxWidth: 5, borderColor: Colorize.cyan });
      validateOutput(5);
    });

    it('word-wraps a message with a trailing fragment', () => {
      const lines: string[] = PrintUtilities.wrapWordsToLines(
        'This Thursday, we will complete the Node.js version upgrade.  Any pipelines that still have not upgraded will be temporarily disabled.',
        36
      );
      expect(lines).toMatchInlineSnapshot(`
Array [
  "This Thursday, we will complete the",
  "Node.js version upgrade.  Any",
  "pipelines that still have not",
  "upgraded will be temporarily",
  "disabled.",
]
`);

      for (const line of lines) {
        expect(line.length).toBeLessThanOrEqual(36);
      }
    });
  });
});
