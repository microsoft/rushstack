// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import { createHash } from 'node:crypto';

import * as semver from 'semver';

import { FileSystem, Import } from '@rushstack/node-core-library';
import { StringBufferTerminalProvider, Terminal } from '@rushstack/terminal';

import type { RushConfiguration } from '../../api/RushConfiguration';
import type { Subspace } from '../../api/Subspace';
import type { PnpmPackageManager } from '../../api/packageManager/PnpmPackageManager';
import { RushConstants } from '../RushConstants';
import { getPnpmInstallSettingsAsync, type IPnpmInstallSettings } from '../pnpm/PnpmLinkExclusion';
import { readWorkspaceSettingsAsync } from './PnpmConfigurationChecks';

// PNPM 11+ loads this file instead of the generated .pnpmfile.cjs shim when both exist.
export const ESM_PNPMFILE_FILENAME: '.pnpmfile.mjs' = '.pnpmfile.mjs';
const ini: typeof import('ini') = Import.lazy('ini', require);

export interface IPnpmfileInputDigests {
  /** Digests of the settings that select pnpmfiles, by description */
  settings: Map<string, string>;
  /** Digests of the pnpmfiles that PNPM loads, by path */
  files: Map<string, string>;
}

function getDigest(value: string | Buffer): string {
  return createHash('sha256').update(value).digest('hex');
}

export function getWarningLines(provider: StringBufferTerminalProvider): string[] {
  return provider
    .getWarningOutput({ normalizeSpecialCharacters: false })
    .split(/\r?\n/)
    .filter((line) => line.trim());
}

/**
 * Serializes a setting with sorted object keys, so that reformatting a settings file doesn't change it.
 * Arrays keep their order.
 */
function stringifySetting(value: unknown): string {
  return (
    JSON.stringify(value, (key: string, item: unknown) =>
      item && typeof item === 'object' && !Array.isArray(item)
        ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
        : item
    ) ?? 'undefined'
  );
}

/**
 * Digests the effective pnpmfile settings and the pnpmfiles that PNPM loads, so that Rush can detect changes
 * after it validated their effects. Modules that the pnpmfiles load are not included.
 * @param npmrcText - The .npmrc file in the workspace folder
 */
export async function getPnpmfileInputDigestsAsync(
  rushConfiguration: RushConfiguration,
  subspace: Subspace,
  variant: string | undefined,
  { ignorePnpmfile, globalPnpmfile, configDependencies, configDependenciesKnown }: IPnpmInstallSettings,
  npmrcText: string | undefined
): Promise<IPnpmfileInputDigests> {
  const workingDirectory: string = subspace.getSubspaceTempFolderPath();
  const pnpmMajor: number = semver.major(rushConfiguration.packageManagerToolVersion);
  const settings: Map<string, string> = new Map();
  const addSetting = (name: string, value: unknown): void => {
    settings.set(name, getDigest(stringifySetting(value)));
  };
  addSetting('the effective "ignorePnpmfile" setting', ignorePnpmfile);
  addSetting('the effective "globalPnpmfile" setting', globalPnpmfile);
  // A local include can provide plugins and the packages that pnpmfiles load.
  addSetting('the effective "configDependencies" setting', configDependencies);
  addSetting('whether Rush can read the "configDependencies" setting', configDependenciesKnown);
  // Rush doesn't resolve every setting that selects pnpmfiles, so also digest those settings where PNPM
  // reads them, even if PNPM ignores pnpmfiles. Other settings in these files, such as credentials, can change.
  // PNPM 11 and newer don't read pnpmfile settings from .npmrc.
  if (pnpmMajor < 11) {
    const npmrcFilename: string = `${workingDirectory}/.npmrc`;
    // Digest the values that ini parses, since a later or quoted key can override a key, and keys can
    // move into sections.
    const addNpmrcSettings = (fields: Record<string, unknown>, sections: string[]): void => {
      for (const [key, value] of Object.entries(fields)) {
        if (/pnpmfile/i.test(key)) {
          const section: string = sections.length ? `the ${JSON.stringify(sections)} section of ` : '';
          addSetting(`${JSON.stringify(key)} in ${section}${npmrcFilename}`, value);
        } else if (value && typeof value === 'object' && !Array.isArray(value)) {
          addNpmrcSettings(value as Record<string, unknown>, [...sections, key]);
        }
      }
    };
    addNpmrcSettings(ini.parse(npmrcText ?? ''), []);
  }
  const workspaceFilename: string = `${workingDirectory}/${RushConstants.pnpmWorkspaceFileName}`;
  for (const [key, value] of Object.entries(await readWorkspaceSettingsAsync(workspaceFilename))) {
    if (/pnpmfile/i.test(key) || key === 'include' || key === 'configDependencies') {
      addSetting(`"${key}" in ${workspaceFilename}`, value);
    }
  }
  for (const [name, value] of Object.entries(process.env)) {
    if (/^p?npm_config_.*pnpmfile$/i.test(name)) {
      // Windows variable names are case-insensitive.
      addSetting(
        `the ${process.platform === 'win32' ? name.toUpperCase() : name} environment variable`,
        value
      );
    }
  }

  const files: Map<string, string> = new Map();
  if (!ignorePnpmfile) {
    const { pnpmfileFilename } = rushConfiguration.packageManagerWrapper as PnpmPackageManager;
    // Rush's shims load their settings and the user's pnpmfile.
    const filenames: (string | undefined)[] = [
      globalPnpmfile,
      subspace.getPnpmfilePath(variant),
      ...[
        pnpmfileFilename,
        RushConstants.pnpmfileGlobalFilename,
        'pnpmfileSettings.json',
        ...(pnpmMajor >= 11 ? [ESM_PNPMFILE_FILENAME] : [])
      ].map((filename) => `${workingDirectory}/${filename}`)
    ];
    for (const filename of filenames) {
      if (filename) {
        let contents: Buffer | undefined;
        try {
          contents = await FileSystem.readFileToBufferAsync(filename);
        } catch (error) {
          if (!FileSystem.isNotExistError(error)) {
            throw error;
          }
        }
        files.set(filename, contents ? getDigest(contents) : 'missing');
      }
    }
  }
  return { settings, files };
}

