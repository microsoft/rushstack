// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import { createHash, randomUUID } from 'node:crypto';
import { lstat, readdir, readlink, realpath, rename, stat, writeFile } from 'node:fs/promises';
import * as path from 'node:path';

import { Async, FileSystem, Import, Path } from '@rushstack/node-core-library';

import { LastInstallFlag, type ILastInstallFlagJson } from '../../api/LastInstallFlag';
import { PackageNameParsers } from '../../api/PackageNameParsers';
import type { RushConfigurationProject } from '../../api/RushConfigurationProject';
import { RushConstants } from '../RushConstants';
import { readIsolatedPnpmLayoutAsync, type IInstalledLayout } from './checkExternalVirtualStoreLayout';
import {
  normalizePnpmVersionSpecifier,
  PnpmShrinkwrapFile,
  ShrinkwrapFileMajorVersion,
  type IPnpmShrinkwrapDependencyYaml,
  type IPnpmShrinkwrapImporterYaml
} from './PnpmShrinkwrapFile';

const pnpmKitV8: typeof import('@rushstack/rush-pnpm-kit-v8') = Import.lazy(
  '@rushstack/rush-pnpm-kit-v8',
  require
);
const pnpmKitV9: typeof import('@rushstack/rush-pnpm-kit-v9') = Import.lazy(
  '@rushstack/rush-pnpm-kit-v9',
  require
);

interface IImporterLinks {
  // A link-only PNPM 10 installation may not have a modules manifest identifying the store.
  store?: string;
  // Legacy store targets are captured before the package metadata disappears on upgrade.
  dependencies: Record<string, string | string[]>;
  // The identities of links that Rush rejected. A replacement, even to the same project, isn't removed.
  identities?: Record<string, string>;
}

interface ILegacyLayout {
  installed: PnpmShrinkwrapFile;
  maxLength: number;
}

function getLegacyLayout(installed: PnpmShrinkwrapFile, layout: IInstalledLayout): ILegacyLayout | undefined {
  return installed.shrinkwrapFileMajorVersion === ShrinkwrapFileMajorVersion.V6 ||
    layout.packageManager?.startsWith('pnpm@9.')
    ? { installed, maxLength: layout.virtualStoreDirMaxLength }
    : undefined;
}

function getLinks(
  importer: IPnpmShrinkwrapImporterYaml,
  store: string | undefined,
  legacy?: ILegacyLayout
): IImporterLinks {
  const refs: Record<string, string> = {
    ...importer.dependencies,
    ...importer.devDependencies,
    ...importer.optionalDependencies
  };
  if (!legacy) {
    return { store, dependencies: refs };
  }
  const dependencies: IImporterLinks['dependencies'] = {};
  for (const [name, ref] of Object.entries(refs)) {
    const version: string = normalizePnpmVersionSpecifier(ref);
    if (version.startsWith('link:')) {
      dependencies[name] = version;
    } else if (legacy.installed.shrinkwrapFileMajorVersion === ShrinkwrapFileMajorVersion.V6) {
      dependencies[name] = getPnpm8Targets(legacy.installed, name, version);
    } else {
      const id: string = PnpmShrinkwrapFile.getLockfileV9PackageId(name, version);
      const folder: string = pnpmKitV9.dependencyPath.depPathToFilename(id, legacy.maxLength);
      dependencies[name] = [`${folder}/node_modules/${id.slice(0, id.indexOf('@', 1))}`];
    }
  }
  return { store, dependencies };
}

function getPnpm8Targets(installed: PnpmShrinkwrapFile, name: string, version: string): string[] {
  const key: string = installed.packages.has(version) ? version : `/${name}@${version}`;
  const snapshot: IPnpmShrinkwrapDependencyYaml | undefined = installed.packages.get(key);
  const registry: boolean = key.startsWith('/');
  const packageName: string | undefined =
    snapshot?.name ?? (registry ? key.slice(1, key.indexOf('@', 2)) : undefined);
  if (!snapshot || !packageName) {
    return [];
  }
  // Serialized v6 registry keys already use @ instead of the v8 kit's internal slash.
  // The v9 encoder has the same escaping and base32 digest for these keys.
  const suffix: string = `/node_modules/${packageName}`;
  if (registry || key.startsWith('file:')) {
    return [pnpmKitV9.dependencyPath.depPathToFilename(key, 120) + suffix];
  }
  // Hosted tarballs with an @ in the filename differ on fresh and frozen installs.
  const targets: string[] = [pnpmKitV8.dependencyPath.depPathToFilename(key) + suffix];
  const locator: string = key.split('(', 1)[0];
  if (locator.lastIndexOf('@') > locator.lastIndexOf('/')) {
    targets.push(pnpmKitV9.dependencyPath.depPathToFilename(key, 120) + suffix);
  }
  return targets;
}

