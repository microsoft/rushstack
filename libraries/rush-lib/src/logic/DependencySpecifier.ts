// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import npmPackageArg from 'npm-package-arg';

import { InternalError } from '@rushstack/node-core-library';

/**
 * match workspace protocol in dependencies value declaration in `package.json`
 * example:
 * `"workspace:*"`
 * `"workspace:alias@1.2.3"`
 */
const WORKSPACE_PREFIX_REGEX: RegExp = /^workspace:((?<alias>[^._/][^@]*)@)?(?<version>.*)$/;

// pnpm supports "workspace:^" and "workspace:~" as shorthand for the current project's version
// with the corresponding semver range operator. These strings are not complete npm semver ranges
// by themselves, so workspace alias targets using them cannot be validated by npm-package-arg.
const WORKSPACE_VERSION_SHORTHANDS: ReadonlySet<string> = new Set(['^', '~']);

/**
 * match catalog protocol in dependencies value declaration in `package.json`
 * example:
 * `"catalog:"` - references the default catalog
 * `"catalog:catalogName"` - references a named catalog
 */
const CATALOG_PREFIX_REGEX: RegExp = /^catalog:(?<catalogName>.*)$/;

/**
 * resolve workspace protocol(from `@pnpm/workspace.spec-parser`).
 * used by pnpm. see [pkgs-graph](https://github.com/pnpm/pnpm/blob/27c33f0319f86c45c1645d064cd9c28aada80780/workspace/pkgs-graph/src/index.ts#L49)
 */
class WorkspaceSpec {
  public readonly alias?: string;
  public readonly version: string;
  public readonly versionSpecifier: string;

  public constructor(version: string, alias?: string) {
    this.version = version;
    this.alias = alias;
    this.versionSpecifier = alias ? `${alias}@${version}` : version;
  }

  public static tryParse(pref: string): WorkspaceSpec | undefined {
    const parts: RegExpExecArray | null = WORKSPACE_PREFIX_REGEX.exec(pref);
    if (parts?.groups) {
      return new WorkspaceSpec(parts.groups.version, parts.groups.alias);
    }
  }

  public toString(): `workspace:${string}` {
    return `workspace:${this.versionSpecifier}`;
  }
}

/**
 * resolve catalog protocol.
 * Used by pnpm for centralized version management via catalogs.
 */
class CatalogSpec {
  public readonly catalogName: string;

  public constructor(catalogName: string) {
    this.catalogName = catalogName;
  }

  public static tryParse(pref: string): CatalogSpec | undefined {
    const parts: RegExpExecArray | null = CATALOG_PREFIX_REGEX.exec(pref);
    if (parts?.groups !== undefined) {
      return new CatalogSpec(parts.groups.catalogName);
    }
  }

  public toString(): `catalog:${string}` {
    return `catalog:${this.catalogName}`;
  }
}

/**
 * The parsed format of a provided version specifier.
 */
export enum DependencySpecifierType {
  /**
   * A git repository
   */
  Git = 'Git',

  /**
   * A tagged version, e.g. "example@latest"
   */
  Tag = 'Tag',

  /**
   * A specific version number, e.g. "example@1.2.3"
   */
  Version = 'Version',

  /**
   * A version range, e.g. "example@2.x"
   */
  Range = 'Range',

  /**
   * A local .tar.gz, .tar or .tgz file
   */
  File = 'File',

  /**
   * A local directory
   */
  Directory = 'Directory',

  /**
   * An HTTP url to a .tar.gz, .tar or .tgz file
   */
  Remote = 'Remote',

  /**
   * A package alias, e.g. "npm:other-package@^1.2.3"
   */
  Alias = 'Alias',

  /**
   * A package specified using workspace protocol, e.g. "workspace:^1.2.3"
   */
  Workspace = 'Workspace',

  /**
   * A package specified using catalog protocol, e.g. "catalog:" or "catalog:react18"
   */
  Catalog = 'Catalog'
}

const dependencySpecifierParseCache: Map<string, DependencySpecifier> = new Map();

/**
 * An NPM "version specifier" is a string that can appear as a package.json "dependencies" value.
 * Example version specifiers: `^1.2.3`, `file:./blah.tgz`, `npm:other-package@~1.2.3`, and so forth.
 * A "dependency specifier" is the version specifier information, combined with the dependency package name.
 */
export class DependencySpecifier {
  /**
   * The dependency package name, i.e. the key from a "dependencies" key/value table.
   */
  public readonly packageName: string;

  /**
   * The dependency version specifier, i.e. the value from a "dependencies" key/value table.
   * Example values: `^1.2.3`, `file:./blah.tgz`, `npm:other-package@~1.2.3`
   */
  public readonly versionSpecifier: string;

