// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import * as semver from 'semver';

import { AlreadyReportedError } from '@rushstack/node-core-library';
import { Colorize, type ITerminal } from '@rushstack/terminal';

import type { IInstallManagerOptions } from '../base/BaseInstallManagerTypes';
import { type DependencySpecifier, DependencySpecifierType } from '../DependencySpecifier';
import {
  type PackageJsonDependency,
  type PackageJsonEditor,
  DependencyType
} from '../../api/PackageJsonEditor';
import type { RushConfiguration } from '../../api/RushConfiguration';
import type { RushConfigurationProject } from '../../api/RushConfigurationProject';
import type { Subspace } from '../../api/Subspace';
import type { PnpmCatalogs } from '../pnpm/EffectivePnpmOptions';
import { getPnpmWorkspaceInstallEnvironmentAsync } from '../pnpm/PnpmBuildPolicy';
import { tryResolvePnpmCatalogReference } from '../pnpm/PnpmCatalogReference';
import type { PnpmDirectLinks } from '../pnpm/PnpmDirectLinks';
import {
  getPnpmConfigEnvironment,
  getPnpmLinkSettingsAsync,
  getRealFolder,
  type IPnpmInstallSettings
} from '../pnpm/PnpmLinkExclusion';
import type { PnpmOverrides, ResolvePnpmOverride } from '../pnpm/PnpmOverrides';
import { createPnpmProjectTransformerAsync, type TransformPnpmProject } from '../pnpm/PnpmProjectTransformer';
import { getPnpmLinkTarget, type PnpmShrinkwrapFile } from '../pnpm/PnpmShrinkwrapFile';
import { getProjectDependencySpecifier, tryGetProjectDependency } from '../pnpm/ProjectDependencySpecifier';
import { InstallHelpers } from './InstallHelpers';
import { getHookEnvironment } from './PnpmConfigurationChecks';

export interface ITransformedProjectsCheck {
  warnings: string[];
  recommendFullUpdate: boolean;
  editors: Map<RushConfigurationProject, PackageJsonEditor>;
  /** The dependency names of each project's transformed manifest, by project folder */
  dependencyNames: Map<string, Set<string>>;
}

/** What WorkspaceInstallManager resolved before it checks the transformed projects. */
export interface ITransformedProjectsCheckContext {
  rushConfiguration: RushConfiguration;
  options: IInstallManagerOptions;
  subspace: Subspace;
  variant: string | undefined;
  installSettings: IPnpmInstallSettings;
  tempFolder: string;
  pnpmVersion: string;
  catalogs: PnpmCatalogs | undefined;
  overrides: PnpmOverrides;
  hasLinkOverrides: boolean;
  /** Whether Rush's split-workspace shim can't rewrite the cross-subspace dependencies. */
  subspaceShimDisabled: boolean;
  autoInstallPeers: boolean;
  shrinkwrapFile: PnpmShrinkwrapFile | undefined;
  terminal: ITerminal;
  npmrcText: string;
  /** Whether the transformer inspects the global pnpmfile's hooks, so that no other probe is needed. */
  globalInspected: boolean;
  loadsPnpmfilesAsync: () => Promise<boolean>;
}

/**
 * Apply the pnpmfiles to each project, then check its links and compare it with the shrinkwrap.
 */
