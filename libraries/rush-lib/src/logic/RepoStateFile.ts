// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import { FileSystem, JsonFile, JsonSchema, NewlineKind, Sort } from '@rushstack/node-core-library';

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
interface IRepoStateJson {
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
  packageJsonInjectedDependenciesHashByVariant?: Record<string, string>;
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
  readonly #injectedHashesByVariant: Map<string, string>;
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
    this.#injectedHashesByVariant = new Map(
      Object.entries(repoStateJson?.packageJsonInjectedDependenciesHashByVariant ?? {})
    );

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
   * The hash of injected dependencies at the end of the last default-variant update.
   */
  public get packageJsonInjectedDependenciesHash(): string | undefined {
    return this.#packageJsonInjectedDependenciesHash;
  }

  /**
   * Returns the recorded injected dependencies hash that applies to the specified variant.
   * @internal
   */
  public _getInjectedDependenciesHash(
    variant: string | undefined,
    configuredVariants: ReadonlySet<string>
  ): string | undefined {
    if (variant) {
      return this.#injectedHashesByVariant.get(variant);
    }
    // Without variants, the default hash has no variant prefix, so it can match a value that older Rush
    // versions recorded for a named variant. Hashes for removed variants show that this can be the case.
    if (!configuredVariants.size && this.#injectedHashesByVariant.size) {
      return undefined;
    }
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

    let foundMergeConflictMarker: boolean = false;
    let repoStateJson: IRepoStateJson | undefined = undefined;
    if (fileContents) {
      try {
        repoStateJson = JsonFile.parseString(fileContents);
      } catch (error) {
        // Look for a Git merge conflict marker. PNPM gracefully handles merge conflicts in pnpm-lock.yaml,
        // so a user should be able to just run "rush update" if they get conflicts in pnpm-lock.yaml
        // and repo-state.json and have Rush update both.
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

    return new RepoStateFile(repoStateJson, !foundMergeConflictMarker, jsonFilename);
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

      // The subspace shim expands injected catalog references before PNPM sees them. Each lockfile
      // needs its own record of those inputs, even though variants share this repo-state.json.
      const recordedHash: string | undefined = variant
        ? this.#injectedHashesByVariant.get(variant)
        : this.#packageJsonInjectedDependenciesHash;
      if (packageJsonInjectedDependenciesHash !== recordedHash) {
        if (!variant) {
          this.#packageJsonInjectedDependenciesHash = packageJsonInjectedDependenciesHash;
        } else if (packageJsonInjectedDependenciesHash) {
          this.#injectedHashesByVariant.set(variant, packageJsonInjectedDependenciesHash);
        } else {
          this.#injectedHashesByVariant.delete(variant);
        }
        this.#modified = true;
      }
      for (const name of this.#injectedHashesByVariant.keys()) {
        if (!rushConfiguration.variants.has(name)) {
          this.#injectedHashesByVariant.delete(name);
          this.#modified = true;
        }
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
      const content: string =
        '// DO NOT MODIFY THIS FILE MANUALLY BUT DO COMMIT IT. It is generated and used by Rush.' +
        `${NewlineKind.Lf}${this.#serialize()}`;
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
    if (this.#injectedHashesByVariant.size) {
      Sort.sortMapKeys(this.#injectedHashesByVariant);
      repoStateJson.packageJsonInjectedDependenciesHashByVariant = Object.fromEntries(
        this.#injectedHashesByVariant
      );
    }
    if (this.#pnpmCatalogsHash) {
      repoStateJson.pnpmCatalogsHash = this.#pnpmCatalogsHash;
    }

    return JsonFile.stringify(repoStateJson, { newlineConversion: NewlineKind.Lf });
  }
}