/**
 * PNPM 12 confines stale link removal to the workspace root, but Rush projects live outside it.
 * Keep only the last materialized direct references: a filtered install can recycle the entire
 * virtual store (including lock.yaml) without updating unselected projects' node_modules.
 */
export class PnpmDirectLinks {
  readonly #workspace: string;
  readonly #stateFile: string;
  readonly #projectLinksOnly: boolean;
  readonly #rejectedLinks: Map<string, { name: string; target: string }[]> = new Map();

  /**
   * @param projectLinksOnly - For the global virtual store, which other checkouts share. Only explicit links,
   * such as the project links that a hook adds, are recorded and later removed.
   */
  public constructor(workspace: string, projectLinksOnly: boolean = false) {
    this.#workspace = workspace;
    this.#stateFile = path.join(workspace, 'rush-pnpm-direct-links.json');
    this.#projectLinksOnly = projectLinksOnly;
  }

  public async hasReceiptAsync(): Promise<boolean> {
    return FileSystem.existsAsync(this.#stateFile);
  }

  public recordRejectedLink(projectFolder: string, name: string, target: string): void {
    let links: { name: string; target: string }[] | undefined = this.#rejectedLinks.get(projectFolder);
    if (!links) {
      this.#rejectedLinks.set(projectFolder, (links = []));
    }
    links.push({ name, target });
  }

  public async capturePreviousInstallAsync(
    projects: readonly Pick<RushConfigurationProject, 'packageName' | 'projectFolder'>[]
  ): Promise<IInstalledLayout | undefined> {
    const flag: Partial<ILastInstallFlagJson> | undefined = await new LastInstallFlag(
      this.#workspace
    ).tryLoadStateAsync();
    // PNPM's workspace state may not record whether storeDir/links is private or shared.
    const layout: IInstalledLayout | undefined = await readIsolatedPnpmLayoutAsync(this.#workspace, flag);
    if (!layout) {
      return;
    }
    const { virtualStoreDir: store, packageManager } = layout;
    const hasReceipt: boolean = await this.hasReceiptAsync();
    if (hasReceipt && !/^pnpm@(?:8|9|10|11)\./.test(packageManager ?? '')) {
      return layout;
    }
    // A filtered install on an older branch can write *all* wanted importers to lock.yaml.
    // Only claim records for projects that Rush actually installed on that branch.
    if (
      flag?.packageManager !== 'pnpm' ||
      `pnpm@${flag.packageManagerVersion}` !== packageManager ||
      // The global virtual store is shared with other checkouts, so its records don't describe this one.
      flag.pnpmGlobalVirtualStore
    ) {
      return layout;
    }
    const selected: Set<string> | undefined = flag.selectedProjectNames
      ? new Set(flag.selectedProjectNames)
      : undefined;
    const installed: PnpmShrinkwrapFile | undefined = await PnpmShrinkwrapFile.loadFromFileAsync(
      path.join(store, 'lock.yaml'),
      { subspaceHasNoProjects: false }
    );
    if (
      installed?.shrinkwrapFileMajorVersion === ShrinkwrapFileMajorVersion.V9 ||
      installed?.shrinkwrapFileMajorVersion === ShrinkwrapFileMajorVersion.V6
    ) {
      const legacy: ILegacyLayout | undefined = getLegacyLayout(installed, layout);
      const importers: Record<string, IImporterLinks> = hasReceipt ? await this.#loadAsync() : {};
      for (const project of projects) {
        if (selected && !selected.has(project.packageName)) {
          continue;
        }
        const id: string = installed.getImporterKeyByPath(this.#workspace, project.projectFolder);
        const importer: IPnpmShrinkwrapImporterYaml | undefined = installed.getImporter(id);
        if (importer) {
          importers[id] = getLinks(importer, store, legacy);
        }
      }
      // Preserve the old graph even if the first install after upgrading Rush fails.
      await saveLinkStateAsync(this.#stateFile, importers);
    }
    return layout;
  }

  public async reconcileAsync(
    repoRoot: string,
    projectFolders: string[],
    wanted: PnpmShrinkwrapFile,
    recordLinksWithoutManifest: boolean = false,
    addedByFailedInstall?: ReadonlySet<string>
  ): Promise<void> {
    const layout: IInstalledLayout | undefined = this.#projectLinksOnly
      ? undefined
      : await readIsolatedPnpmLayoutAsync(this.#workspace);
    if (
      !layout &&
      !this.#projectLinksOnly &&
      (await FileSystem.existsAsync(
        path.join(this.#workspace, 'node_modules', RushConstants.pnpmModulesFilename)
      ))
    ) {
      // Never interpret a hoisted or global store as a link-only installation.
      return;
    }
    recordLinksWithoutManifest ||= this.#projectLinksOnly;
    const importers: Record<string, IImporterLinks> = await this.#loadAsync();
    if (addedByFailedInstall && !this.#rejectedLinks.size) {
      // An unvalidated wanted graph cannot replace the previous receipt, even with an empty one.
      return;
    }
    if (!layout && !recordLinksWithoutManifest && !Object.values(importers).some(({ store }) => !store)) {
      return;
    }
    const legacy: ILegacyLayout | undefined = layout && getLegacyLayout(wanted, layout);
    const root: string = await realpath(repoRoot);
    await Async.forEachAsync(
      projectFolders,
      async (projectFolder) => {
        const id: string = wanted.getImporterKeyByPath(this.#workspace, projectFolder);
        const importer: IPnpmShrinkwrapImporterYaml | undefined = wanted.getImporter(id);
        if (!importer || !Path.isUnder(projectFolder, repoRoot)) {
          return;
        }
        const previous: IImporterLinks | undefined = importers[id];
        if (!layout && !recordLinksWithoutManifest && (!previous || previous.store)) {
          return;
        }
        // Preserve the last successful graph on failure. The pending check covers any links the
        // hook didn't get far enough to identify, even when the wanted lockfile mentions them.
        const current: IImporterLinks = addedByFailedInstall
          ? (previous ?? { dependencies: {} })
          : getLinks(importer, layout?.virtualStoreDir, legacy);
        const project: string = path.resolve(root, path.relative(repoRoot, projectFolder));
        // With excludeLinksFromLockfile the importer may not mention the link at all.
        // Claim only an actual symbolic link to the project identified by the transformed manifest.
        for (const { name, target } of this.#rejectedLinks.get(projectFolder) ?? []) {
          if (PackageNameParsers.permissive.tryParse(name).error) {
            continue;
          }
          const link: string = path.join(project, RushConstants.nodeModulesFolderName, name);
          const actual: string | undefined = await getDirectLinkTargetAsync(link);
          if (actual && Path.isEqual(actual, target)) {
            const identity: string | undefined = await getLinkIdentityAsync(link);
            if (identity && (!addedByFailedInstall || addedByFailedInstall.has(identity))) {
              current.dependencies[name] = `link:${Path.convertToSlashes(path.relative(project, target))}`;
              (current.identities ??= {})[name] = identity;
            }
          }
        }
        if (addedByFailedInstall) {
          if (current.identities) {
            importers[id] = current;
          }
          return;
        }
        if (previous) {
          const names: string[] = Object.keys(current.dependencies);
          for (const [name, version] of Object.entries(previous.dependencies)) {
            if (!Object.prototype.hasOwnProperty.call(current.dependencies, name)) {
              const lowerName: string = name.toLowerCase();
              const caseVariants: string[] = names.filter(
                (currentName) => currentName.toLowerCase() === lowerName
              );
              await removeObsoleteLinkAsync(
                project,
                name,
                version,
                previous.store,
                caseVariants,
                previous.identities?.[name]
              );
            }
          }
        }
        if (!layout) {
          // Without a store, only explicit link targets can be matched on the repair install.
          for (const [name, version] of Object.entries(current.dependencies)) {
            if (typeof version !== 'string' || !version.startsWith('link:')) {
              delete current.dependencies[name];
            }
          }
        }
        importers[id] = current;
      },
      { concurrency: 10 }
    );

    await saveLinkStateAsync(this.#stateFile, importers);
  }

  async #loadAsync(): Promise<Record<string, IImporterLinks>> {
    try {
      return JSON.parse(await FileSystem.readFileAsync(this.#stateFile));
    } catch (error) {
      if (!FileSystem.isNotExistError(error)) {
        throw error;
      }
      return {};
    }
  }
}

/** An interrupted write must not leave the next install with a partial receipt or pending marker. */
export async function saveLinkStateAsync(file: string, state: object): Promise<void> {
  const temporary: string = `${file}.${randomUUID()}.tmp`;
  await writeFile(temporary, JSON.stringify(state), { flag: 'wx' });
  await rename(temporary, file);
}

async function matchesStoreFolderAsync(folder: string, packageId: string): Promise<boolean> {
  const { dependencyPath } = await import('@rushstack/rush-pnpm-kit-v10');
  // Undo v10's automatic case hash: PNPM 12 only treats ASCII capitals as uppercase.
  const escaped: string = dependencyPath.depPathToFilename(packageId, Number.MAX_SAFE_INTEGER);
  const filename: string = escaped !== escaped.toLowerCase() ? escaped.slice(0, -33) : escaped;
  if (folder === filename && !/[A-Z]/.test(filename)) {
    return true;
  }
  // PNPM 12 can hash the original locator for ambiguous URLs and file paths. Check the full
  // digest suffix, not just a name or the visible part of a version.
  const match: RegExpExecArray | null = /^(.*)_([0-9a-f]{32})$/.exec(folder);
  if (!match) {
    return false;
  }
  return (
    filename.replace(/[. ]+$/, (end) => '+'.repeat(end.length)).startsWith(match[1]) &&
    [filename, packageId].some(
      (value) => createHash('sha256').update(value).digest('hex').slice(0, 32) === match[2]
    )
  );
}

/**
 * An entry that {@link removeUndeclaredProjectLinksAsync} could not read or remove
 */
export interface IFailedLinkCheck {
  path: string;
  /** The error code, or the message of an error without one */
  reason: string;
}

/**
 * The result of {@link removeUndeclaredProjectLinksAsync}
 */
export interface IUndeclaredProjectLinks {
  /** The links that Rush removed */
  removed: string[];
  /** The links that may have been created manually after an interruption */
  unverified: string[];
  /** The links to Rush projects that Rush didn't remove because a folder in their path is redirected */
  redirected: string[];
  /** The entries that may link to Rush projects, which Rush could not read or remove */
  failed: IFailedLinkCheck[];
}

function formatLinkIdentity(link: string, stats: import('node:fs').BigIntStats, target: string): string {
  // A developer may replace a link with another pointing at the very same project.
  return JSON.stringify([link, `${stats.dev}:${stats.ino}:${stats.birthtimeNs}`, target]);
}

async function getLinkIdentityAsync(link: string): Promise<string | undefined> {
  const stats: import('node:fs').BigIntStats = await lstat(link, { bigint: true });
  return stats.isSymbolicLink() ? formatLinkIdentity(link, stats, await readlink(link)) : undefined;
}

/** Resolves folders the same way that {@link removeUndeclaredProjectLinksAsync} identifies Rush projects. */
export async function getRealFoldersAsync(folders: readonly string[]): Promise<Set<string>> {
  return new Set(await Async.mapAsync(folders, tryGetRealPathAsync, { concurrency: 10 }));
}

/**
 * Capture direct links to Rush projects, including links that the lockfile omits. Only these links
 * can be removed, so links to installed packages are not recorded.
 * @param rushProjects - The real folders of all Rush projects, from {@link getRealFoldersAsync}
 */
export async function captureLinkIdentitiesAsync(
  projectFolders: readonly string[],
  rushProjects: ReadonlySet<string>
): Promise<Set<string>> {
  const identities: Set<string> = new Set();
  await Async.forEachAsync(
    projectFolders,
    async (projectFolder) => {
      const failed: IFailedLinkCheck[] = [];
      const names: string[] = await listDirectDependencyNamesAsync(
        path.join(projectFolder, RushConstants.nodeModulesFolderName),
        failed
      );
      if (failed.length) {
        // An incomplete baseline can't establish which links the installation created.
        throw new Error(`${failed[0].path} (${failed[0].reason})`);
      }
      if (!names.length) {
        return;
      }
      const modules: string = path.join(await realpath(projectFolder), RushConstants.nodeModulesFolderName);
      for (const name of names) {
        const link: string = path.join(modules, name);
        try {
          const stats: import('node:fs').BigIntStats = await lstat(link, { bigint: true });
          if (stats.isSymbolicLink() && rushProjects.has(await realpath(link))) {
            identities.add(formatLinkIdentity(link, stats, await readlink(link)));
          }
        } catch (error) {
          if (!FileSystem.isNotExistError(error)) {
            throw error;
          }
        }
      }
    },
    { concurrency: 10 }
  );
  return identities;
}

/**
 * Removes only links created during a failed install that a project doesn't declare.
 * Like {@link PnpmDirectLinks.reconcileAsync}, inspects the real project folders even if the repository
 * is opened through a substituted drive, junction or
 * symbolic link, but never removes a link through a redirected project, node_modules or scope folder.
 * Reports an entry that it can't read or remove instead of failing, so that every removal is reported.
 *
 * @param projects - The dependency names that each project declares, by project folder
 * @param rushProjectFolders - The folders of all Rush projects
 * @param added - Identities of links added during a failed installation
 * @param interrupted - Whether Rush was interrupted before it could identify the added links
 */
export async function removeUndeclaredProjectLinksAsync(
  repoRoot: string,
  projects: ReadonlyMap<string, ReadonlySet<string>>,
  rushProjectFolders: readonly string[],
  added: ReadonlySet<string>,
  interrupted: boolean
): Promise<IUndeclaredProjectLinks> {
  const realRoot: string = await realpath(repoRoot);
  const rushProjects: Set<string> = new Set();
  const result: IUndeclaredProjectLinks = { removed: [], unverified: [], redirected: [], failed: [] };
  const tryCheckAsync = async (entry: string, checkAsync: () => Promise<void>): Promise<void> => {
    try {
      await checkAsync();
    } catch (error) {
      if (!FileSystem.isNotExistError(error)) {
        result.failed.push({ path: entry, reason: getErrorReason(error) });
      }
    }
  };
  await Async.forEachAsync(
    rushProjectFolders,
    (folder) =>
      tryCheckAsync(folder, async () => {
        rushProjects.add(await tryGetRealPathAsync(folder));
      }),
    { concurrency: 10 }
  );
  for (const [projectFolder, declared] of projects) {
    await tryCheckAsync(path.join(projectFolder, RushConstants.nodeModulesFolderName), async () => {
      // PnpmDirectLinks doesn't record a project outside the repository folder, so resolve its own parent folder.
      const project: string = Path.isUnder(projectFolder, repoRoot)
        ? path.resolve(realRoot, path.relative(repoRoot, projectFolder))
        : path.join(await tryGetRealPathAsync(path.dirname(projectFolder)), path.basename(projectFolder));
      // Use the same casing as the snapshot without following a redirected project folder.
      const realProject: string = await tryGetRealPathAsync(project);
      const modules: string = path.join(
        Path.isEqual(project, realProject) ? realProject : project,
        RushConstants.nodeModulesFolderName
      );
      for (const name of await listDirectDependencyNamesAsync(modules, result.failed)) {
        if (declared.has(name)) {
          continue;
        }
        const link: string = path.join(modules, name);
        await tryCheckAsync(link, async () => {
          // A differently cased declared dependency is the same link on a case-insensitive file system.
          const lowerName: string = name.toLowerCase();
          for (const variant of declared) {
            if (
              variant.toLowerCase() === lowerName &&
              (await isSameEntryAsync(link, path.join(modules, variant)))
            ) {
              return;
            }
          }
          const target: string | undefined = await getDirectLinkTargetAsync(link);
          if (target) {
            if (rushProjects.has(await tryGetRealPathAsync(target))) {
              const identity: string | undefined = await getLinkIdentityAsync(link);
              if (!identity || !added.has(identity)) {
                if (interrupted) {
                  result.unverified.push(link);
                }
                return;
              }
              try {
                // If this fails, the link remains, so the next check removes the remaining commands.
                await removeObsoleteBinsAsync(modules, link, identity);
              } catch (error) {
                // A command that disappeared must not hide the link.
                if (!FileSystem.isNotExistError(error)) {
                  throw error;
                }
              }
              // Another process may have replaced the link while Rush removed its commands.
              if ((await getLinkIdentityAsync(link)) !== identity) {
                return;
              }
              // Only report a link that this check removed.
              await FileSystem.deleteFileAsync(link, { throwIfNotExists: true });
              result.removed.push(link);
            }
          } else if (
            (await FileSystem.getLinkStatisticsAsync(link)).isSymbolicLink() &&
            rushProjects.has(await tryGetRealPathAsync(link))
          ) {
            result.redirected.push(link);
          }
        });
      }
    });
  }
  return result;
}

function getErrorReason(error: unknown): string {
  return (error as NodeJS.ErrnoException).code ?? (error as Error).message;
}

async function tryGetRealPathAsync(target: string): Promise<string> {
  try {
    return await realpath(target);
  } catch (error) {
    if (FileSystem.isNotExistError(error)) {
      return target;
    }
    throw error;
  }
}

/**
 * Lists the direct dependency folders of a node_modules folder, including scoped packages.
 * Reports a scope folder that it can't read.
 */
async function listDirectDependencyNamesAsync(
  modules: string,
  failed: IFailedLinkCheck[]
): Promise<string[]> {
  const names: string[] = [];
  let entries: import('node:fs').Dirent[];
  try {
    entries = await readdir(modules, { withFileTypes: true });
  } catch (error) {
    if (FileSystem.isNotExistError(error)) {
      return names;
    }
    throw error;
  }
  for (const entry of entries) {
    if (entry.name.startsWith('.')) {
      continue;
    }
    if (entry.name.startsWith('@') && (entry.isDirectory() || entry.isSymbolicLink())) {
      const scope: string = path.join(modules, entry.name);
      try {
        // Look through a redirected scope folder, so that the caller can report the links inside it.
        if (entry.isDirectory() || (await stat(scope)).isDirectory()) {
          for (const child of await readdir(scope)) {
            names.push(`${entry.name}/${child}`);
          }
          continue;
        }
      } catch (error) {
        if (!FileSystem.isNotExistError(error)) {
          failed.push({ path: scope, reason: getErrorReason(error) });
          continue;
        }
      }
    }
    names.push(entry.name);
  }
  return names;
}

async function getDirectLinkTargetAsync(link: string): Promise<string | undefined> {
  const parent: string = path.dirname(link);
  try {
    // Do not follow a redirected project, node_modules or @scope, or claim a real directory.
    if (Path.isEqual(await realpath(parent), parent) && (await lstat(link)).isSymbolicLink()) {
      return path.resolve(parent, await readlink(link));
    }
  } catch (error) {
    if (!FileSystem.isNotExistError(error)) {
      throw error;
    }
  }
}

async function removeObsoleteLinkAsync(
  project: string,
  name: string,
  version: string | string[],
  store: string | undefined,
  caseVariants: string[],
  identity: string | undefined
): Promise<void> {
  const { scope, unscopedName, error } = PackageNameParsers.permissive.tryParse(name);
  if (error) {
    return;
  }
  const modules: string = path.join(project, RushConstants.nodeModulesFolderName);
  const parent: string = path.join(modules, scope);
  const link: string = path.join(parent, unscopedName);
  try {
    const target: string | undefined = await getDirectLinkTargetAsync(link);
    if (!target) {
      return;
    }
    // A differently cased wanted dependency is the same link on a case-insensitive file system.
    for (const variant of caseVariants) {
      if (await isSameEntryAsync(link, path.join(modules, variant))) {
        return;
      }
    }
    if (typeof version === 'string' && version.startsWith('link:')) {
      if (
        !Path.isEqual(target, path.resolve(project, version.slice('link:'.length))) ||
        (identity !== undefined && (await getLinkIdentityAsync(link)) !== identity)
      ) {
        return;
      }
    } else if (!store) {
      return;
    } else if (Array.isArray(version)) {
      if (
        !Path.isUnder(target, store) ||
        !version.includes(Path.convertToSlashes(path.relative(store, target)))
      ) {
        return;
      }
    } else {
      const packageId: string = PnpmShrinkwrapFile.getLockfileV9PackageId(name, version);
      const packageName: string = packageId.slice(0, packageId.indexOf('@', 1));
      const [folder, ...rest] = Path.convertToSlashes(path.relative(store, target)).split('/');
      if (
        !Path.isUnder(target, store) ||
        rest.join('/') !== `node_modules/${packageName}` ||
        !(await matchesStoreFolderAsync(folder, packageId))
      ) {
        return;
      }
    }
  } catch (e) {
    if (FileSystem.isNotExistError(e)) {
      return;
    }
    throw e;
  }
  await removeObsoleteBinsAsync(modules, link, identity);
  // Another process may have replaced the rejected link while Rush removed its commands.
  if (identity !== undefined) {
    try {
      if ((await getLinkIdentityAsync(link)) !== identity) {
        return;
      }
    } catch (e) {
      if (FileSystem.isNotExistError(e)) {
        return;
      }
      throw e;
    }
  }
  await FileSystem.deleteFileAsync(link);
}

async function isSameEntryAsync(first: string, second: string): Promise<boolean> {
  try {
    const [a, b] = await Promise.all([lstat(first, { bigint: true }), lstat(second, { bigint: true })]);
    return a.dev === b.dev && a.ino === b.ino;
  } catch (e) {
    if (FileSystem.isNotExistError(e)) {
      return false;
    }
    throw e;
  }
}

// Early PNPM 12 releases also leave binary shims behind. Check each shim's own target:
// a retained dependency may already have taken over the same command name.
async function removeObsoleteBinsAsync(
  modules: string,
  link: string,
  identity: string | undefined
): Promise<void> {
  const bin: string = path.join(modules, '.bin');
  if (!(await FileSystem.existsAsync(bin)) || !(await lstat(bin)).isDirectory()) {
    return;
  }
  for (const entry of await FileSystem.readFolderItemsAsync(bin)) {
    const shim: string = path.join(bin, entry.name);
    try {
      let targetsLink: boolean;
      if (entry.isSymbolicLink()) {
        targetsLink = Path.isUnder(path.resolve(bin, await readlink(shim)), link);
      } else if (entry.isFile()) {
        // On Windows, PNPM writes a UTF-8 BOM before PowerShell shims that contain non-ASCII text.
        const contents: string = (await FileSystem.readFileAsync(shim)).replace(/^\uFEFF/, '');
        const target: string | undefined = /\n# cmd-shim-target=([^\r\n]+)\s*$/.exec(contents)?.[1];
        const relative: string = Path.convertToSlashes(path.relative(bin, link));
        // Older PNPM shims don't have a target footer. Require both generated Node dispatch arms.
        const legacyCommand: string = `"$basedir/${relative}/`;
        targetsLink =
          (contents.startsWith('#!/bin/sh') &&
            (target
              ? path.isAbsolute(target) && Path.isUnder(target, link)
              : contents.includes(`\n  exec "$basedir/node"  ${legacyCommand}`) &&
                contents.includes(`\n  exec node  ${legacyCommand}`))) ||
          (entry.name.toLowerCase().endsWith('.cmd') &&
            contents.startsWith('@SETLOCAL') &&
            contents.includes(`"%~dp0\\${Path.convertToBackslashes(relative)}\\`)) ||
          (entry.name.endsWith('.ps1') &&
            contents.startsWith('#!/usr/bin/env pwsh') &&
            contents.includes(`"$basedir/${relative}/`));
      } else {
        continue;
      }
      if (targetsLink) {
        // A replacement link can own a command with the same target path.
        if (identity !== undefined && (await getLinkIdentityAsync(link)) !== identity) {
          return;
        }
        await FileSystem.deleteFileAsync(shim);
      }
    } catch (error) {
      // Skip a command that disappeared, but still check the others.
      if (!FileSystem.isNotExistError(error)) {
        throw error;
      }
    }
  }
}
