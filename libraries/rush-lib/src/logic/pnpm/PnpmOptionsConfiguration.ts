// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import {
  Async,
  FileSystem,
  Import,
  JsonFile,
  type JsonObject,
  Objects,
  Path
} from '@rushstack/node-core-library';
import { NonProjectConfigurationFile } from '@rushstack/heft-config-file';
import { ConsoleTerminalProvider, Terminal } from '@rushstack/terminal';

import {
  type IPackageManagerOptionsJsonBase,
  PackageManagerOptionsConfigurationBase
} from '../base/BasePackageManagerOptionsConfiguration';
import { EnvironmentConfiguration, EnvironmentVariableNames } from '../../api/EnvironmentConfiguration';
import schemaJson from '../../schemas/pnpm-config.schema.json';
import {
  checkMissingPnpmConfig,
  checkPnpmFilePublication,
  trySavePnpmConfigFile
} from './PnpmFilePublication';

const BUILD_POLICY_GUIDANCE: string =
  'For PNPM 10.x, use "globalOnlyBuiltDependencies" to allow builds or "globalNeverBuiltDependencies" to deny them. ' +
  'For PNPM 10.26 and newer (required for PNPM 11 and newer), use "globalAllowBuilds".';

/** PNPM may remove relative path segments or make paths absolute when rewriting unchanged patches. */
export function normalizePatchedDependencies(
  patchedDependencies: Record<string, string> | undefined,
  commonTempFolder: string
): Record<string, string> | undefined {
  if (!patchedDependencies) return undefined;
  const normalized: Record<string, string> = {};
  for (const [dependency, patchPath] of Object.entries(patchedDependencies)) {
    const absolutePath: string = path.resolve(commonTempFolder, patchPath);
    normalized[dependency] = Path.isUnder(absolutePath, commonTempFolder)
      ? Path.convertToSlashes(path.relative(commonTempFolder, absolutePath))
      : patchPath;
  }
  return normalized;
}

/**
 * PNPM can rewrite an unchanged mapping as an absolute path, also outside the common temp folder.
 * Keeps the previous path of each mapping that still refers to the same file.
 */
export function keepUnchangedPatchPaths(
  patchedDependencies: Record<string, string> | undefined,
  previous: Record<string, string> | undefined,
  commonTempFolder: string
): Record<string, string> | undefined {
  if (!patchedDependencies || !previous) return patchedDependencies;
  const result: Record<string, string> = { ...patchedDependencies };
  for (const [dependency, patchPath] of Object.entries(patchedDependencies)) {
    const previousPath: string | undefined = Object.hasOwn(previous, dependency)
      ? previous[dependency]
      : undefined;
    if (
      previousPath !== undefined &&
      path.resolve(commonTempFolder, previousPath) === path.resolve(commonTempFolder, patchPath)
    ) {
      result[dependency] = previousPath;
    }
  }
  return result;
}

/**
 * The `pnpm-workspace.yaml` settings that Rush generates or passes to PNPM on the command line,
 * mapped to guidance about the pnpm-config.json setting to use instead.
 */
const RUSH_MANAGED_PNPM_WORKSPACE_SETTINGS: ReadonlyMap<string, string> = new Map([
  ['packages', 'Rush adds the projects from rush.json.'],
  ['catalog', 'Use "globalCatalogs" instead.'],
  ['catalogs', 'Use "globalCatalogs" instead.'],
  [
    'dir',
    'Rush selects the folder that PNPM runs in, so the setting is not supported for Rush-managed ' +
      'workspaces. To choose a folder for one command, pass "--dir" to "rush-pnpm".'
  ],
  ['allowBuilds', BUILD_POLICY_GUIDANCE],
  ['onlyBuiltDependencies', BUILD_POLICY_GUIDANCE],
  ['neverBuiltDependencies', BUILD_POLICY_GUIDANCE],
  ['overrides', 'Use "globalOverrides" instead.'],
  ['packageExtensions', 'Use "globalPackageExtensions" instead.'],
  ['peerDependencyRules', 'Use "globalPeerDependencyRules" instead.'],
  ['allowedDeprecatedVersions', 'Use "globalAllowedDeprecatedVersions" instead.'],
  ['patchedDependencies', 'Use "rush-pnpm patch-commit" instead.'],
  ['ignoredOptionalDependencies', 'Use "globalIgnoredOptionalDependencies" instead.'],
  ['trustPolicy', 'Use "trustPolicy" instead.'],
  ['trustPolicyExclude', 'Use "trustPolicyExclude" instead.'],
  ['trustPolicyIgnoreAfter', 'Use "trustPolicyIgnoreAfterMinutes" instead.'],
  ['minimumReleaseAge', 'Use "minimumReleaseAgeMinutes" instead.'],
  ['minimumReleaseAgeExclude', 'Use "minimumReleaseAgeExclude" instead.'],
  ['autoInstallPeers', 'Use "autoInstallPeers" instead.'],
  ['resolutionMode', 'Use "resolutionMode" instead.'],
  ['strictPeerDependencies', 'Use "strictPeerDependencies" instead.'],
  ['storeDir', 'Use "pnpmStore" or the RUSH_PNPM_STORE_PATH environment variable instead.'],
  [
    'enableGlobalVirtualStore',
    `Use the ${EnvironmentVariableNames.RUSH_PNPM_ENABLE_GLOBAL_VIRTUAL_STORE} environment variable instead.`
  ],
  ['linkWorkspacePackages', 'Rush links workspace projects using the "workspace:" protocol.'],
  ['pnpmfile', 'Use the .pnpmfile.cjs file in the Rush configuration folder instead.'],
  ['globalPnpmfile', 'Use the .pnpmfile.cjs file in the Rush configuration folder instead.']
]);

// Each options instance belongs to a single Rush configuration, possibly shared by several subspaces.
export const invalidateProjectGraphByPnpmOptions: WeakMap<PnpmOptionsConfiguration, () => void> =
  new WeakMap();

// The new values of the settings, after pnpm-config.json was merged with the files that it extends.
// A property that is present with the value `undefined` removes the setting.
interface IBuildSettingsUpdate {
  globalNeverBuiltDependencies?: string[] | undefined;
  globalOnlyBuiltDependencies?: string[] | undefined;
  globalAllowBuilds?: Record<string, boolean> | undefined;
}

export type PnpmBuildSetting = keyof IBuildSettingsUpdate | 'ignoredBuiltDependencies';

// The value that the file itself must contain. The JSON value `null` hides the setting of a file that is extended.
// eslint-disable-next-line @rushstack/no-new-null
type FileSetting<T> = T | null | undefined;

// The build settings that the files which pnpm-config.json extends define, merged with each other. A setting
// that none of those files defines is undefined.
interface IInheritedBuildSettings {
  globalNeverBuiltDependencies?: string[];
  globalOnlyBuiltDependencies?: string[];
  globalAllowBuilds?: Record<string, boolean>;
}

// The settings of the file after it was merged with the files that it extends, as far as the approval of builds
// changes or depends on them
interface IEffectiveSettings {
  globalNeverBuiltDependencies: string[] | undefined;
  globalOnlyBuiltDependencies: string[] | undefined;
  globalAllowBuilds: Record<string, boolean> | undefined;
  pnpmWorkspaceSettings: Record<string, unknown> | undefined;
}

function deleteStagedBuildFileAsync(temporary: string): Promise<void> {
  return Async.runWithRetriesAsync({
    action: () => FileSystem.deleteFileAsync(temporary),
    maxRetries: 3,
    retryDelayMs: 100
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export const PNPM_MANIFEST_BUILD_SETTINGS: readonly string[] = [
  'allowBuilds',
  'onlyBuiltDependencies',
  'neverBuiltDependencies',
  'ignoredBuiltDependencies'
];

/** Extra fields merged into the generated package.json after Rush's own PNPM 10 settings. */
export function getPnpmManifestSettings(
  options: Pick<IPnpmOptionsJson, 'unsupportedPackageJsonSettings'>
): Record<string, unknown> {
  const extra: unknown = options.unsupportedPackageJsonSettings;
  return isRecord(extra) && isRecord(extra.pnpm) ? extra.pnpm : {};
}

/** Check grants against both sources, even if one of PNPM's lists shadows the other. */
export function getPnpm10IgnoredBuilds(options: PnpmOptionsConfiguration): string[] {
  return [
    ...getStringArray(getPnpmManifestSettings(options).ignoredBuiltDependencies),
    ...getStringArray(options.pnpmWorkspaceSettings?.ignoredBuiltDependencies)
  ];
}

/** PNPM 10 can append grants from a file even when an allowBuilds entry explicitly denies the package. */
export function getOnlyBuiltDependenciesFile(
  options: Pick<IPnpmOptionsJson, 'pnpmWorkspaceSettings' | 'unsupportedPackageJsonSettings'>
): unknown {
  return (
    options.pnpmWorkspaceSettings?.onlyBuiltDependenciesFile ??
    getPnpmManifestSettings(options).onlyBuiltDependenciesFile
  );
}

// JsonFile updates a file with jju to keep its comments, but jju ignores the keys of the file that are named like
// Object.prototype members, such as a package named "constructor", and then writes them again or keeps removed
// ones. So jju does not get such keys whose values are unchanged, and an object in which such a key changes is
// replaced as a whole (first by null), which loses only the comments inside that object.
function getJjuValue(oldValue: unknown, newValue: unknown, placeholder: boolean): unknown {
  if (Array.isArray(oldValue) && Array.isArray(newValue)) {
    return newValue.map((entry: unknown, index: number) => getJjuValue(oldValue[index], entry, placeholder));
  }
  if (!isRecord(oldValue) || !isRecord(newValue)) {
    return newValue;
  }
  for (const key of new Set([...Object.keys(oldValue), ...Object.keys(newValue)])) {
    if (
      key in Object.prototype &&
      !(
        Object.prototype.hasOwnProperty.call(oldValue, key) &&
        Object.prototype.hasOwnProperty.call(newValue, key) &&
        JSON.stringify(oldValue[key]) === JSON.stringify(newValue[key])
      )
    ) {
      return placeholder ? null : newValue;
    }
  }
  const result: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(newValue)) {
    if (!(key in Object.prototype)) {
      result[key] = getJjuValue(oldValue[key], entry, placeholder);
    }
  }
  return result;
}

function updateJsonText(previousJson: string, content: JsonObject): string {
  const newJson: JsonObject = JSON.parse(JSON.stringify(content));
  const withPlaceholders: unknown = getJjuValue(JsonFile.parseString(previousJson), newJson, true);
  if (!isRecord(withPlaceholders)) {
    return JsonFile.stringify(newJson);
  }
  const intermediateJson: string = JsonFile.updateString(previousJson, withPlaceholders);
  return JsonFile.updateString(
    intermediateJson,
    getJjuValue(JsonFile.parseString(intermediateJson), newJson, false) as JsonObject
  );
}

function getEffectiveSettings(config: IEffectiveSettings): IEffectiveSettings {
  return {
    globalNeverBuiltDependencies: config.globalNeverBuiltDependencies,
    globalOnlyBuiltDependencies: config.globalOnlyBuiltDependencies,
    globalAllowBuilds: config.globalAllowBuilds,
    pnpmWorkspaceSettings: config.pnpmWorkspaceSettings
  };
}

function getStringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === 'string') : [];
}

