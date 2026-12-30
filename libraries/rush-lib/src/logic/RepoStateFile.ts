// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import { FileSystem, JsonFile, JsonSchema, NewlineKind } from '@rushstack/node-core-library';

import type { RushConfiguration } from '../api/RushConfiguration';
import { PnpmShrinkwrapFile } from './pnpm/PnpmShrinkwrapFile';
import type { CommonVersionsConfiguration } from '../api/CommonVersionsConfiguration';
import schemaJson from '../schemas/repo-state.schema.json';
import type { Subspace } from '../api/Subspace';

/**
 * This interface represents the raw repo-state.json file
 * Example:
 *  {
 *    "pnpmShrinkwrapHash": "...",
 *    "preferredVersionsHash": "...",
 *    "packageJsonInjectedDependenciesHash": "...",
 *    "pnpmCatalogsHash": "..."
 *  }
 */
export interface IRepoStateJson {
  /**
   * A hash of the PNPM shrinkwrap file contents
   */
  pnpmShrinkwrapHash?: string;
  /**
   * A hash of the CommonVersionsConfiguration.preferredVersions field
   */
  preferredVersionsHash?: string;
  /**
   * A hash of the injected dependencies in related package.json
   */
  packageJsonInjectedDependenciesHash?: string;
  /**
   * A hash of the PNPM catalog definitions
   */
  pnpmCatalogsHash?: string;
}

const _jsonSchema: JsonSchema = JsonSchema.fromLoadedObject(schemaJson);

/**
 * This file is used to track the state of various Rush-related features. It is generated
 * and updated by Rush.
 *
 * @public
 */
export class RepoStateFile {
  #pnpmShrinkwrapHash: string | undefined;
  #preferredVersionsHash: string | undefined;
  #packageJsonInjectedDependenciesHash: string | undefined;
  #pnpmCatalogsHash: string | undefined;
  #isValid: boolean;
  #modified: boolean = false;

  /**
   * Get the absolute file path of the repo-state.json file.
   */
  public readonly filePath: string;

  private constructor(repoStateJson: IRepoStateJson | undefined, isValid: boolean, filePath: string) {
    this.filePath = filePath;
    this.#isValid = isValid;

    if (repoStateJson) {
      this.#pnpmShrinkwrapHash = repoStateJson.pnpmShrinkwrapHash;
      this.#preferredVersionsHash = repoStateJson.preferredVersionsHash;
      this.#packageJsonInjectedDependenciesHash = repoStateJson.packageJsonInjectedDependenciesHash;
      this.#pnpmCatalogsHash = repoStateJson.pnpmCatalogsHash;
    }
  }

  /**
   * The hash of the pnpm shrinkwrap file at the end of the last update.
   */
  public get pnpmShrinkwrapHash(): string | undefined {
    return this.#pnpmShrinkwrapHash;
  }

  /**
   * The hash of all preferred versions at the end of the last update.
   */
  public get preferredVersionsHash(): string | undefined {
    return this.#preferredVersionsHash;
  }

  /**
   * The hash of all preferred versions at the end of the last update.
   */
  public get packageJsonInjectedDependenciesHash(): string | undefined {
    return this.#packageJsonInjectedDependenciesHash;
  }

  /**
   * The hash of the PNPM catalog definitions at the end of the last update.
   */
  public get pnpmCatalogsHash(): string | undefined {
    return this.#pnpmCatalogsHash;
  }

  /**
   * If false, the repo-state.json file is not valid and its values cannot be relied upon
   */
  public get isValid(): boolean {
    return this.#isValid;
  }

  /**
   * Loads the repo-state.json data from the specified file path.
   * If the file has not been created yet, then an empty object is returned.
   *
   * @param jsonFilename - The path to the repo-state.json file.
   */
  public static loadFromFile(jsonFilename: string): RepoStateFile {
    let fileContents: string | undefined;
    try {
      fileContents = FileSystem.readFile(jsonFilename);
    } catch (error) {
      if (!FileSystem.isNotExistError(error as Error)) {
        throw error;
      }
    }

    const { repoStateJson, isValid } = parseRepoStateFile(fileContents, jsonFilename);
    return new RepoStateFile(repoStateJson, isValid, jsonFilename);
  }

