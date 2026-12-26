// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import * as path from 'node:path';

import * as semver from 'semver';

import { FileSystem, Objects, type IPackageJson } from '@rushstack/node-core-library';

import type { RushConfiguration } from '../../api/RushConfiguration';
import type { RushConfigurationProject } from '../../api/RushConfigurationProject';
import type { Subspace } from '../../api/Subspace';
import { parseRepoStateFile, serializeRepoStateFile, type IRepoStateJson } from '../RepoStateFile';
import { VersionFileSnapshot, readOptionalVersionFileAsync } from '../VersionFileSnapshot';
import { DependencySpecifierType, type DependencySpecifier } from '../DependencySpecifier';
import { cloneDeep } from '../../utilities/objectUtilities';
import { getEffectivePnpmCatalogs, getEffectivePnpmOptions } from './EffectivePnpmOptions';
import { tryResolvePnpmCatalogReference } from './PnpmCatalogReference';
import { getProjectDependencySpecifier, tryGetProjectDependency } from './ProjectDependencySpecifier';
import { SubspacePnpmfileConfiguration } from './SubspacePnpmfileConfiguration';
import { PnpmfileConfiguration } from './PnpmfileConfiguration';
import type { IPnpmfileContext, ISubspacePnpmfileShimSettings } from './IPnpmfile';
import * as subspacePnpmfile from './SubspaceGlobalPnpmfileShim';
import * as pnpmfile from './PnpmfileShim';
import { parsePnpmYaml } from './PnpmYamlUtilities';
import { createObjectChecksumAsync, createObjectChecksumLegacy } from './PackageExtensionsChecksum';
import {
  PnpmLockfileEditor,
  type IPnpmNativeImporter,
  type IPnpmNativeLockfile,
  type IPnpmNativePackageSnapshot
} from './PnpmLockfileEditor';
import { PnpmShrinkwrapFile, parsePnpm9DependencyKey, parsePnpmDependencyKey } from './PnpmShrinkwrapFile';
import { getLegacyInjectedDependenciesHash } from './LegacyInjectedDependenciesHash';

const DEPENDENCY_FIELDS: readonly ['dependencies', 'devDependencies', 'optionalDependencies'] = [
  'dependencies',
  'devDependencies',
  'optionalDependencies'
];
const VERSION_FIELDS: ReadonlySet<string> = new Set(['version', ...DEPENDENCY_FIELDS, 'peerDependencies']);

interface IProjectSnapshot {
  project: RushConfigurationProject;
  packageJson: IPackageJson;
}

interface ISubspaceSnapshot {
  subspace: Subspace;
  lockfilePath: string;
  lockfileContents: string;
  statePath: string;
  stateContents: string;
  state: IRepoStateJson;
  legacy: boolean;
  shrinkwrap: PnpmShrinkwrapFile;
  importers: Map<string, Map<string, IImporterDependency>>;
  shimSettings: ISubspacePnpmfileShimSettings | undefined;
}

interface IImporterDependency {
  field: (typeof DEPENDENCY_FIELDS)[number];
  specifier: string;
  requirement: string;
}

interface IFileUpdate {
  filePath: string;
  before: string | undefined;
  after: string;
}

/**
 * Keeps version-induced lockfile edits separate from dependency resolution.
 * Multiple existing variant lockfiles and registry peer contexts linked to workspace projects
 * are refused before versioning rather than partially reconciled.
 */
export class PnpmVersionBumpReconciler {
  readonly #configuration: RushConfiguration;
  readonly #variant: string | undefined;
  readonly #projects: Map<string, IProjectSnapshot> = new Map();
  readonly #subspaces: ISubspaceSnapshot[] = [];
  readonly #versionFiles: VersionFileSnapshot;
  readonly #pnpmfiles: Map<string, PnpmfileConfiguration> = new Map();

