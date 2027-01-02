// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import { Objects, type JsonObject } from '@rushstack/node-core-library';

// The value that the file itself must contain. The JSON value `null` hides the setting of a file that is extended.
// eslint-disable-next-line @rushstack/no-new-null
export type FileSetting<T> = T | null | undefined;

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function getStringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === 'string') : [];
}

// The same value, whichever order the packages of a list or the entries of a map have
export function getBuildSettingKey(value: readonly string[] | Record<string, boolean> | undefined): string {
  if (value === undefined) {
    return 'undefined';
  }

  return JSON.stringify(
    Array.isArray(value) ? Array.from(new Set(value)).sort() : Object.entries(value).sort()
  );
}

// Throws if `inheritedEntries` is defined, even if it is empty: an empty list or map still takes part in
// the "cannot both be specified" validation, and so does a value that is not a list or map.
function throwIfInherited(
  settingName: string,
  filename: string,
  inheritedEntries: readonly string[] | undefined
): void {
  if (inheritedEntries !== undefined) {
    throw new Error(
      `Cannot change "${settingName}" in ${filename} because ` +
        (inheritedEntries.length > 0
          ? `${inheritedEntries.map((entry) => `"${entry}"`).join(', ')} come from a file that it extends. `
          : 'a value without packages comes from a file that it extends. ') +
        'Change the file that defines them instead' +
        (settingName === 'globalAllowBuilds'
          ? '.'
          : ' (move the packages of the legacy "globalOnlyBuiltDependencies" and ' +
            '"globalNeverBuiltDependencies" settings into "globalAllowBuilds" there).')
    );
  }
}

// Returns what the file itself must contain so that the list, after the file was merged with the files that
// it extends, becomes `newList`: arrays are appended to the inherited ones unless the file replaces them, and
// `null` hides them. The entries that only the files that it extends define cannot be removed. A list that the
// file hides is written as a whole, and replaces the inherited one (see replaceInheritanceOfHiddenSetting), so
// that it keeps hiding the inherited entries, including the ones that the files that it extends add later.
export function getFileListSetting(
  settingName: string,
  filename: string,
  fileValue: unknown,
  inheritanceType: string | undefined,
  inherited: readonly string[] | undefined,
  newList: readonly string[] | undefined
): FileSetting<string[]> {
  const isHidden: boolean = fileValue === null;
  if (newList === undefined) {
    // Removing the file's list or leaving it out would make the inherited list visible
    throwIfInherited(settingName, filename, isHidden ? undefined : inherited);
    return isHidden ? null : undefined;
  }

  if (isHidden || (inheritanceType === 'replace' && Array.isArray(fileValue))) {
    // The inherited list is not part of the merged one, so the file must contain all of the new list
    return Array.from(new Set(newList));
  }

  const fileList: string[] = getStringArray(fileValue);
  const inheritedEntries: readonly string[] = inherited ?? [];
  const missing: string[] = inheritedEntries.filter((entry) => !newList.includes(entry));
  throwIfInherited(settingName, filename, missing.length > 0 ? missing : undefined);

  const result: string[] = Array.from(
    new Set([
      ...fileList.filter((entry) => newList.includes(entry)),
      ...newList.filter((entry) => !inheritedEntries.includes(entry) && !fileList.includes(entry))
    ])
  );
  // The file needs no list of its own when the inherited list already is the new one, but an empty list that
  // nothing else defines must be saved, because it is not the same as no list
  return result.length === 0 && fileValue === undefined && inherited !== undefined ? undefined : result;
}

// A map that a file defines replaces the map of the file that it extends, unless the file merges them. A
// replacing file must contain the whole new map whenever it differs from the merged one. A merging file keeps
// what it has and only changes the entries whose merged value must change: `null` removes an inherited entry,
// and an entry that only the file defines is deleted. The setting cannot be removed while a file that it extends
// defines it, because it would be inherited again, but `null` keeps hiding it.
export function getFileMapSetting(
  settingName: string,
  filename: string,
  fileValue: unknown,
  inheritanceType: string | undefined,
  inherited: Record<string, boolean> | undefined,
  newMap: Record<string, boolean> | undefined
): FileSetting<Record<string, FileSetting<boolean>>> {
  const isHidden: boolean = fileValue === null;
  if (newMap === undefined) {
    // Removing the file's map or leaving it out would make the inherited map visible
    throwIfInherited(
      settingName,
      filename,
      isHidden || inherited === undefined ? undefined : Object.keys(inherited)
    );
    return isHidden ? null : undefined;
  }

  const fileMap: Record<string, FileSetting<boolean>> | undefined = isRecord(fileValue)
    ? (fileValue as Record<string, FileSetting<boolean>>)
    : undefined;
  if (!isHidden && (fileMap || inherited) && inheritanceType === 'merge') {
    const merged: Record<string, boolean> = { ...inherited };
    for (const [key, value] of Object.entries(fileMap ?? {})) {
      if (typeof value === 'boolean') {
        merged[key] = value;
      } else {
        delete merged[key];
      }
    }

    if (getBuildSettingKey(merged) === getBuildSettingKey(newMap)) {
      return fileMap;
    }

    const result: Record<string, FileSetting<boolean>> = { ...fileMap };
    for (const [key, value] of Object.entries(newMap)) {
      if (merged[key] !== value) {
        result[key] = value;
      }
    }
    for (const key of Object.keys(merged)) {
      if (!Object.prototype.hasOwnProperty.call(newMap, key)) {
        if (inherited && Object.prototype.hasOwnProperty.call(inherited, key)) {
          result[key] = null;
        } else {
          delete result[key];
        }
      }
    }
    return result;
  }

  // The map after the file was merged with the files that it extends, which is undefined if none defines it.
  // An empty map is not the same as no map, because it replaces an inherited map or the legacy lists.
  const merged: Record<string, boolean> | undefined =
    (fileMap as Record<string, boolean> | undefined) ?? (isHidden ? undefined : inherited);
  if (getBuildSettingKey(merged) === getBuildSettingKey(newMap)) {
    // Keep what the file has, including an explicit empty map that replaces an inherited one
    return fileMap;
  }

  return { ...newMap };
}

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

