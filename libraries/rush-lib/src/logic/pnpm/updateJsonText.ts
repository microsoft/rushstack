// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import { JsonFile, type JsonObject, Objects } from '@rushstack/node-core-library';

// The tokens of JSON with comments and JSON5: comments, strings, other words, whitespace and punctuation
const JSON_TOKEN_REGEX: RegExp =
  /\/\/[^\n]*|\/\*[\s\S]*?\*\/|"(?:[^"\\]|\\[\s\S])*"|'(?:[^'\\]|\\[\s\S])*'|[^\s,:{}[\]"'/]+|\s+|[\s\S]/g;

/**
 * Updates JSON text like JsonFile.updateString(), which keeps its comments.
 *
 * @remarks
 * jju ignores the keys of the existing text that are named like Object.prototype members, such as a package named
 * "constructor", and then writes them again or keeps removed ones. So they are renamed to unique placeholders while
 * jju updates the text, and then restored.
 */
export function updateJsonText(previousJson: string, content: JsonObject): string {
  const newJson: JsonObject = JSON.parse(JSON.stringify(content));
  let prefix: string = 'rushReservedKey';
  while (previousJson.includes(prefix) || JSON.stringify(newJson).includes(prefix)) prefix += 'X';
  const names: string[] = [];
  // The original text of the keys that are renamed, so that they keep their quotes
  const keyTokens: string[] = [];
  let renamedJson: string = '';
  let position: number = 0;
  let key: RegExpMatchArray | undefined;
  for (const token of previousJson.matchAll(JSON_TOKEN_REGEX)) {
    const [text] = token;
    if (/^(?:\s|\/[/*])/.test(text)) continue;
    if (text === ':' && key) {
      // Read the key like JsonFile, which also accepts single quotes, escapes, and no quotes in JSON5.
      const [name] = Object.keys(JsonFile.parseString(`{${key[0]}:0}`));
      if (name in Object.prototype) {
        const start: number = key.index ?? 0;
        renamedJson += `${previousJson.slice(position, start)}"${prefix}${names.push(name) - 1}"`;
        position = start + key[0].length;
        keyTokens.push(key[0]);
      }
    }
    key = /^[,:{}[\]/]$/.test(text) ? undefined : token;
  }
  renamedJson += previousJson.slice(position);

  const withPlaceholders = (oldValue: unknown, newValue: unknown): unknown => {
    if (Array.isArray(newValue)) {
      const oldArray: unknown[] = Array.isArray(oldValue) ? oldValue : [];
      return newValue.map((entry: unknown, i: number) => withPlaceholders(oldArray[i], entry));
    }
    if (!Objects.isRecord(newValue)) return newValue;
    const old: Record<string, unknown> = Objects.isRecord(oldValue) ? oldValue : {};
    const result: Record<string, unknown> = {};
    for (const [name, entry] of Object.entries(newValue)) {
      // Keep the last of repeated keys, which JsonFile reads. jju removes the others.
      const placeholder: string = !(name in Object.prototype)
        ? name
        : (Object.keys(old)
            .filter((k: string) => k.startsWith(prefix) && names[+k.slice(prefix.length)] === name)
            .pop() ?? `${prefix}${names.push(name) - 1}`);
      // A placeholder is never named like an Object.prototype member.
      result[placeholder] = withPlaceholders(old[placeholder], entry);
    }
    return result;
  };

  const updatedJson: string = JsonFile.updateString(
    renamedJson,
    withPlaceholders(JsonFile.parseString(renamedJson), newJson) as JsonObject
  );
  // jju keeps the quotes of an existing key, and quotes a new one like the other keys of the text.
  return updatedJson.replace(
    new RegExp(`(["']?)${prefix}(\\d+)\\1`, 'g'),
    (match: string, quote: string, index: string) => keyTokens[+index] ?? `${quote}${names[+index]}${quote}`
  );
}