/**
 * Lists the settings and pnpmfiles whose digests differ. A changed setting can select or ignore pnpmfiles,
 * so pnpmfiles that only one of the digests includes are listed only if no setting changed.
 */
function getChangedPnpmfileInputs(previous: IPnpmfileInputDigests, current: IPnpmfileInputDigests): string[] {
  const getChangedKeys = (a: Map<string, string>, b: Map<string, string>): string[] =>
    [...new Set([...a.keys(), ...b.keys()])].filter((key) => a.get(key) !== b.get(key));
  const changedSettings: string[] = getChangedKeys(previous.settings, current.settings);
  const changedFiles: string[] = getChangedKeys(previous.files, current.files);
  return changedSettings.length > 0
    ? [
        ...changedSettings,
        ...changedFiles.filter((file) => previous.files.has(file) && current.files.has(file))
      ]
    : changedFiles;
}

/**
 * Checks that the pnpmfiles that PNPM loads, and the settings that select them, haven't changed since Rush
 * digested them, for example in a "beforeInstall" plugin hook.
 * @param initialWarnings - The warnings that Rush already reported while reading the settings
 * @returns The current PNPM settings
 */
export async function checkPnpmfileInputsAsync(
  rushConfiguration: RushConfiguration,
  subspace: Subspace,
  variant: string | undefined,
  pnpmfileInputDigests: IPnpmfileInputDigests,
  initialWarnings: ReadonlySet<string>
): Promise<IPnpmInstallSettings> {
  const tempFolder: string = subspace.getSubspaceTempFolderPath();

  // A "beforeInstall" plugin hook can also edit the .npmrc file that BaseInstallManager generated.
  let currentNpmrcText: string | undefined;
  try {
    currentNpmrcText = await FileSystem.readFileAsync(`${tempFolder}/.npmrc`);
  } catch (error) {
    if (!FileSystem.isNotExistError(error)) {
      throw error;
    }
  }
  // Report why settings changed, for example if PNPM ignores an .npmrc file with an undefined variable.
  const warnings: StringBufferTerminalProvider = new StringBufferTerminalProvider();
  const currentSettings: IPnpmInstallSettings = await getPnpmInstallSettingsAsync(
    rushConfiguration,
    subspace,
    currentNpmrcText ?? '',
    new Terminal(warnings)
  );
  const changedInputs: string[] = getChangedPnpmfileInputs(
    pnpmfileInputDigests,
    await getPnpmfileInputDigestsAsync(
      rushConfiguration,
      subspace,
      variant,
      currentSettings,
      currentNpmrcText
    )
  );
  if (changedInputs.length > 0) {
    // Warnings that Rush already reported, such as for a user .npmrc file with an undefined variable,
    // didn't cause the change.
    const causes: string[] = getWarningLines(warnings).filter((warning) => !initialWarnings.has(warning));
    throw new Error(
      'The pnpmfiles that PNPM loads, or the settings that select them, changed after Rush checked the ' +
        'dependencies that they add, for example in a "beforeInstall" plugin hook:\n' +
        changedInputs.map((input) => `  ${input}\n`).join('') +
        causes.map((cause) => `${cause}\n`).join('') +
        'Change them before running "rush install" or "rush update".'
    );
  }
  return currentSettings;
}
