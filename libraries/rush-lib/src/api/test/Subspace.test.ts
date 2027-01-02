// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import { FileSystem, type IPackageJson } from '@rushstack/node-core-library';

import { RushConfiguration } from '../RushConfiguration';
import { Subspace } from '../Subspace';

describe(Subspace.name, () => {
  describe('getPnpmCatalogsHash', () => {
    it('returns undefined when no catalogs are defined', () => {
      const rushJsonFilename: string = path.resolve(__dirname, 'repo', 'rush-pnpm.json');
      const rushConfiguration: RushConfiguration =
        RushConfiguration.loadFromConfigurationFile(rushJsonFilename);
      const defaultSubspace: Subspace = rushConfiguration.defaultSubspace;

      const catalogsHash: string | undefined = defaultSubspace.getPnpmCatalogsHash();
      expect(catalogsHash).toBeUndefined();
    });

    it('returns undefined for non-pnpm package manager', () => {
      const rushJsonFilename: string = path.resolve(__dirname, 'repo', 'rush-npm.json');
      const rushConfiguration: RushConfiguration =
        RushConfiguration.loadFromConfigurationFile(rushJsonFilename);
      const defaultSubspace: Subspace = rushConfiguration.defaultSubspace;

      const catalogsHash: string | undefined = defaultSubspace.getPnpmCatalogsHash();
      expect(catalogsHash).toBeUndefined();
    });

    it('computes hash when catalogs are defined', () => {
      const rushJsonFilename: string = path.resolve(__dirname, 'repoCatalogs', 'rush.json');
      const rushConfiguration: RushConfiguration =
        RushConfiguration.loadFromConfigurationFile(rushJsonFilename);
      const defaultSubspace: Subspace = rushConfiguration.defaultSubspace;

      const catalogsHash: string | undefined = defaultSubspace.getPnpmCatalogsHash();
      expect(catalogsHash).toBeDefined();
      expect(typeof catalogsHash).toBe('string');
      expect(catalogsHash).toHaveLength(40); // SHA1 hash is 40 characters
    });

    it('computes consistent hash for same catalog data', () => {
      const rushJsonFilename: string = path.resolve(__dirname, 'repoCatalogs', 'rush.json');
      const rushConfiguration: RushConfiguration =
        RushConfiguration.loadFromConfigurationFile(rushJsonFilename);
      const defaultSubspace: Subspace = rushConfiguration.defaultSubspace;

      const hash1: string | undefined = defaultSubspace.getPnpmCatalogsHash();
      const hash2: string | undefined = defaultSubspace.getPnpmCatalogsHash();

      expect(hash1).toBeDefined();
      expect(hash1).toBe(hash2);
    });

    it('computes different hashes for different catalog data', () => {
      // Configuration without catalogs
      const rushJsonWithoutCatalogs: string = path.resolve(__dirname, 'repo', 'rush-pnpm.json');
      const rushConfigWithoutCatalogs: RushConfiguration =
        RushConfiguration.loadFromConfigurationFile(rushJsonWithoutCatalogs);
      const subspaceWithoutCatalogs: Subspace = rushConfigWithoutCatalogs.defaultSubspace;

      // Configuration with catalogs
      const rushJsonWithCatalogs: string = path.resolve(__dirname, 'repoCatalogs', 'rush.json');
      const rushConfigWithCatalogs: RushConfiguration =
        RushConfiguration.loadFromConfigurationFile(rushJsonWithCatalogs);
      const subspaceWithCatalogs: Subspace = rushConfigWithCatalogs.defaultSubspace;

      const hashWithoutCatalogs: string | undefined = subspaceWithoutCatalogs.getPnpmCatalogsHash();
      const hashWithCatalogs: string | undefined = subspaceWithCatalogs.getPnpmCatalogsHash();

      // One should be undefined (no catalogs) and one should have a hash
      expect(hashWithoutCatalogs).toBeUndefined();
      expect(hashWithCatalogs).toBeDefined();
    });
  });

  describe(Subspace.prototype.getPackageJsonInjectedDependenciesHash.name, () => {
    it('returns undefined when no injected dependencies exist', () => {
      const rushJsonFilename: string = `${__dirname}/repo/rush-pnpm.json`;
      const rushConfiguration: RushConfiguration =
        RushConfiguration.loadFromConfigurationFile(rushJsonFilename);
      const defaultSubspace: Subspace = rushConfiguration.defaultSubspace;

      const hash: string | undefined = defaultSubspace.getPackageJsonInjectedDependenciesHash();
      expect(hash).toBeUndefined();
    });

    it('computes a hash when injected dependencies exist', () => {
      const rushJsonFilename: string = `${__dirname}/repoInjectedDeps/rush.json`;
      const rushConfiguration: RushConfiguration =
        RushConfiguration.loadFromConfigurationFile(rushJsonFilename);
      const defaultSubspace: Subspace = rushConfiguration.defaultSubspace;

      const hash: string | undefined = defaultSubspace.getPackageJsonInjectedDependenciesHash();
      expect(hash).toMatchSnapshot();
    });

    it('does not change when devDependencies of the injected package change', () => {
      const rushJsonFilename: string = `${__dirname}/repoInjectedDeps/rush.json`;
      const rushConfiguration: RushConfiguration =
        RushConfiguration.loadFromConfigurationFile(rushJsonFilename);
      const defaultSubspace: Subspace = rushConfiguration.defaultSubspace;

      const hashBefore: string | undefined = defaultSubspace.getPackageJsonInjectedDependenciesHash();

      // Mutate devDependencies of the injected provider package
      const providerProject = rushConfiguration.getProjectByName('provider')!;
      providerProject.packageJson.devDependencies = {
        ...providerProject.packageJson.devDependencies,
        jest: '^29.0.0'
      };

      const hashAfter: string | undefined = defaultSubspace.getPackageJsonInjectedDependenciesHash();

      expect(hashBefore).toBeDefined();
      expect(hashAfter).toBeDefined();
      expect(hashBefore).toBe(hashAfter);
    });

    it('changes when production dependencies of the injected package change', () => {
      const rushJsonFilename: string = `${__dirname}/repoInjectedDeps/rush.json`;
      const rushConfiguration: RushConfiguration =
        RushConfiguration.loadFromConfigurationFile(rushJsonFilename);
      const defaultSubspace: Subspace = rushConfiguration.defaultSubspace;

      const hashBefore: string | undefined = defaultSubspace.getPackageJsonInjectedDependenciesHash();

      // Mutate dependencies of the injected provider package
      const providerProject = rushConfiguration.getProjectByName('provider')!;
      providerProject.packageJson.dependencies = {
        ...providerProject.packageJson.dependencies,
        axios: '^1.6.0'
      };

      const hashAfter: string | undefined = defaultSubspace.getPackageJsonInjectedDependenciesHash();

      expect(hashBefore).toBeDefined();
      expect(hashAfter).toBeDefined();
      expect(hashBefore).not.toBe(hashAfter);
    });

    describe('with catalog references in injected projects from other subspaces', () => {
      // "catalog-consumer" (consumer-subspace) injects "catalog-provider" and "transitive-provider" (default)
      const injectedSubspaceCatalogsRushJson: string = path.resolve(
        __dirname,
        '../../logic/pnpm/test/repoWithInjectedSubspaceCatalogs/rush.json'
      );

      it('hashes the catalog versions instead of the catalog references', () => {
        const rushConfiguration: RushConfiguration = RushConfiguration.loadFromConfigurationFile(
          injectedSubspaceCatalogsRushJson
        );
        const consumerSubspace: Subspace = rushConfiguration.getSubspace('consumer-subspace');

        const hashBefore: string | undefined = consumerSubspace.getPackageJsonInjectedDependenciesHash();

        // The default subspace's catalog versions, which differ from consumer-subspace's catalogs
        const providerPackageJson: IPackageJson =
          rushConfiguration.getProjectByName('catalog-provider')!.packageJson;
        providerPackageJson.dependencies = {
          ...providerPackageJson.dependencies,
          lodash: '^4.17.21',
          semver: '~7.5.4'
        };
        providerPackageJson.optionalDependencies = { fsevents: '~2.3.2' };
        providerPackageJson.peerDependencies = { typescript: '~5.3.0' };
        rushConfiguration.getProjectByName('transitive-provider')!.packageJson.dependencies = {
          lodash: '^4.17.21'
        };

        const hashAfter: string | undefined = consumerSubspace.getPackageJsonInjectedDependenciesHash();

        expect(hashBefore).toBeDefined();
        expect(hashAfter).toBe(hashBefore);
      });

      it("changes when an entry in the injected project's subspace catalog changes", () => {
        const rushConfiguration: RushConfiguration = RushConfiguration.loadFromConfigurationFile(
          injectedSubspaceCatalogsRushJson
        );
        const consumerSubspace: Subspace = rushConfiguration.getSubspace('consumer-subspace');

        const hashBefore: string | undefined = consumerSubspace.getPackageJsonInjectedDependenciesHash();

        rushConfiguration.pnpmOptions.globalCatalogs!.default.semver = '~7.6.0';

        const hashAfter: string | undefined = consumerSubspace.getPackageJsonInjectedDependenciesHash();

        expect(hashBefore).toBeDefined();
        expect(hashAfter).toBeDefined();
        expect(hashAfter).not.toBe(hashBefore);
      });

      it('hashes local catalog paths relative to the owning workspace, not the project', () => {
        const rushConfiguration: RushConfiguration = RushConfiguration.loadFromConfigurationFile(
          injectedSubspaceCatalogsRushJson
        );
        const consumer = rushConfiguration.getSubspace('consumer-subspace');
        const provider = rushConfiguration.getProjectByName('catalog-provider')!;
        provider.packageJson.dependencies = { archive: 'catalog:' };
        rushConfiguration.pnpmOptions.globalCatalogs!.default.archive = 'file:./tarballs/archive.tgz';
        const hash = consumer.getPackageJsonInjectedDependenciesHash();
        expect(hash).toBeDefined();

        provider.packageJson.dependencies.archive = 'file:./tarballs/archive.tgz';
        expect(consumer.getPackageJsonInjectedDependenciesHash()).not.toBe(hash);
        provider.packageJson.dependencies.archive = 'file:../common/temp/default/tarballs/archive.tgz';
        expect(consumer.getPackageJsonInjectedDependenciesHash()).toBe(hash);

        provider.packageJson.dependencies.archive = 'catalog:';
        jest
          .spyOn(provider.subspace, 'getSubspaceTempFolderPath')
          .mockReturnValue(rushConfiguration.getSubspace('unrelated-subspace').getSubspaceTempFolderPath());
        expect(consumer.getPackageJsonInjectedDependenciesHash()).not.toBe(hash);
      });

      it('refreshes both project graphs and the injected hash when a catalog target changes', async () => {
        // Saving the catalogs writes the configuration file, so use a copy that other tests do not share
        const folder: string = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'rush-subspace-catalog-'));
        try {
          await FileSystem.copyFilesAsync({
            sourcePath: path.dirname(injectedSubspaceCatalogsRushJson),
            destinationPath: folder
          });
          const rushConfiguration: RushConfiguration = RushConfiguration.loadFromConfigurationFile(
            path.join(folder, 'rush.json')
          );
          const consumer = rushConfiguration.getProjectByName('catalog-consumer')!;
          const provider = rushConfiguration.getProjectByName('catalog-provider')!;
          const replacement = rushConfiguration.getProjectByName('unrelated')!;
          const options = consumer.subspace.getPnpmOptions()!;
          consumer.packageJson.dependencies = { alias: 'catalog:' };
          consumer.packageJson.dependenciesMeta = { alias: { injected: true } };
          options.globalCatalogs!.default.alias = 'workspace:catalog-provider@*';
          expect(provider.consumingProjects.has(consumer)).toBe(true);
          const before = consumer.subspace.getPackageJsonInjectedDependenciesHash();
          expect(before).toBeDefined();

          await options.updateGlobalCatalogsAsync({ default: { alias: 'workspace:unrelated@*' } });

          expect(provider.consumingProjects.has(consumer)).toBe(false);
          expect(replacement.consumingProjects.has(consumer)).toBe(true);
          expect(consumer.dependencyProjects.has(replacement)).toBe(true);
          const after = consumer.subspace.getPackageJsonInjectedDependenciesHash();
          expect(after).toBeDefined();
          expect(after).not.toBe(before);
          replacement.packageJson.dependencies = { lodash: '^4.0.0' };
          expect(consumer.subspace.getPackageJsonInjectedDependenciesHash()).not.toBe(after);
        } finally {
          await FileSystem.deleteFolderAsync(folder);
        }
      });

      it('tracks catalog-backed workspace-named peers without changing the manifest', () => {
        const rushConfiguration: RushConfiguration = RushConfiguration.loadFromConfigurationFile(
          injectedSubspaceCatalogsRushJson
        );
        const consumerSubspace: Subspace = rushConfiguration.getSubspace('consumer-subspace');
        const providerPackageJson: IPackageJson =
          rushConfiguration.getProjectByName('catalog-provider')!.packageJson;
        providerPackageJson.peerDependencies = { 'transitive-provider': 'catalog:' };
        rushConfiguration.pnpmOptions.globalCatalogs!.default['transitive-provider'] = '^1.0.0';

        const hashBefore: string | undefined = consumerSubspace.getPackageJsonInjectedDependenciesHash();
        expect(providerPackageJson.peerDependencies['transitive-provider']).toBe('catalog:');
        rushConfiguration.pnpmOptions.globalCatalogs!.default['transitive-provider'] = '^2.0.0';
        expect(consumerSubspace.getPackageJsonInjectedDependenciesHash()).not.toBe(hashBefore);
      });
    });
  });
});
