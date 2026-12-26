// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import { isAbsolute, normalize } from 'node:path';

import { decode, encode, type SourceMapMappings } from '@jridgewell/sourcemap-codec';

interface ISourceMap {
  version: 3;
  sources: string[];
  sourcesContent?: string[];
  sourceRoot?: string;
  names: string[];
  mappings: string;
}

export function rewriteSourceMap(map: string, srcFilePath: string, relativeSrcFilePath: string): string {
  const parsedMap: ISourceMap = JSON.parse(map);
  const { sources, sourcesContent } = parsedMap;
  // SWC can attach a synthesized ES5 template literal span to the start of another
  // file loaded by this worker. Leave composed maps with other original positions alone.
  if (sources.length === 2 && normalize(sources[0]) === normalize(srcFilePath) && isAbsolute(sources[1])) {
    const mappings: SourceMapMappings = decode(parsedMap.mappings);
    const hasOriginalPositions: boolean = mappings.some((line) =>
      line.some((segment) => segment[1] === 1 && (segment[2] !== 0 || segment[3] !== 0))
    );
    if (!hasOriginalPositions) {
      for (const line of mappings) {
        for (let i: number = 0; i < line.length; i++) {
          if (line[i][1] === 1) {
            // Keep the generated column to end the preceding mapping.
            line[i] = [line[i][0]];
          }
        }
      }
      parsedMap.mappings = encode(mappings);
      sources.pop();
      sourcesContent?.splice(1);
    }
  }

  sources[0] = relativeSrcFilePath;
  return JSON.stringify(parsedMap);
}
