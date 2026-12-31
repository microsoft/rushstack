// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import { realpathSync } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { type DependencySpecifier, DependencySpecifierType } from '../../DependencySpecifier';
import { PnpmShrinkwrapFile, parsePnpm9DependencyKey, parsePnpmDependencyKey } from '../PnpmShrinkwrapFile';
import { RushConfiguration } from '../../../api/RushConfiguration';
import type { RushConfigurationProject } from '../../../api/RushConfigurationProject';
import type { Subspace } from '../../../api/Subspace';
import { StringBufferTerminalProvider, Terminal } from '@rushstack/terminal';
import { PnpmOptionsConfiguration } from '../PnpmOptionsConfiguration';
import { AlreadyReportedError } from '@rushstack/node-core-library';
import * as npmrcUtilities from '../../../utilities/npmrcUtilities';

const DEPENDENCY_NAME: string = 'dependency_name';
const SCOPED_DEPENDENCY_NAME: string = '@scope/dependency_name';
const VERSION: string = '1.4.0';
const PRERELEASE_VERSION: string = '1.4.0-prerelease.0';

describe(PnpmShrinkwrapFile.name, () => {
  describe('PNPM 12 configuration dependencies', () => {
    const environment: string = `---
lockfileVersion: '9.0'
importers:
  .:
    configDependencies:
      shared-config: {specifier: 1.0.0, version: 1.0.0}
packages:
  shared-config@1.0.0: {resolution: {integrity: sha512-config}}
  ms@2.1.2: {resolution: {integrity: sha512-transitive}}
snapshots:
  shared-config@1.0.0: {dependencies: {ms: 2.1.2}}
  ms@2.1.2: {}
`;
    const workspace: string = `---
lockfileVersion: '9.0'
settings:
  excludeLinksFromLockfile: true
importers:
  .: {}
  ../../apps/app: {dependencies: {ms: {specifier: ^2.1.0, version: 2.1.2}}}
packages:
  ms@2.1.2: {resolution: {integrity: sha512-ms}}
snapshots:
  ms@2.1.2: {}
`;
    const load = (text: string): Promise<PnpmShrinkwrapFile> =>
      PnpmShrinkwrapFile.loadFromStringAsync(text, { subspaceHasNoProjects: false });
    const bomCrlf: string = '\uFEFF' + (environment + workspace).replace(/\n/g, '\r\n');
    const changedConfig: string = environment.replace('sha512-config', 'sha512-other') + workspace;

    it('uses only the workspace document for importers, settings and package resolution', async () => {
      const lockfile: PnpmShrinkwrapFile = await load(bomCrlf);
      expect(lockfile.isWorkspaceCompatible).toBe(true);
      expect(lockfile.getImporter('.')).toEqual({ specifiers: {} });
      expect(lockfile.getImporter('../../apps/app')).toEqual({
        dependencies: { ms: '2.1.2' },
        specifiers: { ms: '^2.1.0' }
      });
      expect(lockfile.getEffectiveLinkExclusion(undefined)).toBe(true);
      expect([...lockfile.packages.keys()]).toEqual(['ms@2.1.2']);
      expect(lockfile.packages.get('ms@2.1.2')?.resolution.integrity).toBe('sha512-ms');
      expect(lockfile.getShrinkwrapHash()).toBe((await load(environment + workspace)).getShrinkwrapHash());
    });

    it('includes configuration packages in the policy hash even when omitting importers', async () => {
      const lockfile: PnpmShrinkwrapFile = await load(environment + workspace);
      const changed: PnpmShrinkwrapFile = await load(changedConfig);
      const options = { omitImportersFromPreventManualShrinkwrapChanges: true };
      expect(lockfile.getShrinkwrapHash()).not.toBe(changed.getShrinkwrapHash());
      expect(lockfile.getShrinkwrapHash(options)).not.toBe(changed.getShrinkwrapHash(options));
      expect(lockfile.getShrinkwrapHash(options)).not.toBe(
        (await load(workspace)).getShrinkwrapHash(options)
      );
    });

    it('includes the configuration document in importer fingerprints', async () => {
      const importer: string = '../../apps/app';
      const fingerprint = async (text: string): Promise<Map<string, string> | undefined> =>
        (await load(text)).getIntegrityForImporter(importer);
      const withConfig = await fingerprint(environment + workspace);
      expect(await fingerprint(bomCrlf)).toEqual(withConfig);
      expect(await fingerprint(changedConfig)).not.toEqual(withConfig);
      // A single-document lockfile keeps its existing fingerprint.
      const withoutConfig = await fingerprint(workspace);
      expect(withoutConfig?.has('configDependencies')).toBe(false);
      expect(new Map([...withConfig!].filter(([key]) => key !== 'configDependencies'))).toEqual(
        withoutConfig
      );
    });

    it('checks configuration package integrity even for a package also present in the workspace', async () => {
      const { rushConfiguration } = getMockRushProject();
      const subspace: Subspace = rushConfiguration.defaultSubspace;
      const options = PnpmOptionsConfiguration.loadFromJsonFileOrThrow(
        `${__dirname}/jsonFiles/pnpm-config-disallow-sha1.json`,
        subspace.getSubspaceTempFolderPath()
      );
      jest.spyOn(subspace, 'getPnpmOptions').mockReturnValue(options);
      const terminal = new Terminal(new StringBufferTerminalProvider());
      const lockfile = await load(environment.replace('sha512-transitive', 'sha1-ms') + workspace);
      expect(() => lockfile.validateShrinkwrapAfterUpdate(rushConfiguration, subspace, terminal)).toThrow(
        AlreadyReportedError
      );
    });

    it('rejects unrelated, incomplete or extra documents', async () => {
      await expect(load(workspace + workspace)).rejects.toThrow();
      await expect(load(environment + environment)).rejects.toThrow();
      await expect(load(environment + '---\n')).rejects.toThrow();
      await expect(load(environment + workspace + workspace)).rejects.toThrow();
    });
  });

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
      ['7.33.7', 'ms', '^2.1.0', { 'ms@2': '2.1.2' }, '2.1.2', '^2.1.0'],
      ['7.33.7', 'ms', '^2.1.0', { 'ms@~2.1.0': '2.1.2' }, '^2.1.0', '2.1.2'],
      ['8.14.0', 'ms', '^2.1.0', { 'ms@~2.1.0': '2.1.2' }, '2.1.2', '^2.1.0'],
      ['8.14.0', 'ms', '^2.1.0', { '@scope/app>ms': '2.1.2' }, '2.1.2', '^2.1.0'],
      ['9.15.9', 'ms', '^2.1.0', { 'ms@^2.0.0': '2.1.2' }, '2.1.2', '^2.1.0'],
      ['10.27.0', 'ms', '^2.1.0', { 'ms@>2.0.0': '2.1.2' }, '2.1.2', '^2.1.0'],
      ['12.24.0', '@sc/ms', '^2.1.0', { '@scope/app@>=1>@sc/ms@>=2': '2.1.2' }, '2.1.2', '^2.1.0'],
      ['12.24.0', 'ms', '^2.1.0', { 'other>ms': '2.1.2' }, '^2.1.0', '2.1.2'],
      ['12.24.0', 'ms', '^2.1.0', { '@scope/app@2>ms': '2.1.2' }, '^2.1.0', '2.1.2'],
      ['12.24.0', 'ms', '^2.1.0', { '@scope/app>ms@3': '2.1.2' }, '^2.1.0', '2.1.2'],
      ['12.24.0', 'ms', 'latest', { 'ms@*': '2.1.2' }, 'latest', '2.1.2'],
      ['12.24.0', 'ms', 'latest', { 'ms@latest': '2.1.2' }, '2.1.2', 'latest'],
      ['10.27.0', 'ms', 'latest', { 'ms@latest ': '2.1.2' }, 'latest', '2.1.2'],
      ['11.28.0', 'ms', 'latest', { 'ms@latest ': '2.1.2' }, '2.1.2', 'latest'],
      ['12.6.0', 'ms', 'latest', { '@scope/app>ms@latest ': '2.1.2' }, 'latest', '2.1.2'],
      ['12.7.0', 'ms', 'latest', { '@scope/app> ms@latest ': '2.1.2' }, '2.1.2', 'latest'],
      ['12.16.0', 'ms', '2.1.2', { '@scope/*>ms@2.1.2': '2.1.3', 'ms@2': '2.1.1' }, '2.1.1', '2.1.3'],
      ['12.17.0', 'ms', '2.1.2', { '@scope/*>ms@2.1.2': '2.1.3', 'ms@2': '2.1.1' }, '2.1.3', '2.1.1'],
      ['12.24.0', 'ms', '2.1.1', { '@scope/*>ms@2.1.2': '2.1.3', 'ms@2': '2.1.1' }, '2.1.1', '2.1.3'],
      ['12.24.0', 'ms', '2.1.2', { '@scope/*@2>ms': '2.1.3', 'ms@2': '2.1.1' }, '2.1.1', '2.1.3'],
      ['12.24.0', 'ms', '2.1.2', { '@scope/*>ms@2': '2.1.1', '@scope/app>m*': '2.1.3' }, '2.1.3', '2.1.1'],
      ['12.24.0', 'ms', '2.1.2', { '@scope/*>m*@2': '2.1.3', ms: '2.1.1' }, '2.1.3', '2.1.1'],
      ['12.24.0', 'ms', '2.1.2', { 'm*@2.1.2': '2.1.3', ms: '2.1.1' }, '2.1.1', '2.1.3'],
      ['12.24.0', 'ms', '2.1.2', { 'm*@2': '2.1.1', '*s@2': '2.1.3' }, '2.1.1', '2.1.3'],
      ['12.24.0', '@sc/ms', '2.1.2', { '*ms@2': '2.1.1', '@sc/m*@2.1.2': '2.1.3' }, '2.1.3', '2.1.1'],
      ['11.29.0', 'ms', '^2.1.0', { 'ms@2:prod': '2.1.2' }, '^2.1.0', '2.1.2'],
      ['12.17.0', 'ms', '^2.1.0', { 'ms@2:prod': '2.1.2' }, '2.1.2', '^2.1.0'],
      ['12.24.0', 'ms', '^2.1.0', { 'ms@~2.1': '2.1.1', 'ms:prod': '2.1.2' }, '2.1.2', '2.1.1'],
      ['12.24.0', 'ms', '^2.1.0', { 'm*:prod': '2.1.2', 'ms@2': '2.1.1' }, '2.1.1', '2.1.2'],
      ['12.24.0', 'ms', '^2.1.0', { 'ms:prod': '2.1.2', '@scope/*>m*': '2.1.1' }, '2.1.1', '2.1.2'],
      ['12.24.0', 'pkgax', '2.1.2', { 'pkg.x*': '2.1.3' }, '2.1.2', '2.1.3'],
      ['11.29.0', 'eslint', 'catalog:tools', { 'es*nt@9': '9.37.0' }, 'catalog:tools', '9.37.0'],
      ['12.24.0', 'eslint', 'catalog:tools', { 'es*l*nt@9': '9.37.0' }, '9.37.0', 'catalog:tools'],
      ['12.24.0', 'ms', '^3.0.0', { 'ms@': '2.1.2' }, '^3.0.0', '2.1.2'],
      ['12.24.0', 'ms', '^2.0.0', { 'ms@': '2.1.1', ' ms@ ': '3.0.0' }, '^2.0.0', '2.1.1'],
      ['12.24.0', 'ms', '^2.0.0', { ' ms@ ': '3.0.0', 'ms@': '2.1.1' }, '2.1.1', '^2.0.0'],
      ['12.24.0', 'ms', '^2.1.0', { 'ms@2': '2.1.1', '@scope/app>ms': '2.1.2' }, '2.1.2', '2.1.1'],
      ['12.24.0', 'ms', '^2.1.0', { 'ms@2': '2.1.1', 'other>ms': '2.1.2' }, '2.1.1', '2.1.2'],
      ['12.24.0', 'ms', '^2.1.0', { '@scope/app>ms': '2.1.1', '@scope/app@1>ms': '2.1.2' }, '2.1.2', '2.1.1'],
      [
        '12.24.0',
        'ms',
        '^2.1.0',
        { 'ms@2': 'link:../vendor/ms' },
        'link:../../common/vendor/ms',
        'link:../vendor/ms'
      ],
      ['10.27.0', 'ms', '^2.1.0', { 'ms@2': '2.1.2', ms: '2.1.1' }, '2.1.1', '2.1.2'],
      ['11.29.0', 'ms', '^2.1.0', { 'ms@2': '2.1.2', ms: '2.1.1' }, '2.1.2', '2.1.1'],
      ['12.20.0', 'ms', '^2.1.0', { 'ms@2': '2.1.1', 'ms@~2.1': '2.1.2' }, '2.1.1', '2.1.2'],
      ['12.24.0', 'ms', '^2.1.0', { 'ms@2': '2.1.1', 'ms@~2.1': '2.1.2' }, '2.1.2', '2.1.1'],
      ['12.24.0', 'ms', '^2.1.0', { 'ms@>=2.1': '2.1.1', 'ms@<2.2': '2.1.2' }, '2.1.1', '2.1.2'],
      // PNPM 11.28.13 and 12.22 coalesce union branches before comparing ranges, in either declaration order.
      [
        '11.29.0',
        'ms',
        '^2.1.0',
        { 'ms@^1.0.0 || ^2.0.0': '2.1.1', 'ms@>=1.5.0 <2.5.0': '2.1.2' },
        '2.1.2',
        '2.1.1'
      ],
      [
        '12.24.0',
        'ms',
        '^2.1.0',
        { 'ms@^1.0.0 || ^2.0.0': '2.1.1', 'ms@>=1.5.0 <2.5.0': '2.1.2' },
        '2.1.2',
        '2.1.1'
      ],
      [
        '12.24.0',
        'ms',
        '^2.1.0',
        { 'ms@>=1.5.0 <2.5.0': '2.1.2', 'ms@^1.0.0 || ^2.0.0': '2.1.1' },
        '2.1.2',
        '2.1.1'
      ],
      ['12.24.0', 'typescript', 'catalog:', { 'typescript@5': '5.8.3' }, '5.8.3', 'catalog:'],
      ['12.24.0', 'typescript', 'catalog:', { 'typescript@4': '4.9.5' }, 'catalog:', '4.9.5'],
      ['11.29.0', 'eslint', 'catalog:tools', { 'eslint@9': '9.37.0' }, '9.37.0', 'catalog:tools'],
      ['10.27.0', 'eslint', 'catalog:tools', { 'eslint@9': '9.37.0' }, 'catalog:tools', '9.37.0']
    ] as const)(
      'checks PNPM %s %s@%s with overrides %j',
      async (pnpmVersion, name, version, overrides, expected, stale) => {
        const project = getMockRushProjectWithCatalogs();
        jest.replaceProperty(project.rushConfiguration, 'packageManagerToolVersion', pnpmVersion);
        jest.spyOn(project.packageJsonEditor, 'saveToObject').mockReturnValue({
          name: '@scope/app',
          version: '1.0.0',
          dependencies: { [name]: version }
        });
        const lockfileVersion = pnpmVersion.startsWith('7.')
          ? '5.4'
          : pnpmVersion.startsWith('8.')
            ? '6.0'
            : '9.0';
        for (const specifier of [expected, stale]) {
          // PNPM always records a link: resolution for a link: specifier.
          const resolved = specifier.startsWith('link:') ? specifier : '2.1.2';
          const importer =
            lockfileVersion === '5.4'
              ? { specifiers: { [name]: specifier }, dependencies: { [name]: resolved } }
              : { dependencies: { [name]: { specifier, version: resolved } } };
          const lockfile = await PnpmShrinkwrapFile.loadFromStringAsync(
            JSON.stringify({ lockfileVersion, overrides, importers: { '../../apps/app-a': importer } }),
            { subspaceHasNoProjects: false }
          );
          await expect(
            lockfile.isWorkspaceProjectModifiedAsync(project, project.subspace, undefined)
          ).resolves.toBe(specifier === stale);
        }
      }
    );
    const groupOverrides = { 'ms@^2:prod': '2.1.2', 'ms@2:optional': '2.1.1', 'ms:peer': '2.1.0' };
    it.each([
      ['12.24.0', 'dependencies', groupOverrides, '2.1.2'],
      ['12.24.0', 'devDependencies', groupOverrides, '^2.1.0'],
      ['12.24.0', 'optionalDependencies', groupOverrides, '2.1.1'],
      ['12.24.0', 'peerDependencies', groupOverrides, undefined],
      ['9.15.9', 'devDependencies', { 'app-a>ms@2': '-' }, undefined],
      ['11.29.0', 'optionalDependencies', { 'app-a>ms@2': '-' }, undefined],
      ['12.24.0', 'optionalDependencies', { 'app-*>m*@2:optional': '-' }, undefined],
      ['12.24.0', 'dependencies', { 'ms:prod': '-' }, undefined],
      ['12.24.0', 'peerDependencies', { 'ms:peer': '-' }, undefined]
    ] as const)('checks PNPM %s %s with %j', async (pnpmVersion, field, overrides, expected) => {
      const project = getMockRushProjectWithCatalogs();
      jest.replaceProperty(project.rushConfiguration, 'packageManagerToolVersion', pnpmVersion);
      const otherField = field === 'devDependencies' ? 'dependencies' : 'devDependencies';
      jest.spyOn(project.packageJsonEditor, 'saveToObject').mockReturnValue({
        name: 'app-a',
        version: '1.0.0',
        [field]: { ms: '^2.1.0' },
        [otherField]: { other: '1.0.0' }
      });
      const importerField = field === 'peerDependencies' ? 'dependencies' : field;
      const modified = async (specifier: string | undefined, other: string): Promise<boolean> => {
        const importer = {
          [otherField]: { other: { specifier: other, version: other } },
          ...(specifier && { [importerField]: { ms: { specifier, version: '2.1.3' } } })
        };
        const lockfile = await PnpmShrinkwrapFile.loadFromStringAsync(
          JSON.stringify({ lockfileVersion: '9.0', overrides, importers: { '../../apps/app-a': importer } }),
          { subspaceHasNoProjects: false }
        );
        return await lockfile.isWorkspaceProjectModifiedAsync(project, project.subspace, undefined);
      };
      await expect(modified(expected, '1.0.0')).resolves.toBe(false);
      await expect(modified(expected, '2.0.0')).resolves.toBe(true);
      // A surviving peer may be auto-installed in dependencies or omitted.
      const autoInstalledPeer = field === 'peerDependencies' && overrides === groupOverrides;
      await expect(modified(autoInstalledPeer ? '2.1.0' : '2.1.3', '1.0.0')).resolves.toBe(
        !autoInstalledPeer
      );
    });

    it.each([
      ['optionalDependencies', { 'ms:prod': '-' }, 'optionalDependencies', 'devDependencies'],
      ['optionalDependencies', { 'ms:optional': '-' }, 'devDependencies', 'optionalDependencies'],
      ['dependencies', { 'ms:prod': '-' }, 'devDependencies', 'dependencies'],
      ['peerDependencies', { 'ms:peer': '-' }, 'devDependencies', 'dependencies'],
      ['peerDependencies', { 'ms@2.1.3': '-' }, 'dependencies', 'devDependencies']
    ] as const)('checks %s alongside a dev dependency with %j', async (field, overrides, expected, stale) => {
      const project = getMockRushProjectWithCatalogs();
      jest.replaceProperty(project.rushConfiguration, 'packageManagerToolVersion', '12.24.0');
      jest.spyOn(project.packageJsonEditor, 'saveToObject').mockReturnValue({
        name: 'app-a',
        version: '1.0.0',
        [field]: { ms: '2.1.1' },
        devDependencies: { ms: '2.1.3' }
      });
      for (const importerField of [expected, stale]) {
        const specifier = importerField === 'devDependencies' ? '2.1.3' : '2.1.1';
        const importer = { [importerField]: { ms: { specifier, version: specifier } } };
        const lockfile = await PnpmShrinkwrapFile.loadFromStringAsync(
          JSON.stringify({ lockfileVersion: '9.0', overrides, importers: { '../../apps/app-a': importer } }),
          { subspaceHasNoProjects: false }
        );
        await expect(
          lockfile.isWorkspaceProjectModifiedAsync(project, project.subspace, undefined)
        ).resolves.toBe(importerField === stale);
      }
    });

    it.each([
      ['10.1.0', 'npm:ms@2.1.1', false],
      ['10.2.0', 'npm:ms@2.1.1', true],
      ['10.12.1', 'npm:ms@2.1.1', true],
      ['10.27.0', 'npm:ms@2.1.1', true],
      ['10.27.0', '^2.1.0', false],
      ['10.27.0', 'workspace:*', false],
      ['11.29.0', 'npm:ms@2.1.1', true],
      ['12.16.0', 'npm:ms@2.1.1', true],
      ['12.17.0', 'npm:ms@2.1.1', false]
    ] as const)(
      'checks PNPM %s peer override %s after removing a dev dependency',
      async (pnpmVersion, override, promoted) => {
        const project = getMockRushProjectWithCatalogs();
        jest.replaceProperty(project.rushConfiguration, 'packageManagerToolVersion', pnpmVersion);
        jest.spyOn(project.packageJsonEditor, 'saveToObject').mockReturnValue({
          name: 'app-a',
          version: '1.0.0',
          peerDependencies: { ms: '2.1.1' },
          devDependencies: { ms: '2.1.3' }
        });
        const overrides = { 'ms@2.1.3': '-', 'ms@2.1.1': override };
        const modified = async (specifier?: string): Promise<boolean> => {
          const importer = specifier ? { dependencies: { ms: { specifier, version: '2.1.1' } } } : {};
          const lockfile = await PnpmShrinkwrapFile.loadFromStringAsync(
            JSON.stringify({
              lockfileVersion: '9.0',
              overrides,
              importers: { '../../apps/app-a': importer }
            }),
            { subspaceHasNoProjects: false }
          );
          return await lockfile.isWorkspaceProjectModifiedAsync(project, project.subspace, undefined);
        };
        await expect(modified()).resolves.toBe(promoted);
        if (promoted) {
          await expect(modified(override)).resolves.toBe(false);
          await expect(modified('2.1.1')).resolves.toBe(true);
        }
      }
    );

    const omitted = {};
    const dev = { devDependencies: { ms: { specifier: '2.1.3', version: '2.1.3' } } };
    const auto = { dependencies: { ms: { specifier: '2.1.1', version: '2.1.1' } } };
    const link = 'link:../../common/vendor/ms';
    const retained = { dependencies: { ms: { specifier: link, version: link } } };
    const devLink = { devDependencies: retained.dependencies };
    async function isLinkModifiedAsync(
      project: RushConfigurationProject,
      importer: Record<string, Record<string, { specifier: string; version: string }>>,
      settings?: { autoInstallPeers?: boolean; excludeLinksFromLockfile?: boolean },
      overrides?: Record<string, string>
    ): Promise<boolean> {
      const importers = { '../../apps/app-a': importer };
      const lockfile = await PnpmShrinkwrapFile.loadFromStringAsync(
        JSON.stringify({ lockfileVersion: '9.0', settings, overrides, importers }),
        { subspaceHasNoProjects: false }
      );
      return await lockfile.isWorkspaceProjectModifiedAsync(project, project.subspace, undefined);
    }

    it.each([
      ['11.29.0', /Unable to resolve an environment variable/],
      ['12.24.0', /requires a boolean/]
    ] as const)(
      'rejects a missing optional boolean for an effective PNPM %s link',
      async (pnpmVersion, error) => {
        const project = getMockRushProjectWithCatalogs();
        jest.replaceProperty(project.rushConfiguration, 'packageManagerToolVersion', pnpmVersion);
        jest.replaceProperty(process, 'env', { ...process.env });
        delete process.env.MISSING_LINK_SETTING;
        mockLinkExclusion(project.subspace, '${MISSING_LINK_SETTING?}');
        jest.spyOn(project.packageJsonEditor, 'saveToObject').mockReturnValue({
          name: 'app-a',
          version: '1.0.0',
          dependencies: { ms: link }
        });
        const lockfile = await PnpmShrinkwrapFile.loadFromStringAsync(
          JSON.stringify({ lockfileVersion: '9.0', importers: { '../../apps/app-a': retained } }),
          { subspaceHasNoProjects: false }
        );
        await expect(
          lockfile.isWorkspaceProjectModifiedAsync(project, project.subspace, undefined)
        ).rejects.toThrow(error);
      }
    );

    it.each([
      ['10.27.0', 'direct', false],
      ['11.27.1', 'direct', false],
      ['11.28.0', 'direct', true],
      ['11.29.0', 'overlap', true],
      ['11.29.0', 'promoted', true]
    ] as const)(
      'checks the resolved target of a retained PNPM %s %s link',
      async (pnpmVersion, kind, checksTarget) => {
        const project = getMockRushProjectWithCatalogs();
        jest.replaceProperty(project.rushConfiguration, 'packageManagerToolVersion', pnpmVersion);
        mockLinkExclusion(project.subspace, true);
        const promoted = kind === 'promoted';
        jest.spyOn(project.packageJsonEditor, 'saveToObject').mockReturnValue({
          name: 'app-a',
          version: '1.0.0',
          ...(promoted ? { peerDependencies: { ms: '2.1.1' } } : { dependencies: { ms: 'link:../new' } }),
          ...(kind === 'overlap' && { devDependencies: { ms: '2.1.3' } })
        });
        for (const version of ['link:../old', 'link:../old/../new', undefined]) {
          const importer = version ? { dependencies: { ms: { specifier: 'link:../old', version } } } : {};
          const lockfile = await PnpmShrinkwrapFile.loadFromStringAsync(
            JSON.stringify({
              lockfileVersion: '9.0',
              settings: { excludeLinksFromLockfile: true },
              overrides: promoted ? { ms: 'link:../../apps/new' } : {},
              importers: { '../../apps/app-a': importer }
            }),
            { subspaceHasNoProjects: false }
          );
          await expect(
            lockfile.isWorkspaceProjectModifiedAsync(project, project.subspace, undefined)
          ).resolves.toBe(checksTarget && version === 'link:../old');
        }
      }
    );

    it.each([
      ['10.27.0', false],
      ['11.29.0', true],
      ['12.14.0', false],
      ['12.15.0', true]
    ] as const)(
      'preserves the direct link specifier separately from the PNPM %s resolution',
      async (pnpmVersion, checksTarget) => {
        const project = getMockRushProjectWithCatalogs();
        jest.replaceProperty(project.rushConfiguration, 'packageManagerToolVersion', pnpmVersion);
        const manifest = { name: 'app-a', version: '1.0.0', dependencies: { ms: 'link:..\\ms' } };
        jest.spyOn(project.packageJsonEditor, 'saveToObject').mockReturnValue(manifest);
        const isModifiedAsync = (specifier: string, version: string): Promise<boolean> =>
          isLinkModifiedAsync(project, { dependencies: { ms: { specifier, version } } });
        for (const [declared, resolved] of [
          ['link:..\\ms', 'link:../ms'],
          ['link:./~/vendor/ms', 'link:~/vendor/ms'],
          ['link:/./vendor/ms', 'link:vendor/ms'],
          ['link:///../ms', 'link:../ms'],
          ['link:/.vendor/ms', 'link:.vendor/ms']
        ] as const) {
          manifest.dependencies.ms = declared;
          await expect(isModifiedAsync(declared, resolved)).resolves.toBe(false);
          await expect(isModifiedAsync(resolved, resolved)).resolves.toBe(true);
          await expect(isModifiedAsync(declared, 'link:../old')).resolves.toBe(checksTarget);
          await expect(isModifiedAsync(declared, '2.1.1')).resolves.toBe(true);
        }
        // The update preference doesn't make the registry resolution current.
        jest.replaceProperty(project.rushConfiguration.experimentsConfiguration, 'configuration', {
          usePnpmPreferFrozenLockfileForRushUpdate: true
        });
        await expect(isModifiedAsync(manifest.dependencies.ms, '2.1.1')).resolves.toBe(true);
      }
    );

    function mockCatalogLink(
      subspace: Subspace,
      excludeLinksFromLockfile: boolean,
      target: string = 'link:../vendor/ms'
    ): void {
      const options = PnpmOptionsConfiguration.loadFromJsonObject(
        {
          useWorkspaces: true,
          globalCatalogs: { default: { ms: target } },
          pnpmWorkspaceSettings: { excludeLinksFromLockfile }
        },
        subspace.getSubspaceTempFolderPath()
      );
      jest.spyOn(subspace, 'getPnpmOptions').mockReturnValue(options);
    }

    it.each([
      ['9.15.9', 'link:../new', {}, 'link:../new', false],
      ['9.15.9', '2.1.1', { ms: 'link:../vendor/ms' }, link, false],
      ['11.29.0', 'link:../new', {}, 'link:../new', true],
      ['12.24.0', 'link:../new', {}, 'link:../new', true],
      ['12.24.0', 'link:../new', { 'ms:peer': 'link:../vendor/ms' }, 'link:../new', true],
      ['12.24.0', 'catalog:', {}, link, true]
    ] as const)(
      'validates a PNPM %s auto-installed peer %s with overrides %j',
      async (pnpmVersion, peer, overrides, expected, checksTarget) => {
        const project = getMockRushProjectWithCatalogs();
        jest.replaceProperty(project.rushConfiguration, 'packageManagerToolVersion', pnpmVersion);
        jest.replaceProperty(project.rushConfiguration.pnpmOptions, 'autoInstallPeers', true);
        mockCatalogLink(project.subspace, false);
        jest.spyOn(project.packageJsonEditor, 'saveToObject').mockReturnValue({
          name: 'app-a',
          version: '1.0.0',
          peerDependencies: { ms: peer }
        });
        const settings = { autoInstallPeers: true };
        const modified = (specifier: string, version: string): Promise<boolean> =>
          isLinkModifiedAsync(project, { dependencies: { ms: { specifier, version } } }, settings, overrides);
        const specifier = peer === 'catalog:' ? peer : expected;
        await expect(modified(specifier, expected)).resolves.toBe(false);
        await expect(isLinkModifiedAsync(project, omitted, settings, overrides)).resolves.toBe(true);
        await expect(modified('link:../old', expected)).resolves.toBe(true);
        await expect(modified(specifier, 'link:../old')).resolves.toBe(checksTarget);
        await expect(modified(specifier, '2.1.1')).resolves.toBe(true);
      }
    );

    it('reads PNPM 9 autoInstallPeers from .npmrc or else the lockfile', async () => {
      const project = getMockRushProjectWithCatalogs();
      jest.replaceProperty(project.rushConfiguration, 'packageManagerToolVersion', '9.15.9');
      const isSetInNpmrc = jest.spyOn(npmrcUtilities, 'isVariableSetInNpmrcFile');
      const manifest = { name: 'app-a', version: '1.0.0', peerDependencies: { ms: link } };
      jest.spyOn(project.packageJsonEditor, 'saveToObject').mockReturnValue(manifest);
      const importers = { '../../apps/app-a': retained };
      const settings = { autoInstallPeers: true };
      const text = JSON.stringify({ lockfileVersion: '9.0', settings, importers });
      const lockfile = await PnpmShrinkwrapFile.loadFromStringAsync(text, { subspaceHasNoProjects: false });
      for (const npmrc of [false, true]) {
        isSetInNpmrc.mockReturnValue(npmrc);
        const result = lockfile.isWorkspaceProjectModifiedAsync(project, project.subspace, undefined);
        await expect(result).resolves.toBe(!npmrc);
      }
    });

    it.each([
      [false, false, undefined, omitted],
      [true, false, undefined, retained],
      [true, true, undefined, omitted],
      [true, false, '2.1.3', dev],
      [true, false, link, devLink],
      [true, true, link, omitted],
      [true, false, '^3', retained]
    ] as const)(
      'checks an omitted or dev-supplied peer link with auto=%s, exclusion=%s, dev=%s',
      async (autoInstallPeers, excludeLinksFromLockfile, provider, expected) => {
        const project = getMockRushProjectWithCatalogs();
        jest.replaceProperty(project.rushConfiguration, 'packageManagerToolVersion', '12.24.0');
        jest.replaceProperty(project.rushConfiguration.pnpmOptions, 'autoInstallPeers', autoInstallPeers);
        mockLinkExclusion(project.subspace, excludeLinksFromLockfile);
        jest.spyOn(project.packageJsonEditor, 'saveToObject').mockReturnValue({
          name: 'app-a',
          version: '1.0.0',
          peerDependencies: { ms: link },
          ...(provider && { devDependencies: { ms: provider } })
        });
        const settings = { autoInstallPeers, excludeLinksFromLockfile };
        for (const importer of [omitted, auto, retained, dev, devLink]) {
          const modified = isLinkModifiedAsync(project, importer, settings, { 'ms@3': '-' });
          await expect(modified).resolves.toBe(importer !== expected);
        }
      }
    );

    const catalogLinkModifiedAsync = async (
      pnpmVersion: string,
      excludeLinksFromLockfile: boolean,
      entry: { specifier: string; version: string } | undefined,
      target?: string
    ): Promise<boolean> => {
      const project = getMockRushProjectWithCatalogs();
      jest.replaceProperty(project.rushConfiguration, 'packageManagerToolVersion', pnpmVersion);
      mockCatalogLink(project.subspace, excludeLinksFromLockfile, target);
      jest.spyOn(project.packageJsonEditor, 'saveToObject').mockReturnValue({
        name: 'app-a',
        version: '1.0.0',
        dependencies: { ms: 'catalog:' }
      });
      const lockfile = await PnpmShrinkwrapFile.loadFromStringAsync(
        JSON.stringify({
          lockfileVersion: '9.0',
          settings: { excludeLinksFromLockfile },
          importers: { '../../apps/app-a': entry ? { dependencies: { ms: entry } } : {} }
        }),
        { subspaceHasNoProjects: false }
      );
      return await lockfile.isWorkspaceProjectModifiedAsync(project, project.subspace, undefined);
    };

    it.each([
      ['12.6.0', 'link:../vendor/ms', false],
      ['12.14.0', 'link:../vendor/ms', false],
      ['12.15.0', 'link:../vendor/ms', true],
      ['12.24.0', 'link:../vendor/ms', true],
      ['12.24.0', 'link:/../vendor/ms', true]
    ] as const)(
      'checks the resolution of a PNPM %s catalog entry %s',
      async (pnpmVersion, target, checksTarget) => {
        // PNPM resolves both spellings from the workspace root, common/temp.
        for (const [entry, modified] of [
          [{ specifier: 'catalog:', version: link }, false],
          [{ specifier: 'catalog:', version: 'link:../../common/other' }, checksTarget],
          [{ specifier: 'catalog:', version: '2.1.1' }, true],
          [{ specifier: link, version: link }, true],
          [undefined, true]
        ] as const) {
          await expect(catalogLinkModifiedAsync(pnpmVersion, false, entry, target)).resolves.toBe(modified);
        }
      }
    );

    it.each([
      ['12.5.1', false],
      ['12.22.0', false],
      ['12.23.0', true],
      ['12.24.0', true]
    ] as const)('applies PNPM %s link exclusion to a catalog link: %s', async (pnpmVersion, excluded) => {
      await expect(catalogLinkModifiedAsync(pnpmVersion, true, undefined)).resolves.toBe(!excluded);
      await expect(
        catalogLinkModifiedAsync(pnpmVersion, true, { specifier: 'catalog:', version: link })
      ).resolves.toBe(excluded);
    });

    it.each(['true', 'false'])(
      'keeps the interpolated PNPM 10 exclusion value "%s" distinct from a boolean',
      async (value) => {
        const project = getMockRushProjectWithCatalogs();
        jest.replaceProperty(project.rushConfiguration, 'packageManagerToolVersion', '10.27.0');
        jest.spyOn(project.packageJsonEditor, 'saveToObject').mockReturnValue({
          name: 'app-a',
          version: '1.0.0',
          dependencies: { ms: link }
        });
        const lockfile = await PnpmShrinkwrapFile.loadFromStringAsync(
          JSON.stringify({
            lockfileVersion: '9.0',
            settings: { excludeLinksFromLockfile: value },
            importers: { '../../apps/app-a': {} }
          }),
          { subspaceHasNoProjects: false }
        );
        mockLinkExclusion(project.subspace, value);
        await expect(
          lockfile.isWorkspaceProjectModifiedAsync(project, project.subspace, undefined)
        ).resolves.toBe(false);
        mockLinkExclusion(project.subspace, true);
        await expect(
          lockfile.isWorkspaceProjectModifiedAsync(project, project.subspace, undefined)
        ).resolves.toBe(true);
      }
    );

    it.each(['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies'] as const)(
      'accepts PNPM 10 retained and omitted links in %s with .npmrc exclusion',
      async (field) => {
        const project = getMockRushProjectWithCatalogs();
        jest.replaceProperty(project.rushConfiguration, 'packageManagerToolVersion', '10.27.0');
        const promoted = field === 'peerDependencies';
        jest.spyOn(project.packageJsonEditor, 'saveToObject').mockReturnValue({
          name: 'app-a',
          version: '1.0.0',
          [field]: { ms: promoted ? '2.1.1' : link }
        });
        const importerField = promoted ? 'dependencies' : field;
        const modified = async (
          entry: { specifier: string; version: string } | undefined,
          linkExclusion?: boolean
        ): Promise<boolean> => {
          const importer = entry ? { [importerField]: { ms: entry } } : {};
          const lockfile = await PnpmShrinkwrapFile.loadFromStringAsync(
            JSON.stringify({
              lockfileVersion: '9.0',
              settings: { excludeLinksFromLockfile: true },
              overrides: promoted ? { ms: 'link:../vendor/ms' } : {},
              importers: { '../../apps/app-a': importer }
            }),
            { subspaceHasNoProjects: false }
          );
          if (linkExclusion !== undefined) {
            mockLinkExclusion(project.subspace, linkExclusion);
          }
          return await lockfile.isWorkspaceProjectModifiedAsync(project, project.subspace, undefined);
        };
        await expect(modified(undefined)).resolves.toBe(false);
        await expect(modified(undefined, true)).resolves.toBe(false);
        await expect(modified(retained.dependencies.ms, true)).resolves.toBe(false);
        await expect(modified({ specifier: link, version: '2.1.1' }, true)).resolves.toBe(true);
        await expect(modified({ specifier: '2.1.1', version: link }, true)).resolves.toBe(true);
        await expect(modified(undefined, false)).resolves.toBe(true);
        await expect(modified(retained.dependencies.ms, false)).resolves.toBe(true);
      }
    );

    it.each([
      ['10.27.0', false, true, omitted],
      ['11.29.0', false, false, omitted],
      ['11.29.0', true, false, omitted],
      ['11.29.0', false, true, omitted],
      ['12.15.0', false, false, omitted],
      ['12.15.0', true, false, auto],
      ['12.15.0', false, true, dev],
      ['12.24.0', false, true, dev]
    ] as const)(
      'checks excluded PNPM %s peer link with autoInstallPeers=%s and dev dependency=%s',
      async (pnpmVersion, autoInstallPeers, hasDev, expected) => {
        const project = getMockRushProjectWithCatalogs();
        jest.replaceProperty(project.rushConfiguration, 'packageManagerToolVersion', pnpmVersion);
        const settings = { excludeLinksFromLockfile: true, autoInstallPeers };
        mockLinkExclusion(project.subspace, true);
        jest.replaceProperty(project.rushConfiguration.pnpmOptions, 'autoInstallPeers', autoInstallPeers);
        jest.spyOn(project.packageJsonEditor, 'saveToObject').mockReturnValue({
          name: 'app-a',
          version: '1.0.0',
          peerDependencies: { ms: '2.1.1' },
          ...(hasDev && { devDependencies: { ms: '2.1.3' } })
        });
        const overrides = { 'ms@2.1.1': 'link:../vendor/ms' };
        for (const importer of [omitted, dev, auto, retained]) {
          await expect(isLinkModifiedAsync(project, importer, settings, overrides)).resolves.toBe(
            importer !== expected && !(importer === retained && !pnpmVersion.startsWith('12.'))
          );
        }
      }
    );

    const isWindows = process.platform === 'win32';
    const driveTarget = isWindows ? 'C:\\vendor\\ms' : '../../common/temp/C:/vendor/ms';
    it.each([
      ['link:../vendor/ms', false, 'link:../../common/vendor/ms'],
      ['file:../vendor/ms', true, 'file:../../common/vendor/ms'],
      ['../vendor/ms', false, '../../common/vendor/ms'],
      ['C:\\vendor\\ms', false, 'C:\\vendor\\ms'],
      ['link:C:\\vendor\\ms', false, `link:${driveTarget}`],
      ['file:C:\\vendor\\ms', false, `file:${driveTarget}`],
      ['link:\\vendor\\ms', false, isWindows ? 'link:\\vendor\\ms' : 'link:../../common/temp/vendor/ms']
    ] as const)(
      'checks promoted peer path %s with excludeLinksFromLockfile=%s',
      async (override, excludeLinksFromLockfile, expected) => {
        const project = getMockRushProjectWithCatalogs();
        jest.replaceProperty(project.rushConfiguration, 'packageManagerToolVersion', '11.29.0');
        mockLinkExclusion(project.subspace, excludeLinksFromLockfile);
        jest.spyOn(project.packageJsonEditor, 'saveToObject').mockReturnValue({
          name: 'app-a',
          version: '1.0.0',
          peerDependencies: { ms: '2.1.1' }
        });
        const stale = override === expected ? override.replace(/\\/g, '/') : override;
        for (const specifier of [expected, stale, undefined]) {
          const importer = specifier ? { dependencies: { ms: { specifier, version: expected } } } : {};
          const lockfile = await PnpmShrinkwrapFile.loadFromStringAsync(
            JSON.stringify({
              lockfileVersion: '9.0',
              settings: { excludeLinksFromLockfile },
              overrides: { ms: override },
              importers: { '../../apps/app-a': importer }
            }),
            { subspaceHasNoProjects: false }
          );
          await expect(
            lockfile.isWorkspaceProjectModifiedAsync(project, project.subspace, undefined)
          ).resolves.toBe(specifier !== expected);
        }
      }
    );

    const repo = realpathSync.native(path.join(__dirname, 'repo')).replace(/\\/g, '/');
    const rootedRepo = repo.replace(/^[a-z]:/i, '');
    const absolute = `link:${repo}/vendor/tool`;
    const rooted = `link:${rootedRepo}/vendor/tool`;
    const relative = 'link:../../vendor/tool';
    const lowerDrive = repo.replace(/^[A-Z]:/, (drive) => drive.toLowerCase());
    const mixedCase = repo.replace(/repo$/, 'REPO');
    const physicalRepo = `${repo}-real`;
    const physicalTarget = `link:${physicalRepo}/vendor/tool`;
    const networkShare = '\\\\server\\share\\mount';
    const networkRepo = path.join(networkShare, rootedRepo);
    const networkMixedCase = networkRepo.replace(/repo$/, 'REPO');
    it.each([
      ['11.29.0', physicalRepo, physicalTarget, relative, false],
      ['12.24.0', physicalRepo, physicalTarget, relative, false],
      ['12.24.0', physicalRepo, absolute, relative, true],
      ...(isWindows
        ? ([
            ['11.29.0', networkRepo, absolute, relative, true],
            ['12.18.0', networkRepo, absolute, absolute, false],
            ['12.18.0', networkRepo, absolute, relative, true],
            ['12.19.0', networkRepo, absolute, relative, false],
            ['12.24.0', networkRepo, rooted, relative, false],
            ['12.24.0', networkRepo, absolute, 'link:../../vendor/other', true],
            ['12.19.0', networkMixedCase, `link:${mixedCase}/vendor/tool`, relative, false],
            ['12.19.0', networkMixedCase, absolute, relative, true],
            ['12.24.0', `${networkRepo}-real`, physicalTarget, relative, false],
            ['12.24.0', `${networkRepo}-real`, absolute, relative, true],
            ['12.24.0', `${networkShare}-other\\repo`, absolute, relative, false],
            ['12.24.0', 'Z:\\physical', 'link:Z:/physical/vendor/tool', relative, false]
          ] as const)
        : [])
    ] as const)(
      'checks PNPM %s workspace resolving to %s, override %s and reference %s',
      async (pnpmVersion, physicalRoot, specifier, version, modified) => {
        const project = getMockRushProjectWithCatalogs();
        jest.replaceProperty(project.rushConfiguration, 'packageManagerToolVersion', pnpmVersion);
        jest.replaceProperty(project, 'projectFolder', path.join(repo, 'apps', 'app-a'));
        const workspaceRoot = path.join(repo, 'common', 'config');
        jest.spyOn(project.subspace, 'getSubspaceTempFolderPath').mockReturnValue(workspaceRoot);
        jest.spyOn(project.packageJsonEditor, 'saveToObject').mockReturnValue({
          name: 'app-a',
          version: '1.0.0',
          dependencies: { ms: '^2.1.0' }
        });
        jest
          .spyOn(realpathSync, 'native')
          .mockImplementation((folder) =>
            folder === path.parse(workspaceRoot).root
              ? `${networkShare.toUpperCase()}\\`
              : path.join(physicalRoot, 'common', 'config')
          );
        const lockfile = await PnpmShrinkwrapFile.loadFromStringAsync(
          JSON.stringify({
            lockfileVersion: '9.0',
            overrides: { ms: specifier },
            importers: { '../../apps/app-a': { dependencies: { ms: { specifier, version } } } }
          }),
          { subspaceHasNoProjects: false }
        );
        await expect(
          lockfile.isWorkspaceProjectModifiedAsync(project, project.subspace, undefined)
        ).resolves.toBe(modified);
      }
    );

    it.each(['9.15.9', '11.29.0', '12.8.0', '12.24.0'])(
      'rebases a relative PNPM %s override from the physical workspace root',
      async (pnpmVersion) => {
        const project = getMockRushProjectWithCatalogs();
        jest.replaceProperty(project.rushConfiguration, 'packageManagerToolVersion', pnpmVersion);
        jest.replaceProperty(project, 'projectFolder', path.join(repo, 'apps', 'app-a'));
        const workspaceRoot = path.join(repo, 'common', 'config');
        jest.spyOn(project.subspace, 'getSubspaceTempFolderPath').mockReturnValue(workspaceRoot);
        jest.spyOn(realpathSync, 'native').mockReturnValue(path.join(repo, 'external', 'config'));
        jest.spyOn(project.packageJsonEditor, 'saveToObject').mockReturnValue({
          name: 'app-a',
          version: '1.0.0',
          dependencies: { ms: '^2.1.0' }
        });
        for (const [specifier, modified] of [
          ['link:../../external/vendor/ms', false],
          ['link:../../common/vendor/ms', true]
        ] as const) {
          const lockfile = await PnpmShrinkwrapFile.loadFromStringAsync(
            JSON.stringify({
              lockfileVersion: '9.0',
              overrides: { ms: 'link:../vendor/ms' },
              importers: { '../../apps/app-a': { dependencies: { ms: { specifier, version: specifier } } } }
            }),
            { subspaceHasNoProjects: false }
          );
          await expect(
            lockfile.isWorkspaceProjectModifiedAsync(project, project.subspace, undefined)
          ).resolves.toBe(modified);
        }
      }
    );

    it.each(['11.29.0', '12.15.0', '12.24.0'])(
      'expands a PNPM %s "~/" link target with the home directory from pnpm-config.json',
      async (pnpmVersion) => {
        const project = getMockRushProjectWithCatalogs();
        jest.replaceProperty(project.rushConfiguration, 'packageManagerToolVersion', pnpmVersion);
        const projectFolder = path.join(repo, 'apps', 'app-a');
        jest.replaceProperty(project, 'projectFolder', projectFolder);
        jest
          .spyOn(project.subspace, 'getSubspaceTempFolderPath')
          .mockReturnValue(path.join(repo, 'common', 'config'));
        const pnpmHome = path.join(repo, 'pnpm-home');
        jest.replaceProperty(project.rushConfiguration.pnpmOptions, 'environmentVariables', {
          [isWindows ? 'UserProfile' : 'HOME']: { value: pnpmHome, override: true }
        });
        jest.spyOn(project.packageJsonEditor, 'saveToObject').mockReturnValue({
          name: 'app-a',
          version: '1.0.0',
          dependencies: { ms: '^2.1.0' }
        });
        const relativeTarget = (home: string): string =>
          path.relative(projectFolder, path.join(home, 'vendor', 'ms')).replace(/\\/g, '/');
        for (const [target, modified] of [
          [relativeTarget(pnpmHome), false],
          [relativeTarget(os.homedir()), true],
          ['~/vendor/ms', true],
          ['./~/vendor/ms', true]
        ] as const) {
          const specifier = 'link:~/vendor/ms';
          const importer = { dependencies: { ms: { specifier, version: `link:${target}` } } };
          await expect(isLinkModifiedAsync(project, importer, undefined, { ms: specifier })).resolves.toBe(
            modified
          );
        }
      }
    );

    const homeLink = `link:${os.homedir().replace(/\\/g, '/')}`;
    it.each([
      ...(isWindows
        ? ([
            ['11.29.0', absolute, absolute, false, relative, lowerDrive],
            ['12.5.1', rooted, relative, false, relative, mixedCase],
            ['12.5.1', rooted, 'link:../../../repo/vendor/tool', true, relative, mixedCase],
            ['12.24.0', absolute, absolute, false, relative, lowerDrive],
            ['12.24.0', absolute, absolute, false, relative, mixedCase],
            ['12.24.0', absolute, absolute, true, 'link:../../Vendor/tool', lowerDrive]
          ] as const)
        : []),
      ['8.15.9', 'link:../vendor/tool', 'link:../../common/vendor/tool', false],
      ['8.15.9', 'link:/vendor/tool', 'link:../../common/temp/vendor/tool', false],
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
      ['10.27.0', 'file:C:\\vendor\\tool', 'file:C:\\vendor\\tool', !isWindows],
      ['10.27.0', 'file:C:\\vendor\\tool', 'file:../../common/temp/C:/vendor/tool', isWindows],
      ['11.29.0', 'link:C:/vendor/tool', 'link:C:/vendor/tool', !isWindows],
      ['11.29.0', 'link:C:/vendor/tool', 'link:../../common/temp/C:/vendor/tool', isWindows],
      ['11.29.0', 'link:C:/vendor/tool', 'link:C:/vendor/tool', true, 'link:c:/vendor/tool'],
      ['11.29.0', 'link:/./vendor/tool', 'link:/./vendor/tool', false, 'link:vendor/tool'],
      ['11.27.0', '\\vendor\\tool', '\\vendor\\tool', false],
      ['11.27.1', '\\vendor\\tool', '/vendor/tool', !isWindows],
      ['11.29.0', '\\\\srv\\share\\tool', '//srv/share/tool', !isWindows],
      ['11.29.0', '\\\\srv\\share\\tool', '\\\\srv\\share\\tool', isWindows],
      ['12.0.0', 'link:./vendor/./tool', 'link:../../common/temp/vendor/tool', false],
      ['12.4.0', 'file:../vendor/tool', 'file:../../common/temp/../vendor/tool', false],
      ['12.5.1', 'link:../vendor/tool', 'link:../../common/temp/../vendor/tool', false],
      ['12.5.1', 'link:../vendor/tool', 'link:../../common/vendor/tool', true],
      ['12.5.1', 'link:~/vendor/tool', 'link:../../common/temp/~/vendor/tool', false],
      [
        '12.4.0',
        'link:C:\\vendor\\tool',
        isWindows ? 'link:C:/vendor/tool' : 'link:../../common/temp/C:\\vendor\\tool',
        false
      ],
      ['12.4.0', 'link:\\vendor\\tool', 'link:../../common/temp/\\vendor\\tool', isWindows],
      ['12.4.0', `file:${rootedRepo}/vendor/tool/`, 'file:../../vendor/tool', !isWindows],
      ['12.5.1', `link:${rootedRepo}/./x/../tool`, 'link:../../x/../tool', !isWindows],
      ['12.5.1', `link:${rootedRepo}/APPS/tool`, 'link:../../APPS/tool', !isWindows],
      ['12.5.1', `link:${rootedRepo}/APPS/tool`, 'link:../tool', true],
      ['12.5.0', '\\vendor\\tool', '\\vendor\\tool', false],
      ['12.6.0', '\\vendor\\tool', '/vendor/tool', false],
      ['12.6.0', 'link:../vendor/tool', 'link:../../common/vendor/tool', false],
      ['12.6.0', 'link:/../vendor/tool', 'link:../../common/vendor/tool', false],
      ['12.24.0', 'link:/./vendor/tool', 'link:../../common/temp/vendor/tool', false],
      ['12.24.0', 'link:/./vendor/tool', 'link:/vendor/tool', true],
      ['12.24.0', 'file:/../vendor/tool', 'file:../../common/vendor/tool', false],
      ['12.6.0', 'link:../vendor/tool', 'link:../../common/temp/../vendor/tool', true],
      ['12.6.0', 'file:..\\vendor\\tool', 'file:../../common/vendor/tool', false],
      ['12.6.0', 'link:../../apps/foo', 'link:.', false],
      ['12.6.0', 'link:/abs/tool/', 'link:/abs/tool', false],
      ['12.6.0', 'link:/abs/tool/', 'link:/abs/tool/', true],
      ['12.6.0', 'link:/', 'link:/', false],
      ['12.6.0', 'link:C:/', isWindows ? 'link:C:/' : 'link:C:', false],
      ['12.6.0', 'link:~/vendor/tool/', 'link:~/vendor/tool', false],
      ['12.22.0', 'link:~/', 'link:~', false],
      ['12.22.0', 'link:~//tool', 'link:~/tool', false, `${homeLink}/tool`],
      ['12.22.0', 'link:~//tool', 'link:/tool', true],
      ['12.23.0', 'link:~/', 'link:~/', false, homeLink],
      ['12.23.0', 'link:~/../tool/', 'link:~/../tool', false, `${homeLink}/../tool`],
      ['12.23.0', 'link:~//tool', 'link:~/tool', true],
      ['12.23.0', 'link:~//tool', 'link:/tool', false],
      ['12.23.0', 'link:~//', 'link:/', false],
      ['12.23.0', 'file:~//x/../tool/', 'file:/tool', false],
      ['12.24.0', 'link:~\\\\tool', 'link:/tool', false],
      ['12.24.0', 'link:~///tool/', 'link:/tool', false],
      ['12.22.0', 'link:~/C:/tool', 'link:~/C:/tool', false, 'link:C:/tool'],
      ['12.23.0', 'link:~/C:/tool', isWindows ? 'link:C:/tool' : 'link:~/C:/tool', false, 'link:C:/tool'],
      ['12.23.0', 'link:~/C:/tool', isWindows ? 'link:C:/tool' : 'link:~/C:/tool', true, 'link:~/C:/tool'],
      ['12.24.0', 'file:~\\vendor\\tool\\', 'file:~/vendor/tool', false],
      ['12.24.0', 'link:~/vendor/tool/', 'link:~/vendor/tool/', true],
      ['12.24.0', 'link:..\\vendor\\tool', 'link:../../common/vendor/tool', false],
      ['12.24.0', 'link:.\\vendor\\tool', 'link:../../common/temp/vendor/tool', false],
      ['12.24.0', '..\\vendor\\tool', '../../common/vendor/tool', false],
      ['12.15.0', 'C:\\vendor\\tool', 'C:\\vendor\\tool', false],
      ['12.15.0', 'link:C:\\vendor\\tool', 'link:C:/vendor/tool', false],
      ['12.15.0', 'link:c:/vendor/tool', 'link:c:/vendor/tool', !isWindows, 'link:C:/vendor/tool'],
      ['12.24.0', 'link:C:/vendor/tool', 'link:C:/vendor/tool', !isWindows, 'link:c:/vendor/tool'],
      ['12.24.0', 'link:C:/vendor/tool', 'link:C:/vendor/tool', true, 'link:D:/vendor/tool'],
      ['12.15.0', 'file:C:\\vendor\\tool', 'file:C:/vendor/tool', false],
      ['11.27.0', '../vendor/tool', '../vendor/tool', false],
      ['11.27.1', '../vendor/tool', '../../common/vendor/tool', false],
      ['12.5.0', '../vendor/tool', '../vendor/tool', false],
      ['12.6.0', '../vendor/tool', '../../common/vendor/tool', false],
      ['12.6.0', '../../apps/foo/sub/tool', './sub/tool', false],
      ['12.6.0', '../../apps/foo/sub/tool', 'sub/tool', true],
      ['12.6.0', '../../apps/foo', '.', false],
      ['12.8.0', 'file:~/vendor/tool.tgz', 'file:~/vendor/tool.tgz', false],
      ['12.8.0', 'link:~/vendor/tool', 'link:~/vendor/tool', false],
      ['12.8.0', 'file:~\\vendor\\tool.tgz', 'file:~/vendor/tool.tgz', false],
      ['12.24.0', 'link:~\\vendor\\tool', 'link:~/vendor/tool', false, `${homeLink}/vendor/tool`]
    ] as const)(
      'checks PNPM %s override %s against importer specifier %s (case %#)',
      async (pnpmVersion, override, specifier, modified, resolution: string = specifier, cwd?: string) => {
        const project: RushConfigurationProject = getMockRushProject();
        jest.replaceProperty(project.rushConfiguration, 'packageManagerToolVersion', pnpmVersion);
        const subspace: Subspace = project.rushConfiguration.defaultSubspace;
        if (cwd) {
          jest.replaceProperty(project, 'projectFolder', path.join(cwd, 'apps', 'foo'));
          jest
            .spyOn(subspace, 'getSubspaceTempFolderPath')
            .mockReturnValue(path.join(cwd, 'common', 'config'));
        }
        const lockfile: PnpmShrinkwrapFile = await PnpmShrinkwrapFile.loadFromStringAsync(
          `
lockfileVersion: '${pnpmVersion.startsWith('8.') ? '6.0' : '9.0'}'
overrides:
  typescript: ${JSON.stringify(override)}
importers:
  ../../apps/foo:
    dependencies:
      tslib: { specifier: '~2.3.1', version: 2.3.1 }
    devDependencies:
      typescript: { specifier: ${JSON.stringify(specifier)}, version: ${JSON.stringify(resolution)} }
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

function mockLinkExclusion(subspace: Subspace, excludeLinksFromLockfile: boolean | string): void {
  const options = PnpmOptionsConfiguration.loadFromJsonObject(
    { useWorkspaces: true, pnpmWorkspaceSettings: { excludeLinksFromLockfile } },
    subspace.getSubspaceTempFolderPath()
  );
  jest.spyOn(subspace, 'getPnpmOptions').mockReturnValue(options);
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
