// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import { Objects, type JsonObject } from '@rushstack/node-core-library';

export function getInheritanceTypeKey(settingName: string): string {
  return `$${settingName}.inheritanceType`;
}

// The explicit inheritance type of a setting of the file: "append", "merge" or "replace"
export function getInheritanceType(fileJson: JsonObject, settingName: string): string | undefined {
  const inheritanceType: unknown = fileJson[getInheritanceTypeKey(settingName)];
  return typeof inheritanceType === 'string' ? inheritanceType.toLowerCase() : undefined;
}

// A file that hides a setting with null and then writes a whole new value must replace the setting of the file
// that it extends, because "merge" or "append" (the default for a list) would bring back what the file hid, now
// or when that file changes later.
export function replaceInheritanceOfHiddenSetting(
  content: JsonObject,
  fileJson: JsonObject,
  settingName: string
): void {
  const newValue: unknown = content[settingName];
  if (fileJson[settingName] !== null || newValue === null || newValue === undefined) {
    return;
  }

  const inheritanceType: string =
    getInheritanceType(fileJson, settingName) ?? (Array.isArray(newValue) ? 'append' : 'replace');
  if (inheritanceType !== 'replace') {
    content[getInheritanceTypeKey(settingName)] = 'replace';
  }
}

// Preserve the file's overrides and inheritance directives. A named catalog can itself use "merge".
export function getLocalCatalogEntries(
  file: JsonObject,
  current: JsonObject,
  updated: JsonObject
): JsonObject {
  const entries: Map<string, unknown> = new Map(Object.entries(file));
  for (const [key, value] of Object.entries(updated)) {
    const before: unknown = Object.hasOwn(current, key) ? current[key] : undefined;
    if (Objects.areDeepEqual(before, value)) continue;
    const own: unknown = Object.hasOwn(file, key) ? file[key] : undefined;
    if (
      Objects.isRecord(before) &&
      Objects.isRecord(value) &&
      (own === undefined || getInheritanceType(file, key) === 'merge')
    ) {
      // Replacing an inherited catalog would pin every unchanged package in it to today's version.
      if (own === undefined) entries.set(getInheritanceTypeKey(key), 'merge');
      entries.set(key, getLocalCatalogEntries(Objects.isRecord(own) ? own : {}, before, value));
    } else {
      entries.set(key, value);
    }
  }
  for (const key of Object.keys(current)) {
    if (!Object.hasOwn(updated, key)) {
      entries.delete(key);
      entries.delete(getInheritanceTypeKey(key));
    }
  }
  return Object.fromEntries(entries);
}