// The settings that rush-pnpm saves from the changes that PNPM made to the files that Rush generated
export type PnpmSyncedSetting = 'globalPatchedDependencies' | 'globalCatalogs';
export type PnpmSyncedSettingValue = Record<string, unknown> | undefined;

export interface IFileSyncedSetting {
  value: FileSetting<Record<string, unknown>>;
  // Whether the file must start to merge its map with the inherited one
  merges?: boolean;
}

export function copySyncedSetting(value: PnpmSyncedSettingValue): PnpmSyncedSettingValue {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

// Returns what the file itself must contain so that the map setting, after the file is merged with the files that it
// extends, becomes `newValue`. A file that merges its map with an inherited one keeps what it has, including the
// entries that hide inherited ones and the inheritance types of its entries, and only changes the entries that
// differ, so that later changes to the inherited ones still apply. For the same reason, a file without a map of
// its own starts to merge one with the inherited map. An entry that only an extended file defines cannot be removed,
// which the verification of the merged setting reports.
export function getFileSyncedSetting(
  current: PnpmSyncedSettingValue,
  fileJson: JsonObject,
  settingName: PnpmSyncedSetting,
  newValue: PnpmSyncedSettingValue,
  normalize: (value: PnpmSyncedSettingValue) => PnpmSyncedSettingValue
): IFileSyncedSetting {
  const fileValue: unknown = fileJson[settingName];
  if (newValue === undefined) {
    // Keep hiding an inherited map
    return { value: fileValue === null ? null : undefined };
  }

  const inheritanceType: string | undefined = getInheritanceType(fileJson, settingName);
  const inheritsMap: boolean = fileValue === undefined && inheritanceType === undefined;
  if (fileValue === null || (inheritanceType !== 'merge' && !inheritsMap) || !fileJson.extends || !current) {
    return { value: newValue };
  }

  // Every entry that the file doesn't own is inherited. Use the same merged snapshot we verified;
  // reading the parent again here could turn a concurrent edit into an unintended local override.
  const value: Record<string, unknown> = getChangedEntries(
    isRecord(fileValue) ? fileValue : {},
    current,
    newValue,
    normalize
  );
  if (!inheritsMap) {
    return { value };
  }
  // Without any entries of its own, the file keeps inheriting the whole map.
  return Object.keys(value).length > 0 ? { value, merges: true } : { value: undefined };
}

// The entries that a file that merges its map with the inherited one must have, given what it has, the map that it
// merges to now and the one that it must merge to. An entry that the file has with the inheritance type "merge"
// changes in the same way, because copying its merged entries would keep them from following the inherited ones.
function getChangedEntries(
  fileMap: Record<string, unknown>,
  current: Record<string, unknown>,
  newMap: Record<string, unknown>,
  normalize?: (value: PnpmSyncedSettingValue) => PnpmSyncedSettingValue
): Record<string, unknown> {
  const normalizedCurrent: Record<string, unknown> = (normalize ? normalize(current) : current) ?? {};
  const normalizedNew: Record<string, unknown> = (normalize ? normalize(newMap) : newMap) ?? {};
  const entries: Map<string, unknown> = new Map(Object.entries(fileMap));
  for (const [key, entry] of Object.entries(newMap)) {
    if (
      Object.hasOwn(normalizedCurrent, key) &&
      Objects.areDeepEqual(normalizedCurrent[key], normalizedNew[key])
    ) {
      continue;
    }
    const fileEntry: unknown = Object.hasOwn(fileMap, key) ? fileMap[key] : undefined;
    const currentEntry: unknown = Object.hasOwn(current, key) ? current[key] : undefined;
    entries.set(
      key,
      isRecord(fileEntry) &&
        isRecord(currentEntry) &&
        isRecord(entry) &&
        getInheritanceType(fileMap, key) === 'merge'
        ? getChangedEntries(fileEntry, currentEntry, entry)
        : entry
    );
  }
  for (const key of Object.keys(current)) {
    if (!Object.hasOwn(newMap, key)) {
      entries.delete(key);
      // An inheritance type without the entry that it applies to does not load.
      entries.delete(getInheritanceTypeKey(key));
    }
  }
  return Object.fromEntries(entries);
}
