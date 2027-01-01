// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import { AlreadyReportedError } from '@rushstack/node-core-library';
import { StringBufferTerminalProvider, Terminal } from '@rushstack/terminal';

import { RushConfiguration } from '../../../api/RushConfiguration';
import type { Subspace } from '../../../api/Subspace';
import { PnpmOptionsConfiguration } from '../PnpmOptionsConfiguration';
import { PnpmShrinkwrapFile } from '../PnpmShrinkwrapFile';

describe(`${PnpmShrinkwrapFile.name} with PNPM 11+ configuration dependencies`, () => {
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

  it('compares config dependency names and specifiers with the separate root importer', async () => {
    const lockfile = await load(environment + workspace);
    const config = { 'shared-config': '1.0.0' };
    expect(lockfile.hasOutdatedConfigDependencies(config, '12.24.0')).toBe(false);
    expect(lockfile.hasOutdatedConfigDependencies({ ...config, another: '1.0.0' }, '11.28.6')).toBe(true);
    expect(lockfile.hasOutdatedConfigDependencies({ another: '1.0.0' }, '12.24.0')).toBe(true);
    expect(lockfile.hasOutdatedConfigDependencies({ 'shared-config': '^1.0.0' }, '12.24.0')).toBe(true);
    const range = await load(environment.replace('specifier: 1.0.0', 'specifier: ^1.0.0') + workspace);
    expect(range.hasOutdatedConfigDependencies({ 'shared-config': '^1.0.0' }, '12.24.0')).toBe(false);
  });

  it.each([
    ['11.28.6', false],
    ['11.28.7', true],
    ['12.14.0', false],
    ['12.15.0', true]
  ] as const)('detects removed config dependencies on PNPM %s: %s', async (version, stale) => {
    const twoRoots = environment.replace(
      'packages:',
      '      ms: {specifier: 2.1.2, version: 2.1.2}\npackages:'
    );
    const lockfile = await load(twoRoots + workspace);
    expect(lockfile.hasOutdatedConfigDependencies(undefined, version)).toBe(stale);
    expect(lockfile.hasOutdatedConfigDependencies({ ms: '2.1.2' }, version)).toBe(stale);
    expect(lockfile.hasOutdatedConfigDependencies({ ms: '2.1.2', another: '1.0.0' }, version)).toBe(true);
  });

  it('checks inline config dependency pins against the recorded package integrity', async () => {
    const lockfile = await load(environment + workspace);
    const integrity = '1.0.0+sha512-config';
    const config = { 'shared-config': integrity };
    expect(lockfile.hasOutdatedConfigDependencies(config, '12.24.0')).toBe(false);
    expect(lockfile.hasOutdatedConfigDependencies({ 'shared-config': { integrity } }, '11.29.1')).toBe(false);
    expect((await load(changedConfig)).hasOutdatedConfigDependencies(config, '12.24.0')).toBe(true);
  });

  it.each(['11.29.1', '12.24.0'])(
    'checks the URL as well as the pin for a PNPM %s config tarball',
    async (version) => {
      const integrity = '1.0.0+sha512-config';
      const tarball = 'https://example.invalid/shared.tgz';
      const declared = { 'shared-config': { tarball, integrity } };
      const explicit = await load(
        environment.replace('sha512-config', `sha512-config, tarball: ${tarball}`) + workspace
      );
      expect(explicit.hasOutdatedConfigDependencies(declared, version)).toBe(false);
      expect(explicit.hasOutdatedConfigDependencies({ 'shared-config': integrity }, version)).toBe(false);
      expect(
        explicit.hasOutdatedConfigDependencies(
          { 'shared-config': { tarball, integrity: '1.0.0+sha512-other' } },
          version
        )
      ).toBe(true);
      const implicit = await load(environment + workspace);
      expect(implicit.hasOutdatedConfigDependencies(declared, version)).toBe(true);
      declared['shared-config'].tarball =
        'https://registry.npmjs.org/shared-config/-/shared-config-1.0.0.tgz';
      expect(implicit.hasOutdatedConfigDependencies(declared, version)).toBe(false);
      expect(explicit.hasOutdatedConfigDependencies(declared, version)).toBe(true);
      declared['shared-config'].tarball = 'https://mirror.invalid/shared-config/-/shared-config-1.0.0.tgz';
      expect(implicit.hasOutdatedConfigDependencies(declared, version)).toBe(true);
    }
  );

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
    expect(lockfile.getShrinkwrapHash(options)).not.toBe((await load(workspace)).getShrinkwrapHash(options));
  });

  it('omits only workspace importers from the policy hash', async () => {
    const options = { omitImportersFromPreventManualShrinkwrapChanges: true };
    const hash = async (text: string): Promise<string> => (await load(text)).getShrinkwrapHash(options);
    const original: string = await hash(environment + workspace);
    // Switch the configuration root to another recorded package, without changing the package sets.
    const configRoot: string = environment.replace(
      'shared-config: {specifier: 1.0.0, version: 1.0.0}',
      'ms: {specifier: 2.1.2, version: 2.1.2}'
    );
    await expect(hash(configRoot + workspace)).resolves.not.toBe(original);
    await expect(hash(environment + workspace.replace('^2.1.0', '~2.1.0'))).resolves.toBe(original);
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
    expect(new Map([...withConfig!].filter(([key]) => key !== 'configDependencies'))).toEqual(withoutConfig);
  });

  it('checks configuration package integrity even for a package also present in the workspace', async () => {
    const rushConfiguration: RushConfiguration = RushConfiguration.loadFromConfigurationFile(
      `${__dirname}/repo/rush.json`
    );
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
