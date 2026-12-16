// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import { RushConfiguration } from '../../../api/RushConfiguration';
import type { ISubspacePnpmfileShimSettings } from '../IPnpmfile';
import { SubspacePnpmfileConfiguration } from '../SubspacePnpmfileConfiguration';

// "catalog-consumer" (consumer-subspace) injects "catalog-provider" (default). Each subspace has its own catalogs.
const INJECTED_SUBSPACE_CATALOGS_RUSH_JSON: string = `${__dirname}/repoWithInjectedSubspaceCatalogs/rush.json`;

describe(SubspacePnpmfileConfiguration.name, () => {
  describe(SubspacePnpmfileConfiguration.getSubspacePnpmfileShimSettings.name, () => {
    it('includes the catalogs of the subspaces of injected projects from other subspaces', () => {
      const rushConfiguration: RushConfiguration = RushConfiguration.loadFromConfigurationFile(
        INJECTED_SUBSPACE_CATALOGS_RUSH_JSON
      );

      const settings: ISubspacePnpmfileShimSettings =
        SubspacePnpmfileConfiguration.getSubspacePnpmfileShimSettings(
          rushConfiguration,
          rushConfiguration.getSubspace('consumer-subspace'),
          undefined
        );

      // Not consumer-subspace's own catalogs, nor those of unrelated-subspace, which has no injected projects
      expect(settings.catalogsBySubspaceName).toEqual({
        default: rushConfiguration.pnpmOptions.globalCatalogs
      });
    });

    it('does not include catalogs for injected projects from the same subspace', () => {
      const rushConfiguration: RushConfiguration = RushConfiguration.loadFromConfigurationFile(
        `${__dirname}/../../../api/test/repoInjectedDeps/rush.json`
      );

      const settings: ISubspacePnpmfileShimSettings =
        SubspacePnpmfileConfiguration.getSubspacePnpmfileShimSettings(
          rushConfiguration,
          rushConfiguration.defaultSubspace,
          undefined
        );
      expect(settings.subspaceProjects.consumer.injectedDependencies).toEqual(['provider']);
      expect(settings).not.toHaveProperty('catalogsBySubspaceName');
    });

    it('follows catalog workspace aliases when collecting transitive injected projects', () => {
      const rushConfiguration: RushConfiguration = RushConfiguration.loadFromConfigurationFile(
        INJECTED_SUBSPACE_CATALOGS_RUSH_JSON
      );
      const provider = rushConfiguration.getProjectByName('catalog-provider')!;
      provider.packageJson.dependencies = { alias: 'catalog:' };
      rushConfiguration.pnpmOptions.globalCatalogs!.default.alias = 'workspace:transitive-provider@*';

      expect(Array.from(provider.dependencyProjects, (project) => project.packageName)).toContain(
        'transitive-provider'
      );
      const settings = SubspacePnpmfileConfiguration.getSubspacePnpmfileShimSettings(
        rushConfiguration,
        rushConfiguration.getSubspace('consumer-subspace'),
        undefined
      );
      expect(settings.workspaceProjects['catalog-provider'].injectedDependencies).toContain('alias');
    });

    it('follows the explicit catalog workspace target when the alias key is another project', () => {
      const rushConfiguration: RushConfiguration = RushConfiguration.loadFromConfigurationFile(
        INJECTED_SUBSPACE_CATALOGS_RUSH_JSON
      );
      const provider = rushConfiguration.getProjectByName('catalog-provider')!;
      provider.packageJson.dependencies = { 'transitive-provider': 'catalog:' };
      rushConfiguration.pnpmOptions.globalCatalogs!.default['transitive-provider'] = 'workspace:unrelated@*';

      expect(provider.dependencyProjects.has(rushConfiguration.getProjectByName('unrelated')!)).toBe(true);
      expect(
        provider.dependencyProjects.has(rushConfiguration.getProjectByName('transitive-provider')!)
      ).toBe(false);
      const settings = SubspacePnpmfileConfiguration.getSubspacePnpmfileShimSettings(
        rushConfiguration,
        rushConfiguration.getSubspace('consumer-subspace'),
        undefined
      );
      expect(settings.workspaceProjects['catalog-provider'].injectedDependencies).toContain(
        'transitive-provider'
      );
      expect(settings.catalogsBySubspaceName?.['unrelated-subspace']).toBeDefined();
    });

    it('tracks a directly injected project referenced through a catalog workspace alias', () => {
      const rushConfiguration: RushConfiguration = RushConfiguration.loadFromConfigurationFile(
        INJECTED_SUBSPACE_CATALOGS_RUSH_JSON
      );
      const consumer = rushConfiguration.getProjectByName('catalog-consumer')!;
      consumer.packageJson.dependencies = { alias: 'catalog:' };
      consumer.packageJson.dependenciesMeta = { alias: { injected: true } };
      rushConfiguration.getSubspace('consumer-subspace').getPnpmOptions()!.globalCatalogs!.default.alias =
        'workspace:catalog-provider@*';

      expect(Array.from(consumer.dependencyProjects, (project) => project.packageName)).toContain(
        'catalog-provider'
      );
      const settings = SubspacePnpmfileConfiguration.getSubspacePnpmfileShimSettings(
        rushConfiguration,
        rushConfiguration.getSubspace('consumer-subspace'),
        undefined
      );
      expect(settings.subspaceProjects['catalog-consumer'].injectedDependencies).toContain('alias');
      expect(settings.catalogsBySubspaceName?.default).toBeDefined();
      expect(
        rushConfiguration.getSubspace('consumer-subspace').getPackageJsonInjectedDependenciesHash()
      ).toBeDefined();
    });

    it('uses the optional catalog target when it overrides a regular dependency', () => {
      const rushConfiguration: RushConfiguration = RushConfiguration.loadFromConfigurationFile(
        INJECTED_SUBSPACE_CATALOGS_RUSH_JSON
      );
      const consumer = rushConfiguration.getProjectByName('catalog-consumer')!;
      consumer.packageJson.dependencies = { alias: 'workspace:unrelated@*' };
      consumer.packageJson.optionalDependencies = { alias: 'catalog:' };
      consumer.packageJson.dependenciesMeta = { alias: { injected: true } };
      consumer.subspace.getPnpmOptions()!.globalCatalogs!.default.alias = 'workspace:catalog-provider@*';

      const settings = SubspacePnpmfileConfiguration.getSubspacePnpmfileShimSettings(
        rushConfiguration,
        consumer.subspace,
        undefined
      );
      expect(settings.catalogsBySubspaceName).toEqual({
        default: rushConfiguration.pnpmOptions.globalCatalogs
      });
      expect(consumer.dependencyProjects.has(rushConfiguration.getProjectByName('unrelated')!)).toBe(false);
      const hash = consumer.subspace.getPackageJsonInjectedDependenciesHash();
      expect(hash).toBeDefined();
      rushConfiguration.pnpmOptions.globalCatalogs!.default.semver = '~7.6.0';
      expect(consumer.subspace.getPackageJsonInjectedDependenciesHash()).not.toBe(hash);
    });

    it('follows a catalog workspace path to the target project instead of the dependency key', () => {
      const rushConfiguration: RushConfiguration = RushConfiguration.loadFromConfigurationFile(
        INJECTED_SUBSPACE_CATALOGS_RUSH_JSON
      );
      const consumer = rushConfiguration.getProjectByName('catalog-consumer')!;
      consumer.packageJson.dependencies = { alias: 'catalog:' };
      consumer.packageJson.dependenciesMeta = { alias: { injected: true } };
      rushConfiguration.getSubspace('consumer-subspace').getPnpmOptions()!.globalCatalogs!.default.alias =
        'workspace:../../../catalog-provider';

      const provider = rushConfiguration.getProjectByName('catalog-provider')!;
      provider.packageJson.dependencies = { other: 'catalog:' };
      rushConfiguration.pnpmOptions.globalCatalogs!.default.other = 'workspace:../../../transitive-provider';
      const transitive = rushConfiguration.getProjectByName('transitive-provider')!;

      expect(consumer.dependencyProjects.has(provider)).toBe(true);
      expect(provider.dependencyProjects.has(transitive)).toBe(true);
      const subspace = rushConfiguration.getSubspace('consumer-subspace');
      const settings = SubspacePnpmfileConfiguration.getSubspacePnpmfileShimSettings(
        rushConfiguration,
        subspace,
        undefined
      );
      expect(settings.workspaceProjects['catalog-provider'].injectedDependencies).toContain('other');
      const hashBefore = subspace.getPackageJsonInjectedDependenciesHash();
      expect(hashBefore).toBeDefined();
      transitive.packageJson.dependencies = { lodash: '^4.0.0' };
      expect(subspace.getPackageJsonInjectedDependenciesHash()).not.toBe(hashBefore);
    });

    it('does not use a matching package name when the workspace path targets a different directory', () => {
      const rushConfiguration: RushConfiguration = RushConfiguration.loadFromConfigurationFile(
        INJECTED_SUBSPACE_CATALOGS_RUSH_JSON
      );
      const provider = rushConfiguration.getProjectByName('catalog-provider')!;
      provider.packageJson.dependencies = { 'transitive-provider': 'catalog:' };
      rushConfiguration.pnpmOptions.globalCatalogs!.default['transitive-provider'] =
        'workspace:../../../missing-project';
      expect(
        provider.dependencyProjects.has(rushConfiguration.getProjectByName('transitive-provider')!)
      ).toBe(false);
    });
  });
});
