// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import { updateJsonText } from '../updateJsonText';

describe(updateJsonText.name, () => {
  it.each([
    [
      'JSON5 keys named like Object.prototype members',
      "{\n  // c\n  map: { constructor: true, 'toString': false, a: 1 }, // m\n}\n",
      { map: { constructor: false, a: 1 } },
      '{\n  // c\n  map: { constructor: false, a: 1 }, // m\n}\n'
    ],
    [
      'a repeated key, an escaped key and a value that contains the name',
      '{\n  "x": "constructor: y", // v\n  "\\u0063onstructor": true,\n  "m": { "constructor": 1, "constructor": 2 }\n}\n',
      { x: 'constructor: y', constructor: false, m: { constructor: 3 } },
      '{\n  "x": "constructor: y", // v\n  "\\u0063onstructor": false,\n  "m": {  "constructor": 3 }\n}\n'
    ],
    [
      'new keys',
      '{\n  "m": {\n    // keep\n    "a": true\n  }\n}\n',
      { m: { a: true, constructor: false } },
      '{\n  "m": {\n    // keep\n    "a": true,\n    "constructor": false\n  }\n}\n'
    ]
  ])('keeps the comments when it updates %s', (description, previousJson, content, expected) => {
    expect(updateJsonText(previousJson, content)).toEqual(expected);
  });

  it.each([
    ['an unterminated comment', '/*', 'a/*'],
    ['an unterminated double-quoted string', '"', '\\"'],
    ['an unterminated single-quoted string', "'", "\\'"]
  ])('reads %s in linear time', (description, start, repeated) => {
    const startTime: number = performance.now();
    expect(() => updateJsonText(`{ "a": 1, ${start}${repeated.repeat(100000)}`, { a: 2 })).toThrow();
    // A quadratic scan takes several seconds.
    expect(performance.now() - startTime).toBeLessThan(1000);
  });
});
