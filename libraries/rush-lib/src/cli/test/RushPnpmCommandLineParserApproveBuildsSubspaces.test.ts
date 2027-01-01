// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import fs from 'node:fs';
import * as path from 'node:path';

import { FileSystem, JsonFile } from '@rushstack/node-core-library';
import { StringBufferTerminalProvider, Terminal } from '@rushstack/terminal';

import { RushConfiguration } from '../../api/RushConfiguration';
import type { Subspace } from '../../api/Subspace';
import { RushPnpmCommandLineParser } from '../RushPnpmCommandLineParser';
import { InstallHelpers } from '../../logic/installManager/InstallHelpers';
import { PnpmOptionsConfiguration } from '../../logic/pnpm/PnpmOptionsConfiguration';
import * as RushPnpmSyncState from '../../logic/pnpm/RushPnpmSyncState';
import { Utilities } from '../../utilities/Utilities';

// The post-prompt checks reload rush.json, so the version must also be correct on disk.
function loadApprovalConfiguration(folder: string, pnpmVersion: string): RushConfiguration {
  const filename = `${folder}/rush.json`;
  JsonFile.save({ ...JsonFile.load(filename), pnpmVersion }, filename);
  return RushConfiguration.loadFromConfigurationFile(filename);
}

describe(`${RushPnpmCommandLineParser.name} approve-builds with subspaces`, () => {
  const PACKAGE_ROOT: string = path.resolve(__dirname, '../../..');
  const TEST_TEMP_FOLDER: string = `${PACKAGE_ROOT}/temp/rush-pnpm-approve-builds-subspaces-test`;
  // Only "own-config-subspace" has its own pnpm-config.json
  const FIXTURE_FOLDER: string = path.resolve(__dirname, '../../logic/test/repoWithSubspacesCommonCatalogs');
  const COMMON_PNPM_CONFIG_FILENAME: string = `${TEST_TEMP_FOLDER}/common/config/rush/pnpm-config.json`;
  const OWN_PNPM_CONFIG_FILENAME: string = `${TEST_TEMP_FOLDER}/common/config/subspaces/own-config-subspace/pnpm-config.json`;
  const OTHER_PNPM_CONFIG_FILENAME: string = `${TEST_TEMP_FOLDER}/common/config/subspaces/other-subspace/pnpm-config.json`;
  const TARBALL_SELECTOR: string = 'rush-probe-build@file:../../../probe.tgz';

  async function linkOwnerToAsync(linkTargetPath: string): Promise<void> {
    await FileSystem.deleteFileAsync(OWN_PNPM_CONFIG_FILENAME);
    const link = { linkTargetPath, newLinkPath: OWN_PNPM_CONFIG_FILENAME };
    try {
      await FileSystem.createSymbolicLinkFileAsync(link);
    } catch (error) {
      if (process.platform !== 'win32' || (error as NodeJS.ErrnoException).code !== 'EPERM') {
        throw error;
      }
      // Windows hosts without Developer Mode need elevated privileges to create a file symlink.
      await FileSystem.createHardLinkAsync(link);
    }
  }

  function approvalOptions(
    name: string = 'own-config-subspace',
    pnpmVersion: string = '12.24.0'
  ): Parameters<typeof RushPnpmCommandLineParser._postExecuteForTestingAsync>[0] {
    const rushConfiguration = loadApprovalConfiguration(TEST_TEMP_FOLDER, pnpmVersion);
    return {
      commandName: 'approve-builds',
      doRushUpdateAsync: jest.fn(),
      terminal: new Terminal(new StringBufferTerminalProvider()),
      rushConfiguration,
      subspace: rushConfiguration.getSubspace(name)
    };
  }

  async function validateOwnerAsync(pnpmVersion?: string): Promise<void> {
    const options = approvalOptions('own-config-subspace', pnpmVersion);
    await RushPnpmCommandLineParser._validatePnpmUsageForTestingAsync(['approve-builds'], options);
  }

  beforeEach(async () => {
    await FileSystem.deleteFolderAsync(TEST_TEMP_FOLDER);
    await FileSystem.copyFilesAsync({
      sourcePath: FIXTURE_FOLDER,
      destinationPath: TEST_TEMP_FOLDER
    });
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    await FileSystem.deleteFolderAsync(TEST_TEMP_FOLDER);
  });

  it.each(['default', 'other-subspace'])(
    'rejects the shared fallback for "%s" before PNPM runs',
    async (name) => {
      const other = name === 'default' ? 'other-subspace' : 'default';
      await expect(
        RushPnpmCommandLineParser._validatePnpmUsageForTestingAsync(
          ['approve-builds', '--yes'],
          approvalOptions(name)
        )
      ).rejects.toThrow(
        new RegExp(
          `"${name}" subspace has no pnpm-config\\.json .*also used by the "${other}" .*also allow them`
        )
      );
    }
  );

  it('accepts a subspace that has a pnpm-config.json of its own', async () => {
    await expect(validateOwnerAsync()).resolves.toBeUndefined();
  });

  it('still rejects a common .pnpmfile.cjs when ignoring hidden approval files', async () => {
    await FileSystem.writeFileAsync(`${TEST_TEMP_FOLDER}/common/config/rush/.pnpmfile.cjs`, '');
    await expect(validateOwnerAsync()).rejects.toThrow(/remove this file: .*\.pnpmfile\.cjs/);
  });

  it.each([
    ['{', 'Unexpected end of input'],
    ['{"extends":"./missing.json"}', 'missing.json'],
    ['{"extends":"@rushstack/missing-config"}', '@rushstack/missing-config'],
    ['{"extends":"./pnpm-config.json"}', 'Circular reference']
  ])('explains why a broken sibling blocks approvals: %s', async (json, cause) => {
    await FileSystem.writeFileAsync(OTHER_PNPM_CONFIG_FILENAME, json);
    await expect(validateOwnerAsync()).rejects.toThrow(
      new RegExp(
        `Build approvals are blocked until .*other-subspace[/\\\\]pnpm-config\\.json.*fixed[\\s\\S]*${cause}`
      )
    );
  });

  it.each(['10.25.0', '12.24.0'])(
    'rejects PNPM %s approval before a linked subspace config can change the common fallback',
    async (pnpmVersion: string) => {
      if (pnpmVersion === '10.25.0') {
        const base: string = `${TEST_TEMP_FOLDER}/base.json`;
        await JsonFile.saveAsync({ globalOnlyBuiltDependencies: ['hidden'] }, base);
        await JsonFile.saveAsync(
          { extends: base, useWorkspaces: true, globalOnlyBuiltDependencies: null },
          COMMON_PNPM_CONFIG_FILENAME
        );
      }
      await linkOwnerToAsync(COMMON_PNPM_CONFIG_FILENAME);
      await expect(validateOwnerAsync(pnpmVersion)).rejects.toThrow(
        /"own-config-subspace"[\s\S]*"other-subspace"/
      );
    }
  );

  describe('inherited approval scope', () => {
    const base: string = `${TEST_TEMP_FOLDER}/base.json`;

    beforeEach(async () => {
      await JsonFile.saveAsync({ globalAllowBuilds: { original: false } }, base);
      await linkOwnerToAsync(base);
      await JsonFile.saveAsync({ extends: './base.json' }, `${TEST_TEMP_FOLDER}/middle.json`);
    });

    it.each([
      { description: 'inherited', overrides: {} },
      {
        description: 'merged',
        overrides: { '$globalAllowBuilds.inheritanceType': 'merge', globalAllowBuilds: { local: false } }
      }
    ])(
      'rejects a linked source of $description approvals through multiple extends',
      async ({ overrides }) => {
        await JsonFile.saveAsync(
          { extends: '../../../../middle.json', ...overrides },
          OTHER_PNPM_CONFIG_FILENAME
        );
        const other = approvalOptions('other-subspace').subspace;
        expect(other.getPnpmOptions()?.globalAllowBuilds?.original).toBe(false);
        await expect(validateOwnerAsync()).rejects.toThrow(/"own-config-subspace"[\s\S]*"other-subspace"/);
      }
    );

    it('rejects a new policy that the common configuration would inherit', async () => {
      await JsonFile.saveAsync({}, base);
      await JsonFile.saveAsync(
        { extends: '../../../base.json', useWorkspaces: true },
        COMMON_PNPM_CONFIG_FILENAME
      );
      await expect(validateOwnerAsync()).rejects.toThrow(/common configuration/);
    });

    it('allows a child that replaces the approval map in the middle of the chain', async () => {
      await JsonFile.saveAsync(
        { extends: './base.json', globalAllowBuilds: {} },
        `${TEST_TEMP_FOLDER}/middle.json`
      );
      await JsonFile.saveAsync({ extends: '../../../../middle.json' }, OTHER_PNPM_CONFIG_FILENAME);
      await expect(validateOwnerAsync()).resolves.toBeUndefined();
    });

    it('respects append, replace and hidden ignored lists in merged workspace settings on PNPM 10', async () => {
      await JsonFile.saveAsync(
        {
          globalOnlyBuiltDependencies: ['original'],
          pnpmWorkspaceSettings: { ignoredBuiltDependencies: [] }
        },
        base
      );
      const child = {
        extends: '../../../../base.json',
        globalOnlyBuiltDependencies: [],
        '$pnpmWorkspaceSettings.inheritanceType': 'merge',
        pnpmWorkspaceSettings: { ignoredBuiltDependencies: null }
      };
      await JsonFile.saveAsync(child, OTHER_PNPM_CONFIG_FILENAME);
      await expect(validateOwnerAsync('10.25.0')).rejects.toThrow(/"other-subspace"/);
      const replaced = { ...child, '$globalOnlyBuiltDependencies.inheritanceType': 'replace' };
      await JsonFile.saveAsync(replaced, OTHER_PNPM_CONFIG_FILENAME);
      await expect(validateOwnerAsync('10.25.0')).resolves.toBeUndefined();
      await JsonFile.saveAsync(
        {
          ...replaced,
          pnpmWorkspaceSettings: { ignoredBuiltDependencies: ['local'] }
        },
        OTHER_PNPM_CONFIG_FILENAME
      );
      await expect(validateOwnerAsync('10.25.0')).rejects.toThrow(/"other-subspace"/);
    });
  });

  it.each([{ ino: 0n }, { ino: 0xffffffffffffffffn }, { ino: -1n }, { ino: 42n, dev: undefined }])(
    'distinguishes separate files from a shared link with unavailable file IDs (%p)',
    async (id) => {
      const nativeFs: typeof fs = jest.requireActual('node:fs');
      const statSync: typeof fs.statSync = nativeFs.statSync;
      jest.spyOn(nativeFs, 'statSync').mockImplementation((filename, options) => {
        const stats = statSync(filename, options);
        if (stats && options?.bigint && String(filename).endsWith('pnpm-config.json')) {
          Object.assign(stats, id);
        }
        return stats;
      });
      await expect(validateOwnerAsync()).resolves.toBeUndefined();
      await linkOwnerToAsync(COMMON_PNPM_CONFIG_FILENAME);
      await expect(validateOwnerAsync()).rejects.toThrow(
        /"own-config-subspace"[\s\S]*"other-subspace"|hard links/
      );
    }
  );

  it.each(['hard link', 'new subspace', 'swap', 'removal', 'relocation'])(
    'rechecks subspace scope after a %s during the prompt',
    async (change) => {
      const options = approvalOptions();
      const { rushConfiguration, subspace } = options;
      const before: string = await FileSystem.readFileAsync(OWN_PNPM_CONFIG_FILENAME);
      await RushPnpmCommandLineParser._validatePnpmUsageForTestingAsync(['approve-builds'], options);
      const other = change === 'new subspace' ? 'new-subspace' : 'other-subspace';
      const rush = JsonFile.load(rushConfiguration.rushJsonFile);
      let reason = `"${other}"`;
      if (change === 'hard link') {
        await FileSystem.createHardLinkAsync({
          linkTargetPath: OWN_PNPM_CONFIG_FILENAME,
          newLinkPath: OTHER_PNPM_CONFIG_FILENAME
        });
      } else if (change === 'new subspace') {
        const subspacesFile = `${rushConfiguration.commonRushConfigFolder}/subspaces.json`;
        const subspaces = JsonFile.load(subspacesFile);
        subspaces.subspaceNames.push(other);
        JsonFile.save(subspaces, subspacesFile);
        rush.projects[0].subspaceName = other;
        JsonFile.save(
          { extends: '../own-config-subspace/pnpm-config.json' },
          `${TEST_TEMP_FOLDER}/common/config/subspaces/${other}/pnpm-config.json`,
          { ensureFolderExists: true }
        );
      } else {
        reason = 'projects.*"own-config-subspace"';
        const [, , sibling, owner] = rush.projects;
        if (change === 'relocation') {
          await fs.promises.rename(`${TEST_TEMP_FOLDER}/e`, `${TEST_TEMP_FOLDER}/moved`);
          owner.projectFolder = 'moved';
        } else {
          if (change === 'swap') {
            sibling.subspaceName = owner.subspaceName;
          }
          owner.subspaceName = other;
        }
      }
      JsonFile.save(rush, rushConfiguration.rushJsonFile);
      await JsonFile.saveAsync(
        { packages: [], allowBuilds: { probe: true } },
        `${subspace.getSubspaceTempFolderPath()}/pnpm-workspace.yaml`,
        { ensureFolderExists: true }
      );
      await expect(RushPnpmCommandLineParser._postExecuteForTestingAsync(options)).rejects.toThrow(
        new RegExp(`${reason}[\\s\\S]*PNPM recorded "probe": true`)
      );
      expect(options.doRushUpdateAsync).not.toHaveBeenCalled();
      expect(await FileSystem.readFileAsync(OWN_PNPM_CONFIG_FILENAME)).toBe(before);
      const reloaded = RushConfiguration.loadFromConfigurationFile(rushConfiguration.rushJsonFile);
      expect(reloaded.getSubspace(other).getPnpmOptions()?.globalAllowBuilds).toBeUndefined();
    }
  );

  it('never writes the approvals of a subspace without its own pnpm-config.json to the shared one', async () => {
    const options = approvalOptions('default');
    const commonPnpmConfig: string = await FileSystem.readFileAsync(COMMON_PNPM_CONFIG_FILENAME);
    await FileSystem.writeFileAsync(
      `${options.subspace.getSubspaceTempFolderPath()}/pnpm-workspace.yaml`,
      JSON.stringify({ packages: [], allowBuilds: { [TARBALL_SELECTOR]: true } }),
      { ensureFolderExists: true }
    );

    // The command can still reach this point when the checks are skipped with "--rush-skip-checks"
    await expect(RushPnpmCommandLineParser._postExecuteForTestingAsync(options)).rejects.toThrow(
      /no pnpm-config\.json file of its own/
    );

    expect(options.doRushUpdateAsync).not.toHaveBeenCalled();
    expect(await FileSystem.readFileAsync(COMMON_PNPM_CONFIG_FILENAME)).toEqual(commonPnpmConfig);
  });

  it('saves both PNPM 10 lists with the repository-wide useWorkspaces setting', async () => {
    // The pnpm-config.json of the subspace does not repeat "useWorkspaces", which the common file defines
    await JsonFile.saveAsync(
      { globalOnlyBuiltDependencies: ['esbuild'], globalCatalogs: { default: { react: '^17.0.0' } } },
      OWN_PNPM_CONFIG_FILENAME
    );
    const options = approvalOptions('own-config-subspace', '10.27.0');
    const terminalProvider: StringBufferTerminalProvider = new StringBufferTerminalProvider();
    await JsonFile.saveAsync(
      {
        name: 'rush-common',
        pnpm: {
          onlyBuiltDependencies: ['esbuild', 'approved'],
          ignoredBuiltDependencies: ['rush-probe-build']
        }
      },
      `${options.subspace.getSubspaceTempFolderPath()}/package.json`,
      { ensureFolderExists: true }
    );
    await RushPnpmCommandLineParser._postExecuteForTestingAsync({
      ...options,
      terminal: new Terminal(terminalProvider)
    });

    expect(await JsonFile.loadAsync(OWN_PNPM_CONFIG_FILENAME)).toMatchObject({
      globalOnlyBuiltDependencies: ['esbuild', 'approved'],
      pnpmWorkspaceSettings: { ignoredBuiltDependencies: ['rush-probe-build'] }
    });
    expect(options.doRushUpdateAsync).toHaveBeenCalledTimes(1);
    expect(terminalProvider.getWarningOutput()).not.toContain('no place to record');
  });

  it('records the approvals in the pnpm-config.json of the subspace only', async () => {
    const options = approvalOptions();
    const { rushConfiguration, subspace, terminal } = options;
    const commonPnpmConfig: string = await FileSystem.readFileAsync(COMMON_PNPM_CONFIG_FILENAME);
    const workspaceYamlFilename: string = `${subspace.getSubspaceTempFolderPath()}/pnpm-workspace.yaml`;
    await FileSystem.writeFileAsync(
      workspaceYamlFilename,
      JSON.stringify({ packages: [], allowBuilds: { [TARBALL_SELECTOR]: true } }),
      { ensureFolderExists: true }
    );
    const allowBuildsSeenByUpdate: Array<Record<string, boolean> | undefined> = [];
    const doRushUpdateAsync: jest.Mock = jest.fn(async () => {
      const allowBuilds: Record<string, boolean> | undefined = InstallHelpers.resolvePnpmSettings(
        rushConfiguration,
        subspace,
        terminal
      )?.workspaceFile.allowBuilds;
      allowBuildsSeenByUpdate.push(allowBuilds && { ...allowBuilds });
      await FileSystem.writeFileAsync(workspaceYamlFilename, JSON.stringify({ packages: [], allowBuilds }));
    });

    await RushPnpmCommandLineParser._postExecuteForTestingAsync({ ...options, doRushUpdateAsync });

    const ownConfig: Record<string, unknown> = await JsonFile.loadAsync(OWN_PNPM_CONFIG_FILENAME);
    expect(ownConfig.globalAllowBuilds).toEqual({ [TARBALL_SELECTOR]: true });
    expect(ownConfig.globalCatalogs).toEqual({ default: { react: '^17.0.0' } });
    expect(allowBuildsSeenByUpdate).toEqual([{ [TARBALL_SELECTOR]: true }]);
    expect(await FileSystem.readFileAsync(COMMON_PNPM_CONFIG_FILENAME)).toEqual(commonPnpmConfig);
  });
});

