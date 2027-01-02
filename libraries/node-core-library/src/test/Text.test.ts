// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import * as os from 'node:os';
import { Readable } from 'node:stream';

import { NewlineKind, Text } from '../Text';

describe(Text.name, () => {
  describe(Text.padEnd.name, () => {
    it("Throws an exception if the padding character isn't a single character", () => {
      expect(() => Text.padEnd('123', 1, '')).toThrow();
      expect(() => Text.padEnd('123', 1, '  ')).toThrow();
    });

    it("Doesn't change the string if it's already at or greater than the minimum length", () => {
      expect(Text.padEnd('12345', 5)).toEqual('12345');
      expect(Text.padEnd('123456', 5)).toEqual('123456');
      expect(Text.padEnd('12345', 5, '0')).toEqual('12345');
      expect(Text.padEnd('123456', 5, '0')).toEqual('123456');
    });

    it('Appends the default character (spaces) to the end of a string', () => {
      expect(Text.padEnd('', 5)).toEqual('     ');
      expect(Text.padEnd('123', 5)).toEqual('123  ');
    });

    it('Appends the characters to the end of a string', () => {
      expect(Text.padEnd('', 5, '0')).toEqual('00000');
      expect(Text.padEnd('123', 5, '0')).toEqual('12300');
    });
  });

  describe(Text.padStart.name, () => {
    it("Throws an exception if the padding character isn't a single character", () => {
      expect(() => Text.padStart('123', 1, '')).toThrow();
      expect(() => Text.padStart('123', 1, '  ')).toThrow();
    });

    it("Doesn't change the string if it's already at or greater than the minimum length", () => {
      expect(Text.padStart('12345', 5)).toEqual('12345');
      expect(Text.padStart('123456', 5)).toEqual('123456');
      expect(Text.padStart('12345', 5, '0')).toEqual('12345');
      expect(Text.padStart('123456', 5, '0')).toEqual('123456');
    });

    it('Appends the default character (spaces) to the end of a string', () => {
      expect(Text.padStart('', 5)).toEqual('     ');
      expect(Text.padStart('123', 5)).toEqual('  123');
    });

    it('Appends the characters to the end of a string', () => {
      expect(Text.padStart('', 5, '0')).toEqual('00000');
      expect(Text.padStart('123', 5, '0')).toEqual('00123');
    });
  });

  describe(Text.truncateWithEllipsis.name, () => {
    it('Throws an exception if the maximum length is less than zero', () => {
      expect(() => Text.truncateWithEllipsis('123', -1)).toThrow();
    });

    it("Doesn't change the string if it's already shorter than the maximum length", () => {
      expect(Text.truncateWithEllipsis('', 2)).toEqual('');
      expect(Text.truncateWithEllipsis('1', 2)).toEqual('1');
      expect(Text.truncateWithEllipsis('12', 2)).toEqual('12');

      expect(Text.truncateWithEllipsis('123', 5)).toEqual('123');
      expect(Text.truncateWithEllipsis('1234', 5)).toEqual('1234');
    });

    it('Truncates strings', () => {
      expect(Text.truncateWithEllipsis('123', 0)).toEqual('');
      expect(Text.truncateWithEllipsis('123', 2)).toEqual('12');
      expect(Text.truncateWithEllipsis('12345', 5)).toEqual('12345');
      expect(Text.truncateWithEllipsis('123456', 5)).toEqual('12...');
    });

    it('Never returns more than maximumLength characters', () => {
      expect(Text.truncateWithEllipsis('12345', 0)).toEqual('');
      expect(Text.truncateWithEllipsis('12345', 2)).toEqual('12');
    });
  });

  describe(Text.convertToLf.name, () => {
    it('degenerate adjacent newlines', () => {
      expect(Text.convertToLf('')).toEqual('');
      expect(Text.convertToLf('\n')).toEqual('\n');
      expect(Text.convertToLf('\r')).toEqual('\n');
      expect(Text.convertToLf('\n\n')).toEqual('\n\n');
      expect(Text.convertToLf('\r\n')).toEqual('\n');
      expect(Text.convertToLf('\n\r')).toEqual('\n');
      expect(Text.convertToLf('\r\r')).toEqual('\n\n');
      expect(Text.convertToLf('\n\n\n')).toEqual('\n\n\n');
      expect(Text.convertToLf('\r\n\n')).toEqual('\n\n');
      expect(Text.convertToLf('\n\r\n')).toEqual('\n\n');
      expect(Text.convertToLf('\r\r\n')).toEqual('\n\n');
      expect(Text.convertToLf('\n\n\r')).toEqual('\n\n');
      expect(Text.convertToLf('\r\n\r')).toEqual('\n\n');
      expect(Text.convertToLf('\n\r\r')).toEqual('\n\n');
      expect(Text.convertToLf('\r\r\r')).toEqual('\n\n\n');
    });
    it('degenerate mixed newlines', () => {
      expect(Text.convertToLf('\nX\n\r')).toEqual('\nX\n');
      expect(Text.convertToLf('\rX\r')).toEqual('\nX\n');
      expect(Text.convertToLf('\r \n')).toEqual('\n \n');
    });
  });

  describe(Text.ensureTrailingNewline.name, () => {
    it('appends the requested newline', () => {
      expect(Text.ensureTrailingNewline('abc')).toEqual('abc\n');
      expect(Text.ensureTrailingNewline('abc', NewlineKind.CrLf)).toEqual('abc\r\n');
      expect(Text.ensureTrailingNewline('abc', NewlineKind.OsDefault)).toEqual(`abc${os.EOL}`);
    });

    it('keeps an existing newline', () => {
      expect(Text.ensureTrailingNewline('abc\n', NewlineKind.CrLf)).toEqual('abc\n');
      expect(Text.ensureTrailingNewline('abc\r\n', NewlineKind.OsDefault)).toEqual('abc\r\n');
    });
  });

  describe(Text.escapeRegExp.name, () => {
    it('escapes special characters', () => {
      expect(Text.escapeRegExp('')).toEqual('');
      expect(Text.escapeRegExp('abc')).toEqual('abc');
      expect(Text.escapeRegExp('a.c')).toEqual('a\\.c');
      expect(Text.escapeRegExp('a*c')).toEqual('a\\*c');
      expect(Text.escapeRegExp('a?c')).toEqual('a\\?c');
      expect(Text.escapeRegExp('a+c')).toEqual('a\\+c');
      expect(Text.escapeRegExp('a{c')).toEqual('a\\{c');
      expect(Text.escapeRegExp('a}c')).toEqual('a\\}c');
      expect(Text.escapeRegExp('a(c')).toEqual('a\\(c');
      expect(Text.escapeRegExp('a)c')).toEqual('a\\)c');
      expect(Text.escapeRegExp('a[c')).toEqual('a\\[c');
      expect(Text.escapeRegExp('a]c')).toEqual('a\\]c');
      expect(Text.escapeRegExp('a|c')).toEqual('a\\|c');
      expect(Text.escapeRegExp('a^c')).toEqual('a\\^c');
      expect(Text.escapeRegExp('a$c')).toEqual('a\\$c');
      expect(Text.escapeRegExp('a\\c')).toEqual('a\\\\c');
    });
  });

  describe(Text.reverse.name, () => {
    it('keeps surrogate pairs together when reversing text', () => {
      expect(Text.reverse('A🌍B🚀')).toBe('🚀B🌍A');
      expect(Text.reverse('abc')).toBe('cba');
      expect(Text.reverse('')).toBe('');
    });
  });

  describe(Text.splitByNewLines.name, () => {
    it('splits a string by newlines', () => {
      expect(Text.splitByNewLines(undefined)).toEqual(undefined);
      expect(Text.splitByNewLines('')).toEqual(['']);
      expect(Text.splitByNewLines('abc')).toEqual(['abc']);
      expect(Text.splitByNewLines('a\nb\nc')).toEqual(['a', 'b', 'c']);
      expect(Text.splitByNewLines('a\nb\nc\n')).toEqual(['a', 'b', 'c', '']);
      expect(Text.splitByNewLines('a\nb\nc\n\n')).toEqual(['a', 'b', 'c', '', '']);
      expect(Text.splitByNewLines('\n\na\nb\nc\n\n')).toEqual(['', '', 'a', 'b', 'c', '', '']);
      expect(Text.splitByNewLines('a\r\nb\nc')).toEqual(['a', 'b', 'c']);
    });
  });

  describe(Text.readLinesFromIterable.name, () => {
    it('reads lines from chunks', () => {
      expect(Array.from(Text.readLinesFromIterable(['a\nb', 'c\n', 'd']))).toEqual(['a', 'bc', 'd']);
      expect(Array.from(Text.readLinesFromIterable(['a\r\nb\r\n']))).toEqual(['a', 'b']);
    });

    it('does not split a "\\r\\n" newline that spans two chunks', () => {
      expect(Array.from(Text.readLinesFromIterable(['a\r', '\nb']))).toEqual(['a', 'b']);
      expect(Array.from(Text.readLinesFromIterable(['a\n', '\rb']))).toEqual(['a', 'b']);
      expect(Array.from(Text.readLinesFromIterable(['a\r', '\n']))).toEqual(['a']);
      expect(Array.from(Text.readLinesFromIterable(['a\r', '\nb'], { ignoreEmptyLines: true }))).toEqual([
        'a',
        'b'
      ]);
    });

    it('does not corrupt a character whose bytes span two chunks', async () => {
      const bytes: Buffer = Buffer.from('aé\n€\n😀');
      for (let i: number = 1; i < bytes.length; i++) {
        const chunks: Buffer[] = [bytes.subarray(0, i), bytes.subarray(i)];
        expect(Array.from(Text.readLinesFromIterable(chunks))).toEqual(['aé', '€', '😀']);

        const lines: string[] = [];
        for await (const line of Text.readLinesFromIterableAsync(Readable.from(chunks))) {
          lines.push(line);
        }
        expect(lines).toEqual(['aé', '€', '😀']);
      }
    });

    it('keeps an incomplete character before the string chunk that follows it', async () => {
      const chunks: (string | Buffer)[] = [Buffer.from([0x61, 0xc3]), 'b\n', Buffer.from('é')];
      expect(Array.from(Text.readLinesFromIterable(chunks))).toEqual(['a\uFFFDb', 'é']);

      const lines: string[] = [];
      for await (const line of Text.readLinesFromIterableAsync(Readable.from(chunks))) {
        lines.push(line);
      }
      expect(lines).toEqual(['a\uFFFDb', 'é']);
    });

    it('returns a line as soon as its newline arrives', () => {
      const lines: Iterator<string> = Text.readLinesFromIterable(
        (function* (): Iterable<string> {
          yield 'a\n';
          throw new Error('The next chunk was read too early');
        })()
      )[Symbol.iterator]();
      expect(lines.next().value).toEqual('a');
    });

    it('keeps blank lines and a trailing newline at the end of the input', () => {
      expect(Array.from(Text.readLinesFromIterable(['a\r', '\r', 'b']))).toEqual(['a', '', 'b']);
      expect(Array.from(Text.readLinesFromIterable(['a\n']))).toEqual(['a']);
      expect(Array.from(Text.readLinesFromIterable(['a\n\n']))).toEqual(['a', '']);
    });
  });
});
