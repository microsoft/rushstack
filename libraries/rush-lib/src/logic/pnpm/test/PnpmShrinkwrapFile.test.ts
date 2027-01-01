// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import * as path from 'node:path';
import { type DependencySpecifier, DependencySpecifierType } from '../../DependencySpecifier';
import {
  PnpmShrinkwrapFile,
  parsePnpm9DependencyKey,
  parsePnpmDependencyKey,
  restoreUntrackedPnpmfileReadPackageHook
} from '../PnpmShrinkwrapFile';
import { RushConfiguration } from '../../../api/RushConfiguration';
import type { RushConfigurationProject } from '../../../api/RushConfigurationProject';
import type { Subspace } from '../../../api/Subspace';
import { StringBufferTerminalProvider, Terminal } from '@rushstack/terminal';
import { PnpmOptionsConfiguration } from '../PnpmOptionsConfiguration';
import { AlreadyReportedError } from '@rushstack/node-core-library';

const DEPENDENCY_NAME: string = 'dependency_name';
const SCOPED_DEPENDENCY_NAME: string = '@scope/dependency_name';
const VERSION: string = '1.4.0';
const PRERELEASE_VERSION: string = '1.4.0-prerelease.0';

describe(PnpmShrinkwrapFile.name, () => {
  it('shares the cached lockfile when concurrent asynchronous loads finish', async () => {
    PnpmShrinkwrapFile.clearCache();
    const contents: string = "lockfileVersion: '9.0'\nimporters:\n  .: {}\n";
    const [first, second] = await Promise.all([
      PnpmShrinkwrapFile.loadFromStringAsync(contents, { subspaceHasNoProjects: true }),
      PnpmShrinkwrapFile.loadFromStringAsync(contents, { subspaceHasNoProjects: true })
    ]);
    expect(second).toBe(first);
  });

  it('returns undefined for a missing lockfile but rejects malformed YAML with its file path', async () => {
    const invalidPath: string = `${__dirname}/yamlFiles/invalid-pnpm-lock.yaml`;
    await expect(
      PnpmShrinkwrapFile.loadFromFileAsync(`${__dirname}/yamlFiles/missing-pnpm-lock.yaml`, {
        subspaceHasNoProjects: false
      })
    ).resolves.toBeUndefined();
    await expect(
      PnpmShrinkwrapFile.loadFromFileAsync(invalidPath, { subspaceHasNoProjects: false })
    ).rejects.toThrow(`Error reading "${invalidPath}"`);
  });

  describe('lockfiles without package snapshots', () => {
    it('detects excluded workspace targets by path, including aliases but not external links', async () => {
      const lockfile: PnpmShrinkwrapFile = await PnpmShrinkwrapFile.loadFromStringAsync(
        `
lockfileVersion: '9.0'
importers:
  .: {}
  ../../apps/app:
    optionalDependencies:
      alias:
        specifier: workspace:library@^1
        version: link:../../packages/library
  ../../packages/library:
    devDependencies:
      external:
        specifier: link:../external
        version: link:../external
`,
        { subspaceHasNoProjects: false }
      );
      const selected: Set<string> = new Set(['../../apps/app']);
      expect(lockfile.hasUnselectedWorkspaceLinks(selected)).toBe(true);
      selected.add('../../packages/library');
      expect(lockfile.hasUnselectedWorkspaceLinks(selected)).toBe(false);
    });

    it.each(["'9.0'", '9.0'])(
      'normalizes workspace-only v9 importers with lockfileVersion %s',
      async (lockfileVersion: string) => {
        const shrinkwrapFile: PnpmShrinkwrapFile = await PnpmShrinkwrapFile.loadFromStringAsync(
          `
lockfileVersion: ${lockfileVersion}
importers:
  .: {}
  ../../packages/app:
    dependencies:
      library:
        specifier: workspace:*
        version: link:../library
    devDependencies:
      test-library:
        specifier: workspace:*
        version: link:../library
    optionalDependencies:
      optional-library:
        specifier: workspace:*
        version: link:../library
  ../../packages/library: {}
`,
          { subspaceHasNoProjects: false }
        );

        expect(shrinkwrapFile.getImporter('../../packages/app')).toEqual({
          dependencies: { library: 'link:../library' },
          devDependencies: { 'test-library': 'link:../library' },
          optionalDependencies: { 'optional-library': 'link:../library' },
          specifiers: {
            library: 'workspace:*',
            'test-library': 'workspace:*',
            'optional-library': 'workspace:*'
          }
        });
        expect(
          shrinkwrapFile.getIntegrityForImporter('../../packages/app')?.has('../../packages/library')
        ).toBe(true);
      }
    );

    it('normalizes the root importer of an empty v9 subspace', async () => {
      const shrinkwrapFile: PnpmShrinkwrapFile = await PnpmShrinkwrapFile.loadFromStringAsync(
        "lockfileVersion: '9.0'\nimporters:\n  .: {}\n",
        { subspaceHasNoProjects: true }
      );

      expect(shrinkwrapFile.isWorkspaceCompatible).toBe(true);
      expect(shrinkwrapFile.getImporter('.')).toEqual({ specifiers: {} });
    });
  });

  describe(parsePnpmDependencyKey.name, () => {
    it('Does not support file:// specifiers', () => {
      const parsedSpecifier: DependencySpecifier | undefined = parsePnpmDependencyKey(
        DEPENDENCY_NAME,
        'file:///path/to/file'
      );
      expect(parsedSpecifier).toBeUndefined();
    });

    it('Supports a variety of non-aliased package specifiers', () => {
      function testSpecifiers(specifiers: string[], expectedName: string, expectedVersion: string): void {
        for (const specifier of specifiers) {
          const parsedSpecifier: DependencySpecifier | undefined = parsePnpmDependencyKey(
            expectedName,
            specifier
          );
          expect(parsedSpecifier).toBeDefined();
          expect(parsedSpecifier!.specifierType).toBe(DependencySpecifierType.Version);
          expect(parsedSpecifier!.packageName).toBe(expectedName);
          expect(parsedSpecifier!.versionSpecifier).toBe(expectedVersion);
        }
      }

      // non-scoped, non-prerelease
      testSpecifiers(
        [
          `path.pkgs.visualstudio.com/${DEPENDENCY_NAME}/${VERSION}`,
          `/${DEPENDENCY_NAME}/${VERSION}`,
          `/${DEPENDENCY_NAME}/${VERSION}/peer1@3.5.0+peer2@1.17.7`
        ],
        DEPENDENCY_NAME,
        VERSION
      );

      // scoped, non-prerelease
      testSpecifiers(
        [
          `path.pkgs.visualstudio.com/${SCOPED_DEPENDENCY_NAME}/${VERSION}`,
          `/${SCOPED_DEPENDENCY_NAME}/${VERSION}`,
          `/${SCOPED_DEPENDENCY_NAME}/${VERSION}/peer1@3.5.0+peer2@1.17.7`
        ],
        SCOPED_DEPENDENCY_NAME,
        VERSION
      );

      // non-scoped, prerelease
      testSpecifiers(
        [
          `path.pkgs.visualstudio.com/${DEPENDENCY_NAME}/${PRERELEASE_VERSION}`,
          `/${DEPENDENCY_NAME}/${PRERELEASE_VERSION}`,
          `/${DEPENDENCY_NAME}/${PRERELEASE_VERSION}/peer1@3.5.0+peer2@1.17.7`
        ],
        DEPENDENCY_NAME,
        PRERELEASE_VERSION
      );

      // scoped, prerelease
      testSpecifiers(
        [
          `path.pkgs.visualstudio.com/${SCOPED_DEPENDENCY_NAME}/${PRERELEASE_VERSION}`,
          `/${SCOPED_DEPENDENCY_NAME}/${PRERELEASE_VERSION}`,
          `/${SCOPED_DEPENDENCY_NAME}/${PRERELEASE_VERSION}/peer1@3.5.0+peer2@1.17.7`
        ],
        SCOPED_DEPENDENCY_NAME,
        PRERELEASE_VERSION
      );
    });

    it('Supports aliased package specifiers (v5)', () => {
      const parsedSpecifier: DependencySpecifier | undefined = parsePnpmDependencyKey(
        SCOPED_DEPENDENCY_NAME,
        `/${DEPENDENCY_NAME}/${VERSION}`
      );
      expect(parsedSpecifier).toBeDefined();
      expect(parsedSpecifier!.specifierType).toBe(DependencySpecifierType.Alias);
      expect(parsedSpecifier!.packageName).toBe(SCOPED_DEPENDENCY_NAME);
      expect(parsedSpecifier!.versionSpecifier).toMatchInlineSnapshot(`"npm:${DEPENDENCY_NAME}@${VERSION}"`);
    });

    it('Supports aliased package specifiers (v6)', () => {
      const parsedSpecifier: DependencySpecifier | undefined = parsePnpmDependencyKey(
        SCOPED_DEPENDENCY_NAME,
        `/${DEPENDENCY_NAME}@${VERSION}`
      );
      expect(parsedSpecifier).toBeDefined();
      expect(parsedSpecifier!.specifierType).toBe(DependencySpecifierType.Alias);
      expect(parsedSpecifier!.packageName).toBe(SCOPED_DEPENDENCY_NAME);
      expect(parsedSpecifier!.versionSpecifier).toMatchInlineSnapshot(`"npm:${DEPENDENCY_NAME}@${VERSION}"`);
    });

    it('Supports URL package specifiers', () => {
      const specifiers: string[] = [
        '@github.com/abc/def/188ed64efd5218beda276e02f2277bf3a6b745b2',
        'github.com/abc/def/188ed64efd5218beda276e02f2277bf3a6b745b2',
        'github.com.au/abc/def/188ed64efd5218beda276e02f2277bf3a6b745b2',
        'bitbucket.com/abc/def/188ed64efd5218beda276e02f2277bf3a6b745b2',
        'bitbucket.com+abc/def/188ed64efd5218beda276e02f2277bf3a6b745b2',
        'git@bitbucket.com+abc/def/188ed64efd5218beda276e02f2277bf3a6b745b2',
        'bitbucket.co.in/abc/def/188ed64efd5218beda276e02f2277bf3a6b745b2'
      ];

      for (const specifier of specifiers) {
        const parsedSpecifier: DependencySpecifier | undefined = parsePnpmDependencyKey(
          SCOPED_DEPENDENCY_NAME,
          specifier
        );
        expect(parsedSpecifier).toBeDefined();
        expect(parsedSpecifier!.specifierType).toBe(DependencySpecifierType.Directory);
        expect(parsedSpecifier!.packageName).toBe(SCOPED_DEPENDENCY_NAME);
        expect(parsedSpecifier!.versionSpecifier).toBe(specifier);
      }
    });
  });

  describe(parsePnpm9DependencyKey.name, () => {
    it('Does not support file:// specifiers', () => {
      expect(parsePnpm9DependencyKey(DEPENDENCY_NAME, 'file:///path/to/file')).toBeUndefined();
      expect(parsePnpm9DependencyKey(DEPENDENCY_NAME, 'pad-left@file:///path/to/file')).toBeUndefined();
      expect(parsePnpm9DependencyKey(DEPENDENCY_NAME, 'link:///path/to/file')).toBeUndefined();
    });

    it('Supports a variety of non-aliased package specifiers', () => {
      function testSpecifiers(specifiers: string[], expectedName: string, expectedVersion: string): void {
        for (const specifier of specifiers) {
          const parsedSpecifier: DependencySpecifier | undefined = parsePnpm9DependencyKey(
            expectedName,
            specifier
          );
          expect(parsedSpecifier).toBeDefined();
          expect(parsedSpecifier!.specifierType).toBe(DependencySpecifierType.Version);
          expect(parsedSpecifier!.packageName).toBe(expectedName);
          expect(parsedSpecifier!.versionSpecifier).toBe(expectedVersion);
        }
      }

      // non-scoped, non-prerelease
      testSpecifiers(
        [`${DEPENDENCY_NAME}@${VERSION}`, `${DEPENDENCY_NAME}@${VERSION}(peer@3.5.0+peer2@1.17.7)`],
        DEPENDENCY_NAME,
        VERSION
      );

      // scoped, non-prerelease
      testSpecifiers(
        [
          `${SCOPED_DEPENDENCY_NAME}@${VERSION}`,
          `${SCOPED_DEPENDENCY_NAME}@${VERSION}(peer@3.5.0+peer2@1.17.7)`
        ],
        SCOPED_DEPENDENCY_NAME,
        VERSION
      );

      // non-scoped, prerelease
      testSpecifiers(
        [
          `${DEPENDENCY_NAME}@${PRERELEASE_VERSION}`,
          `${DEPENDENCY_NAME}@${PRERELEASE_VERSION}(peer@3.5.0+peer2@1.17.7)`
        ],
        DEPENDENCY_NAME,
        PRERELEASE_VERSION
      );

      // scoped, prerelease
      testSpecifiers(
        [
          `${SCOPED_DEPENDENCY_NAME}@${PRERELEASE_VERSION}`,
          `${SCOPED_DEPENDENCY_NAME}@${PRERELEASE_VERSION}(peer@3.5.0+peer2@1.17.7)`
        ],
        SCOPED_DEPENDENCY_NAME,
        PRERELEASE_VERSION
      );
    });

    it('Supports aliased package specifiers (v9)', () => {
      const parsedSpecifier: DependencySpecifier | undefined = parsePnpm9DependencyKey(
        SCOPED_DEPENDENCY_NAME,
        `${DEPENDENCY_NAME}@${VERSION}`
      );
      expect(parsedSpecifier).toBeDefined();
      expect(parsedSpecifier!.specifierType).toBe(DependencySpecifierType.Alias);
      expect(parsedSpecifier!.packageName).toBe(SCOPED_DEPENDENCY_NAME);
      expect(parsedSpecifier!.versionSpecifier).toMatchInlineSnapshot(`"npm:${DEPENDENCY_NAME}@${VERSION}"`);
    });

    it('Supports URL package specifiers', () => {
      const specifiers: string[] = [
        'https://github.com/jonschlinkert/pad-left/tarball/2.1.0',
        'https://xxx.xxxx.org/pad-left/-/pad-left-2.1.0.tgz',
        'https://codeload.github.com/jonschlinkert/pad-left/tar.gz/7798d648225aa5d879660a37c408ab4675b65ac7',
        `${SCOPED_DEPENDENCY_NAME}@http://abc.com/jonschlinkert/pad-left/tarball/2.1.0`,
        `${SCOPED_DEPENDENCY_NAME}@https://xxx.xxxx.org/pad-left/-/pad-left-2.1.0.tgz`,
        `${SCOPED_DEPENDENCY_NAME}@https://codeload.github.com/jonschlinkert/pad-left/tar.gz/7798d648225aa5d879660a37c408ab4675b65ac7`
      ];

      for (const specifier of specifiers) {
        const parsedSpecifier: DependencySpecifier | undefined = parsePnpm9DependencyKey(
          SCOPED_DEPENDENCY_NAME,
          specifier
        );
        expect(parsedSpecifier).toBeDefined();
        expect(parsedSpecifier!.specifierType).toBe(DependencySpecifierType.Remote);
        expect(parsedSpecifier!.packageName).toBe(SCOPED_DEPENDENCY_NAME);
        expect(parsedSpecifier!.versionSpecifier).toBe(specifier.replace(`${SCOPED_DEPENDENCY_NAME}@`, ''));
      }
    });
  });

  describe(restoreUntrackedPnpmfileReadPackageHook.name, () => {
    it('restores the field in the workspace lockfile that follows the lockfile of config dependencies', () => {
      // The layout that PNPM 12.30.1 writes for a workspace with a config dependency.
      const lockfile: string = `---
lockfileVersion: '9.0'

importers:

  .:
    configDependencies:
      config-package:
        specifier: 1.0.0
        version: 1.0.0

packages:

  config-package@1.0.0:
    resolution: {integrity: sha512-AAAA}

snapshots:

  config-package@1.0.0: {}

---
lockfileVersion: '9.0'

settings:
  autoInstallPeers: true
  excludeLinksFromLockfile: false

pnpmfileChecksum: sha256-47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU=

untrackedPnpmfileReadPackageHook: true

importers:

  .: {}

  ../a:
    dependencies:
      ms:
        specifier: 2.1.3
        version: 2.1.3
`;
      const withoutField: string = lockfile.replace('untrackedPnpmfileReadPackageHook: true\n\n', '');

      expect(restoreUntrackedPnpmfileReadPackageHook(withoutField, lockfile)).toEqual(lockfile);
    });
  });

  describe('getIntegrityForImporter', () => {
    it('produces different hashes when sub-dependency resolutions change', async () => {
      // This test verifies that changes to sub-dependency resolutions are detected.
      // The issue is that if package A depends on B, and B's resolution of C changes
      // (e.g., from C@1.3 to C@1.2), the integrity hash for A should change.
      // This is important for build orchestrators that rely on shrinkwrap-deps.json
      // to detect changes to resolution and invalidate caches appropriately.

      // Two shrinkwrap files with the same package but different sub-dependency resolutions
      const shrinkwrapContent1: string = `
lockfileVersion: '9.0'
settings:
  autoInstallPeers: true
  excludeLinksFromLockfile: false
importers:
  .:
    dependencies:
      foo:
        specifier: ~1.0.0
        version: 1.0.0
packages:
  foo@1.0.0:
    resolution:
      integrity: sha512-abc123==
    dependencies:
      bar: 1.3.0
  bar@1.3.0:
    resolution:
      integrity: sha512-bar130==
snapshots:
  foo@1.0.0:
    dependencies:
      bar: 1.3.0
  bar@1.3.0: {}
`;

      const shrinkwrapContent2: string = `
lockfileVersion: '9.0'
settings:
  autoInstallPeers: true
  excludeLinksFromLockfile: false
importers:
  .:
    dependencies:
      foo:
        specifier: ~1.0.0
        version: 1.0.0
packages:
  foo@1.0.0:
    resolution:
      integrity: sha512-abc123==
    dependencies:
      bar: 1.2.0
  bar@1.2.0:
    resolution:
      integrity: sha512-bar120==
snapshots:
  foo@1.0.0:
    dependencies:
      bar: 1.2.0
  bar@1.2.0: {}
`;

      const shrinkwrapFile1 = await PnpmShrinkwrapFile.loadFromStringAsync(shrinkwrapContent1, {
        subspaceHasNoProjects: false
      });
      const shrinkwrapFile2 = await PnpmShrinkwrapFile.loadFromStringAsync(shrinkwrapContent2, {
        subspaceHasNoProjects: false
      });

      // Clear cache to ensure fresh computation
      PnpmShrinkwrapFile.clearCache();

      const integrityMap1 = shrinkwrapFile1.getIntegrityForImporter('.');
      const integrityMap2 = shrinkwrapFile2.getIntegrityForImporter('.');

      // Both should have integrity maps
      expect(integrityMap1).toBeDefined();
      expect(integrityMap2).toBeDefined();

      // The integrity for 'foo@1.0.0' should be different because bar's resolution changed
      const fooIntegrity1 = integrityMap1!.get('foo@1.0.0');
      const fooIntegrity2 = integrityMap2!.get('foo@1.0.0');

      expect(fooIntegrity1).toBeDefined();
      expect(fooIntegrity2).toBeDefined();

      // This is the key assertion: the integrity hashes should be different
      // because the sub-dependency (bar) resolved to different versions
      expect(fooIntegrity1).not.toEqual(fooIntegrity2);
    });

    it('includes workspace-local link: dependencies by recursing into their importer entries', async () => {
      // This test verifies that link: (workspace-local) dependencies are no longer filtered out.
      // The shrinkwrap-deps.json for an importer should include hashes from its workspace
      // dependencies' importer sections, all the way down the tree.
      //
      // In a real Rush repo (no subspaces), importer keys start with '../../' and
      // link: paths start with '../'.
      //
      // Topology: project-1 -> (link:) project-2 -> lodash@4.17.21

      const shrinkwrapContent: string = `
lockfileVersion: '9.0'
settings:
  autoInstallPeers: true
  excludeLinksFromLockfile: false
importers:
  .:
    {}
  ../../project-1:
    dependencies:
      project-2:
        specifier: workspace:*
        version: link:../project-2
  ../../project-2:
    dependencies:
      lodash:
        specifier: ^4.17.0
        version: 4.17.21
packages:
  lodash@4.17.21:
    resolution:
      integrity: sha512-lodash==
snapshots:
  lodash@4.17.21: {}
`;

      const shrinkwrapFile = await PnpmShrinkwrapFile.loadFromStringAsync(shrinkwrapContent, {
        subspaceHasNoProjects: false
      });

      PnpmShrinkwrapFile.clearCache();

      const proj1IntegrityMap = shrinkwrapFile.getIntegrityForImporter('../../project-1');

      expect(proj1IntegrityMap).toBeDefined();

      // project-1's integrity map should include project-2's importer entry
      expect(proj1IntegrityMap!.has('../../project-2')).toBe(true);

      // It should also include the transitive external dependency of project-2
      expect(proj1IntegrityMap!.has('lodash@4.17.21')).toBe(true);

      // The integrity map for project-2 itself should also be populated
      const proj2IntegrityMap = shrinkwrapFile.getIntegrityForImporter('../../project-2');
      expect(proj2IntegrityMap).toBeDefined();
      expect(proj2IntegrityMap!.has('../../project-2')).toBe(true);
      expect(proj2IntegrityMap!.has('lodash@4.17.21')).toBe(true);
    });

    it('produces different hashes when a workspace-local dependency changes', async () => {
      // This test verifies that changing the dependencies of a workspace-local package
      // causes the dependent importer's integrity to differ.
      //
      // Topology: project-1 -> (link:) project-2 -> lodash@4.17.x (version differs between cases)

      const buildContent = (lodashVersion: string): string => `
lockfileVersion: '9.0'
settings:
  autoInstallPeers: true
  excludeLinksFromLockfile: false
importers:
  .:
    {}
  ../../project-1:
    dependencies:
      project-2:
        specifier: workspace:*
        version: link:../project-2
  ../../project-2:
    dependencies:
      lodash:
        specifier: ^4.17.0
        version: ${lodashVersion}
packages:
  lodash@${lodashVersion}:
    resolution:
      integrity: sha512-lodash-${lodashVersion}==
snapshots:
  lodash@${lodashVersion}: {}
`;

      const shrinkwrapFile1 = await PnpmShrinkwrapFile.loadFromStringAsync(buildContent('4.17.21'), {
        subspaceHasNoProjects: false
      });
      const shrinkwrapFile2 = await PnpmShrinkwrapFile.loadFromStringAsync(buildContent('4.17.20'), {
        subspaceHasNoProjects: false
      });

      PnpmShrinkwrapFile.clearCache();

      const proj1IntegrityMap1 = shrinkwrapFile1.getIntegrityForImporter('../../project-1');
      const proj1IntegrityMap2 = shrinkwrapFile2.getIntegrityForImporter('../../project-1');

      expect(proj1IntegrityMap1).toBeDefined();
      expect(proj1IntegrityMap2).toBeDefined();

      // The self-hash of project-1 does NOT change because the root importer object itself is
      // identical in both cases (it still references link:../project-2). However, project-2's
      // integrity hash should differ because its lodash dependency resolved to a different version.
      const proj2Integrity1 = proj1IntegrityMap1!.get('../../project-2');
      const proj2Integrity2 = proj1IntegrityMap2!.get('../../project-2');

      expect(proj2Integrity1).toBeDefined();
      expect(proj2Integrity2).toBeDefined();
      expect(proj2Integrity1).not.toEqual(proj2Integrity2);
    });

    it('scenario 1: workspace project 1 -> workspace project 2 -> external dep 1 -> external dep 2', async () => {
      // Tests the full chain: project-1 links to project-2, project-2 depends on ext-a,
      // and ext-a transitively depends on ext-b. All four should appear in project-1's integrity map.

      const shrinkwrapContent: string = `
lockfileVersion: '9.0'
settings:
  autoInstallPeers: true
  excludeLinksFromLockfile: false
importers:
  .:
    {}
  ../../project-1:
    dependencies:
      project-2:
        specifier: workspace:*
        version: link:../project-2
  ../../project-2:
    dependencies:
      ext-a:
        specifier: ^1.0.0
        version: 1.0.0
packages:
  ext-a@1.0.0:
    resolution:
      integrity: sha512-ext-a==
  ext-b@1.0.0:
    resolution:
      integrity: sha512-ext-b==
snapshots:
  ext-a@1.0.0:
    dependencies:
      ext-b: 1.0.0
  ext-b@1.0.0: {}
`;

      const shrinkwrapFile = await PnpmShrinkwrapFile.loadFromStringAsync(shrinkwrapContent, {
        subspaceHasNoProjects: false
      });

      PnpmShrinkwrapFile.clearCache();

      const proj1IntegrityMap = shrinkwrapFile.getIntegrityForImporter('../../project-1');

      expect(proj1IntegrityMap).toBeDefined();
      // project-2's importer entry
      expect(proj1IntegrityMap!.has('../../project-2')).toBe(true);
      // ext-a (direct dep of project-2)
      expect(proj1IntegrityMap!.has('ext-a@1.0.0')).toBe(true);
      // ext-b (transitive dep through ext-a)
      expect(proj1IntegrityMap!.has('ext-b@1.0.0')).toBe(true);
    });

    it('scenario 2: workspace project 1 -> external dep 1 -> (link:) workspace project 2 -> external dep 2', async () => {
      // Tests that when an external package's snapshot has a link: dependency pointing back into
      // the workspace, the linked workspace project's integrity is fully captured.
      //
      // project-1 depends on ext-a (external).
      // ext-a's snapshot has a link: dep that resolves to project-2 (a workspace project).
      // project-2 depends on ext-b (external).
      // All four entries should appear in project-1's integrity map.

      const shrinkwrapContent: string = `
lockfileVersion: '9.0'
settings:
  autoInstallPeers: true
  excludeLinksFromLockfile: false
importers:
  .:
    {}
  ../../project-1:
    dependencies:
      ext-a:
        specifier: ^1.0.0
        version: 1.0.0
  ../../project-2:
    dependencies:
      ext-b:
        specifier: ^2.0.0
        version: 2.0.0
packages:
  ext-a@1.0.0:
    resolution:
      integrity: sha512-ext-a==
  ext-b@2.0.0:
    resolution:
      integrity: sha512-ext-b==
snapshots:
  ext-a@1.0.0:
    dependencies:
      project-2: link:../../project-2
  ext-b@2.0.0: {}
`;

      const shrinkwrapFile = await PnpmShrinkwrapFile.loadFromStringAsync(shrinkwrapContent, {
        subspaceHasNoProjects: false
      });

      PnpmShrinkwrapFile.clearCache();

      const proj1IntegrityMap = shrinkwrapFile.getIntegrityForImporter('../../project-1');

      expect(proj1IntegrityMap).toBeDefined();
      // ext-a (direct external dep of project-1)
      expect(proj1IntegrityMap!.has('ext-a@1.0.0')).toBe(true);
      // project-2 (workspace project, reached via link: in ext-a's snapshot)
      expect(proj1IntegrityMap!.has('../../project-2')).toBe(true);
      // ext-b (external dep of project-2, reached transitively through the link:)
      expect(proj1IntegrityMap!.has('ext-b@2.0.0')).toBe(true);
    });
  });

  describe('Check is workspace project modified', () => {
    afterEach(() => {
      jest.restoreAllMocks();
    });

    it.each([
      ['8.15.9', 'link:../vendor/tool', 'link:../../common/vendor/tool', false],
      ['9.15.9', 'file:../vendor/tool.tgz', 'file:../../common/vendor/tool.tgz', false],
      ['9.15.9', 'file:../vendor/tool.tgz', 'file:../vendor/tool.tgz', true],
      ['9.15.9', 'link:../../apps/foo/child', 'link:child', false],
      ['9.15.9', 'file:/vendor/tool.tgz', 'file:/vendor/tool.tgz', false],
      ['10.34.9', 'file:~/vendor/tool.tgz', 'file:../../common/temp/~/vendor/tool.tgz', false],
      ['11.27.0', 'link:~/vendor/tool', 'link:../../common/temp/~/vendor/tool', false],
      ['11.27.0', 'link:~/vendor/tool', 'link:~/vendor/tool', true],
      ['11.27.1', 'link:~/vendor/tool', 'link:~/vendor/tool', false],
      ['11.27.1', 'link:~/vendor/tool', 'link:../../common/temp/~/vendor/tool', true],
      ['11.27.1', 'file:~\\vendor\\tool.tgz', 'file:~\\vendor\\tool.tgz', false],
      ['12.8.0', 'file:~/vendor/tool.tgz', 'file:~/vendor/tool.tgz', false],
      ['12.8.0', 'link:~/vendor/tool', 'link:~/vendor/tool', false],
      ['12.8.0', 'file:~\\vendor\\tool.tgz', 'file:~/vendor/tool.tgz', false],
      ['12.24.0', 'link:~\\vendor\\tool', 'link:~/vendor/tool', false]
    ] as const)(
      'checks PNPM %s override %s against importer specifier %s',
      async (pnpmVersion, override, specifier, modified) => {
        const project: RushConfigurationProject = getMockRushProject();
        jest.replaceProperty(project.rushConfiguration, 'packageManagerToolVersion', pnpmVersion);
        const subspace: Subspace = project.rushConfiguration.defaultSubspace;
        const lockfile: PnpmShrinkwrapFile = await PnpmShrinkwrapFile.loadFromStringAsync(
          `
lockfileVersion: '${pnpmVersion.startsWith('8.') ? '6.0' : '9.0'}'
overrides:
  typescript: '${override}'
importers:
  ../../apps/foo:
    dependencies:
      tslib: { specifier: '~2.3.1', version: 2.3.1 }
    devDependencies:
      typescript: { specifier: '${specifier}', version: '${specifier}' }
`,
          { subspaceHasNoProjects: false }
        );
        await expect(lockfile.isWorkspaceProjectModifiedAsync(project, subspace, undefined)).resolves.toBe(
          modified
        );
      }
    );

    it.each(['../vendor/tool.tgz', '~/vendor/tool.tgz'])(
      'checks PNPM 8 file:%s against the absolute native target',
      async (relativeTarget) => {
        const project: RushConfigurationProject = getMockRushProject();
        jest.replaceProperty(project.rushConfiguration, 'packageManagerToolVersion', '8.15.9');
        const subspace: Subspace = project.rushConfiguration.defaultSubspace;
        const target: string = path.resolve(subspace.getSubspaceTempFolderPath(), relativeTarget);
        const lockfile: PnpmShrinkwrapFile = await PnpmShrinkwrapFile.loadFromStringAsync(
          `
lockfileVersion: '6.0'
overrides:
  typescript: file:${relativeTarget}
importers:
  ../../apps/foo:
    dependencies:
      tslib: { specifier: '~2.3.1', version: 2.3.1 }
    devDependencies:
      typescript: { specifier: ${JSON.stringify(`file:${target}`)}, version: 'file:${relativeTarget}' }
`,
          { subspaceHasNoProjects: false }
        );
        await expect(lockfile.isWorkspaceProjectModifiedAsync(project, subspace, undefined)).resolves.toBe(
          false
        );
      }
    );

    describe('pnpm lockfile major version 5', () => {
      it('can detect not modified', async () => {
        const project = getMockRushProject();
        const pnpmShrinkwrapFile = await getPnpmShrinkwrapFileFromFile(
          `${__dirname}/yamlFiles/pnpm-lock-v5/not-modified.yaml`,
          project.rushConfiguration.defaultSubspace
        );
        await expect(
          pnpmShrinkwrapFile.isWorkspaceProjectModifiedAsync(
            project,
            project.rushConfiguration.defaultSubspace,
            undefined
          )
        ).resolves.toBe(false);
      });

      it('can detect modified', async () => {
        const project = getMockRushProject();
        const pnpmShrinkwrapFile = await getPnpmShrinkwrapFileFromFile(
          `${__dirname}/yamlFiles/pnpm-lock-v5/modified.yaml`,
          project.rushConfiguration.defaultSubspace
        );
        await expect(
          pnpmShrinkwrapFile.isWorkspaceProjectModifiedAsync(
            project,
            project.rushConfiguration.defaultSubspace,
            undefined
          )
        ).resolves.toBe(true);
      });

      it('can detect overrides', async () => {
        const project = getMockRushProject();
        const pnpmShrinkwrapFile = await getPnpmShrinkwrapFileFromFile(
          `${__dirname}/yamlFiles/pnpm-lock-v5/overrides-not-modified.yaml`,
          project.rushConfiguration.defaultSubspace
        );
        await expect(
          pnpmShrinkwrapFile.isWorkspaceProjectModifiedAsync(
            project,
            project.rushConfiguration.defaultSubspace,
            undefined
          )
        ).resolves.toBe(false);
      });
    });

    describe('pnpm lockfile major version 6', () => {
      it('can detect not modified', async () => {
        const project = getMockRushProject();
        const pnpmShrinkwrapFile = await getPnpmShrinkwrapFileFromFile(
          `${__dirname}/yamlFiles/pnpm-lock-v6/not-modified.yaml`,
          project.rushConfiguration.defaultSubspace
        );
        await expect(
          pnpmShrinkwrapFile.isWorkspaceProjectModifiedAsync(
            project,
            project.rushConfiguration.defaultSubspace,
            undefined
          )
        ).resolves.toBe(false);
      });

      it('can detect modified', async () => {
        const project = getMockRushProject();
        const pnpmShrinkwrapFile = await getPnpmShrinkwrapFileFromFile(
          `${__dirname}/yamlFiles/pnpm-lock-v6/modified.yaml`,
          project.rushConfiguration.defaultSubspace
        );
        await expect(
          pnpmShrinkwrapFile.isWorkspaceProjectModifiedAsync(
            project,
            project.rushConfiguration.defaultSubspace,
            undefined
          )
        ).resolves.toBe(true);
      });

      it('can detect overrides', async () => {
        const project = getMockRushProject();
        const pnpmShrinkwrapFile = await getPnpmShrinkwrapFileFromFile(
          `${__dirname}/yamlFiles/pnpm-lock-v6/overrides-not-modified.yaml`,
          project.rushConfiguration.defaultSubspace
        );
        await expect(
          pnpmShrinkwrapFile.isWorkspaceProjectModifiedAsync(
            project,
            project.rushConfiguration.defaultSubspace,
            undefined
          )
        ).resolves.toBe(false);
      });

      it('can handle the inconsistent version of a package declared in dependencies and devDependencies', async () => {
        const project = getMockRushProject2();
        const pnpmShrinkwrapFile = await getPnpmShrinkwrapFileFromFile(
          `${__dirname}/yamlFiles/pnpm-lock-v6/inconsistent-dep-devDep.yaml`,
          project.rushConfiguration.defaultSubspace
        );
        await expect(
          pnpmShrinkwrapFile.isWorkspaceProjectModifiedAsync(
            project,
            project.rushConfiguration.defaultSubspace,
            undefined
          )
        ).resolves.toBe(false);
      });
    });

    describe('pnpm lockfile major version 9', () => {
      it('can detect not modified', async () => {
        const project = getMockRushProject();
        const pnpmShrinkwrapFile = await getPnpmShrinkwrapFileFromFile(
          `${__dirname}/yamlFiles/pnpm-lock-v9/not-modified.yaml`,
          project.rushConfiguration.defaultSubspace
        );
        await expect(
          pnpmShrinkwrapFile.isWorkspaceProjectModifiedAsync(
            project,
            project.rushConfiguration.defaultSubspace,
            undefined
          )
        ).resolves.toBe(false);
      });

      it('can detect modified', async () => {
        const project = getMockRushProject();
        const pnpmShrinkwrapFile = await getPnpmShrinkwrapFileFromFile(
          `${__dirname}/yamlFiles/pnpm-lock-v9/modified.yaml`,
          project.rushConfiguration.defaultSubspace
        );
        await expect(
          pnpmShrinkwrapFile.isWorkspaceProjectModifiedAsync(
            project,
            project.rushConfiguration.defaultSubspace,
            undefined
          )
        ).resolves.toBe(true);
      });

      it('can detect overrides', async () => {
        const project = getMockRushProject();
        const pnpmShrinkwrapFile = await getPnpmShrinkwrapFileFromFile(
          `${__dirname}/yamlFiles/pnpm-lock-v9/overrides-not-modified.yaml`,
          project.rushConfiguration.defaultSubspace
        );
        await expect(
          pnpmShrinkwrapFile.isWorkspaceProjectModifiedAsync(
            project,
            project.rushConfiguration.defaultSubspace,
            undefined
          )
        ).resolves.toBe(false);
      });

      it('can handle the inconsistent version of a package declared in dependencies and devDependencies', async () => {
        const project = getMockRushProject2();
        const pnpmShrinkwrapFile = await getPnpmShrinkwrapFileFromFile(
          `${__dirname}/yamlFiles/pnpm-lock-v9/inconsistent-dep-devDep.yaml`,
          project.rushConfiguration.defaultSubspace
        );
        await expect(
          pnpmShrinkwrapFile.isWorkspaceProjectModifiedAsync(
            project,
            project.rushConfiguration.defaultSubspace,
            undefined
          )
        ).resolves.toBe(false);
      });

      it('can detect not modified when dependencies reference catalogs', async () => {
        // preferredVersions must not cause the pnpmfile to rewrite the "catalog:" specifiers
        const project = getMockRushProjectWithCatalogs();
        const pnpmShrinkwrapFile = await getPnpmShrinkwrapFileFromFile(
          `${__dirname}/yamlFiles/pnpm-lock-v9/catalogs-not-modified.yaml`,
          project.rushConfiguration.defaultSubspace
        );
        await expect(
          pnpmShrinkwrapFile.isWorkspaceProjectModifiedAsync(
            project,
            project.rushConfiguration.defaultSubspace,
            undefined
          )
        ).resolves.toBe(false);
      });

      it('can detect a devDependency that is still listed under dependencies in the importer', async () => {
        // Regression: moving a dep from dependencies to devDependencies should be detected as modified.
        const project = getMockRushProject();
        const pnpmShrinkwrapFile = await getPnpmShrinkwrapFileFromFile(
          `${__dirname}/yamlFiles/pnpm-lock-v9/stale-dev-in-dependencies.yaml`,
          project.rushConfiguration.defaultSubspace
        );
        await expect(
          pnpmShrinkwrapFile.isWorkspaceProjectModifiedAsync(
            project,
            project.rushConfiguration.defaultSubspace,
            undefined
          )
        ).resolves.toBe(true);
      });

      it('sha1 integrity can be handled when disallowInsecureSha1', async () => {
        const project = getMockRushProject();
        const pnpmShrinkwrapFile = await getPnpmShrinkwrapFileFromFile(
          `${__dirname}/yamlFiles/pnpm-lock-v9/sha1-integrity.yaml`,
          project.rushConfiguration.defaultSubspace
        );

        const defaultSubspace = project.rushConfiguration.defaultSubspace;

        const mockPnpmOptions = PnpmOptionsConfiguration.loadFromJsonFileOrThrow(
          `${__dirname}/jsonFiles/pnpm-config-disallow-sha1.json`,
          defaultSubspace.getSubspaceTempFolderPath()
        );

        jest.spyOn(defaultSubspace, 'getPnpmOptions').mockReturnValue(mockPnpmOptions);

        const spyTerminalWrite = jest.fn();
        const terminal = new Terminal({
          eolCharacter: '\n',
          supportsColor: false,
          write: spyTerminalWrite
        });

        expect(() =>
          pnpmShrinkwrapFile.validateShrinkwrapAfterUpdate(
            project.rushConfiguration,
            project.rushConfiguration.defaultSubspace,
            terminal
          )
        ).not.toThrow();
        expect(spyTerminalWrite).not.toHaveBeenCalled();
      });

      it('sha1 integrity can be handled when disallowInsecureSha1', async () => {
        const project = getMockRushProject();
        const pnpmShrinkwrapFile = await getPnpmShrinkwrapFileFromFile(
          `${__dirname}/yamlFiles/pnpm-lock-v9/sha1-integrity-non-exempted-package.yaml`,
          project.rushConfiguration.defaultSubspace
        );

        const defaultSubspace = project.rushConfiguration.defaultSubspace;

        const mockPnpmOptions = PnpmOptionsConfiguration.loadFromJsonFileOrThrow(
          `${__dirname}/jsonFiles/pnpm-config-disallow-sha1.json`,
          defaultSubspace.getSubspaceTempFolderPath()
        );

        jest.spyOn(defaultSubspace, 'getPnpmOptions').mockReturnValue(mockPnpmOptions);

        const terminalProvider: StringBufferTerminalProvider = new StringBufferTerminalProvider();
        const terminal = new Terminal(terminalProvider);

        expect(() =>
          pnpmShrinkwrapFile.validateShrinkwrapAfterUpdate(
            project.rushConfiguration,
            project.rushConfiguration.defaultSubspace,
            terminal
          )
        ).toThrow(AlreadyReportedError);
        expect(terminalProvider.getAllOutputAsChunks({ asLines: true })).toMatchSnapshot();
      });
    });
  });
});