// Approvals saved through the generated catalog sync fixture, including concurrent edits and interrupted commands.
describe(`${RushPnpmCommandLineParser.name} approve-builds sync`, () => {
  const PACKAGE_ROOT: string = path.resolve(__dirname, '../../..');
  const TEST_TEMP_FOLDER: string = `${PACKAGE_ROOT}/temp/rush-pnpm-approval-sync-test`;
  const FIXTURE_FOLDER: string = `${__dirname}/catalogSyncTestRepo`;

  async function setPnpmVersionAsync(pnpmVersion: string): Promise<void> {
    const rushJson = `${TEST_TEMP_FOLDER}/rush.json`;
    await JsonFile.saveAsync({ ...(await JsonFile.loadAsync(rushJson)), pnpmVersion }, rushJson);
  }

  function createParserForCommand(
    repoFolder: string,
    commandName: string
  ): {
    parserOptions: Parameters<typeof RushPnpmCommandLineParser._postExecuteForTestingAsync>[0];
    pnpmConfigFilename: string;
  } {
    const rushConfiguration: RushConfiguration = RushConfiguration.loadFromConfigurationFile(
      `${repoFolder}/rush.json`
    );
    const subspace: Subspace = rushConfiguration.defaultSubspace;
    const terminal: Terminal = new Terminal(new StringBufferTerminalProvider());

    return {
      parserOptions: {
        commandName,
        doRushUpdateAsync: async () => {},
        rushConfiguration,
        subspace,
        terminal
      },
      pnpmConfigFilename: `${repoFolder}/common/config/rush/pnpm-config.json`
    };
  }

  beforeEach(async () => {
    await FileSystem.deleteFolderAsync(TEST_TEMP_FOLDER);
    await FileSystem.copyFilesAsync({
      sourcePath: FIXTURE_FOLDER,
      destinationPath: TEST_TEMP_FOLDER
    });
  });

  afterEach(async () => {
    await FileSystem.deleteFolderAsync(TEST_TEMP_FOLDER);
  });

  it('keeps PNPM 10 approvals pending when a concurrent edit switches to a denylist', async () => {
    await setPnpmVersionAsync('10.27.0');
    const { parserOptions, pnpmConfigFilename } = createParserForCommand(TEST_TEMP_FOLDER, 'approve-builds');
    const temp = parserOptions.rushConfiguration.commonTempFolder;
    const pending = `${temp}/node_modules/.modules.yaml`;
    const generated = `${temp}/package.json`;
    const policy = { ...(await JsonFile.loadAsync(pnpmConfigFilename)), globalNeverBuiltDependencies: ['b'] };
    await JsonFile.saveAsync({ ignoredBuilds: ['a'] }, pending, { ensureFolderExists: true });
    await JsonFile.saveAsync({ pnpm: { onlyBuiltDependencies: [] } }, generated);
    const execute: jest.Mock = jest.fn(async () => {
      await JsonFile.saveAsync(policy, pnpmConfigFilename);
      await JsonFile.saveAsync({ ignoredBuilds: [] }, pending);
      await JsonFile.saveAsync({ pnpm: { onlyBuiltDependencies: ['a'] } }, generated);
      return { exitCode: 0, signal: null };
    });
    jest.spyOn(Utilities, 'executeCommandAsync').mockImplementation(execute);
    const doRushUpdateAsync = jest.fn();
    const originalExitCode = process.exitCode;
    try {
      await RushPnpmCommandLineParser._runForTestingAsync({ ...parserOptions, doRushUpdateAsync });
      expect(process.exitCode).toBe(1);
      expect(execute).toHaveBeenCalledTimes(1);
      expect(doRushUpdateAsync).not.toHaveBeenCalled();
      expect(await JsonFile.loadAsync(pnpmConfigFilename)).toEqual(policy);
      expect(await JsonFile.loadAsync(pending)).toEqual({ ignoredBuilds: ['a'] });
      expect(await JsonFile.loadAsync(generated)).toEqual({ pnpm: { onlyBuiltDependencies: [] } });
    } finally {
      jest.restoreAllMocks();
      process.exitCode = originalExitCode;
    }
  });

  // Rush saves only what PNPM decided. If the build settings changed while PNPM was running, it saves nothing
  // and keeps the other edit. Once the decisions are saved, a failed install keeps its new pending list.
  it.each([
    ['10.27.0', false],
    ['10.27.0', true],
    ['11.29.0', false],
    ['11.29.0', true]
  ])(
    'saves only new approval decisions on PNPM %s (concurrent edit: %s)',
    async (pnpmVersion, concurrentEdit) => {
      const rushJson = `${TEST_TEMP_FOLDER}/rush.json`;
      await JsonFile.saveAsync({ ...(await JsonFile.loadAsync(rushJson)), pnpmVersion }, rushJson);
      const { parserOptions, pnpmConfigFilename } = createParserForCommand(
        TEST_TEMP_FOLDER,
        'approve-builds'
      );
      const temp = parserOptions.rushConfiguration.commonTempFolder;
      const legacy = pnpmVersion.startsWith('10.');
      // PNPM 10.26+ records its answers in the legacy lists only when the configuration uses them. The
      // configuration matches the generated files, which PNPM may otherwise rebuild without prompting.
      const original = await JsonFile.loadAsync(pnpmConfigFilename);
      await JsonFile.saveAsync(
        {
          ...original,
          ...(legacy ? { globalOnlyBuiltDependencies: ['old'] } : { globalAllowBuilds: { old: true } })
        },
        pnpmConfigFilename
      );
      const config = await JsonFile.loadAsync(pnpmConfigFilename);
      const generated = legacy ? `${temp}/package.json` : `${temp}/pnpm-workspace.yaml`;
      const pending = `${temp}/node_modules/.modules.yaml`;
      const updated = legacy
        ? { pnpm: { onlyBuiltDependencies: ['a', 'old'] } }
        : { allowBuilds: { a: true, old: true, pending: 'set this to true or false' } };
      await JsonFile.saveAsync(
        legacy ? { pnpm: { onlyBuiltDependencies: ['old'] } } : { allowBuilds: { old: true } },
        generated
      );
      await JsonFile.saveAsync({ ignoredBuilds: ['a'] }, pending, { ensureFolderExists: true });
      const execute: jest.Mock = jest.fn(async () => {
        await JsonFile.saveAsync(updated, generated);
        await JsonFile.saveAsync({ ignoredBuilds: [] }, pending);
        if (concurrentEdit) {
          await JsonFile.saveAsync(
            {
              ...config,
              ...(legacy ? { globalOnlyBuiltDependencies: ['other'] } : { globalAllowBuilds: { old: false } })
            },
            pnpmConfigFilename
          );
        }
        return { exitCode: 0, signal: null };
      });
      jest.spyOn(Utilities, 'executeCommandAsync').mockImplementation(execute);
      // Another edit is saved while Rush records the decisions that it is about to save.
      const concurrent = { concurrent: { demo: '2.0.0' } };
      const saveAsync = JsonFile.saveAsync.bind(JsonFile);
      jest.spyOn(JsonFile, 'saveAsync').mockImplementation(async (object, file, ...rest) => {
        if (
          file.endsWith('rush-pnpm-rollback.json.tmp') &&
          (object.allowBuilds || object.onlyBuiltDependencies)
        ) {
          JsonFile.save(
            { ...JsonFile.load(pnpmConfigFilename), globalCatalogs: concurrent },
            pnpmConfigFilename
          );
        }
        return saveAsync(object, file, ...rest);
      });
      const doRushUpdateAsync = jest.fn(async () => {
        await JsonFile.saveAsync({ ignoredBuilds: ['pending'] }, pending);
        throw new Error('new pending builds');
      });
      const originalExitCode = process.exitCode;
      try {
        await RushPnpmCommandLineParser._runForTestingAsync({ ...parserOptions, doRushUpdateAsync });
        expect(process.exitCode).toBe(1);
        const saved = await JsonFile.loadAsync(pnpmConfigFilename);
        expect(saved.globalCatalogs).toEqual(concurrent);
        if (concurrentEdit) {
          expect(doRushUpdateAsync).not.toHaveBeenCalled();
          if (legacy) {
            expect(saved.globalOnlyBuiltDependencies).toEqual(['other']);
          } else {
            expect(saved.globalAllowBuilds).toEqual({ old: false });
          }
          expect(await JsonFile.loadAsync(pending)).toEqual({ ignoredBuilds: ['a'] });
          expect(await JsonFile.loadAsync(generated)).toEqual(
            legacy ? { pnpm: { onlyBuiltDependencies: ['old'] } } : { allowBuilds: { old: true } }
          );
        } else {
          expect(doRushUpdateAsync).toHaveBeenCalledTimes(1);
          if (legacy) {
            expect(saved.globalOnlyBuiltDependencies).toEqual(['old', 'a']);
          } else {
            expect(saved.globalAllowBuilds).toEqual({ old: true, a: true });
          }
          expect(await JsonFile.loadAsync(pending)).toEqual({ ignoredBuilds: ['pending'] });
          expect(await JsonFile.loadAsync(generated)).toEqual(updated);
        }
      } finally {
        jest.restoreAllMocks();
        process.exitCode = originalExitCode;
      }
    }
  );

  it('migrates both legacy build lists when approving a package on PNPM 11', async () => {
    await setPnpmVersionAsync('11.29.0');
    const { parserOptions, pnpmConfigFilename } = createParserForCommand(TEST_TEMP_FOLDER, 'approve-builds');
    await JsonFile.saveAsync(
      {
        ...(await JsonFile.loadAsync(pnpmConfigFilename)),
        globalOnlyBuiltDependencies: ['kept'],
        globalNeverBuiltDependencies: ['denied']
      },
      pnpmConfigFilename
    );
    const workspace = `${parserOptions.rushConfiguration.commonTempFolder}/pnpm-workspace.yaml`;
    await JsonFile.saveAsync({ allowBuilds: { kept: true, denied: false } }, workspace);
    const execute: jest.Mock = jest.fn(async () => {
      await JsonFile.saveAsync({ allowBuilds: { kept: true, denied: false, added: true } }, workspace);
      return { exitCode: 0, signal: null };
    });
    jest.spyOn(Utilities, 'executeCommandAsync').mockImplementation(execute);
    const originalExitCode = process.exitCode;
    try {
      await RushPnpmCommandLineParser._runForTestingAsync(parserOptions);
      expect(process.exitCode).toBe(0);
      const saved = await JsonFile.loadAsync(pnpmConfigFilename);
      expect(saved.globalAllowBuilds).toEqual({ kept: true, denied: false, added: true });
      expect(saved.globalOnlyBuiltDependencies).toBeUndefined();
      expect(saved.globalNeverBuiltDependencies).toBeUndefined();
    } finally {
      jest.restoreAllMocks();
      process.exitCode = originalExitCode;
    }
  });

  it('journals only new PNPM 10 approvals and denials, so later removals keep them saved', async () => {
    await setPnpmVersionAsync('10.27.0');
    const pnpmConfigFilename = `${TEST_TEMP_FOLDER}/common/config/rush/pnpm-config.json`;
    await JsonFile.saveAsync(
      {
        useWorkspaces: true,
        globalOnlyBuiltDependencies: ['old'],
        pnpmWorkspaceSettings: { ignoredBuiltDependencies: ['ignored'] }
      },
      pnpmConfigFilename
    );
    const { parserOptions } = createParserForCommand(TEST_TEMP_FOLDER, 'approve-builds');
    const temp = parserOptions.rushConfiguration.commonTempFolder;
    const generated = `${temp}/package.json`;
    await JsonFile.saveAsync({ pnpm: { onlyBuiltDependencies: ['old'] } }, generated);
    // As generated from "pnpmWorkspaceSettings" by the last "rush install"
    await JsonFile.saveAsync(
      { packages: [], ignoredBuiltDependencies: ['ignored'] },
      `${temp}/pnpm-workspace.yaml`
    );
    const execute: jest.Mock = jest.fn(async () => {
      await JsonFile.saveAsync(
        { pnpm: { onlyBuiltDependencies: ['a', 'old'], ignoredBuiltDependencies: ['ignored', 'b'] } },
        generated
      );
      return { exitCode: 0, signal: null };
    });
    jest.spyOn(Utilities, 'executeCommandAsync').mockImplementation(execute);
    let journal: RushPnpmSyncState.IRushPnpmRollback | undefined;
    const saveAsync = JsonFile.saveAsync.bind(JsonFile);
    jest.spyOn(JsonFile, 'saveAsync').mockImplementation(async (object, file, ...rest) => {
      if (file.includes('rush-pnpm-rollback.json') && object.onlyBuiltDependencies) {
        journal = object;
      }
      return saveAsync(object, file, ...rest);
    });
    const originalExitCode = process.exitCode;
    try {
      await RushPnpmCommandLineParser._runForTestingAsync({ ...parserOptions, doRushUpdateAsync: jest.fn() });
      expect(process.exitCode).toBe(0);
      expect((await JsonFile.loadAsync(pnpmConfigFilename)).globalOnlyBuiltDependencies).toEqual([
        'old',
        'a'
      ]);
      expect(journal?.onlyBuiltDependencies).toEqual(['a']);
      expect(journal?.ignoredBuiltDependencies).toEqual(['b']);
      // Later removal of unrelated approvals and denials must not make either new decision pending again.
      await JsonFile.saveAsync(
        {
          useWorkspaces: true,
          globalOnlyBuiltDependencies: ['a'],
          pnpmWorkspaceSettings: { ignoredBuiltDependencies: ['b'] }
        },
        pnpmConfigFilename
      );
      const saved = PnpmOptionsConfiguration.loadFromJsonFileOrThrow(pnpmConfigFilename, temp);
      expect(RushPnpmSyncState.wereBuildDecisionsSaved(journal!, saved)).toBe(true);
    } finally {
      jest.restoreAllMocks();
      process.exitCode = originalExitCode;
    }
  });
});