function getInheritanceTypeKey(settingName: string): string {
  return `$${settingName}.inheritanceType`;
}

// The same pattern that heft-config-file uses to find the inheritance type of a property
const INHERITANCE_TYPE_KEY_REGEX: RegExp = /^\$([^\.]+)\.inheritanceType$/;

// heft-config-file applies and removes the inheritance types of the properties of an object only while it merges
// the object with the one of the file that it extends. An object that is used as it is, for example because that
// file no longer defines it, keeps them, and they must not reach PNPM as settings.
function withoutInheritanceTypes<T>(value: T): T {
  if (Array.isArray(value)) {
    const entries: readonly unknown[] = value;
    let stripped: unknown[] | undefined;
    for (const [index, entry] of entries.entries()) {
      const strippedEntry: unknown = withoutInheritanceTypes(entry);
      if (strippedEntry !== entry) {
        stripped ??= entries.slice();
        stripped[index] = strippedEntry;
      }
    }
    return (stripped ?? value) as T;
  }

  if (!isRecord(value)) {
    return value;
  }

  let result: Record<string, unknown> | undefined;
  for (const [key, entry] of Object.entries(value)) {
    if (INHERITANCE_TYPE_KEY_REGEX.test(key)) {
      result ??= { ...value };
      delete result[key];
    } else {
      const strippedEntry: unknown = withoutInheritanceTypes(entry);
      if (strippedEntry !== entry) {
        result ??= { ...value };
        result[key] = strippedEntry;
      }
    }
  }

  return (result ?? value) as T;
}

// The explicit inheritance type of a setting of the file: "append", "merge" or "replace"
function getInheritanceType(fileJson: JsonObject, settingName: string): string | undefined {
  const inheritanceType: unknown = fileJson[getInheritanceTypeKey(settingName)];
  return typeof inheritanceType === 'string' ? inheritanceType.toLowerCase() : undefined;
}

function resolveParentFilename(filename: string, specifier: string): string {
  return Import.resolveModule({
    modulePath: specifier,
    baseFolderPath: path.dirname(path.resolve(filename))
  });
}

// A missing setting is inherited even if the parent does not define it yet. An explicit null hides it.
// As in heft-config-file, lists append by default, whereas objects replace unless explicitly merged.
function inheritsSetting(file: Record<string, unknown>, setting: PnpmBuildSetting): boolean {
  if (setting === 'ignoredBuiltDependencies') {
    const workspace: unknown = file.pnpmWorkspaceSettings;
    if (workspace === undefined) {
      return true;
    }
    if (!isRecord(workspace) || getInheritanceType(file, 'pnpmWorkspaceSettings') !== 'merge') {
      return false;
    }
    file = workspace;
  }

  const value: unknown = file[setting];
  if (value === undefined) {
    return true;
  }
  const inheritance: string | undefined = getInheritanceType(file, setting);
  return Array.isArray(value) ? inheritance !== 'replace' : isRecord(value) && inheritance === 'merge';
}

/** Files from which this configuration could receive any of the specified build decisions. */
export function* getPnpmBuildPolicySources(
  filename: string,
  settings: readonly PnpmBuildSetting[]
): Iterable<string> {
  const visited: Set<string> = new Set();
  for (;;) {
    if (visited.has(filename)) {
      throw new Error(`Circular reference in the "extends" chain of ${filename}.`);
    }
    visited.add(filename);
    yield filename;
    const file: Record<string, unknown> = JsonFile.load(filename);
    if (!file.extends) {
      return;
    }
    settings = settings.filter((setting) => inheritsSetting(file, setting));
    if (settings.length === 0) {
      return;
    }
    if (typeof file.extends !== 'string') {
      throw new Error(`Expected "extends" in ${filename} to be a string.`);
    }
    filename = resolveParentFilename(filename, file.extends);
  }
}