  private constructor(configuration: RushConfiguration, versionFiles: VersionFileSnapshot, variant?: string) {
    this.#configuration = configuration;
    this.#variant = variant;
    this.#versionFiles = versionFiles;

    for (const project of configuration.projects) {
      this.#projects.set(project.packageName, {
        project,
        packageJson: cloneDeep(project.packageJson)
      });
    }
  }

  public static async createAsync(
    configuration: RushConfiguration,
    variant?: string
  ): Promise<PnpmVersionBumpReconciler> {
    const versionFiles: VersionFileSnapshot = await VersionFileSnapshot.createAsync(configuration, variant);
    const reconciler: PnpmVersionBumpReconciler = new PnpmVersionBumpReconciler(
      configuration,
      versionFiles,
      variant
    );
    await reconciler.#initializeAsync();
    return reconciler;
  }

  async #initializeAsync(): Promise<void> {
    const configuration: RushConfiguration = this.#configuration;
    if (!configuration.isPnpm) {
      return;
    }

    for (const subspace of configuration.subspaces) {
      if (!getEffectivePnpmOptions(subspace, configuration).pnpmOptions.useWorkspaces) {
        continue;
      }
      const lockfilePath: string = subspace.getCommittedShrinkwrapFilePath(this.#variant);
      const lockfileContents: string | undefined = this.#versionFiles.getFileContents(lockfilePath);
      if (lockfileContents === undefined) {
        if (
          subspace
            .getProjects()
            .some((project) =>
              [...DEPENDENCY_FIELDS, 'peerDependencies' as const].some(
                (field) => Object.keys(project.packageJson[field] ?? {}).length > 0
              )
            )
        ) {
          throw this.#error(
            `Subspace "${subspace.subspaceName}" has dependencies but no committed lockfile.`
          );
        }
        continue;
      }
      for (const variant of [undefined, ...configuration.variants]) {
        if (
          variant !== this.#variant &&
          (await FileSystem.existsAsync(subspace.getCommittedShrinkwrapFilePath(variant)))
        ) {
          throw this.#unsupported(
            'Version reconciliation does not support multiple existing variant lockfiles.'
          );
        }
      }
      const native: IPnpmNativeLockfile = parsePnpmYaml(lockfileContents) as IPnpmNativeLockfile;
      const majorVersion: number = Math.floor(Number(native.lockfileVersion));
      const workspaceReferences: string[] = configuration.projects.flatMap((project) => {
        const directory: string = path
          .relative(subspace.getSubspaceTempFolderPath(), project.projectFolder)
          .split(path.sep)
          .join('/');
        return [`file:${directory}`, `link:${directory}`];
      });
      for (const [id, entry] of Object.entries(native.packages ?? {})) {
        if (entry.resolution?.directory !== undefined) {
          continue;
        }
        for (const peer of Object.keys(entry.peerDependencies ?? {})) {
          const contexts: IPnpmNativePackageSnapshot[] =
            majorVersion >= 9
              ? Object.entries(native.snapshots ?? {})
                  .filter(([key]) => key === id || key.startsWith(`${id}(`))
                  .map(([, value]) => value)
              : [entry];
          if (
            contexts.some((context) => {
              const reference: string | undefined =
                context.dependencies?.[peer] ?? context.optionalDependencies?.[peer];
              const target: string | undefined = reference?.replace(/^[^:]+@(?=(file|link):)/, '');
              return (
                target !== undefined &&
                workspaceReferences.some(
                  (candidate) =>
                    target === candidate ||
                    target.startsWith(`${candidate}(`) ||
                    (majorVersion < 6 && target.startsWith(`${candidate}_`))
                )
              );
            })
          ) {
            throw this.#unsupported(
              'Version reconciliation does not support registry peer contexts bound to workspace projects.'
            );
          }
        }
      }

      const lockfile: PnpmShrinkwrapFile = PnpmShrinkwrapFile.loadFromString(lockfileContents, {
        subspaceHasNoProjects: subspace.getProjects().length === 0
      });
      const statePath: string = subspace.getRepoStateFilePath();
      const stateContents: string | undefined = this.#versionFiles.getFileContents(statePath);
      const { repoStateJson, isValid } = parseRepoStateFile(stateContents, statePath);
      const state: IRepoStateJson = repoStateJson ?? {};
      const injectedHash: string | undefined = subspace.getPackageJsonInjectedDependenciesHash(this.#variant);
      const legacy: boolean =
        injectedHash !== state.packageJsonInjectedDependenciesHash &&
        state.packageJsonInjectedDependenciesHash !== undefined &&
        state.packageJsonInjectedDependenciesHash ===
          getLegacyInjectedDependenciesHash(configuration, subspace, this.#variant);

      if (
        !isValid ||
        stateContents === undefined ||
        (configuration.pnpmOptions.preventManualShrinkwrapChanges &&
          state.pnpmShrinkwrapHash === undefined) ||
        (state.pnpmShrinkwrapHash !== undefined &&
          state.pnpmShrinkwrapHash !==
            lockfile.getShrinkwrapHash(configuration.experimentsConfiguration.configuration)) ||
        state.preferredVersionsHash !==
          subspace.getCommonVersions(this.#variant).getPreferredVersionsHash() ||
        state.pnpmCatalogsHash !== subspace.getPnpmCatalogsHash() ||
        (injectedHash !== state.packageJsonInjectedDependenciesHash && !legacy)
      ) {
        throw this.#error(
          `The installation state for subspace "${subspace.subspaceName}" is already outdated.`
        );
      }

      await this.#validatePnpmSettingsAsync(configuration, subspace, lockfile, native);
      this.#pnpmfiles.set(
        subspace.subspaceName,
        await PnpmfileConfiguration.initializeAsync(configuration, subspace, this.#variant)
      );
      const snapshot: ISubspaceSnapshot = {
        subspace,
        lockfilePath,
        lockfileContents,
        statePath,
        stateContents,
        state,
        legacy,
        shrinkwrap: lockfile,
        importers: new Map(),
        shimSettings: configuration.subspacesFeatureEnabled
          ? SubspacePnpmfileConfiguration.getSubspacePnpmfileShimSettings(
              configuration,
              subspace,
              this.#variant
            )
          : undefined
      };
      for (const project of subspace.getProjects()) {
        const key: string = this.#getImporterKey(subspace, project);
        const importer: IPnpmNativeImporter | undefined = native.importers?.[key];
        if (!importer) {
          throw this.#error(`The lockfile is missing the "${project.packageName}" importer.`);
        }
        const expectedMeta: Record<string, { injected: boolean }> = Object.fromEntries(
          Object.entries(project.packageJson.dependenciesMeta ?? {}).map(([name, metadata]) => [
            name,
            { injected: metadata.injected ?? false }
          ])
        );
        if (!Objects.areDeepEqual(expectedMeta, importer.dependenciesMeta ?? {})) {
          throw this.#error(`The dependency metadata of "${project.packageName}" is already outdated.`);
        }
        const dependencies: Map<string, IImporterDependency> = this.#getImporterDependencies(
          snapshot,
          project,
          project.packageJson,
          importer
        );
        for (const field of DEPENDENCY_FIELDS) {
          for (const [name, entry] of Object.entries(importer[field] ?? {})) {
            const expected: IImporterDependency | undefined = dependencies.get(name);
            const actual: string | undefined =
              typeof entry === 'object' ? entry.specifier : importer.specifiers?.[name];
            if (!expected || expected.field !== field || expected.specifier !== actual) {
              throw this.#error(`The "${name}" importer of "${project.packageName}" is already outdated.`);
            }
          }
        }
        for (const [name, { field }] of dependencies) {
          if (importer[field]?.[name] === undefined) {
            throw this.#error(`The "${name}" importer of "${project.packageName}" is already outdated.`);
          }
        }
        snapshot.importers.set(project.packageName, dependencies);
      }
      this.#subspaces.push(snapshot);
    }
  }

  public async reconcileAsync(configuration: RushConfiguration): Promise<ReadonlySet<string>> {
    if (this.#subspaces.length === 0) {
      return new Set();
    }

    this.#validateVersionChanges(configuration);
    const updates: IFileUpdate[] = [];
    for (const snapshot of this.#subspaces) {
      const { subspace, lockfilePath, lockfileContents, statePath, stateContents, state, legacy } = snapshot;
      const updatedSubspace: Subspace = configuration.getSubspace(subspace.subspaceName);
      await this.#validatePnpmSettingsAsync(
        configuration,
        updatedSubspace,
        snapshot.shrinkwrap,
        parsePnpmYaml(lockfileContents) as IPnpmNativeLockfile
      );
      this.#pnpmfiles.set(
        subspace.subspaceName,
        await PnpmfileConfiguration.initializeAsync(configuration, updatedSubspace, this.#variant)
      );
      snapshot.shimSettings = configuration.subspacesFeatureEnabled
        ? SubspacePnpmfileConfiguration.getSubspacePnpmfileShimSettings(
            configuration,
            updatedSubspace,
            this.#variant
          )
        : undefined;
      if (
        updatedSubspace.getCommonVersions(this.#variant).getPreferredVersionsHash() !==
          state.preferredVersionsHash ||
        updatedSubspace.getPnpmCatalogsHash() !== state.pnpmCatalogsHash
      ) {
        throw this.#error(
          `Installation settings changed while updating subspace "${subspace.subspaceName}".`
        );
      }
      const editor: PnpmLockfileEditor = new PnpmLockfileEditor(lockfileContents);
      const majorVersion: number = Math.floor(Number(editor.data.lockfileVersion));
      if (![5, 6, 9].includes(majorVersion)) {
        throw this.#error(`Lockfile format "${editor.data.lockfileVersion}" is not supported.`);
      }

      const projectsByFolder: Map<string, RushConfigurationProject> = new Map(
        configuration.projects.map((project) => [project.projectFolder, project])
      );
      const localPackages: Map<string, RushConfigurationProject> = new Map();
      for (const [packageId, entry] of Object.entries(editor.data.packages ?? {})) {
        const directory: string | undefined = entry.resolution?.directory;
        if (directory !== undefined) {
          const project: RushConfigurationProject | undefined = projectsByFolder.get(
            path.resolve(subspace.getSubspaceTempFolderPath(), directory)
          );
          if (project) {
            localPackages.set(packageId, project);
          }
        }
      }

      for (const project of configuration.getSubspace(subspace.subspaceName).getProjects()) {
        this.#updateImporter(editor, snapshot, project, localPackages);
      }

      for (const [packageId, project] of localPackages) {
        const entry: IPnpmNativePackageSnapshot = editor.data.packages![packageId];
        const before: IProjectSnapshot = this.#projects.get(project.packageName)!;
        const snapshots: IPnpmNativePackageSnapshot[] =
          majorVersion >= 9
            ? Object.entries(editor.data.snapshots ?? {})
                .filter(([id]) => id === packageId || id.startsWith(`${packageId}(`))
                .map(([, value]) => value)
            : [entry];
        if (entry.version !== undefined && entry.version !== project.packageJson.version) {
          if (entry.version !== before.packageJson.version && !legacy) {
            throw this.#error(`The local package "${packageId}" has unrelated version changes.`);
          }
          editor.updateScalar(['packages', packageId, 'version'], project.packageJson.version);
        }

        for (const field of ['dependencies', 'optionalDependencies'] as const) {
          for (const [name, declared] of Object.entries(project.packageJson[field] ?? {})) {
            const previous: string | undefined = before.packageJson[field]?.[name];
            const target: RushConfigurationProject | undefined = tryGetProjectDependency(
              project,
              name,
              declared
            );
            const targetChanged: boolean =
              target !== undefined &&
              this.#projects.get(target.packageName)!.packageJson.version !== target.packageJson.version;
            if (declared === previous && !targetChanged) {
              continue;
            }
            if (snapshots.length === 0) {
              throw this.#error(`The locked dependency contexts for "${packageId}" cannot be validated.`);
            }
            const requirement: string = this.#getRequirement(
              project,
              name,
              declared,
              configuration.projectsByName
            );
            for (const resolved of snapshots) {
              const reference: string | undefined =
                resolved.optionalDependencies?.[name] ?? resolved.dependencies?.[name];
              if (reference === undefined && field === 'optionalDependencies') {
                continue;
              }
              const selected: string | undefined =
                reference === undefined
                  ? undefined
                  : this.#getResolvedVersion(
                      name,
                      reference,
                      project,
                      snapshot.subspace.getSubspaceTempFolderPath(),
                      editor,
                      localPackages,
                      majorVersion
                    );
              if (!selected || !semver.validRange(requirement) || !semver.satisfies(selected, requirement)) {
                throw this.#error(`The locked "${name}" dependency of "${packageId}" is incompatible.`);
              }
            }
          }
        }

        for (const [peerName, oldRequirement] of Object.entries(entry.peerDependencies ?? {})) {
          const beforeRequirement: string | undefined = this.#getPeerRequirement(
            before.project,
            before.packageJson,
            peerName,
            this.#projects
          );
          const newRequirement: string | undefined = this.#getPeerRequirement(
            project,
            project.packageJson,
            peerName,
            configuration.projectsByName
          );
          const peerProject: RushConfigurationProject | undefined = tryGetProjectDependency(
            project,
            peerName,
            project.packageJson.peerDependencies?.[peerName]
          );
          const targetChanged: boolean =
            peerProject !== undefined &&
            this.#projects.get(peerProject.packageName)!.packageJson.version !==
              peerProject.packageJson.version;
          if (
            newRequirement === undefined ||
            (newRequirement === oldRequirement && !targetChanged && !legacy)
          ) {
            continue;
          }
          if (!peerProject || (oldRequirement !== beforeRequirement && !legacy)) {
            if (newRequirement === beforeRequirement && !targetChanged && (!legacy || !peerProject)) {
              continue;
            }
            throw this.#error(
              `The peer requirement "${peerName}" of "${packageId}" cannot be updated safely.`
            );
          }

          if (snapshots.length === 0 || !semver.validRange(newRequirement)) {
            throw this.#error(`The locked peer contexts for "${packageId}" cannot be validated.`);
          }
          for (const resolved of snapshots) {
            const reference: string | undefined =
              resolved.dependencies?.[peerName] ?? resolved.optionalDependencies?.[peerName];
            if (reference === undefined && entry.peerDependenciesMeta?.[peerName]?.optional) {
              continue;
            }
            const version: string | undefined =
              reference === undefined
                ? undefined
                : this.#getResolvedVersion(
                    peerName,
                    reference,
                    project,
                    snapshot.subspace.getSubspaceTempFolderPath(),
                    editor,
                    localPackages,
                    majorVersion
                  );
            if (!version || !this.#satisfiesPeer(version, newRequirement)) {
              throw this.#error(
                `The locked "${peerName}" peer of "${packageId}" does not satisfy "${newRequirement}".`
              );
            }
          }
          editor.updateScalar(['packages', packageId, 'peerDependencies', peerName], newRequirement);
        }
      }

      const contents: string = editor.serialize();
      if (contents !== lockfileContents) {
        updates.push({ filePath: lockfilePath, before: lockfileContents, after: contents });
      }
      const stateJson: IRepoStateJson = { ...state };
      if (state.pnpmShrinkwrapHash !== undefined) {
        stateJson.pnpmShrinkwrapHash = PnpmShrinkwrapFile.loadFromString(contents, {
          subspaceHasNoProjects: updatedSubspace.getProjects().length === 0
        }).getShrinkwrapHash(configuration.experimentsConfiguration.configuration);
      }
      const injectedHash: string | undefined = updatedSubspace.getPackageJsonInjectedDependenciesHash(
        this.#variant
      );
      if (injectedHash === undefined) {
        delete stateJson.packageJsonInjectedDependenciesHash;
      } else {
        stateJson.packageJsonInjectedDependenciesHash = injectedHash;
      }
      const nextState: string = serializeRepoStateFile(stateJson);
      if (nextState !== stateContents) {
        updates.push({ filePath: statePath, before: stateContents, after: nextState });
      }
    }

    const written: IFileUpdate[] = [];
    for (const snapshot of this.#subspaces) {
      for (const [filePath, contents] of [
        [snapshot.lockfilePath, snapshot.lockfileContents],
        [snapshot.statePath, snapshot.stateContents]
      ]) {
        if ((await FileSystem.readFileAsync(filePath)) !== contents) {
          throw this.#error(`"${filePath}" changed while versions were being updated.`);
        }
      }
    }
    try {
      for (const update of updates) {
        written.push(update);
        await FileSystem.writeFileAsync(update.filePath, update.after);
      }
    } catch (error) {
      const rollbackErrors: unknown[] = [];
      for (const update of written.reverse()) {
        try {
          await FileSystem.writeFileAsync(update.filePath, update.before!);
        } catch (rollbackError) {
          rollbackErrors.push(rollbackError);
        }
      }
      if (rollbackErrors.length > 0) {
        throw new AggregateError(
          [error, ...rollbackErrors],
          `${String(error)}; restoring lockfile metadata also failed.`
        );
      }
      throw error;
    }
    return new Set(updates.map(({ filePath }) => filePath));
  }

  public async restoreVersionFilesAsync(files: Iterable<string>): Promise<void> {
    await this.#versionFiles.restoreAsync(files);
  }

  #satisfiesPeer(version: string, requirement: string): boolean {
    const range: semver.Range = new semver.Range(requirement, { includePrerelease: true, loose: true });
    const selected: semver.SemVer | null = semver.parse(version, range.options);
    if (!selected) {
      return false;
    }
    if (range.test(selected)) {
      return true;
    }
    // PNPM retries peer comparisons using release-only version and comparator tuples.
    const release: string = `${selected.major}.${selected.minor}.${selected.patch}`;
    return range.set.some((comparators) =>
      comparators.every(
        ({ operator, semver: target }) =>
          !target.version || semver.cmp(release, operator, `${target.major}.${target.minor}.${target.patch}`)
      )
    );
  }

  #updateImporter(
    editor: PnpmLockfileEditor,
    snapshot: ISubspaceSnapshot,
    project: RushConfigurationProject,
    localPackages: ReadonlyMap<string, RushConfigurationProject>
  ): void {
    const importerKey: string = this.#getImporterKey(snapshot.subspace, project);
    const importer: IPnpmNativeImporter | undefined = editor.data.importers?.[importerKey];
    if (!importer) {
      throw this.#error(`The lockfile is missing the "${project.packageName}" importer.`);
    }
    const before: ReadonlyMap<string, IImporterDependency> = snapshot.importers.get(project.packageName)!;
    const after: Map<string, IImporterDependency> = this.#getImporterDependencies(
      snapshot,
      project,
      project.packageJson,
      importer
    );
    if (!Objects.areDeepEqual([...before.keys()].sort(), [...after.keys()].sort())) {
      throw this.#error(`The effective dependencies of "${project.packageName}" changed.`);
    }
    for (const [name, { field, specifier, requirement }] of after) {
      const previous: IImporterDependency = before.get(name)!;
      if (field !== previous.field) {
        throw this.#unsupported(`The effective dependency bucket of "${project.packageName}" changed.`);
      }
      const entry: string | { specifier: string; version: string } = importer[field]![name];
      const reference: string = typeof entry === 'object' ? entry.version : entry;
      const target: RushConfigurationProject | undefined = this.#tryGetLocalProject(
        reference,
        project,
        project.projectFolder,
        editor,
        localPackages,
        Math.floor(Number(editor.data.lockfileVersion))
      );
      const targetChanged: boolean =
        !!target &&
        !project.decoupledLocalDependencies.has(name) &&
        this.#projects.get(target.packageName)!.packageJson.version !== target.packageJson.version;
      if (specifier === previous.specifier && requirement === previous.requirement && !targetChanged) {
        continue;
      }
      if (project.decoupledLocalDependencies.has(name)) {
        throw this.#error(`"${project.packageName}" changes the external dependency "${name}".`);
      }
      const selected: string | undefined = this.#getResolvedVersion(
        name,
        reference,
        project,
        project.projectFolder,
        editor,
        localPackages,
        Math.floor(Number(editor.data.lockfileVersion))
      );
      if (!selected || !semver.validRange(requirement) || !semver.satisfies(selected, requirement)) {
        throw this.#error(`The locked "${name}" dependency of "${project.packageName}" is incompatible.`);
      }
      if (specifier !== previous.specifier) {
        editor.updateScalar(
          typeof entry === 'object'
            ? ['importers', importerKey, field, name, 'specifier']
            : ['importers', importerKey, 'specifiers', name],
          specifier
        );
      }
    }
  }

  #getImporterKey(subspace: Subspace, project: RushConfigurationProject): string {
    return path
      .relative(subspace.getSubspaceTempFolderPath(), project.projectFolder)
      .split(path.sep)
      .join('/');
  }

  #getImporterDependencies(
    snapshot: ISubspaceSnapshot,
    project: RushConfigurationProject,
    packageJson: IPackageJson,
    importer: IPnpmNativeImporter
  ): Map<string, IImporterDependency> {
    let transformed: IPackageJson = cloneDeep(packageJson);
    if (snapshot.shimSettings) {
      subspacePnpmfile.reset();
      const context: IPnpmfileContext & {
        splitWorkspacePnpmfileShimSettings: ISubspacePnpmfileShimSettings;
      } = {
        log: () => {},
        splitWorkspacePnpmfileShimSettings: snapshot.shimSettings
      };
      transformed = subspacePnpmfile.hooks.readPackage!(transformed, context);
    }
    pnpmfile.reset();
    transformed = this.#pnpmfiles.get(project.subspace.subspaceName)!.transform(transformed);
    const result: Map<string, IImporterDependency> = new Map();
    for (const field of ['devDependencies', 'dependencies', 'optionalDependencies'] as const) {
      for (const [name, specifier] of Object.entries(transformed[field] ?? {})) {
        result.set(name, { field, specifier, requirement: specifier });
      }
    }
    for (const [name, specifier] of Object.entries(transformed.peerDependencies ?? {})) {
      if (!result.has(name) && importer.dependencies?.[name] !== undefined) {
        result.set(name, { field: 'dependencies', specifier, requirement: specifier });
      }
    }
    for (const [name, entry] of result) {
      if (
        entry.field === 'devDependencies' &&
        transformed.peerDependencies?.[name] !== undefined &&
        importer.devDependencies?.[name] === undefined &&
        importer.dependencies?.[name] !== undefined
      ) {
        entry.field = 'dependencies';
      }
      const override: string | undefined = snapshot.shrinkwrap.overrides.get(name);
      if (override === '-') {
        result.delete(name);
        continue;
      }
      if (override !== undefined) {
        entry.specifier = override.split(path.sep).join('/');
        const preserveHomeRelative: boolean =
          /^(file|link):~[\\/]/.test(override) &&
          semver.gte(project.rushConfiguration.packageManagerToolVersion, '11.27.1');
        if (
          preserveHomeRelative &&
          semver.lt(project.rushConfiguration.packageManagerToolVersion, '12.0.0')
        ) {
          entry.specifier = override;
        } else if (
          snapshot.shrinkwrap.shrinkwrapFileMajorVersion >= 6 &&
          /^(file|link):/.test(override) &&
          !path.isAbsolute(override.slice(5)) &&
          !preserveHomeRelative
        ) {
          const target: string = path.resolve(
            snapshot.subspace.getSubspaceTempFolderPath(),
            override.slice(5)
          );
          entry.specifier =
            override.startsWith('file:') && snapshot.shrinkwrap.shrinkwrapFileMajorVersion === 6
              ? `file:${target}`
              : override.slice(0, 5) + path.relative(project.projectFolder, target).split(path.sep).join('/');
        }
      }
      const raw: string | undefined =
        packageJson.optionalDependencies?.[name] ??
        packageJson.dependencies?.[name] ??
        packageJson.devDependencies?.[name] ??
        packageJson.peerDependencies?.[name];
      if (/^(file|link):/.test(entry.specifier)) {
        const targetFolder: string = path.resolve(project.projectFolder, entry.specifier.slice(5));
        const target: RushConfigurationProject | undefined = project.rushConfiguration.projects.find(
          (candidate) => path.relative(candidate.projectFolder, targetFolder) === ''
        );
        if (
          override !== undefined ||
          raw?.startsWith('file:') ||
          raw?.startsWith('link:') ||
          raw === undefined
        ) {
          if (!target) {
            entry.requirement = entry.specifier;
          } else {
            entry.requirement = target.packageJson.version;
          }
        } else {
          if (!target || tryGetProjectDependency(project, name, raw)?.packageName !== target.packageName) {
            throw this.#unsupported(
              `The effective local dependency target of "${project.packageName}" cannot be authenticated.`
            );
          }
          entry.requirement = this.#getRequirement(
            project,
            name,
            raw,
            project.rushConfiguration.projectsByName
          );
        }
      } else {
        entry.requirement = this.#getRequirement(
          project,
          name,
          override ?? entry.specifier,
          project.rushConfiguration.projectsByName
        );
      }
    }
    return result;
  }

  async #validatePnpmSettingsAsync(
    configuration: RushConfiguration,
    subspace: Subspace,
    lockfile: PnpmShrinkwrapFile,
    native: IPnpmNativeLockfile
  ): Promise<void> {
    if (
      configuration.pnpmOptions.preventManualShrinkwrapChanges !==
      this.#configuration.pnpmOptions.preventManualShrinkwrapChanges
    ) {
      throw this.#error('The protected lockfile policy changed during versioning.');
    }
    const { globalOverrides = {}, globalPackageExtensions } = getEffectivePnpmOptions(
      subspace,
      configuration
    ).pnpmOptions;
    if (!Objects.areDeepEqual(globalOverrides, Object.fromEntries(lockfile.overrides))) {
      throw this.#error(`The overrides for subspace "${subspace.subspaceName}" are already outdated.`);
    }
    const workspaceNames: Set<string> = new Set(configuration.projectsByName.keys());
    for (const project of configuration.projects) {
      for (const field of [...DEPENDENCY_FIELDS, 'peerDependencies'] as const) {
        for (const [name, declared] of Object.entries(project.packageJson[field] ?? {})) {
          const dependency: DependencySpecifier = getProjectDependencySpecifier(project, name, declared);
          if (
            dependency.specifierType === DependencySpecifierType.Workspace ||
            (dependency.specifierType === DependencySpecifierType.Alias &&
              configuration.projectsByName.has(dependency.aliasTarget!.packageName))
          ) {
            workspaceNames.add(name);
          }
        }
      }
    }
    for (const selector of Object.keys(globalOverrides)) {
      const dependencySelector: string = selector.slice(selector.lastIndexOf('>') + 1);
      if (
        !workspaceNames.has(selector) &&
        [...workspaceNames].some(
          (name) => dependencySelector === name || dependencySelector.startsWith(`${name}@`)
        )
      ) {
        throw this.#unsupported(
          'Qualified overrides that may affect workspace projects are not supported by version reconciliation.'
        );
      }
    }
    if (
      Object.keys(globalPackageExtensions ?? {}).some((selector) =>
        configuration.projects.some(
          (project) => selector === project.packageName || selector.startsWith(`${project.packageName}@`)
        )
      )
    ) {
      throw this.#unsupported(
        'Package extensions that may affect workspace projects are not supported by version reconciliation.'
      );
    }
    if (Number(native.lockfileVersion) >= 6) {
      const npmrc: string | undefined = await readOptionalVersionFileAsync(
        path.join(subspace.getSubspaceConfigFolderPath(), '.npmrc')
      );
      const supportsNpmrc: boolean = semver.lt(configuration.packageManagerToolVersion, '11.0.0');
      const readBoolean = (name: string): boolean | undefined => {
        const match: RegExpMatchArray | null | undefined = npmrc?.match(
          new RegExp(`^\\s*${name}\\s*=\\s*([^\\r\\n]*)`, 'm')
        );
        if (!match) {
          return undefined;
        }
        const value: string = match[1].trim();
        if (value !== 'true' && value !== 'false') {
          throw this.#unsupported(
            `The "${name}" npmrc setting cannot be validated without interpreting external configuration.`
          );
        }
        return value === 'true';
      };
      const expectedAutoPeers: boolean =
        configuration.pnpmOptions.autoInstallPeers ??
        (supportsNpmrc ? readBoolean('auto-install-peers') : undefined) ??
        false;
      const expectedExcludeLinks: unknown =
        getEffectivePnpmOptions(subspace, configuration).pnpmOptions.pnpmWorkspaceSettings
          ?.excludeLinksFromLockfile ??
        (supportsNpmrc ? readBoolean('exclude-links-from-lockfile') : undefined) ??
        false;
      if (
        native.settings?.autoInstallPeers !== expectedAutoPeers ||
        native.settings?.excludeLinksFromLockfile !== expectedExcludeLinks
      ) {
        throw this.#error(
          `The frozen peer/link settings for subspace "${subspace.subspaceName}" are already outdated.`
        );
      }
    }
    const existing: string | undefined = lockfile.packageExtensionsChecksum;
    if (existing?.includes('-') && !existing.startsWith('sha256-')) {
      throw this.#error('The package extension checksum format is not supported.');
    }
    const expected: string | undefined =
      globalPackageExtensions && Object.keys(globalPackageExtensions).length
        ? existing?.startsWith('sha256-')
          ? await createObjectChecksumAsync(globalPackageExtensions)
          : createObjectChecksumLegacy(globalPackageExtensions)
        : undefined;
    if (existing !== expected) {
      throw this.#error(
        `The package extensions for subspace "${subspace.subspaceName}" are already outdated.`
      );
    }
  }

  #getPeerRequirement(
    project: RushConfigurationProject,
    packageJson: IPackageJson,
    name: string,
    projects: ReadonlyMap<string, IProjectSnapshot | RushConfigurationProject>
  ): string | undefined {
    const version: string | undefined = packageJson.peerDependencies?.[name];
    if (version === undefined) {
      return undefined;
    }
    return this.#getRequirement(project, name, version, projects);
  }

  #getRequirement(
    project: RushConfigurationProject,
    name: string,
    declaredVersion: string,
    projects: ReadonlyMap<string, IProjectSnapshot | RushConfigurationProject>
  ): string {
    let version: string | undefined = declaredVersion;
    if (version.startsWith('catalog:')) {
      version = tryResolvePnpmCatalogReference(
        name,
        version,
        getEffectivePnpmCatalogs(project.subspace, project.rushConfiguration)
      )?.resolvedVersion;
      if (version === undefined) {
        throw this.#error(`The catalog peer "${name}" of "${project.packageName}" cannot be resolved.`);
      }
    }
    if (version.startsWith('workspace:')) {
      const target: RushConfigurationProject | undefined = tryGetProjectDependency(
        project,
        name,
        declaredVersion
      );
      const entry: IProjectSnapshot | RushConfigurationProject | undefined =
        target && projects.get(target.packageName);
      if (!entry) {
        throw this.#error(`The workspace peer "${name}" of "${project.packageName}" cannot be found.`);
      }
      const specifier: DependencySpecifier = getProjectDependencySpecifier(project, name, declaredVersion);
      const suffix: string = specifier.aliasTarget?.versionSpecifier ?? specifier.versionSpecifier;
      if (suffix.startsWith('./') || suffix.startsWith('../')) {
        return entry.packageJson.version;
      }
      return ['*', '^', '~'].includes(suffix)
        ? (suffix === '*' ? '' : suffix) + entry.packageJson.version
        : suffix;
    }
    const specifier: DependencySpecifier = getProjectDependencySpecifier(project, name, version);
    return specifier.aliasTarget?.versionSpecifier ?? version;
  }

  #getResolvedVersion(
    name: string,
    reference: string,
    owner: RushConfigurationProject,
    referenceBaseFolder: string,
    editor: PnpmLockfileEditor,
    localPackages: ReadonlyMap<string, RushConfigurationProject>,
    majorVersion: number
  ): string | undefined {
    const local: RushConfigurationProject | undefined = this.#tryGetLocalProject(
      reference,
      owner,
      referenceBaseFolder,
      editor,
      localPackages,
      majorVersion
    );
    if (local) {
      return local.packageJson.version;
    }
    const specifier: DependencySpecifier | undefined =
      majorVersion >= 9 ? parsePnpm9DependencyKey(name, reference) : parsePnpmDependencyKey(name, reference);
    const version: string | undefined =
      specifier?.aliasTarget?.versionSpecifier ?? specifier?.versionSpecifier;
    return version && semver.valid(version) ? version : undefined;
  }

  #tryGetLocalProject(
    reference: string,
    owner: RushConfigurationProject,
    referenceBaseFolder: string,
    editor: PnpmLockfileEditor,
    localPackages: ReadonlyMap<string, RushConfigurationProject>,
    majorVersion: number
  ): RushConfigurationProject | undefined {
    for (const [packageId, project] of localPackages) {
      const directory: string = editor.data.packages![packageId].resolution!.directory!;
      for (const candidate of [`file:${directory}`, `${project.packageName}@file:${directory}`]) {
        if (
          reference === candidate ||
          reference.startsWith(`${candidate}(`) ||
          (majorVersion < 6 && reference.startsWith(`${candidate}_`))
        ) {
          return project;
        }
      }
    }
    if (reference.startsWith('link:')) {
      const target: string = path.resolve(referenceBaseFolder, reference.slice('link:'.length));
      return owner.rushConfiguration.projects.find(
        (project) => path.relative(project.projectFolder, target) === ''
      );
    }
    return undefined;
  }

  #validateVersionChanges(configuration: RushConfiguration): void {
    if (configuration.projects.length !== this.#projects.size) {
      throw this.#error('The set of workspace projects changed.');
    }
    for (const project of configuration.projects) {
      const before: IProjectSnapshot | undefined = this.#projects.get(project.packageName);
      if (
        !before ||
        before.project.projectFolder !== project.projectFolder ||
        before.project.subspace.subspaceName !== project.subspace.subspaceName
      ) {
        throw this.#error('A workspace project was renamed or moved.');
      }
      const oldOther: Record<string, unknown> = {};
      const newOther: Record<string, unknown> = {};
      for (const [key, value] of Object.entries(before.packageJson)) {
        if (!VERSION_FIELDS.has(key)) {
          oldOther[key] = value;
        }
      }
      for (const [key, value] of Object.entries(project.packageJson)) {
        if (!VERSION_FIELDS.has(key)) {
          newOther[key] = value;
        }
      }
      if (!Objects.areDeepEqual(oldOther, newOther)) {
        throw this.#error(`"${project.packageName}" has changes other than version updates.`);
      }
      for (const field of [...DEPENDENCY_FIELDS, 'peerDependencies'] as const) {
        const previous: Record<string, string> = before.packageJson[field] ?? {};
        const current: Record<string, string> = project.packageJson[field] ?? {};
        if (!Objects.areDeepEqual(Object.keys(previous).sort(), Object.keys(current).sort())) {
          throw this.#error(`The dependencies of "${project.packageName}" were added or removed.`);
        }
        for (const [name, version] of Object.entries(current)) {
          if (version !== previous[name]) {
            const previousTarget: RushConfigurationProject | undefined = tryGetProjectDependency(
              before.project,
              name,
              previous[name]
            );
            const nextTarget: RushConfigurationProject | undefined = tryGetProjectDependency(
              project,
              name,
              version
            );
            const previousSpecifier: DependencySpecifier = getProjectDependencySpecifier(
              before.project,
              name,
              previous[name]
            );
            const nextSpecifier: DependencySpecifier = getProjectDependencySpecifier(project, name, version);
            if (
              (previousSpecifier.specifierType === DependencySpecifierType.Alias &&
                nextSpecifier.specifierType === DependencySpecifierType.Workspace) ||
              (previousSpecifier.specifierType === DependencySpecifierType.Workspace &&
                nextSpecifier.specifierType === DependencySpecifierType.Alias)
            ) {
              throw this.#error(`"${project.packageName}" switches the dependency protocol of "${name}".`);
            }
            if (
              !previousTarget ||
              !nextTarget ||
              previousTarget.packageName !== nextTarget.packageName ||
              project.decoupledLocalDependencies.has(name)
            ) {
              throw this.#error(`"${project.packageName}" changes the dependency target of "${name}".`);
            }
          }
        }
      }
    }
  }

  #error(message: string): Error {
    return new Error(
      `${message} Cannot reconcile version changes without resolving dependencies. ` +
        'Run "rush update" explicitly as a separate dependency-maintenance operation.'
    );
  }

  #unsupported(message: string): Error {
    return new Error(
      `${message} This operation will not resolve dependencies or partially update that configuration.`
    );
  }
}