async function getPnpmShrinkwrapFileFromFile(
  filepath: string,
  subspace: Subspace
): Promise<PnpmShrinkwrapFile> {
  const pnpmShrinkwrapFile = await PnpmShrinkwrapFile.loadFromFileAsync(filepath, {
    subspaceHasNoProjects: subspace.getProjects().length === 0
  });
  if (!pnpmShrinkwrapFile) {
    throw new Error(`Get PnpmShrinkwrapFileFromFile failed from ${filepath}`);
  }
  return pnpmShrinkwrapFile;
}

function getMockRushProject(): RushConfigurationProject {
  const rushFilename: string = `${__dirname}/repo/rush.json`;
  const rushConfiguration = RushConfiguration.loadFromConfigurationFile(rushFilename);
  const project = rushConfiguration.projectsByName.get('foo');
  if (!project) {
    throw new Error(`Can not get project "foo"`);
  }
  return project;
}

function getMockRushProject2(): RushConfigurationProject {
  const rushFilename: string = `${__dirname}/repo/rush2.json`;
  const rushConfiguration = RushConfiguration.loadFromConfigurationFile(rushFilename);
  const project = rushConfiguration.projectsByName.get('bar');
  if (!project) {
    throw new Error(`Can not get project "bar"`);
  }
  return project;
}

function getMockRushProjectWithCatalogs(): RushConfigurationProject {
  const rushFilename: string = `${__dirname}/repoWithCatalogs/rush.json`;
  const rushConfiguration = RushConfiguration.loadFromConfigurationFile(rushFilename);
  const project = rushConfiguration.projectsByName.get('app-a');
  if (!project) {
    throw new Error(`Can not get project "app-a"`);
  }
  return project;
}
