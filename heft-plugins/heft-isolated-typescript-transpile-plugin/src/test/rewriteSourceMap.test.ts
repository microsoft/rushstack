// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import { decode, encode } from '@jridgewell/sourcemap-codec';

import { rewriteSourceMap } from '../rewriteSourceMap';

describe('rewriteSourceMap', () => {
  const input: string = '/src/input.ts';
  const relative: string = '../src/input.ts';

  it('ends the previous mapping at a synthesized span and preserves later named mappings', () => {
    const map = {
      version: 3,
      sources: [input, '/src/unrelated.ts'],
      sourcesContent: ['input', 'unrelated'],
      names: ['value'],
      mappings: encode([[[0, 0, 2, 1], [5, 1, 0, 0], [7, 0, 3, 1, 0], [10]]])
    };
    const result: typeof map = JSON.parse(rewriteSourceMap(JSON.stringify(map), input, relative));
    expect(result.sources).toEqual([relative]);
    expect(result.sourcesContent).toEqual(['input']);
    expect(result.names).toEqual(map.names);
    expect(decode(result.mappings)).toEqual([[[0, 0, 2, 1], [5], [7, 0, 3, 1, 0], [10]]]);
  });

  it('only rewrites the path for a single source', () => {
    const map = { sources: [input], mappings: 'AAAA' };
    expect(rewriteSourceMap(JSON.stringify(map), input, relative)).toBe(
      JSON.stringify({ ...map, sources: [relative] })
    );
  });

  it('preserves composed mappings into the body of another source', () => {
    const sources: string[] = [input, '/src/other.ts'];
    const mappings: string = encode([
      [
        [0, 1, 0, 0],
        [3, 1, 1, 0]
      ]
    ]);
    expect(JSON.parse(rewriteSourceMap(JSON.stringify({ sources, mappings }), input, relative))).toEqual({
      sources: [relative, sources[1]],
      mappings
    });
  });
});
