// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';

import * as semver from 'semver';

import { FileSystem, JsonFile, NewlineKind, Objects, type IPackageJson } from '@rushstack/node-core-library';

import type { RushConfiguration } from '../../api/RushConfiguration';
import type { RushConfigurationProject } from '../../api/RushConfigurationProject';
import type { Subspace } from '../../api/Subspace';
import type { RepoStateFile } from '../RepoStateFile';
import { DependencySpecifierType, type DependencySpecifier } from '../DependencySpecifier';
import { cloneDeep } from '../../utilities/objectUtilities';
import { getEffectivePnpmCatalogs, getEffectivePnpmOptions } from './EffectivePnpmOptions';
import { tryResolvePnpmCatalogReference } from './PnpmCatalogReference';
import { getProjectDependencySpecifier, tryGetProjectDependency } from './ProjectDependencySpecifier';
import { SubspacePnpmfileConfiguration } from './SubspacePnpmfileConfiguration';
import type { ISubspacePnpmfileShimSettings } from './IPnpmfile';
import {
  PnpmLockfileEditor,
  type IPnpmNativeImporter,
  type IPnpmNativePackageSnapshot
} from './PnpmLockfileEditor';
import { PnpmShrinkwrapFile, parsePnpm9DependencyKey, parsePnpmDependencyKey } from './PnpmShrinkwrapFile';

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
  state: RepoStateFile;
  legacy: boolean;
}

interface IFileUpdate {
  filePath: string;
  before: string | undefined;
  after: string;
}

/**
 * Keeps version-induced lockfile edits separate from dependency resolution.
 */
export class PnpmVersionBumpReconciler {
  readonly #configuration: RushConfiguration;
  readonly #variant: string | undefined;
  readonly #projects: Map<string, IProjectSnapshot> = new Map();
  readonly #subspaces: ISubspaceSnapshot[] = [];
  readonly #versionFiles: Map<string, string | undefined> = new Map();

