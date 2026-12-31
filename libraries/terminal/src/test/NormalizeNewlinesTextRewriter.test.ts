// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import { Text, NewlineKind } from '@rushstack/node-core-library';
import type { TextRewriterState } from '../TextRewriter';
import { NormalizeNewlinesTextRewriter } from '../NormalizeNewlinesTextRewriter';

function testCase(input: string): void {
  const matcher: NormalizeNewlinesTextRewriter = new NormalizeNewlinesTextRewriter({
    newlineKind: NewlineKind.Lf
  });
  const state: TextRewriterState = matcher.initialize();
  let result: string = '';

  for (let i = 0; i < input.length; ++i) {
    result += matcher.process(state, input[i]);
  }
  result += matcher.close(state);

  expect(result).toEqual(Text.convertToLf(input));
}

describe(NormalizeNewlinesTextRewriter.name, () => {
  it('should duplicate Text.convertToLf()', () => {
    testCase('');
    testCase('\n');
    testCase('\r');
    testCase('\n\n');
    testCase('\r\n');
    testCase('\n\r');
    testCase('\r\r');
    testCase('\n\n\n');
    testCase('\r\n\n');
    testCase('\n\r\n');
    testCase('\r\r\n');
    testCase('\n\n\r');
    testCase('\r\n\r');
    testCase('\n\r\r');
    testCase('\r\r\r');

    testCase('\nX\n\r');
    testCase('\rX\r');
    testCase('\r \n');
    testCase('X');
    testCase('X\r\nY');
  });

  it.each([
    { ensureNewlineAtEnd: undefined, input: 'X\r\nY', expected: 'X\nY' },
    { ensureNewlineAtEnd: false, input: 'X\r\nY', expected: 'X\nY' },
    { ensureNewlineAtEnd: true, input: 'X\r\nY', expected: 'X\nY\n' },
    { ensureNewlineAtEnd: true, input: 'X\r\n', expected: 'X\n' },
    { ensureNewlineAtEnd: true, input: '', expected: '' }
  ])(
    'should convert $input to $expected if ensureNewlineAtEnd is $ensureNewlineAtEnd',
    ({ ensureNewlineAtEnd, input, expected }) => {
      const matcher: NormalizeNewlinesTextRewriter = new NormalizeNewlinesTextRewriter({
        newlineKind: NewlineKind.Lf,
        ensureNewlineAtEnd
      });
      const state: TextRewriterState = matcher.initialize();

      expect(matcher.process(state, input) + matcher.close(state)).toEqual(expected);
    }
  );
});