export async function checkTransformedProjectsAsync(
  context: ITransformedProjectsCheckContext,
  environment?: NodeJS.ProcessEnv,
  links?: PnpmDirectLinks
): Promise<ITransformedProjectsCheck> {
  const {
    rushConfiguration,
    options,
    subspace,
    variant,
    installSettings,
    tempFolder,
    pnpmVersion,
    catalogs,
    overrides,
    hasLinkOverrides,
    subspaceShimDisabled,
    autoInstallPeers,
    shrinkwrapFile,
    terminal,
    npmrcText,
    globalInspected,
    loadsPnpmfilesAsync
  } = context;
  const pnpmMajor: number = semver.major(pnpmVersion);
  const getCatalogVersion = ({ name, version }: PackageJsonDependency): string | undefined =>
    tryResolvePnpmCatalogReference(name, version, catalogs)?.resolvedVersion;
  // PNPM 12 can install a manifest link on disk even when it omits the importer entry.
  const isFallbackLink = (dependency: PackageJsonDependency): boolean => {
    const catalogVersion: string | undefined = getCatalogVersion(dependency);
    return (
      (catalogVersion ?? dependency.version).startsWith('link:') &&
      pnpmMajor >= 12 &&
      dependency.dependencyType !== DependencyType.Peer &&
      (catalogVersion === undefined || semver.gte(pnpmVersion, '12.23.0'))
    );
  };

  const result: ITransformedProjectsCheck = {
    warnings: [],
    recommendFullUpdate: false,
    editors: new Map(),
    dependencyNames: new Map()
  };
  const transformProject: TransformPnpmProject = await createPnpmProjectTransformerAsync(
    rushConfiguration,
    subspace,
    variant,
    installSettings,
    // Like PNPM, run the hooks from the workspace with its configuration environment.
    {
      cwd: tempFolder,
      // Only a hook needs the environment, which can't be computed if PNPM's build policy rejects it.
      env: (await loadsPnpmfilesAsync())
        ? getHookEnvironment(
            rushConfiguration,
            environment ??
              (await getPnpmWorkspaceInstallEnvironmentAsync(rushConfiguration, subspace, {
                ...options,
                suppressOutput: true
              }))
          )
        : getPnpmConfigEnvironment(
            InstallHelpers.getPackageManagerEnvironment(rushConfiguration, {
              suppressOutput: true,
              npmrcFolder: tempFolder
            }),
            InstallHelpers.getPackageManagerExecutionOptions(rushConfiguration)
          )
    }
  );
  // The transformer already inspected the global hook with PNPM's environment. Never run
  // another probe against a stale or not-yet-installed configuration package.
  const { linkExclusion } = await getPnpmLinkSettingsAsync(
    rushConfiguration,
    subspace,
    npmrcText,
    terminal,
    installSettings,
    { globalInspected }
  );
  if (shrinkwrapFile?.isLinkExclusionModified(linkExclusion)) {
    result.warnings.push('The excludeLinksFromLockfile setting does not match the current shrinkwrap.');
  }
  const excludeLinksFromLockfile: boolean =
    shrinkwrapFile?.getEffectiveLinkExclusion(linkExclusion) ?? !!linkExclusion;
  const checkExcludedLinks: boolean = pnpmMajor >= 12 && excludeLinksFromLockfile;
  let projectsByRealFolder: Map<string, RushConfigurationProject> | undefined;
  let invalidProjectLink: boolean = false;
  for (const rushProject of subspace.getProjects()) {
    // Validate the same post-hook dependencies even for "update --full" or a missing importer.
    const editor: PackageJsonEditor = await transformProject(rushProject);
    result.editors.set(rushProject, editor);
    const resolveOverride: ResolvePnpmOverride = overrides.forProject(editor, catalogs);
    result.dependencyNames.set(
      rushProject.projectFolder,
      new Set(
        [...editor.dependencyList, ...editor.devDependencyList]
          .filter((dependency) => {
            const type: DependencyType | undefined = overrides.getDependencyType(
              dependency,
              resolveOverride(dependency)
            );
            // A "-" override removes the dependency, except for a link that PNPM 12 installs anyway.
            // Without autoInstallPeers, PNPM doesn't link a peer unless an override makes it a dependency.
            return type === undefined
              ? isFallbackLink(dependency)
              : autoInstallPeers || type !== DependencyType.Peer;
          })
          .map(({ name }) => name)
      )
    );
    const validateLink = (dependency: PackageJsonDependency, link: string, fromWorkspace: boolean): void => {
      const target: string = getPnpmLinkTarget(rushProject, link, fromWorkspace);
      projectsByRealFolder ??= new Map(
        rushConfiguration.projects.map((project) => [getRealFolder(project.projectFolder), project])
      );
      const linkedProject: RushConfigurationProject | undefined = projectsByRealFolder.get(
        getRealFolder(target)
      );
      if (!linkedProject) {
        return;
      }
      const { name, version, dependencyType } = dependency;
      const original: PackageJsonDependency | undefined =
        dependencyType === DependencyType.Dev
          ? rushProject.packageJsonEditor.tryGetDevDependency(name)
          : rushProject.packageJsonEditor.tryGetDependency(name);
      if (original) {
        // The split-workspace shim itself converts workspace edges and cross-subspace npm aliases to links.
        const specifier: DependencySpecifier = getProjectDependencySpecifier(
          rushProject,
          name,
          original.version
        );
        if (
          (specifier.specifierType === DependencySpecifierType.Workspace &&
            rushProject.dependencyProjects.has(linkedProject)) ||
          (!fromWorkspace &&
            linkedProject.subspace !== subspace &&
            specifier.specifierType === DependencySpecifierType.Alias &&
            specifier.aliasTarget?.packageName === linkedProject.packageName)
        ) {
          return;
        }
      }
      // eslint-disable-next-line no-console
      console.log(
        Colorize.red(
          `"${rushProject.packageName}" links to the Rush project "${linkedProject.packageName}" ` +
            `(${link === version ? version : `${version} resolves to ${link}`}). Use the "workspace:" protocol ` +
            'so that Rush can order builds and select dependent projects.'
        )
      );
      if (!links) {
        throw new AlreadyReportedError();
      }
      // A hook can add several links that PNPM omits from the wanted lockfile.
      links.recordRejectedLink(rushProject.projectFolder, name, target);
      invalidProjectLink = true;
    };

    for (const dependency of [...editor.dependencyList, ...editor.devDependencyList]) {
      const { name, version, dependencyType } = dependency;
      const catalogVersion: string | undefined = getCatalogVersion(dependency);
      const declared: string = catalogVersion ?? version;
      const declaredLink: boolean = declared.startsWith('link:');
      // The subspace shim also rewrites direct npm aliases, but not optional or catalog npm aliases.
      const checkSubspaceTarget: boolean =
        subspaceShimDisabled &&
        dependencyType !== DependencyType.Peer &&
        (declared.startsWith('workspace:') ||
          (dependencyType !== DependencyType.Optional && version.startsWith('npm:')));
      const override: string | undefined =
        hasLinkOverrides || declaredLink || checkSubspaceTarget ? resolveOverride(dependency) : undefined;
      if (!declaredLink && !override?.startsWith('link:') && !checkSubspaceTarget) {
        continue;
      }
      const fallbackLink: boolean = isFallbackLink(dependency);
      const primary: PackageJsonDependency | undefined =
        dependencyType === DependencyType.Dev ? editor.tryGetDependency(name) : undefined;
      if (primary) {
        const primaryOverride: string | undefined = resolveOverride(primary);
        const primaryType: DependencyType | undefined = overrides.getDependencyType(primary, primaryOverride);
        if (primaryType === DependencyType.Regular || primaryType === DependencyType.Optional) {
          // A regular or optional dependency wins over dev. Only an excluded regular link can
          // expose the literal dev link (not a dev override).
          const primaryVersion: string = primaryOverride ?? getCatalogVersion(primary) ?? primary.version;
          if (
            primaryType === DependencyType.Regular &&
            checkExcludedLinks &&
            fallbackLink &&
            primaryVersion.startsWith('link:')
          ) {
            validateLink(dependency, declared, catalogVersion !== undefined);
          }
          continue;
        }
      }
      if (checkSubspaceTarget && override === undefined) {
        const target: RushConfigurationProject | undefined = tryGetProjectDependency(
          rushProject,
          name,
          version
        );
        if (target && target.subspace !== subspace) {
          throw new Error(
            `Rush's global pnpmfile subspace shim is required for "${rushProject.packageName}" to depend on ` +
              `"${target.packageName}" in subspace "${target.subspace.subspaceName}". ` +
              'Remove "ignorePnpmfile" and any "globalPnpmfile" override, including PNPM_CONFIG_GLOBAL_PNPMFILE.'
          );
        }
      }
      const type: DependencyType | undefined = overrides.getDependencyType(dependency, override);
      if (type === DependencyType.Peer && !autoInstallPeers) {
        continue;
      }
      if (type === DependencyType.Peer || type === undefined) {
        const dev: PackageJsonDependency | undefined = editor.tryGetDevDependency(name);
        if (dev && overrides.getDependencyType(dev, resolveOverride(dev)) !== undefined) {
          continue;
        }
      }
      if (override?.startsWith('link:')) {
        validateLink(dependency, override, true);
      }
      if (
        (declaredLink && override === undefined) ||
        (fallbackLink && (type === undefined || (checkExcludedLinks && override?.startsWith('link:'))))
      ) {
        validateLink(dependency, declared, catalogVersion !== undefined);
      }
    }

    let invalidLink: string | undefined;
    if (
      await shrinkwrapFile?.isWorkspaceProjectModifiedAsync(rushProject, subspace, variant, {
        editor,
        overrides,
        resolveOverride,
        excludeLinksFromLockfile,
        autoInstallPeers,
        onNonLinkResolution: (name) => {
          invalidLink = name;
        }
      })
    ) {
      if (invalidLink) {
        result.recommendFullUpdate = true;
        result.warnings.push(
          `The "link:" dependency "${invalidLink}" of project "${rushProject.packageName}" ` +
            'has a non-link resolution in the shrinkwrap.'
        );
      } else {
        result.warnings.push(
          `Dependencies of project "${rushProject.packageName}" do not match the current shrinkwrap.`
        );
      }
    }
  }
  if (invalidProjectLink) {
    throw new AlreadyReportedError();
  }
  return result;
}