  public constructor(configuration: RushConfiguration, variant?: string) {
    this.#configuration = configuration;
    this.#variant = variant;

    for (const project of configuration.projects) {
      this.#projects.set(project.packageName, {
        project,
        packageJson: cloneDeep(project.packageJson)
      });
      for (const filename of ['package.json', 'CHANGELOG.json', 'CHANGELOG.md']) {
        this.#captureFile(path.join(project.projectFolder, filename));
      }
    }
    this.#captureFile(configuration.versionPolicyConfigurationFilePath);
    this.#captureChangeFiles(configuration.changesFolder);

    if (!configuration.isPnpm) {
      return;
    }

    for (const subspace of configuration.subspaces) {
      if (!getEffectivePnpmOptions(subspace, configuration).pnpmOptions.useWorkspaces) {
        continue;
      }
      const lockfilePath: string = subspace.getCommittedShrinkwrapFilePath(variant);
      if (!FileSystem.exists(lockfilePath)) {
        continue;
      }

      const lockfileContents: string = FileSystem.readFile(lockfilePath);
      const lockfile: PnpmShrinkwrapFile = PnpmShrinkwrapFile.loadFromString(lockfileContents, {
        subspaceHasNoProjects: subspace.getProjects().length === 0
      });
      const state: RepoStateFile = subspace.getRepoState();
      const statePath: string = subspace.getRepoStateFilePath();
      const injectedHash: string | undefined = subspace.getPackageJsonInjectedDependenciesHash(variant);
      const legacy: boolean =
        injectedHash !== state.packageJsonInjectedDependenciesHash &&
        state.packageJsonInjectedDependenciesHash !== undefined &&
        state.packageJsonInjectedDependenciesHash === this.#getLegacyInjectedHash(subspace);

      if (
        !state.isValid ||
        !FileSystem.exists(statePath) ||
        (state.pnpmShrinkwrapHash !== undefined &&
          state.pnpmShrinkwrapHash !==
            lockfile.getShrinkwrapHash(configuration.experimentsConfiguration.configuration)) ||
        state.preferredVersionsHash !== subspace.getCommonVersions(variant).getPreferredVersionsHash() ||
        state.pnpmCatalogsHash !== subspace.getPnpmCatalogsHash() ||
        (injectedHash !== state.packageJsonInjectedDependenciesHash && !legacy)
      ) {
        throw this.#error(
          `The installation state for subspace "${subspace.subspaceName}" is already outdated.`
        );
      }

      this.#subspaces.push({
        subspace,
        lockfilePath,
        lockfileContents,
        statePath,
        stateContents: FileSystem.readFile(statePath),
        state,
        legacy
      });
      this.#captureFile(lockfilePath);
      this.#captureFile(statePath);
    }
  }

  public reconcile(configuration: RushConfiguration): ReadonlySet<string> {
    if (this.#subspaces.length === 0) {
      return new Set();
    }

    this.#validateVersionChanges(configuration);
    const updates: IFileUpdate[] = [];
    for (const snapshot of this.#subspaces) {
      const { subspace, lockfilePath, lockfileContents, statePath, stateContents, state, legacy } = snapshot;
      const updatedSubspace: Subspace = configuration.getSubspace(subspace.subspaceName);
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
            if (declared === previous && !targetChanged) continue;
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
              if (reference === undefined && field === 'optionalDependencies') continue;
              const selected: string | undefined =
                reference === undefined
                  ? undefined
                  : this.#getResolvedVersion(
                      name,
                      reference,
                      project,
                      snapshot,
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
          if (newRequirement === undefined || (newRequirement === oldRequirement && !targetChanged)) {
            continue;
          }
          if (!peerProject || (oldRequirement !== beforeRequirement && !legacy)) {
            if (newRequirement === beforeRequirement && !legacy && !targetChanged) {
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
                    snapshot,
                    editor,
                    localPackages,
                    majorVersion
                  );
            if (!version || !semver.satisfies(version, newRequirement)) {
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
      const stateJson: Record<string, string> = JsonFile.parseString(stateContents);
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
      const nextState: string =
        '// DO NOT MODIFY THIS FILE MANUALLY BUT DO COMMIT IT. It is generated and used by Rush.\n' +
        JsonFile.stringify(stateJson, { newlineConversion: NewlineKind.Lf });
      if (nextState !== stateContents) {
        updates.push({ filePath: statePath, before: stateContents, after: nextState });
      }
    }

    const written: IFileUpdate[] = [];
    for (const update of updates) {
      if (FileSystem.readFile(update.filePath) !== update.before) {
        throw this.#error(`"${update.filePath}" changed while versions were being updated.`);
      }
    }
    try {
      for (const update of updates) {
        FileSystem.writeFile(update.filePath, update.after);
        written.push(update);
      }
    } catch (error) {
      for (const update of written.reverse()) {
        FileSystem.writeFile(update.filePath, update.before!);
      }
      throw error;
    }
    return new Set(updates.map(({ filePath }) => filePath));
  }

  public restoreVersionFiles(files: Iterable<string>): void {
    for (const filePath of files) {
      if (this.#versionFiles.has(filePath)) {
        const contents: string | undefined = this.#versionFiles.get(filePath);
        if (contents === undefined) {
          FileSystem.deleteFile(filePath, { throwIfNotExists: false });
        } else {
          FileSystem.writeFile(filePath, contents);
        }
      } else if (filePath.startsWith(this.#configuration.changesFolder + path.sep)) {
        FileSystem.deleteFile(filePath, { throwIfNotExists: false });
      }
    }
  }

  #updateImporter(
    editor: PnpmLockfileEditor,
    snapshot: ISubspaceSnapshot,
    project: RushConfigurationProject,
    localPackages: ReadonlyMap<string, RushConfigurationProject>
  ): void {
    const before: IProjectSnapshot = this.#projects.get(project.packageName)!;
    const importerKey: string = path
      .relative(snapshot.subspace.getSubspaceTempFolderPath(), project.projectFolder)
      .split(path.sep)
      .join('/');
    const importer: IPnpmNativeImporter | undefined = editor.data.importers?.[importerKey];
    if (!importer) {
      throw this.#error(`The lockfile is missing the "${project.packageName}" importer.`);
    }
    const shimSettings: ISubspacePnpmfileShimSettings =
      SubspacePnpmfileConfiguration.getSubspacePnpmfileShimSettings(
        project.rushConfiguration,
        project.subspace,
        this.#variant
      );
    for (const field of DEPENDENCY_FIELDS) {
      for (const [name, version] of Object.entries(project.packageJson[field] ?? {})) {
        const oldVersion: string | undefined = before.packageJson[field]?.[name];
        if (
          version === oldVersion ||
          (field !== 'optionalDependencies' &&
            project.packageJson.optionalDependencies?.[name] !== undefined) ||
          (field === 'devDependencies' && project.packageJson.dependencies?.[name] !== undefined)
        ) {
          continue;
        }
        const target: RushConfigurationProject | undefined = tryGetProjectDependency(project, name, version);
        if (!target || project.decoupledLocalDependencies.has(name)) {
          throw this.#error(`"${project.packageName}" changes the external dependency "${name}".`);
        }
        const convert = (specifier: string): string => {
          if (
            getProjectDependencySpecifier(project, name, specifier).specifierType ===
              DependencySpecifierType.Workspace &&
            target.subspace.subspaceName !== project.subspace.subspaceName
          ) {
            const injected: boolean =
              shimSettings.subspaceProjects[project.packageName]?.injectedDependencies.includes(name) ??
              false;
            return (
              (injected ? 'file:' : 'link:') +
              path.relative(project.projectFolder, target.projectFolder).split(path.sep).join('/')
            );
          }
          return specifier;
        };
        const oldSpecifier: string = convert(oldVersion!);
        const newSpecifier: string = convert(version);
        const entry: string | { specifier: string; version: string } | undefined = importer[field]?.[name];
        const actualSpecifier: string | undefined =
          typeof entry === 'object' ? entry.specifier : importer.specifiers?.[name];
        if (actualSpecifier !== oldSpecifier) {
          throw this.#error(`The "${name}" importer of "${project.packageName}" is already outdated.`);
        }
        if (newSpecifier !== oldSpecifier) {
          const reference: string | undefined = typeof entry === 'object' ? entry.version : entry;
          const selected: string | undefined =
            reference === undefined
              ? undefined
              : this.#getResolvedVersion(
                  name,
                  reference,
                  project,
                  snapshot,
                  editor,
                  localPackages,
                  Math.floor(Number(editor.data.lockfileVersion))
                );
          const range: string = this.#getRequirement(
            project,
            name,
            version,
            project.rushConfiguration.projectsByName
          );
          if (!selected || !semver.validRange(range) || !semver.satisfies(selected, range)) {
            throw this.#error(`The locked "${name}" dependency of "${project.packageName}" is incompatible.`);
          }
          editor.updateScalar(
            typeof entry === 'object'
              ? ['importers', importerKey, field, name, 'specifier']
              : ['importers', importerKey, 'specifiers', name],
            newSpecifier
          );
        }
      }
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
    snapshot: ISubspaceSnapshot,
    editor: PnpmLockfileEditor,
    localPackages: ReadonlyMap<string, RushConfigurationProject>,
    majorVersion: number
  ): string | undefined {
    for (const [packageId, project] of localPackages) {
      const directory: string = editor.data.packages![packageId].resolution!.directory!;
      for (const candidate of [`file:${directory}`, `${project.packageName}@file:${directory}`]) {
        if (
          reference === candidate ||
          reference.startsWith(`${candidate}(`) ||
          (majorVersion < 6 && reference.startsWith(`${candidate}_`))
        ) {
          return project.packageJson.version;
        }
      }
    }
    if (reference.startsWith('link:')) {
      const target: string = path.resolve(owner.projectFolder, reference.slice('link:'.length));
      return owner.rushConfiguration.projects.find((project) => project.projectFolder === target)?.packageJson
        .version;
    }
    const specifier: DependencySpecifier | undefined =
      majorVersion >= 9 ? parsePnpm9DependencyKey(name, reference) : parsePnpmDependencyKey(name, reference);
    const version: string | undefined =
      specifier?.aliasTarget?.versionSpecifier ?? specifier?.versionSpecifier;
    return version && semver.valid(version) ? version : undefined;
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
        if (!VERSION_FIELDS.has(key)) oldOther[key] = value;
      }
      for (const [key, value] of Object.entries(project.packageJson)) {
        if (!VERSION_FIELDS.has(key)) newOther[key] = value;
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

  #getLegacyInjectedHash(subspace: Subspace): string | undefined {
    const settings: ISubspacePnpmfileShimSettings =
      SubspacePnpmfileConfiguration.getSubspacePnpmfileShimSettings(
        this.#configuration,
        subspace,
        this.#variant
      );
    const queue: RushConfigurationProject[] = [];
    for (const project of subspace.getProjects()) {
      const injected: ReadonlySet<string> = new Set(
        settings.subspaceProjects[project.packageName]?.injectedDependencies
      );
      queue.push(
        ...[...project.dependencyProjects].filter((dependency) => injected.has(dependency.packageName))
      );
    }
    if (queue.length === 0) {
      return undefined;
    }
    const allProjects: ReadonlySet<string> = new Set(this.#projects.keys());
    const manifests: Array<Partial<IPackageJson>> = [];
    while (queue.length > 0) {
      const project: RushConfigurationProject = queue.pop()!;
      const {
        name,
        bin,
        dependencies,
        optionalDependencies,
        dependenciesMeta,
        peerDependenciesMeta,
        resolutions
      } = this.#projects.get(project.packageName)!.packageJson;
      let peers: Record<string, string> | undefined = this.#projects.get(project.packageName)!.packageJson
        .peerDependencies;
      if (
        [dependencies, optionalDependencies, peers].some((entries) =>
          Object.values(entries ?? {}).some((version) => version.startsWith('catalog:'))
        )
      ) {
        return undefined;
      }
      if (peers) {
        peers = { ...peers };
        for (const dependencyName of Object.keys(peers)) {
          if (allProjects.has(dependencyName)) peers[dependencyName] = 'workspace:*';
        }
      }
      manifests.push({
        name,
        bin,
        dependencies,
        peerDependencies: peers,
        optionalDependencies,
        dependenciesMeta,
        peerDependenciesMeta,
        resolutions
      });
      queue.push(...project.dependencyProjects);
    }
    const collator: Intl.Collator = new Intl.Collator('en');
    manifests.sort((a, b) => collator.compare(a.name!, b.name!));
    const hash: crypto.Hash = crypto.createHash('sha1');
    for (const manifest of manifests) hash.update(JSON.stringify(manifest));
    return hash.digest('hex');
  }

  #captureFile(filePath: string): void {
    this.#versionFiles.set(filePath, FileSystem.exists(filePath) ? FileSystem.readFile(filePath) : undefined);
  }

  #captureChangeFiles(folder: string): void {
    if (!FileSystem.exists(folder)) return;
    for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
      const filePath: string = path.join(folder, entry.name);
      if (entry.isDirectory()) this.#captureChangeFiles(filePath);
      else if (entry.isFile() && entry.name.endsWith('.json')) this.#captureFile(filePath);
    }
  }

  #error(message: string): Error {
    return new Error(
      `${message} Cannot reconcile version changes without resolving dependencies. ` +
        'Run "rush update" explicitly as a separate dependency-maintenance operation.'
    );
  }
}
