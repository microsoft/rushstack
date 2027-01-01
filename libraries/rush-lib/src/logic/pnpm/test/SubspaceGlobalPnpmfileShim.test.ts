// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import * as path from 'node:path';

import type { IPackageJson } from '@rushstack/node-core-library';

import { RushConfiguration } from '../../../api/RushConfiguration';
import type { IPnpmfileContext, ISubspacePnpmfileShimSettings } from '../IPnpmfile';
import { hooks, reset } from '../SubspaceGlobalPnpmfileShim';
import { SubspacePnpmfileConfiguration } from '../SubspacePnpmfileConfiguration';

// "catalog-consumer" (consumer-subspace) injects "catalog-provider" (default). Each subspace has its own catalogs.
const INJECTED_SUBSPACE_CATALOGS_RUSH_JSON: string = `${__dirname}/repoWithInjectedSubspaceCatalogs/rush.json`;

describe('SubspaceGlobalPnpmfileShim', () => {
  let rushConfiguration: RushConfiguration;
  let settings: ISubspacePnpmfileShimSettings;

  function readPackage(pkg: IPackageJson): IPackageJson {
    const context: IPnpmfileContext = {
      log: () => {},
      splitWorkspacePnpmfileShimSettings: settings
    } as IPnpmfileContext;
    return hooks.readPackage!(pkg, context);
  }

  function getPackageJson(packageName: string): IPackageJson {
    return JSON.parse(JSON.stringify(rushConfiguration.getProjectByName(packageName)!.packageJson));
  }

  beforeEach(() => {
    reset();
    rushConfiguration = RushConfiguration.loadFromConfigurationFile(INJECTED_SUBSPACE_CATALOGS_RUSH_JSON);
    settings = SubspacePnpmfileConfiguration.getSubspacePnpmfileShimSettings(
      rushConfiguration,
      rushConfiguration.getSubspace('consumer-subspace'),
      undefined
    );
  });

  afterEach(() => {
    reset();
  });

  describe('readPackage', () => {
    it("resolves catalog references of an injected project with its own subspace's catalogs", () => {
      const pkg: IPackageJson = readPackage(getPackageJson('catalog-provider'));

      // From the default subspace's catalogs, not consumer-subspace's
      expect(pkg.dependencies).toEqual({
        'left-pad': '^1.3.0',
        lodash: '^4.17.21',
        semver: '~7.5.4',
        'transitive-provider': 'file:../transitive-provider'
      });
      expect(pkg.optionalDependencies).toEqual({ fsevents: '~2.3.2' });
      expect(pkg.peerDependencies).toEqual({ typescript: '~5.3.0' });
      // PNPM does not install the devDependencies of an external package
      expect(pkg.devDependencies).toEqual({ jest: 'catalog:' });
    });

    it("does not change the catalog references of the subspace's own projects", () => {
      const pkg: IPackageJson = readPackage(getPackageJson('catalog-consumer'));
      expect(pkg.dependencies).toEqual({
        lodash: 'catalog:',
        'catalog-provider': 'file:../catalog-provider'
      });
    });

    it('reports an error when the catalog does not have an entry for the dependency', () => {
      const pkg: IPackageJson = getPackageJson('catalog-provider');
      pkg.dependencies!['missing-package'] = 'catalog:';
      expect(() => readPackage(pkg)).toThrow(
        'The "catalog-provider" project depends on "missing-package@catalog:", but the "default" catalog of the "default" subspace has no "missing-package" entry.'
      );
    });

    it('reports an error when the catalog does not exist', () => {
      const pkg: IPackageJson = getPackageJson('catalog-provider');
      pkg.optionalDependencies!.fsevents = 'catalog:missing-catalog';
      expect(() => readPackage(pkg)).toThrow(
        'The "catalog-provider" project depends on "fsevents@catalog:missing-catalog", but the "default" subspace does not define a "missing-catalog" catalog.'
      );
    });

    it('reports an error when no catalogs are available for the subspace of the project', () => {
      expect(() => readPackage(getPackageJson('unrelated'))).toThrow(
        'The "unrelated" project depends on "lodash@catalog:", but no catalogs were found for the "unrelated-subspace" subspace.'
      );
    });

    it('does not turn a catalog-backed registry alias into a workspace link', () => {
      settings.catalogsBySubspaceName!.default.default.alias = 'npm:unrelated@^2.0.0';
      const pkg: IPackageJson = getPackageJson('catalog-provider');
      pkg.dependencies!.alias = 'catalog:';
      pkg.optionalDependencies!.alias = 'catalog:';
      expect(readPackage(pkg).dependencies!.alias).toBe('npm:unrelated@^2.0.0');
      expect(pkg.optionalDependencies!.alias).toBe('npm:unrelated@^2.0.0');
    });

    it('resolves catalog local paths relative to their owning workspace', () => {
      settings.catalogsBySubspaceName!.default.default.archive = 'file:./tarballs/archive.tgz';
      const pkg: IPackageJson = getPackageJson('catalog-provider');
      pkg.dependencies!.archive = 'catalog:';
      expect(readPackage(pkg).dependencies!.archive).toBe('file:../common/temp/default/tarballs/archive.tgz');
    });

    it('injects workspace aliases resolved from a catalog', () => {
      settings.workspaceProjects['catalog-provider'].injectedDependencies.push('alias');
      settings.catalogsBySubspaceName!.default.default.alias = 'workspace:transitive-provider@*';
      const pkg: IPackageJson = getPackageJson('catalog-provider');
      pkg.dependencies!.alias = 'catalog:';
      expect(readPackage(pkg).dependencies!.alias).toBe('file:../transitive-provider');
    });

    it('uses the explicit workspace alias target when its key is also a project name', () => {
      settings.catalogsBySubspaceName!.default.default['transitive-provider'] = 'workspace:unrelated@*';
      settings.workspaceProjects['catalog-provider'].injectedDependencies.push('transitive-provider');
      const pkg: IPackageJson = getPackageJson('catalog-provider');
      pkg.dependencies!['transitive-provider'] = 'catalog:';
      pkg.optionalDependencies!['transitive-provider'] = 'catalog:';
      readPackage(pkg);
      expect(pkg.dependencies!['transitive-provider']).toBe('file:../unrelated');
      expect(pkg.optionalDependencies!['transitive-provider']).toBe('file:../unrelated');
    });

    it('leaves a workspace alias for this subspace to pnpm even when its key is another project', () => {
      settings.catalogsBySubspaceName!.default.default['transitive-provider'] =
        'workspace:catalog-consumer@*';
      const pkg: IPackageJson = getPackageJson('catalog-provider');
      pkg.dependencies!['transitive-provider'] = 'catalog:';
      expect(readPackage(pkg).dependencies!['transitive-provider']).toBe('workspace:catalog-consumer@*');
    });

    it('does not rewrite literal optional npm aliases to other subspace projects', () => {
      const pkg: IPackageJson = getPackageJson('catalog-provider');
      pkg.optionalDependencies!.alias = 'npm:unrelated@^2.0.0';
      expect(readPackage(pkg).optionalDependencies!.alias).toBe('npm:unrelated@^2.0.0');
    });

    it('rewrites a cross-subspace workspace catalog reference of an importer', () => {
      settings.subspaceCatalogs!.default['catalog-provider'] = 'workspace:*';
      const pkg: IPackageJson = getPackageJson('catalog-consumer');
      pkg.dependencies!['catalog-provider'] = 'catalog:';
      expect(readPackage(pkg).dependencies!['catalog-provider']).toBe('file:../catalog-provider');
    });

    it('rewrites catalog workspace paths by target path for both importers and injected packages', () => {
      settings.subspaceCatalogs!.default.alias = 'workspace:../../../catalog-provider';
      settings.subspaceProjects['catalog-consumer'].injectedDependencies.push('alias');
      const consumer: IPackageJson = getPackageJson('catalog-consumer');
      consumer.dependencies!.alias = 'catalog:';
      expect(readPackage(consumer).dependencies!.alias).toBe('file:../catalog-provider');

      settings.catalogsBySubspaceName!.default.default.other = 'workspace:../../../transitive-provider';
      settings.workspaceProjects['catalog-provider'].injectedDependencies.push('other');
      const provider: IPackageJson = getPackageJson('catalog-provider');
      provider.dependencies!.other = 'catalog:';
      expect(readPackage(provider).dependencies!.other).toBe('file:../transitive-provider');
    });

    it('does not rewrite a workspace path merely because its dependency key names another project', () => {
      settings.catalogsBySubspaceName!.default.default['transitive-provider'] =
        'workspace:../../../missing-project';
      const provider: IPackageJson = getPackageJson('catalog-provider');
      provider.dependencies!['transitive-provider'] = 'catalog:';
      expect(readPackage(provider).dependencies!['transitive-provider']).toBe('workspace:../missing-project');
    });

    it('links an npm alias to another subspace project whose version satisfies the alias', () => {
      for (const versionSpecifier of [
        'npm:catalog-provider',
        'npm:catalog-provider@*',
        'npm:catalog-provider@^1.0.0',
        'npm:catalog-provider@latest'
      ]) {
        const pkg: IPackageJson = getPackageJson('catalog-consumer');
        pkg.devDependencies = { 'provider-alias': versionSpecifier };
        // The shim writes this path with the separator of the platform
        expect(readPackage(pkg).devDependencies!['provider-alias']).toBe(
          `link:${path.join('..', 'catalog-provider')}`
        );
      }
    });

    it('keeps an npm alias that the version of the local project does not satisfy', () => {
      const pkg: IPackageJson = getPackageJson('catalog-consumer');
      pkg.dependencies = { 'provider-alias': 'npm:catalog-provider@^10.4.0' };
      pkg.devDependencies = { 'provider-dev-alias': 'npm:catalog-provider@10.4.0' };
      readPackage(pkg);
      expect(pkg.dependencies['provider-alias']).toBe('npm:catalog-provider@^10.4.0');
      expect(pkg.devDependencies['provider-dev-alias']).toBe('npm:catalog-provider@10.4.0');
    });
  });
});