  /**
   * The type of the `versionSpecifier`.
   */
  public readonly specifierType: DependencySpecifierType;

  /**
   * If `specifierType` is `alias`, then this is the parsed target dependency.
   * For example, if version specifier i `"npm:other-package@^1.2.3"` then this is the parsed object for
   * `other-package@^1.2.3`.
   */
  public readonly aliasTarget: DependencySpecifier | undefined;

  public constructor(
    packageName: string,
    versionSpecifier: string,
    options?: { isWorkspaceVersionShorthand?: boolean }
  ) {
    this.packageName = packageName;
    this.versionSpecifier = versionSpecifier;

    if (options?.isWorkspaceVersionShorthand) {
      this.specifierType = DependencySpecifierType.Range;
      this.aliasTarget = undefined;
      return;
    }

    // Catalog protocol is a feature from PNPM for centralized version management
    const catalogSpecResult: CatalogSpec | undefined = CatalogSpec.tryParse(versionSpecifier);
    if (catalogSpecResult) {
      this.specifierType = DependencySpecifierType.Catalog;
      this.versionSpecifier = catalogSpecResult.catalogName;
      this.aliasTarget = undefined;
      return;
    }

    // Workspace ranges are a feature from PNPM and Yarn. Set the version specifier
    // to the trimmed version range.
    const workspaceSpecResult: WorkspaceSpec | undefined = WorkspaceSpec.tryParse(versionSpecifier);
    if (workspaceSpecResult) {
      this.specifierType = DependencySpecifierType.Workspace;
      this.versionSpecifier = workspaceSpecResult.versionSpecifier;

      if (workspaceSpecResult.alias) {
        // "workspace:some-package@^1.2.3" should be resolved as alias
        this.aliasTarget = parseWorkspaceAliasTarget(workspaceSpecResult.alias, workspaceSpecResult.version);
      } else {
        this.aliasTarget = undefined;
      }

      return;
    }

    const result: npmPackageArg.Result = npmPackageArg.resolve(packageName, versionSpecifier);
    this.specifierType = DependencySpecifier.getDependencySpecifierType(result.type);

    if (this.specifierType === DependencySpecifierType.Alias) {
      const aliasResult: npmPackageArg.AliasResult = result as npmPackageArg.AliasResult;
      if (!aliasResult.subSpec || !aliasResult.subSpec.name) {
        throw new InternalError('Unexpected result from npm-package-arg');
      }
      this.aliasTarget = DependencySpecifier.parseWithCache(
        aliasResult.subSpec.name,
        aliasResult.subSpec.rawSpec
      );
    } else {
      this.aliasTarget = undefined;
    }
  }

  /**
   * Clears the dependency specifier parse cache.
   */
  public static clearCache(): void {
    dependencySpecifierParseCache.clear();
  }

  /**
   * Parses a dependency specifier with caching.
   * @param packageName - The name of the package the version specifier corresponds to
   * @param versionSpecifier - The version specifier to parse
   * @returns The parsed dependency specifier
   */
  public static parseWithCache(packageName: string, versionSpecifier: string): DependencySpecifier {
    const cacheKey: string = `${packageName}\0${versionSpecifier}`;
    let result: DependencySpecifier | undefined = dependencySpecifierParseCache.get(cacheKey);
    if (!result) {
      result = new DependencySpecifier(packageName, versionSpecifier);
      dependencySpecifierParseCache.set(cacheKey, result);
    }
    return result;
  }

  public static getDependencySpecifierType(specifierType: string): DependencySpecifierType {
    switch (specifierType) {
      case 'git':
        return DependencySpecifierType.Git;
      case 'tag':
        return DependencySpecifierType.Tag;
      case 'version':
        return DependencySpecifierType.Version;
      case 'range':
        return DependencySpecifierType.Range;
      case 'file':
        return DependencySpecifierType.File;
      case 'directory':
        return DependencySpecifierType.Directory;
      case 'remote':
        return DependencySpecifierType.Remote;
      case 'alias':
        return DependencySpecifierType.Alias;
      default:
        throw new InternalError(`Unexpected npm-package-arg result type "${specifierType}"`);
    }
  }
}

function parseWorkspaceAliasTarget(alias: string, version: string): DependencySpecifier {
  if (!WORKSPACE_VERSION_SHORTHANDS.has(version)) {
    return DependencySpecifier.parseWithCache(alias, version);
  }

  const cacheKey: string = `${alias}\0${version}`;
  let result: DependencySpecifier | undefined = dependencySpecifierParseCache.get(cacheKey);
  if (!result) {
    result = new DependencySpecifier(alias, version, { isWorkspaceVersionShorthand: true });
    dependencySpecifierParseCache.set(cacheKey, result);
  }
  return result;
}