// A file that hides a setting with null and then writes a whole new value must replace the setting of the file
// that it extends, because "merge" or "append" (the default for a list) would bring back what the file hid, now
// or when that file changes later.
function replaceInheritanceOfHiddenSetting(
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

// The same JSON for the same value, whichever order the properties of an object have
function getStableJson(value: unknown): string | undefined {
  return JSON.stringify(value, (key: string, entry: unknown) =>
    isRecord(entry)
      ? Object.fromEntries(Object.entries(entry).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : entry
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
function getFileListSetting(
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
function getFileMapSetting(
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

// Loads the files that pnpm-config.json extends, without the file itself, to learn which settings they define.
// Only the settings of the file after it was merged with the files that it extends must be valid, so a file
// that is only valid together with the file that extends it is loaded without validating it against the schema.
function loadInheritedBuildSettings(filename: string, fileJson: JsonObject): IInheritedBuildSettings {
  if (typeof fileJson.extends !== 'string' || fileJson.extends === '') {
    return {};
  }

  const parentFilename: string = resolveParentFilename(filename, fileJson.extends);
  const parentConfigFile: NonProjectConfigurationFile<Record<string, unknown>> =
    new NonProjectConfigurationFile({
      jsonSchemaObject: { $schema: 'http://json-schema.org/draft-07/schema#', type: 'object' }
    });
  const parent: Record<string, unknown> = parentConfigFile.loadConfigurationFile(
    new Terminal(new ConsoleTerminalProvider()),
    parentFilename
  );
  // A setting that is defined with a value of another type is still defined: it is not valid, but it would
  // become the value of the file if the file stopped defining the setting.
  const getList: (value: unknown) => string[] | undefined = (value) =>
    value === undefined || value === null ? undefined : getStringArray(value);
  const getMap: (value: unknown) => Record<string, boolean> | undefined = (value) =>
    value === undefined || value === null
      ? undefined
      : isRecord(value)
        ? (Object.fromEntries(Object.entries(value)) as Record<string, boolean>)
        : {};
  return {
    globalNeverBuiltDependencies: getList(parent.globalNeverBuiltDependencies),
    globalOnlyBuiltDependencies: getList(parent.globalOnlyBuiltDependencies),
    globalAllowBuilds: getMap(parent.globalAllowBuilds)
  };
}

// The settings that rush-pnpm saves from the changes that PNPM made to the files that Rush generated
type PnpmSyncedSetting = 'globalPatchedDependencies' | 'globalCatalogs';
type PnpmSyncedSettingValue = Record<string, unknown> | undefined;

interface IFileSyncedSetting {
  value: FileSetting<Record<string, unknown>>;
  // Whether the file must start to merge its map with the inherited one
  merges?: boolean;
}

function copySyncedSetting(value: PnpmSyncedSettingValue): PnpmSyncedSettingValue {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

// Returns what the file itself must contain so that the map setting, after the file is merged with the files that
// it extends, becomes `newValue`. A file that merges its map with an inherited one keeps its own entries, but does not
// copy the inherited ones, so that later changes to them still apply. For the same reason, a file without a map of
// its own starts to merge one with the inherited map. An entry that only an extended file defines cannot be removed,
// which the verification of the merged setting reports.
function getFileSyncedSetting(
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
  const normalizedInherited: Record<string, unknown> = normalize(current) ?? {};
  const normalizedNew: Record<string, unknown> = normalize(newValue) ?? {};
  const value: Record<string, unknown> = Object.fromEntries(
    Object.entries(newValue).filter(
      ([key]) =>
        (isRecord(fileValue) && Object.prototype.hasOwnProperty.call(fileValue, key)) ||
        !Object.prototype.hasOwnProperty.call(normalizedInherited, key) ||
        !Objects.areDeepEqual(normalizedInherited[key], normalizedNew[key])
    )
  );
  if (!inheritsMap) {
    return { value };
  }
  // Without any entries of its own, the file keeps inheriting the whole map.
  return Object.keys(value).length > 0 ? { value, merges: true } : { value: undefined };
}

// Deleting the staged copy can fail as well, for example while another process has it open. Report both problems.
function deleteStagedFileAfterError(temporary: string, error: unknown): never {
  try {
    FileSystem.deleteFile(temporary);
  } catch (cleanupError) {
    throw new AggregateError(
      [error, cleanupError],
      `${(error as Error).message} Rush also could not delete ${temporary}: ${(cleanupError as Error).message}`
    );
  }
  throw error;
}

// The same value, whichever order the packages of a list or the entries of a map have
function getBuildSettingKey(value: readonly string[] | Record<string, boolean> | undefined): string {
  if (value === undefined) {
    return 'undefined';
  }

  return JSON.stringify(
    Array.isArray(value) ? Array.from(new Set(value)).sort() : Object.entries(value).sort()
  );
}

/**
 * This represents the available PNPM store options
 * @public
 */
export type PnpmStoreLocation = 'local' | 'global';

/**
 * @deprecated Use {@link PnpmStoreLocation} instead
 * @public
 */
export type PnpmStoreOptions = PnpmStoreLocation;

/**
 * Possible values for the `resolutionMode` setting in Rush's pnpm-config.json file.
 * @remarks
 * These modes correspond to PNPM's `resolution-mode` values, which are documented here:
 * {@link https://pnpm.io/npmrc#resolution-mode}
 *
 * @public
 */
export type PnpmResolutionMode = 'highest' | 'time-based' | 'lowest-direct';

/**
 * Possible values for the `trustPolicy` setting in Rush's pnpm-config.json file.
 * @remarks
 * These values correspond to PNPM's `trust-policy` setting, which is documented here:
 * {@link https://pnpm.io/settings#trustpolicy}
 *
 * @public
 */
export type PnpmTrustPolicy = 'no-downgrade' | 'off';

/**
 * Possible values for the `pnpmLockfilePolicies` setting in Rush's pnpm-config.json file.
 * @public
 */
export interface IPnpmLockfilePolicies {
  /**
   * Forbid sha1 hashes in `pnpm-lock.yaml`
   */
  disallowInsecureSha1?: {
    enabled: boolean;
    exemptPackageVersions: Record<string, string[]>;
  };
}

/**
 * @public
 */
export interface IPnpmPeerDependencyRules {
  ignoreMissing?: string[];
  allowAny?: string[];
  allowedVersions?: Record<string, string>;
}

/**
 * @public
 */
export interface IPnpmPeerDependenciesMeta {
  [packageName: string]: {
    optional?: boolean;
  };
}

/**
 * @public
 */
export interface IPnpmPackageExtension {
  dependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
  peerDependenciesMeta?: IPnpmPeerDependenciesMeta;
}

/**
 * Part of IRushConfigurationJson.
 * @internal
 */
export interface IPnpmOptionsJson extends IPackageManagerOptionsJsonBase {
  $schema?: string;
  /**
   * {@inheritDoc PnpmOptionsConfiguration.pnpmStore}
   */
  pnpmStore?: PnpmStoreLocation;
  /**
   * {@inheritDoc PnpmOptionsConfiguration.strictPeerDependencies}
   */
  strictPeerDependencies?: boolean;
  /**
   * {@inheritDoc PnpmOptionsConfiguration.preventManualShrinkwrapChanges}
   */
  preventManualShrinkwrapChanges?: boolean;
  /**
   * {@inheritDoc PnpmOptionsConfiguration.useWorkspaces}
   */
  useWorkspaces?: boolean;
  /**
   * {@inheritDoc PnpmOptionsConfiguration.globalOverrides}
   */
  globalOverrides?: Record<string, string>;
  /**
   * {@inheritDoc PnpmOptionsConfiguration.globalPeerDependencyRules}
   */
  globalPeerDependencyRules?: IPnpmPeerDependencyRules;
  /**
   * {@inheritDoc PnpmOptionsConfiguration.globalPackageExtensions}
   */
  globalPackageExtensions?: Record<string, IPnpmPackageExtension>;
  /**
   * {@inheritDoc PnpmOptionsConfiguration.globalNeverBuiltDependencies}
   */
  globalNeverBuiltDependencies?: string[];
  /**
   * {@inheritDoc PnpmOptionsConfiguration.globalOnlyBuiltDependencies}
   */
  globalOnlyBuiltDependencies?: string[];
  /**
   * {@inheritDoc PnpmOptionsConfiguration.globalAllowBuilds}
   */
  globalAllowBuilds?: Record<string, boolean>;
  /**
   * {@inheritDoc PnpmOptionsConfiguration.globalIgnoredOptionalDependencies}
   */
  globalIgnoredOptionalDependencies?: string[];
  /**
   * {@inheritDoc PnpmOptionsConfiguration.globalAllowedDeprecatedVersions}
   */
  globalAllowedDeprecatedVersions?: Record<string, string>;
  /**
   * {@inheritDoc PnpmOptionsConfiguration.globalPatchedDependencies}
   */
  globalPatchedDependencies?: Record<string, string>;
  /**
   * {@inheritDoc PnpmOptionsConfiguration.unsupportedPackageJsonSettings}
   */
  unsupportedPackageJsonSettings?: unknown;
  /**
   * {@inheritDoc PnpmOptionsConfiguration.pnpmWorkspaceSettings}
   */
  pnpmWorkspaceSettings?: Record<string, unknown>;
  /**
   * {@inheritDoc PnpmOptionsConfiguration.resolutionMode}
   */
  resolutionMode?: PnpmResolutionMode;
  /**
   * {@inheritDoc PnpmOptionsConfiguration.autoInstallPeers}
   */
  autoInstallPeers?: boolean;
  /**
   * {@inheritDoc PnpmOptionsConfiguration.minimumReleaseAgeMinutes}
   */
  minimumReleaseAgeMinutes?: number;
  /**
   * @deprecated Use `minimumReleaseAgeMinutes` instead.
   */
  minimumReleaseAge?: number;
  /**
   * {@inheritDoc PnpmOptionsConfiguration.minimumReleaseAgeExclude}
   */
  minimumReleaseAgeExclude?: string[];
  /**
   * {@inheritDoc PnpmOptionsConfiguration.trustPolicy}
   */
  trustPolicy?: PnpmTrustPolicy;
  /**
   * {@inheritDoc PnpmOptionsConfiguration.trustPolicyExclude}
   */
  trustPolicyExclude?: string[];
  /**
   * {@inheritDoc PnpmOptionsConfiguration.trustPolicyIgnoreAfterMinutes}
   */
  trustPolicyIgnoreAfterMinutes?: number;
  /**
   * {@inheritDoc PnpmOptionsConfiguration.alwaysInjectDependenciesFromOtherSubspaces}
   */
  alwaysInjectDependenciesFromOtherSubspaces?: boolean;
  /**
   * {@inheritDoc PnpmOptionsConfiguration.alwaysFullInstall}
   */
  alwaysFullInstall?: boolean;
  /**
   * {@inheritDoc PnpmOptionsConfiguration.pnpmLockfilePolicies}
   */
  pnpmLockfilePolicies?: IPnpmLockfilePolicies;
  /**
   * {@inheritDoc PnpmOptionsConfiguration.globalCatalogs}
   */
  globalCatalogs?: Record<string, Record<string, string>>;
}

/**
 * Options that are only used when the PNPM package manager is selected.
 * Use this class to load "common/config/rush/pnpm-config.json" file,
 * or, load json from "pnpmOptions" field in "rush.json" for legacy support.
 *
 * @remarks
 * It is valid to define these options in rush.json even if the PNPM package manager
 * is not being used.
 *
 * @public
 */
export class PnpmOptionsConfiguration extends PackageManagerOptionsConfigurationBase {
  readonly #json: JsonObject;
  readonly #commonTempFolder: string;
  #globalPatchedDependencies: Record<string, string> | undefined;
  #globalCatalogs: Record<string, Record<string, string>> | undefined;
  // Copies of the settings that rush-pnpm saves, as they were loaded or last saved. The objects that the getters
  // return can be changed before they are saved, so they cannot show whether the file changed meanwhile.
  readonly #loadedSyncedSettings: Record<PnpmSyncedSetting, PnpmSyncedSettingValue>;
  #globalNeverBuiltDependencies: string[] | undefined;
  #globalOnlyBuiltDependencies: string[] | undefined;
  #globalAllowBuilds: Record<string, boolean> | undefined;
  #pnpmWorkspaceSettings: Record<string, unknown> | undefined;

  /**
   * The method used to resolve the store used by PNPM.
   *
   * @remarks
   * Available options:
   *  - local: Use the standard Rush store path: common/temp/pnpm-store
   *  - global: Use PNPM's global store path
   */
  public readonly pnpmStore: PnpmStoreLocation;

  /**
   * This setting determines how PNPM chooses version numbers during `rush update`.
   *
   * @remarks
   * For example, suppose `lib-x@3.0.0` depends on `"lib-y": "^1.2.3"` whose latest major
   * releases are `1.8.9` and `2.3.4`.  The resolution mode `lowest-direct` might choose
   * `lib-y@1.2.3`, wheres `highest` will choose 1.8.9, and `time-based` will pick the
   * highest compatible version at the time when `lib-x@3.0.0` itself was published (ensuring
   * that the version could have been tested by the maintainer of "lib-x").  For local workspace
   * projects, `time-based` instead works like `lowest-direct`, avoiding upgrades unless
   * they are explicitly requested. Although `time-based` is the most robust option, it may be
   * slightly slower with registries such as npmjs.com that have not implemented an optimization.
   *
   * IMPORTANT: Be aware that PNPM 8.0.0 initially defaulted to `lowest-direct` instead of
   * `highest`, but PNPM reverted this decision in 8.6.12 because it caused confusion for users.
   * Rush version 5.106.0 and newer avoids this confusion by consistently defaulting to
   * `highest` when `resolutionMode` is not explicitly set in pnpm-config.json or, for PNPM 10
   * and earlier, .npmrc. PNPM 11 and newer ignore this setting in .npmrc.
   *
   * PNPM documentation: https://pnpm.io/npmrc#resolution-mode
   *
   * Possible values are: `highest`, `time-based`, and `lowest-direct`.
   * The default is `highest`.
   */
  public readonly resolutionMode: PnpmResolutionMode | undefined;

  /**
   * The path for PNPM to use as the store directory.
   *
   * Will be overridden by environment variable RUSH_PNPM_STORE_PATH
   */
  public readonly pnpmStorePath: string;

  /**
   * If true, then Rush will add the "--strict-peer-dependencies" option when invoking PNPM.
   *
   * @remarks
   * This causes "rush install" to fail if there are unsatisfied peer dependencies, which is
   * an invalid state that can cause build failures or incompatible dependency versions.
   * (For historical reasons, JavaScript package managers generally do not treat this invalid state
   * as an error.)
   *
   * The default value is false.  (For now.)
   */
  public readonly strictPeerDependencies: boolean;

  /**
   * If true, then `rush install` will report an error if manual modifications
   * were made to the PNPM shrinkwrap file without running `rush update` afterwards.
   *
   * @remarks
   * This feature protects against accidental inconsistencies that may be introduced
   * if the PNPM shrinkwrap file (`pnpm-lock.yaml`) is manually edited.  When this
   * feature is enabled, `rush update` will write a hash of the shrinkwrap contents to repo-state.json,
   * and then `rush update` and `rush install` will validate the hash.  Note that this does not prohibit
   * manual modifications, but merely requires `rush update` be run
   * afterwards, ensuring that PNPM can report or repair any potential inconsistencies.
   *
   * To temporarily disable this validation when invoking `rush install`, use the
   * `--bypass-policy` command-line parameter.
   *
   * The default value is false.
   */
  public readonly preventManualShrinkwrapChanges: boolean;

  /**
   * If true, then Rush will use the workspaces feature to install and link packages when invoking PNPM.
   *
   * @remarks
   * Required for PNPM 11 and newer. The default value is false.
   */
  public readonly useWorkspaces: boolean;

  /**
   * When true, any missing non-optional peer dependencies are automatically installed.
   *
   * @remarks
   * Rush defaults to false unless explicitly configured. PNPM 10 and earlier can also read
   * this setting from .npmrc; PNPM 11 and newer require this property instead.
   */
  public readonly autoInstallPeers: boolean | undefined;

  /**
   * The minimum number of minutes that must pass after a version is published before pnpm will install it.
   * This setting helps reduce the risk of installing compromised packages, as malicious releases are typically
   * discovered and removed within a short time frame.
   *
   * @remarks
   * (SUPPORTED ONLY IN PNPM 10.16.0 AND NEWER)
   *
   * PNPM documentation: https://pnpm.io/settings#minimumreleaseage
   *
   * The default value is 0 (disabled).
   */
  public readonly minimumReleaseAgeMinutes: number | undefined;

  /**
   * @deprecated Use {@link PnpmOptionsConfiguration.minimumReleaseAgeMinutes} instead.
   */
  public get minimumReleaseAge(): number | undefined {
    return this.minimumReleaseAgeMinutes;
  }

  /**
   * List of package names or patterns that are excluded from the minimumReleaseAge check.
   * These packages will always install the newest version immediately, even if minimumReleaseAgeMinutes is set.
   *
   * @remarks
   * (SUPPORTED ONLY IN PNPM 10.16.0 AND NEWER)
   *
   * PNPM documentation: https://pnpm.io/settings#minimumreleaseageexclude
   *
   * Example: ["webpack", "react", "\@myorg/*"]
   */
  public readonly minimumReleaseAgeExclude: string[] | undefined;

  /**
   * The trust policy controls whether pnpm should block installation of package versions where the
   * trust level has decreased (e.g., a package previously published with provenance is now published
   * without it). Setting this to `"no-downgrade"` enables the protection.
   *
   * @remarks
   * (SUPPORTED ONLY IN PNPM 10.21.0 AND NEWER)
   *
   * PNPM documentation: https://pnpm.io/settings#trustpolicy
   */
  public readonly trustPolicy: PnpmTrustPolicy | undefined;

  /**
   * List of package names or patterns that are excluded from the trust policy check.
   * These packages will be allowed to install even if their trust level has decreased.
   *
   * @remarks
   * (SUPPORTED ONLY IN PNPM 10.22.0 AND NEWER)
   *
   * PNPM documentation: https://pnpm.io/settings#trustpolicyexclude
   *
   * Example: ["webpack", "react", "\@myorg/*"]
   */
  public readonly trustPolicyExclude: string[] | undefined;

  /**
   * The number of minutes after which pnpm will ignore trust level downgrades. Packages published
   * longer ago than this threshold will not be blocked even if their trust level has decreased.
   *
   * @remarks
   * (SUPPORTED ONLY IN PNPM 10.27.0 AND NEWER)
   *
   * PNPM documentation: https://pnpm.io/settings#trustpolicyignoreafter
   */
  public readonly trustPolicyIgnoreAfterMinutes: number | undefined;

  /**
   * If true, then `rush update` add injected install options for all cross-subspace
   * workspace dependencies, to avoid subspace doppelganger issue.
   *
   * Here, the injected install refers to PNPM's PNPM's "injected dependencies"
   * feature. Learn more: https://pnpm.io/package_json#dependenciesmeta
   *
   * @remarks
   * The default value is false.
   */
  public readonly alwaysInjectDependenciesFromOtherSubspaces: boolean | undefined;

  /**
   * The "globalOverrides" setting provides a simple mechanism for overriding version selections
   * for all dependencies of all projects in the monorepo workspace.  The settings are copied
   * into the `pnpm.overrides` field of the `common/temp/package.json` file that is generated
   * by Rush during installation.
   *
   * Order of precedence: `.pnpmfile.cjs` has the highest precedence, followed by
   * `unsupportedPackageJsonSettings`, `globalPeerDependencyRules`, `globalPackageExtensions`,
   * and `globalOverrides` has lowest precedence.
   *
   * PNPM documentation: https://pnpm.io/package_json#pnpmoverrides
   */
  public readonly globalOverrides: Record<string, string> | undefined;

  /**
   * The `globalPeerDependencyRules` setting provides various settings for suppressing validation errors
   * that are reported during installation with `strictPeerDependencies=true`.  The settings are copied
   * into the `pnpm.peerDependencyRules` field of the `common/temp/package.json` file that is generated
   * by Rush during installation.
   *
   * Order of precedence: `.pnpmfile.cjs` has the highest precedence, followed by
   * `unsupportedPackageJsonSettings`, `globalPeerDependencyRules`, `globalPackageExtensions`,
   * and `globalOverrides` has lowest precedence.
   *
   * https://pnpm.io/package_json#pnpmpeerdependencyrules
   */
  public readonly globalPeerDependencyRules: IPnpmPeerDependencyRules | undefined;

  /**
   * The `globalPackageExtension` setting provides a way to patch arbitrary package.json fields
   * for any PNPM dependency of the monorepo.  The settings are copied into the `pnpm.packageExtensions`
   * field of the `common/temp/package.json` file that is generated by Rush during installation.
   * The `globalPackageExtension` setting has similar capabilities as `.pnpmfile.cjs` but without
   * the downsides of an executable script (nondeterminism, unreliable caching, performance concerns).
   *
   * Order of precedence: `.pnpmfile.cjs` has the highest precedence, followed by
   * `unsupportedPackageJsonSettings`, `globalPeerDependencyRules`, `globalPackageExtensions`,
   * and `globalOverrides` has lowest precedence.
   *
   * PNPM documentation: https://pnpm.io/package_json#pnpmpackageextensions
   */
  public readonly globalPackageExtensions: Record<string, IPnpmPackageExtension> | undefined;

  /**
   * The `globalNeverBuiltDependencies` setting suppresses the `preinstall`, `install`, and `postinstall`
   * lifecycle events for the specified NPM dependencies.  This is useful for scripts with poor practices
   * such as downloading large binaries without retries or attempting to invoke OS tools such as
   * a C++ compiler.  (PNPM's terminology refers to these lifecycle events as "building" a package;
   * it has nothing to do with build system operations such as `rush build` or `rushx build`.)
   * The settings are copied into the `pnpm.neverBuiltDependencies` field of the `common/temp/package.json`
   * file that is generated by Rush during installation.
   *
   * (NOT SUPPORTED IN PNPM 11.0.0 AND NEWER; use `globalAllowBuilds` instead.  This setting cannot be
   * combined with `globalAllowBuilds`.)
   *
   * PNPM documentation: https://pnpm.io/package_json#pnpmneverbuiltdependencies
   */
  public get globalNeverBuiltDependencies(): string[] | undefined {
    return this.#globalNeverBuiltDependencies;
  }

  /**
   * The `globalOnlyBuiltDependencies` setting specifies an allowlist of dependencies that are permitted
   * to run build scripts (`preinstall`, `install`, and `postinstall` lifecycle events). This is the inverse
   * of `globalNeverBuiltDependencies`. In PNPM 10.x, build scripts are disabled by default for security,
   * so this setting is required to explicitly permit specific packages to run their build scripts.
   * The settings are copied into the `pnpm.onlyBuiltDependencies` field of the `common/temp/package.json`
   * file that is generated by Rush during installation.
   *
   * (SUPPORTED ONLY IN PNPM 10.1.0 AND NEWER; replaced by `globalAllowBuilds` in PNPM 10.26.0, which is
   * required with PNPM 11.0.0 and newer.  This setting cannot be combined with `globalAllowBuilds`.)
   *
   * PNPM documentation: https://pnpm.io/package_json#pnpmonlybuiltdependencies
   */
  public get globalOnlyBuiltDependencies(): string[] | undefined {
    return this.#globalOnlyBuiltDependencies;
  }

  /**
   * The `globalAllowBuilds` setting controls which packages are allowed to run build scripts
   * (`preinstall`, `install`, and `postinstall` lifecycle events). A value of `true` means the
   * package is allowed to run build scripts; `false` means it is explicitly denied.
   * Packages with build scripts not listed here will cause pnpm to fail with ERR_PNPM_IGNORED_BUILDS
   * when `strictDepBuilds` is enabled (the default with PNPM 11 and newer), and otherwise are skipped.
   * The settings are written to the `allowBuilds` field of the `pnpm-workspace.yaml` file
   * that is generated by Rush during installation.
   *
   * This setting replaces `globalOnlyBuiltDependencies` and `globalNeverBuiltDependencies`, and
   * cannot be combined with either of them or `onlyBuiltDependenciesFile`.
   *
   * (SUPPORTED ONLY IN PNPM 10.26.0 AND NEWER)
   *
   * PNPM documentation: https://pnpm.io/settings#allowbuilds
   */
  public get globalAllowBuilds(): Record<string, boolean> | undefined {
    return this.#globalAllowBuilds;
  }

  /**
   * The ignoredOptionalDependencies setting allows you to exclude certain optional dependencies from being installed
   * during the Rush installation process. This can be useful when optional dependencies are not required or are
   * problematic in specific environments (e.g., dependencies with incompatible binaries or platform-specific requirements).
   * The listed dependencies will be treated as though they are missing, even if other packages specify them as optional
   * dependencies. The settings are copied into the pnpm.ignoredOptionalDependencies field of the common/temp/package.json
   * file that is generated by Rush during installation.
   *
   * (SUPPORTED ONLY IN PNPM 9.0.0 AND NEWER)
   *
   * PNPM documentation: https://pnpm.io/package_json#pnpmignoredoptionaldependencies
   */
  public readonly globalIgnoredOptionalDependencies: string[] | undefined;

  /**
   * The `globalAllowedDeprecatedVersions` setting suppresses installation warnings for package
   * versions that the NPM registry reports as being deprecated.  This is useful if the
   * deprecated package is an indirect dependency of an external package that has not released a fix.
   * The settings are copied into the `pnpm.allowedDeprecatedVersions` field of the `common/temp/package.json`
   * file that is generated by Rush during installation.
   *
   * PNPM documentation: https://pnpm.io/package_json#pnpmalloweddeprecatedversions
   *
   * If you are working to eliminate a deprecated version, it's better to specify `allowedDeprecatedVersions`
   * in the package.json file for individual Rush projects.
   */
  public readonly globalAllowedDeprecatedVersions: Record<string, string> | undefined;

  /**
   * (USE AT YOUR OWN RISK)  This is a free-form property bag that will be copied into
   * the `common/temp/package.json` file that is generated by Rush during installation.
   * This provides a way to experiment with new PNPM features.  These settings will override
   * any other Rush configuration associated with a given JSON field except for `.pnpmfile.cjs`.
   *
   * USAGE OF THIS SETTING IS NOT SUPPORTED BY THE RUSH MAINTAINERS AND MAY CAUSE RUSH
   * TO MALFUNCTION.  If you encounter a missing PNPM setting that you believe should
   * be supported, please create a GitHub issue or PR.  Note that Rush does not aim to
   * support every possible PNPM setting, but rather to promote a battle-tested installation
   * strategy that is known to provide a good experience for large teams with lots of projects.
   */
  public readonly unsupportedPackageJsonSettings: unknown | undefined;

  /**
   * Additional PNPM settings that are written to the `pnpm-workspace.yaml` file that is generated by Rush
   * during installation.  PNPM 11 and newer ignore most settings in `.npmrc` and read them only from
   * `pnpm-workspace.yaml`, so use this setting for options such as `hoistPattern`, `publicHoistPattern`,
   * or `nodeLinker`.  The setting names use camelCase.
   *
   * Settings that Rush generates or passes to PNPM itself, such as `packages`, `catalogs`, or `overrides`,
   * cannot be specified here; use the corresponding pnpm-config.json settings instead.
   * Rush requires a shared `pnpm-lock.yaml` at the generated workspace root. Branch lockfiles,
   * automatic merging of branch lockfiles, and the v13 lockfile format are not supported.
   *
   * Requires `useWorkspaces` to be enabled.
   *
   * (SUPPORTED ONLY IN PNPM 10.6.0 AND NEWER)
   *
   * PNPM documentation: https://pnpm.io/settings
   */
  public get pnpmWorkspaceSettings(): Record<string, unknown> | undefined {
    return this.#pnpmWorkspaceSettings;
  }

  public readonly jsonFilename: string | undefined;

  /**
   * The `pnpmLockfilePolicies` setting defines the policies that govern the `pnpm-lock.yaml` file.
   */
  public readonly pnpmLockfilePolicies: IPnpmLockfilePolicies | undefined;

  /**
   * (EXPERIMENTAL) If "true", then filtered installs ("rush install --to my-project")
   * will be disregarded, instead always performing a full installation of the lockfile.
   * This setting is primarily useful with Rush subspaces which enable filtering across
   * multiple lockfiles, if filtering may be inefficient or undesirable for certain lockfiles.
   *
   * The default value is false.
   */
  /*[LINE "DEMO"]*/
  public readonly alwaysFullInstall: boolean | undefined;

  /**
   * The `globalCatalogs` setting provides named catalogs for organizing dependency versions.
   * Each catalog can be referenced using the `catalog:catalogName` protocol in package.json files
   * (e.g., `catalog:react18`). The settings are written to the `catalogs` field of the
   * `pnpm-workspace.yaml` file that is generated by Rush during installation.
   *
   * PNPM documentation: https://pnpm.io/catalogs
   */
  public get globalCatalogs(): Record<string, Record<string, string>> | undefined {
    return this.#globalCatalogs;
  }

  /**
   * (GENERATED BY RUSH-PNPM PATCH-COMMIT) When modifying this property, make sure you know what you are doing.
   *
   * The `globalPatchedDependencies` is added/updated automatically when you run pnpm patch-commit
   * command. It is a dictionary where the key should be the package name and exact version. The value
   * should be a relative path to a patch file.
   *
   * PNPM documentation: https://pnpm.io/package_json#pnpmpatcheddependencies
   */
  public get globalPatchedDependencies(): Record<string, string> | undefined {
    return this.#globalPatchedDependencies;
  }

  private constructor(json: IPnpmOptionsJson, commonTempFolder: string, jsonFilename?: string) {
    super(json);
    this.#json = json;
    this.#commonTempFolder = commonTempFolder;
    this.jsonFilename = jsonFilename;
    this.pnpmStore = json.pnpmStore || 'local';
    if (EnvironmentConfiguration.pnpmStorePathOverride) {
      this.pnpmStorePath = EnvironmentConfiguration.pnpmStorePathOverride;
    } else if (this.pnpmStore === 'global') {
      this.pnpmStorePath = '';
    } else {
      this.pnpmStorePath = `${commonTempFolder}/pnpm-store`;
    }
    this.strictPeerDependencies = !!json.strictPeerDependencies;
    this.preventManualShrinkwrapChanges = !!json.preventManualShrinkwrapChanges;
    this.useWorkspaces = !!json.useWorkspaces;

    this.globalOverrides = json.globalOverrides;
    this.globalPeerDependencyRules = json.globalPeerDependencyRules;
    this.globalPackageExtensions = json.globalPackageExtensions;
    this.#globalNeverBuiltDependencies = json.globalNeverBuiltDependencies;
    if (json.globalAllowBuilds !== undefined) {
      if (getOnlyBuiltDependenciesFile(json) !== undefined) {
        throw new Error(
          'The "onlyBuiltDependenciesFile" and "globalAllowBuilds" settings cannot both be specified ' +
            'in pnpm-config.json. PNPM 10 can run scripts from the file despite a denial. ' +
            'Review the file, move the intended approvals into "globalAllowBuilds" and remove "onlyBuiltDependenciesFile".'
        );
      }
      // PNPM 10.26 and newer merge "allowBuilds" with the legacy lists, and reject "neverBuiltDependencies"
      // combined with "onlyBuiltDependencies", so the legacy lists would make the effective policy ambiguous.
      for (const legacySettingName of [
        'globalOnlyBuiltDependencies',
        'globalNeverBuiltDependencies'
      ] as const) {
        if (json[legacySettingName] !== undefined) {
          throw new Error(
            `The "${legacySettingName}" and "globalAllowBuilds" settings cannot both be specified` +
              ' in pnpm-config.json. Move the packages from the legacy setting into "globalAllowBuilds".'
          );
        }
      }
    }
    this.#globalOnlyBuiltDependencies = json.globalOnlyBuiltDependencies;
    this.#globalAllowBuilds = json.globalAllowBuilds;
    this.globalIgnoredOptionalDependencies = json.globalIgnoredOptionalDependencies;
    this.globalAllowedDeprecatedVersions = json.globalAllowedDeprecatedVersions;
    this.unsupportedPackageJsonSettings = json.unsupportedPackageJsonSettings;
    this.#pnpmWorkspaceSettings = withoutInheritanceTypes(json.pnpmWorkspaceSettings);
    if (json.pnpmWorkspaceSettings) {
      for (const settingName of Object.keys(json.pnpmWorkspaceSettings)) {
        const alternative: string | undefined = RUSH_MANAGED_PNPM_WORKSPACE_SETTINGS.get(settingName);
        if (alternative !== undefined) {
          throw new Error(
            `The "${settingName}" setting cannot be specified in the "pnpmWorkspaceSettings" field of ` +
              `pnpm-config.json because Rush provides it to PNPM. ${alternative}`
          );
        }
      }
    }
    this.#globalPatchedDependencies = json.globalPatchedDependencies;
    this.resolutionMode = json.resolutionMode;
    this.autoInstallPeers = json.autoInstallPeers;

    if (json.minimumReleaseAge !== undefined && json.minimumReleaseAgeMinutes !== undefined) {
      throw new Error(
        'The "minimumReleaseAge" setting is deprecated. Use "minimumReleaseAgeMinutes" instead.' +
          ' Both settings cannot be specified together in pnpm-config.json.'
      );
    }
    this.minimumReleaseAgeMinutes = json.minimumReleaseAgeMinutes ?? json.minimumReleaseAge;

    this.minimumReleaseAgeExclude = json.minimumReleaseAgeExclude;
    this.trustPolicy = json.trustPolicy;
    this.trustPolicyExclude = json.trustPolicyExclude;
    this.trustPolicyIgnoreAfterMinutes = json.trustPolicyIgnoreAfterMinutes;
    this.alwaysInjectDependenciesFromOtherSubspaces = json.alwaysInjectDependenciesFromOtherSubspaces;
    this.alwaysFullInstall = json.alwaysFullInstall;
    this.pnpmLockfilePolicies = json.pnpmLockfilePolicies;
    this.#globalCatalogs = json.globalCatalogs;
    this.#loadedSyncedSettings = {
      globalPatchedDependencies: copySyncedSetting(json.globalPatchedDependencies),
      globalCatalogs: copySyncedSetting(json.globalCatalogs)
    };
  }

  /** @internal */
  public static loadFromJsonFileOrThrow(
    jsonFilePath: string,
    commonTempFolder: string
  ): PnpmOptionsConfiguration {
    // TODO: plumb through the terminal
    const terminal: Terminal = new Terminal(new ConsoleTerminalProvider());

    const pnpmOptionsConfigFile: NonProjectConfigurationFile<IPnpmOptionsJson> =
      new NonProjectConfigurationFile({
        jsonSchemaObject: schemaJson
      });
    let pnpmConfigJson: IPnpmOptionsJson;
    try {
      pnpmConfigJson = pnpmOptionsConfigFile.loadConfigurationFile(terminal, jsonFilePath);
    } catch (error) {
      if (FileSystem.isNotExistError(error)) checkMissingPnpmConfig(jsonFilePath);
      throw error;
    }
    pnpmConfigJson.$schema = pnpmOptionsConfigFile.getSchemaPropertyOriginalValue(pnpmConfigJson);
    return new PnpmOptionsConfiguration(pnpmConfigJson || {}, commonTempFolder, jsonFilePath);
  }

  /** @internal */
  public static loadFromJsonObject(
    json: IPnpmOptionsJson,
    commonTempFolder: string
  ): PnpmOptionsConfiguration {
    return new PnpmOptionsConfiguration(json, commonTempFolder);
  }

  #getJsonFilenameOrThrow(): string {
    if (!this.jsonFilename) {
      throw new Error('Cannot save pnpm-config.json because no jsonFilename was provided.');
    }

    return this.jsonFilename;
  }

  /**
   * Updates patchedDependencies field of the PNPM options in the common/config/rush/pnpm-config.json file.
   *
   * @remarks
   * When running "pnpm patch-commit"/"pnpm patch-remove" (pnpm 9 and newer), pnpm rewrites the
   * pre-existing entries using absolute paths pointing into the common/temp folder. Normalize any such
   * value back to a path relative to the common/temp folder (e.g. "patches/example\@1.0.0.patch") so the location
   * of the local checkout does not leak into pnpm-config.json.
   *
   * Only this setting of the file itself changes. If the file extends another file, it keeps only the entries that
   * differ from the inherited ones, so that later changes of the other inherited entries still apply. The save fails
   * without changing the file if the setting no longer has the value that this object loaded, if the file changes
   * while it is saved, or if the setting would not have the new value after the file is merged with the files that
   * it extends.
   */
  public updateGlobalPatchedDependencies(patchedDependencies: Record<string, string> | undefined): void {
    patchedDependencies = normalizePatchedDependencies(patchedDependencies, this.#commonTempFolder);
    this.#saveSyncedSetting('globalPatchedDependencies', patchedDependencies);
    this.#globalPatchedDependencies = patchedDependencies;
    this.#json.globalPatchedDependencies = patchedDependencies;
  }

  // Like the build settings, edit a copy so that a failed or interrupted write cannot truncate the configuration.
  // Start from the file itself, rather than the merged settings that this object loaded, so that the file keeps what
  // it extends and the other settings, including the ones that another process saved after they were loaded.
  #saveSyncedSetting(settingName: PnpmSyncedSetting, value: PnpmSyncedSettingValue): void {
    const filename: string = this.#getJsonFilenameOrThrow();
    const normalize = (setting: PnpmSyncedSettingValue): PnpmSyncedSettingValue =>
      settingName === 'globalPatchedDependencies'
        ? normalizePatchedDependencies(setting as Record<string, string> | undefined, this.#commonTempFolder)
        : setting;
    let target: string;
    let temporary: string;
    try {
      target = fs.realpathSync.native(filename);
      fs.closeSync(fs.openSync(target, 'r+'));
      temporary = path.join(path.dirname(target), `.pnpm-config-${randomUUID()}.tmp`);
      fs.copyFileSync(target, temporary, fs.constants.COPYFILE_EXCL);
    } catch (e) {
      throw new Error(`Cannot save ${filename} because it cannot be written: ${(e as Error).message}`);
    }
    try {
      const previousJson: string = FileSystem.readFile(temporary);
      const fileJson: JsonObject = JsonFile.parseString(previousJson);
      const current: PnpmOptionsConfiguration = loadPnpmConfigContent(
        filename,
        fileJson,
        this.#commonTempFolder
      );
      // The new value is based on the loaded one, so it would discard a change that was saved meanwhile.
      if (
        !Objects.areDeepEqual(
          normalize(current[settingName]),
          normalize(this.#loadedSyncedSettings[settingName])
        )
      ) {
        throw new Error(
          `Cannot save ${filename} because its "${settingName}" setting changed after it was loaded.` +
            ' Run the command again.'
        );
      }

      const fileSetting: IFileSyncedSetting = getFileSyncedSetting(
        current[settingName],
        fileJson,
        settingName,
        value,
        normalize
      );
      const content: JsonObject = { ...fileJson, [settingName]: fileSetting.value };
      if (fileSetting.value === undefined) {
        // The file cannot have the inheritance type of a setting that it does not have anymore
        content[getInheritanceTypeKey(settingName)] = undefined;
      } else if (fileSetting.merges) {
        content[getInheritanceTypeKey(settingName)] = 'merge';
      } else {
        replaceInheritanceOfHiddenSetting(content, fileJson, settingName);
      }

      let saved: PnpmOptionsConfiguration;
      try {
        saved = loadPnpmConfigContent(filename, content, this.#commonTempFolder);
      } catch (e) {
        throw new Error(
          `Cannot save ${filename} because it would not load afterwards: ${(e as Error).message}`
        );
      }
      FileSystem.writeFile(temporary, updateJsonText(previousJson, content));
      if (fileJson.extends) {
        const latest: PnpmOptionsConfiguration = PnpmOptionsConfiguration.loadFromJsonFileOrThrow(
          filename,
          this.#commonTempFolder
        );
        if (!Objects.areDeepEqual(normalize(latest[settingName]), normalize(current[settingName]))) {
          throw new Error(
            `Cannot save ${filename} because its "${settingName}" setting changed during the save.`
          );
        }
      }
      if (!Objects.areDeepEqual(normalize(saved[settingName]), normalize(value))) {
        throw new Error(
          `Cannot save ${filename} because, after it is merged with the files that it extends, the ` +
            `"${settingName}" setting would not be what was requested, for example because of an inheritance ` +
            'type. Change the setting in the files that define it instead.'
        );
      }

      if (!trySavePnpmConfigFile(filename, target, previousJson, temporary)) {
        throw new Error(
          `Cannot save ${filename} because it changed while it was being saved. Run the command again.`
        );
      }
      FileSystem.deleteFile(temporary);
    } catch (error) {
      deleteStagedFileAfterError(temporary, error);
    }
    this.#loadedSyncedSettings[settingName] = copySyncedSetting(value);
  }

  /**
   * Updates globalOnlyBuiltDependencies field of the PNPM options in the common/config/rush/pnpm-config.json file.
   *
   * @deprecated Use {@link PnpmOptionsConfiguration.updateGlobalOnlyBuiltDependenciesAsync} instead.
   */
  public updateGlobalOnlyBuiltDependencies(onlyBuiltDependencies: string[] | undefined): void {
    this.#saveBuildSettings(this.#getOnlyBuiltDependenciesUpdate(onlyBuiltDependencies));
  }

  /**
   * Updates globalOnlyBuiltDependencies field of the PNPM options in the common/config/rush/pnpm-config.json file.
   *
   * @remarks
   * If the file extends another file, only the packages that the file itself lists are changed, and the
   * packages that it inherits are kept.
   */
  public async updateGlobalOnlyBuiltDependenciesAsync(
    onlyBuiltDependencies: string[] | undefined
  ): Promise<void> {
    await this.#saveBuildSettingsAsync(this.#getOnlyBuiltDependenciesUpdate(onlyBuiltDependencies));
  }

  /**
   * Updates globalCatalogs field of the PNPM options in the common/config/rush/pnpm-config.json file.
   *
   * @remarks
   * Only this setting of the file itself changes. If the file extends another file, it keeps only the catalogs that
   * differ from the inherited ones, so that later changes of the other inherited catalogs still apply. The save fails
   * without changing the file if the setting no longer has the value that this object loaded, if the file changes
   * while it is saved, or if the setting would not have the new value after the file is merged with the files that
   * it extends.
   */
  public async updateGlobalCatalogsAsync(
    catalogs: Record<string, Record<string, string>> | undefined
  ): Promise<void> {
    this.#saveSyncedSetting('globalCatalogs', catalogs);
    // The "rush update" that follows "rush-pnpm up" runs in this process and must see the new catalogs
    this.#globalCatalogs = catalogs;
    this.#json.globalCatalogs = catalogs;
    invalidateProjectGraphByPnpmOptions.get(this)?.();
  }

  /**
   * Updates globalAllowBuilds field of the PNPM options in the common/config/rush/pnpm-config.json file.
   *
   * @remarks
   * The pnpm-config.json file cannot combine `globalAllowBuilds` with the legacy `globalOnlyBuiltDependencies`
   * and `globalNeverBuiltDependencies` settings, so a non-undefined value removes those settings. The caller
   * is responsible for including their packages in `allowBuilds`.
   *
   * @deprecated Use {@link PnpmOptionsConfiguration.updateGlobalAllowBuildsAsync} instead.
   */
  public updateGlobalAllowBuilds(allowBuilds: Record<string, boolean> | undefined): void {
    this.#saveBuildSettings(this.#getAllowBuildsUpdate(allowBuilds));
  }

  /**
   * Updates globalAllowBuilds field of the PNPM options in the common/config/rush/pnpm-config.json file.
   * The new value is visible through {@link PnpmOptionsConfiguration.globalAllowBuilds} only after the file
   * was saved.
   *
   * @remarks
   * The pnpm-config.json file cannot combine `globalAllowBuilds` with the legacy `globalOnlyBuiltDependencies`
   * and `globalNeverBuiltDependencies` settings, so a non-undefined value removes those settings. The caller
   * is responsible for including their packages in `allowBuilds`.
   *
   * If the file extends another file, only that file's own settings are written: its `extends` property, its
   * other settings, and the file that it extends stay as they are. The first local decision in an inherited
   * map uses an explicit merge so that later parent changes still apply. An existing replacement map keeps
   * replacing the parent. The packages of an inherited legacy list cannot be removed, so this fails if the
   * change would have to remove one.
   */
  public async updateGlobalAllowBuildsAsync(allowBuilds: Record<string, boolean> | undefined): Promise<void> {
    await this.#saveBuildSettingsAsync(this.#getAllowBuildsUpdate(allowBuilds));
  }

  /**
   * Throws the error that {@link PnpmOptionsConfiguration.updateGlobalAllowBuildsAsync} would throw for this
   * file, without saving anything.
   *
   * @internal
   */
  public async _checkGlobalAllowBuildsUpdateAsync(
    allowBuilds: Record<string, boolean> | undefined
  ): Promise<void> {
    this.#getVerifiedFileContent(
      await JsonFile.loadAsync(this.#getJsonFilenameOrThrow()),
      this.#getAllowBuildsUpdate(allowBuilds)
    );
  }

  /**
   * Throws the error that {@link PnpmOptionsConfiguration.updateGlobalOnlyBuiltDependenciesAsync} would throw
   * for this file, without saving anything.
   *
   * @internal
   */
  public async _checkGlobalOnlyBuiltDependenciesUpdateAsync(onlyBuiltDependencies: string[]): Promise<void> {
    this.#getVerifiedFileContent(
      await JsonFile.loadAsync(this.#getJsonFilenameOrThrow()),
      this.#getOnlyBuiltDependenciesUpdate(onlyBuiltDependencies)
    );
  }

  /**
   * Check both the file itself and the folder where its replacement will be staged.
   *
   * @internal
   */
  public async _checkCanSaveAsync(): Promise<void> {
    // access(W_OK) does not check Windows ACLs. Exercise the same exclusive creation as the save.
    const { temporary, target } = await this.#stageBuildFileAsync();
    try {
      checkPnpmFilePublication(target, temporary);
    } finally {
      await deleteStagedBuildFileAsync(temporary);
    }
  }

  async #stageBuildFileAsync(): Promise<{ target: string; temporary: string }> {
    const filename: string = this.#getJsonFilenameOrThrow();
    try {
      const target: string = await fs.promises.realpath(filename);
      const fileHandle: fs.promises.FileHandle = await fs.promises.open(target, 'r+');
      await fileHandle.close();
      const temporary: string = path.join(path.dirname(target), `.pnpm-config-${randomUUID()}.tmp`);
      await fs.promises.copyFile(target, temporary, fs.constants.COPYFILE_EXCL);
      return { target, temporary };
    } catch (e) {
      throw new Error(`Cannot save ${filename} because it cannot be written: ${(e as Error).message}`);
    }
  }

  /**
   * Returns the names of the settings that influence which packages may run build scripts and that no longer
   * have the value that this object loaded, because the pnpm-config.json file (or a file that it extends) was
   * changed afterwards. Returns an empty array if there is no such file.
   *
   * @internal
   */
  public _getBuildSettingsChangedOnDisk(): string[] {
    if (!this.jsonFilename) {
      return [];
    }

    const current: PnpmOptionsConfiguration = PnpmOptionsConfiguration.loadFromJsonFileOrThrow(
      this.jsonFilename,
      this.#commonTempFolder
    );
    const changed: string[] = [];
    const compare: (
      name: string,
      before: readonly string[] | Record<string, boolean> | undefined,
      after: readonly string[] | Record<string, boolean> | undefined
    ) => void = (name, before, after) => {
      if (getBuildSettingKey(before) !== getBuildSettingKey(after)) {
        changed.push(name);
      }
    };
    compare('globalAllowBuilds', this.#globalAllowBuilds, current.#globalAllowBuilds);
    compare(
      'globalOnlyBuiltDependencies',
      this.#globalOnlyBuiltDependencies,
      current.#globalOnlyBuiltDependencies
    );
    compare(
      'globalNeverBuiltDependencies',
      this.#globalNeverBuiltDependencies,
      current.#globalNeverBuiltDependencies
    );
    compare(
      'pnpmWorkspaceSettings.ignoredBuiltDependencies',
      getStringArray(this.#pnpmWorkspaceSettings?.ignoredBuiltDependencies),
      getStringArray(current.#pnpmWorkspaceSettings?.ignoredBuiltDependencies)
    );
    for (const setting of [
      'permissions',
      'ignoreScripts',
      'ignoreDepScripts',
      'dangerouslyAllowAllBuilds',
      'configDependencies',
      'ignorePnpmfile',
      'lockfileDir',
      'sharedWorkspaceLockfile',
      'modulesDir',
      'settingsDir',
      'workspaceDir',
      'include',
      // A newly added interpolated key can introduce a policy after the environment was checked.
      ...Object.keys({ ...this.#pnpmWorkspaceSettings, ...current.#pnpmWorkspaceSettings }).filter((key) =>
        key.includes('${')
      )
    ]) {
      if (
        getStableJson(this.#pnpmWorkspaceSettings?.[setting]) !==
        getStableJson(current.#pnpmWorkspaceSettings?.[setting])
      ) {
        changed.push(setting.includes('${') ? 'pnpmWorkspaceSettings' : `pnpmWorkspaceSettings.${setting}`);
      }
    }
    if (getOnlyBuiltDependenciesFile(this) !== getOnlyBuiltDependenciesFile(current)) {
      changed.push('onlyBuiltDependenciesFile');
    }
    const before: Record<string, unknown> = getPnpmManifestSettings(this);
    const after: Record<string, unknown> = getPnpmManifestSettings(current);
    for (const setting of [...PNPM_MANIFEST_BUILD_SETTINGS, 'configDependencies']) {
      if (getStableJson(before[setting]) !== getStableJson(after[setting])) {
        changed.push(`unsupportedPackageJsonSettings.pnpm.${setting}`);
      }
    }
    return changed;
  }

  /**
   * Adds packages to the "ignoredBuiltDependencies" list in "pnpmWorkspaceSettings", which is where PNPM 10
   * reads the packages that must not build when no "allowBuilds" setting is used. Entries that are already
   * listed are not changed or removed. The other settings are the ones that the file has now, which can differ
   * from the ones that this object loaded.
   *
   * @internal
   */
  public async _addIgnoredBuiltDependenciesAsync(packageNames: readonly string[]): Promise<void> {
    const filename: string = this.#getJsonFilenameOrThrow();
    const previousJson: string = FileSystem.readFile(filename);
    const current: PnpmOptionsConfiguration = PnpmOptionsConfiguration.loadFromJsonFileOrThrow(
      filename,
      this.#commonTempFolder
    );
    const currentSettings: Record<string, unknown> | undefined = current.#pnpmWorkspaceSettings;
    const currentlyIgnored: string[] = getStringArray(currentSettings?.ignoredBuiltDependencies);
    const added: string[] = packageNames.filter((packageName) => !currentlyIgnored.includes(packageName));
    if (added.length === 0) {
      return;
    }

    const fileJson: JsonObject = JsonFile.parseString(previousJson);
    const ignoredBuiltDependencies: string[] = [...currentlyIgnored, ...added];
    const expected: IEffectiveSettings = {
      ...getEffectiveSettings(current),
      pnpmWorkspaceSettings: { ...currentSettings, ignoredBuiltDependencies }
    };

    // The settings of a file replace the ones of the file that it extends, unless it merges them
    const candidates: JsonObject[] = [];
    const ownSettings: unknown = fileJson.pnpmWorkspaceSettings;
    if (isRecord(ownSettings)) {
      // Change the settings that the file has in place, so that what it merges and hides stays as it is. A list
      // that a merged file hides with null would append the inherited packages again, now or when the file that
      // it extends lists some later, so that list must replace the inherited one instead.
      const isHiddenWhenMerged: boolean =
        ownSettings.ignoredBuiltDependencies === null &&
        getInheritanceType(fileJson, 'pnpmWorkspaceSettings') === 'merge';
      if (!isHiddenWhenMerged) {
        candidates.push({
          ...fileJson,
          pnpmWorkspaceSettings: {
            ...ownSettings,
            ignoredBuiltDependencies: [...getStringArray(ownSettings.ignoredBuiltDependencies), ...added]
          }
        });
      }
      candidates.push({
        ...fileJson,
        pnpmWorkspaceSettings: {
          ...ownSettings,
          [getInheritanceTypeKey('ignoredBuiltDependencies')]: 'replace',
          ignoredBuiltDependencies
        }
      });
    } else {
      if (ownSettings === undefined && fileJson.extends) {
        candidates.push({
          ...fileJson,
          [getInheritanceTypeKey('pnpmWorkspaceSettings')]: 'merge',
          pnpmWorkspaceSettings: { ignoredBuiltDependencies: added }
        });
      }
      // Keep an explicitly hidden setting hidden, or fall back if a merge cannot represent the desired policy.
      const content: JsonObject = { ...fileJson, pnpmWorkspaceSettings: expected.pnpmWorkspaceSettings };
      replaceInheritanceOfHiddenSetting(content, fileJson, 'pnpmWorkspaceSettings');
      candidates.push(content);
    }

    let verified: { content: JsonObject; settings: PnpmOptionsConfiguration } | undefined;
    let firstError: Error | undefined;
    for (const content of candidates) {
      try {
        verified = { content, settings: this.#verifyFileContent(content, expected) };
        break;
      } catch (e) {
        firstError ??= e as Error;
      }
    }

    if (!verified) {
      throw firstError ?? new Error(`Cannot save ${filename} because it has no valid content.`);
    }

    await this.#saveBuildFileAsync(previousJson, verified.content);

    const saved: Record<string, unknown> | undefined = verified.settings.#pnpmWorkspaceSettings;
    this.#json.pnpmWorkspaceSettings = saved;
    this.#pnpmWorkspaceSettings = saved;
  }

  #saveBuildSettings(updates: IBuildSettingsUpdate): void {
    if (this.jsonFilename) {
      const previousJson: string = FileSystem.readFile(this.jsonFilename);
      const content: JsonObject = this.#getVerifiedFileContent(JsonFile.parseString(previousJson), updates);
      FileSystem.writeFile(this.jsonFilename, updateJsonText(previousJson, content));
    }

    this.#commitBuildSettings(updates);
  }

  async #saveBuildSettingsAsync(updates: IBuildSettingsUpdate): Promise<void> {
    const previousJson: string = FileSystem.readFile(this.#getJsonFilenameOrThrow());
    const content: JsonObject = this.#getVerifiedFileContent(JsonFile.parseString(previousJson), updates);
    await this.#saveBuildFileAsync(previousJson, content);

    this.#commitBuildSettings(updates);
  }

  // Edit a copy so that a failed write cannot truncate the configuration (including earlier decisions).
  // Resolve links before renaming, and use a hidden file that Rush accepts in common/config/rush.
  async #saveBuildFileAsync(previousJson: string, content: JsonObject): Promise<void> {
    const filename: string = this.#getJsonFilenameOrThrow();
    const { target, temporary } = await this.#stageBuildFileAsync();
    try {
      await FileSystem.writeFileAsync(temporary, updateJsonText(previousJson, content));
      // The copy may already include an intervening edit. Compare against the input used to build the edit.
      if (
        (content.extends && this._getBuildSettingsChangedOnDisk().length > 0) ||
        !trySavePnpmConfigFile(filename, target, previousJson, temporary)
      ) {
        throw new Error(`Cannot save ${filename} because it changed while Rush was preparing the update.`);
      }
      await deleteStagedBuildFileAsync(temporary);
    } catch (error) {
      try {
        await deleteStagedBuildFileAsync(temporary);
      } catch (cleanupError) {
        throw new AggregateError(
          [error, cleanupError],
          `${(error as Error).message}  Rush could not remove ${temporary}: ${(cleanupError as Error).message}`
        );
      }
      throw error;
    }
  }

  // The file can extend other files, so this changes only the settings that the file defines itself. The
  // updates are the new values of the settings after the file and the files that it extends were merged.
  #getFileContent(fileJson: JsonObject, updates: IBuildSettingsUpdate): JsonObject {
    const filename: string = this.#getJsonFilenameOrThrow();
    const content: JsonObject = { ...fileJson };
    const inherited: IInheritedBuildSettings = loadInheritedBuildSettings(filename, fileJson);
    if ('globalAllowBuilds' in updates) {
      // The first local decision must not turn inherited approvals into permanent local grants.
      if (fileJson.extends && fileJson.globalAllowBuilds === undefined) {
        content[getInheritanceTypeKey('globalAllowBuilds')] ??= 'merge';
      }
      content.globalAllowBuilds = getFileMapSetting(
        'globalAllowBuilds',
        filename,
        fileJson.globalAllowBuilds,
        getInheritanceType(content, 'globalAllowBuilds'),
        inherited.globalAllowBuilds,
        updates.globalAllowBuilds
      );
    }

    for (const settingName of ['globalOnlyBuiltDependencies', 'globalNeverBuiltDependencies'] as const) {
      if (settingName in updates) {
        content[settingName] = getFileListSetting(
          settingName,
          filename,
          fileJson[settingName],
          getInheritanceType(fileJson, settingName),
          inherited[settingName],
          updates[settingName]
        );
      }
    }

    for (const settingName of Object.keys(updates)) {
      if (content[settingName] === undefined) {
        // The file cannot have the inheritance type of a setting that it does not have anymore
        content[getInheritanceTypeKey(settingName)] = undefined;
      } else {
        replaceInheritanceOfHiddenSetting(content, fileJson, settingName);
      }
    }

    return content;
  }

  // Returns the content of the file after the updates, after it was checked that the file still loads and that
  // its settings, merged with the files that it extends, are the ones that were requested and nothing else.
  #getVerifiedFileContent(fileJson: JsonObject, updates: IBuildSettingsUpdate): JsonObject {
    const content: JsonObject = this.#getFileContent(fileJson, updates);
    const current: IEffectiveSettings = getEffectiveSettings(
      PnpmOptionsConfiguration.loadFromJsonFileOrThrow(this.#getJsonFilenameOrThrow(), this.#commonTempFolder)
    );
    this.#verifyFileContent(content, { ...current, ...updates });
    return content;
  }

  // Loads the content with the real loader and throws unless the settings of the file, after they were merged
  // with the files that it extends, are the expected ones. This catches a file that would not load and an
  // inheritance type that merges, replaces or restores a setting in a way that was not intended, before the file
  // is changed. The content is loaded from a new private folder, so that no file next to the file is created,
  // changed or deleted, and its "extends" is resolved from the folder of the file.
  #verifyFileContent(content: JsonObject, expected: IEffectiveSettings): PnpmOptionsConfiguration {
    const filename: string = this.#getJsonFilenameOrThrow();
    const copyContent: JsonObject = { ...content };
    if (typeof content.extends === 'string' && content.extends !== '') {
      copyContent.extends = resolveParentFilename(filename, content.extends);
    }

    const copyFolder: string = fs.mkdtempSync(path.join(os.tmpdir(), 'rush-pnpm-config-'));
    const copyFilename: string = path.join(copyFolder, path.basename(filename));
    let loaded: PnpmOptionsConfiguration;
    try {
      JsonFile.save(copyContent, copyFilename, { ignoreUndefinedValues: true });
      loaded = PnpmOptionsConfiguration.loadFromJsonFileOrThrow(copyFilename, this.#commonTempFolder);
    } catch (e) {
      throw new Error(
        `Cannot save ${filename} because it would not load afterwards: ` +
          (e as Error).message.split(copyFilename).join(filename)
      );
    } finally {
      try {
        FileSystem.deleteFolder(copyFolder);
      } catch {
        // A folder that is left behind in the temporary folder of the operating system does no harm
      }
    }

    const actual: IEffectiveSettings = getEffectiveSettings(loaded);
    const differing: string[] = (
      ['globalAllowBuilds', 'globalOnlyBuiltDependencies', 'globalNeverBuiltDependencies'] as const
    ).filter((name) => getBuildSettingKey(expected[name]) !== getBuildSettingKey(actual[name]));
    if (getStableJson(expected.pnpmWorkspaceSettings) !== getStableJson(actual.pnpmWorkspaceSettings)) {
      differing.push('pnpmWorkspaceSettings');
    }

    if (differing.length > 0) {
      throw new Error(
        `Cannot save ${filename} because, after it is merged with the files that it extends, the ` +
          `${differing.map((name) => `"${name}"`).join(', ')} setting${differing.length > 1 ? 's' : ''} ` +
          'would not be what was requested, for example because of an inheritance type. Change the settings in ' +
          'the files that define them instead.'
      );
    }

    return loaded;
  }

  #getOnlyBuiltDependenciesUpdate(onlyBuiltDependencies: string[] | undefined): IBuildSettingsUpdate {
    if (onlyBuiltDependencies !== undefined && this.#globalAllowBuilds !== undefined) {
      throw new Error(
        'Cannot save "globalOnlyBuiltDependencies" because "globalAllowBuilds" is specified in pnpm-config.json.'
      );
    }

    return { globalOnlyBuiltDependencies: onlyBuiltDependencies };
  }

  #getAllowBuildsUpdate(allowBuilds: Record<string, boolean> | undefined): IBuildSettingsUpdate {
    return allowBuilds === undefined
      ? { globalAllowBuilds: undefined }
      : {
          globalAllowBuilds: allowBuilds,
          globalOnlyBuiltDependencies: undefined,
          globalNeverBuiltDependencies: undefined
        };
  }

  // Applies a saved update, so that the "rush update" that follows "rush-pnpm approve-builds" in
  // the same process installs with the approved packages.
  #commitBuildSettings(updates: IBuildSettingsUpdate): void {
    Object.assign(this.#json, updates);
    this.#globalNeverBuiltDependencies = this.#json.globalNeverBuiltDependencies;
    this.#globalOnlyBuiltDependencies = this.#json.globalOnlyBuiltDependencies;
    this.#globalAllowBuilds = this.#json.globalAllowBuilds;
  }
}

// Loads the settings that the file would have with this content, after it is merged with the files that it extends.
// Like the verification of the build settings, it uses a new private folder, so that no file next to the file is
// created, changed or deleted, and resolves "extends" from the folder of the file.
function loadPnpmConfigContent(
  filename: string,
  content: JsonObject,
  commonTempFolder: string
): PnpmOptionsConfiguration {
  const copyContent: JsonObject = { ...content };
  if (typeof content.extends === 'string' && content.extends !== '') {
    copyContent.extends = resolveParentFilename(filename, content.extends);
  }

  const copyFolder: string = fs.mkdtempSync(path.join(os.tmpdir(), 'rush-pnpm-config-'));
  const copyFilename: string = path.join(copyFolder, path.basename(filename));
  try {
    JsonFile.save(copyContent, copyFilename, { ignoreUndefinedValues: true });
    return PnpmOptionsConfiguration.loadFromJsonFileOrThrow(copyFilename, commonTempFolder);
  } catch (e) {
    throw new Error((e as Error).message.split(copyFilename).join(filename));
  } finally {
    try {
      FileSystem.deleteFolder(copyFolder);
    } catch {
      // A folder that is left behind in the temporary folder of the operating system does no harm
    }
  }
}