  /**
   * Refresh the data contained in repo-state.json using the current state
   * of the Rush repo, and save the file if changes were made.
   *
   * @param rushConfiguration - The Rush configuration for the repo.
   * @param subspace - The subspace that repo-state.json was loaded from,
   * or `undefined` for the default subspace.
   *
   * @returns A promise resolving to true if the file was modified, otherwise false.
   */
  public async refreshStateAsync(
    rushConfiguration: RushConfiguration,
    subspace: Subspace | undefined,
    variant?: string
  ): Promise<boolean> {
    if (subspace === undefined) {
      subspace = rushConfiguration.defaultSubspace;
    }

    // Only support saving the pnpm shrinkwrap hash if it was enabled
    const preventShrinkwrapChanges: boolean =
      rushConfiguration.isPnpm &&
      rushConfiguration.pnpmOptions &&
      rushConfiguration.pnpmOptions.preventManualShrinkwrapChanges;
    if (preventShrinkwrapChanges) {
      const pnpmShrinkwrapFile: PnpmShrinkwrapFile | undefined = await PnpmShrinkwrapFile.loadFromFileAsync(
        subspace.getCommittedShrinkwrapFilePath(variant),
        { subspaceHasNoProjects: subspace.getProjects().length === 0 }
      );

      if (pnpmShrinkwrapFile) {
        const shrinkwrapFileHash: string = pnpmShrinkwrapFile.getShrinkwrapHash(
          rushConfiguration.experimentsConfiguration.configuration
        );

        if (this.#pnpmShrinkwrapHash !== shrinkwrapFileHash) {
          this.#pnpmShrinkwrapHash = shrinkwrapFileHash;
          this.#modified = true;
        }
      }
    } else if (this.#pnpmShrinkwrapHash !== undefined) {
      this.#pnpmShrinkwrapHash = undefined;
      this.#modified = true;
    }

    // Currently, only support saving the preferred versions hash if using workspaces
    const useWorkspaces: boolean =
      rushConfiguration.pnpmOptions && rushConfiguration.pnpmOptions.useWorkspaces;
    if (useWorkspaces) {
      const commonVersions: CommonVersionsConfiguration = subspace.getCommonVersions(variant);
      const preferredVersionsHash: string = commonVersions.getPreferredVersionsHash();
      if (this.#preferredVersionsHash !== preferredVersionsHash) {
        this.#preferredVersionsHash = preferredVersionsHash;
        this.#modified = true;
      }
    } else if (this.#preferredVersionsHash !== undefined) {
      this.#preferredVersionsHash = undefined;
      this.#modified = true;
    }

    if (rushConfiguration.isPnpm) {
      const packageJsonInjectedDependenciesHash: string | undefined =
        subspace.getPackageJsonInjectedDependenciesHash(variant);

      // packageJsonInjectedDependenciesHash is undefined, means there is no injected dependencies for that subspace
      // so we don't need to track the hash value for that subspace
      if (
        packageJsonInjectedDependenciesHash &&
        packageJsonInjectedDependenciesHash !== this.#packageJsonInjectedDependenciesHash
      ) {
        this.#packageJsonInjectedDependenciesHash = packageJsonInjectedDependenciesHash;
        this.#modified = true;
      } else if (!packageJsonInjectedDependenciesHash && this.#packageJsonInjectedDependenciesHash) {
        // if packageJsonInjectedDependenciesHash is undefined, but this._packageJsonInjectedDependenciesHash is not
        // means users may turn off the injected installation
        // so we will need to remove unused fields in repo-state.json as well
        this.#packageJsonInjectedDependenciesHash = undefined;
        this.#modified = true;
      }

      // Track catalog hash to detect when catalog definitions change
      const pnpmCatalogsHash: string | undefined = subspace.getPnpmCatalogsHash();
      if (pnpmCatalogsHash && pnpmCatalogsHash !== this.#pnpmCatalogsHash) {
        this.#pnpmCatalogsHash = pnpmCatalogsHash;
        this.#modified = true;
      } else if (!pnpmCatalogsHash && this.#pnpmCatalogsHash) {
        this.#pnpmCatalogsHash = undefined;
        this.#modified = true;
      }
    }

    // Now that the file has been refreshed, we know its contents are valid
    this.#isValid = true;

    return this.#saveIfModified();
  }

  /**
   * Writes the "repo-state.json" file to disk, using the filename that was passed to loadFromFile().
   */
  #saveIfModified(): boolean {
    if (this.#modified) {
      const content: string = this.#serialize();
      FileSystem.writeFile(this.filePath, content);
      this.#modified = false;
      return true;
    }

    return false;
  }

  #serialize(): string {
    // We need to set these one-by-one, since JsonFile.stringify does not like undefined values
    const repoStateJson: IRepoStateJson = {};
    if (this.#pnpmShrinkwrapHash) {
      repoStateJson.pnpmShrinkwrapHash = this.#pnpmShrinkwrapHash;
    }
    if (this.#preferredVersionsHash) {
      repoStateJson.preferredVersionsHash = this.#preferredVersionsHash;
    }
    if (this.#packageJsonInjectedDependenciesHash) {
      repoStateJson.packageJsonInjectedDependenciesHash = this.#packageJsonInjectedDependenciesHash;
    }
    if (this.#pnpmCatalogsHash) {
      repoStateJson.pnpmCatalogsHash = this.#pnpmCatalogsHash;
    }

    return serializeRepoStateFile(repoStateJson);
  }
}

export function parseRepoStateFile(
  fileContents: string | undefined,
  jsonFilename: string
): { repoStateJson: IRepoStateJson | undefined; isValid: boolean } {
  let foundMergeConflictMarker: boolean = false;
  let repoStateJson: IRepoStateJson | undefined = undefined;
  if (fileContents) {
    try {
      repoStateJson = JsonFile.parseString(fileContents);
    } catch (error) {
      // PNPM can recover from merge conflicts; keep the state invalid until "rush update" repairs it.
      for (
        let nextNewlineIndex: number = 0;
        nextNewlineIndex > -1;
        nextNewlineIndex = fileContents.indexOf('\n', nextNewlineIndex + 1)
      ) {
        if (fileContents.substr(nextNewlineIndex + 1, 7) === '<<<<<<<') {
          foundMergeConflictMarker = true;
          repoStateJson = {
            preferredVersionsHash: 'INVALID',
            pnpmShrinkwrapHash: 'INVALID'
          };
          break;
        }
      }
    }

    if (repoStateJson) {
      _jsonSchema.validateObject(repoStateJson, jsonFilename);
    }
  }
  return { repoStateJson, isValid: !foundMergeConflictMarker };
}

export function serializeRepoStateFile(repoStateJson: IRepoStateJson): string {
  return (
    '// DO NOT MODIFY THIS FILE MANUALLY BUT DO COMMIT IT. It is generated and used by Rush.' +
    `${NewlineKind.Lf}${JsonFile.stringify(repoStateJson, { newlineConversion: NewlineKind.Lf })}`
  );
}
