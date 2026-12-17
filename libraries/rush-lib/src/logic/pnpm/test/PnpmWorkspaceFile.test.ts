// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import { FileSystem } from '@rushstack/node-core-library';
import { PnpmWorkspaceFile } from '../PnpmWorkspaceFile';

describe(PnpmWorkspaceFile.name, () => {
  const tempDir: string = `${__dirname}/temp`;
  const workspaceFilePath: string = `${tempDir}/pnpm-workspace.yaml`;
  const projectsDir: string = `${tempDir}/projects`;

  let writtenContent: string | undefined;

  beforeEach(() => {
    writtenContent = undefined;

    // Mock FileSystem.writeFile to capture content instead of writing to disk
    jest
      .spyOn(FileSystem, 'writeFileAsync')
      .mockImplementation(async (filePath: string, contents: string | Buffer) => {
        writtenContent = String(contents);
      });
  });

  describe('basic functionality', () => {
    it('generates workspace file with packages only', async () => {
      const workspaceFile: PnpmWorkspaceFile = new PnpmWorkspaceFile(workspaceFilePath);
      workspaceFile.addPackage(`${projectsDir}/app2`);
      workspaceFile.addPackage(`${projectsDir}/app1`);

      await workspaceFile.saveAsync(workspaceFilePath, { onlyIfChanged: true });

      expect(writtenContent).toMatchSnapshot();
    });

    it('escapes special characters in package paths', async () => {
      const workspaceFile: PnpmWorkspaceFile = new PnpmWorkspaceFile(workspaceFilePath);
      workspaceFile.addPackage(`${projectsDir}/[app-with-brackets]`);

      await workspaceFile.saveAsync(workspaceFilePath, { onlyIfChanged: true });

      expect(writtenContent).toContain('\\[app-with-brackets\\]');
    });

    it('initializes settings passed to the constructor', async () => {
      const workspaceFile: PnpmWorkspaceFile = new PnpmWorkspaceFile(workspaceFilePath, {
        catalogs: {
          default: {
            react: '^18.0.0'
          }
        },
        minimumReleaseAge: 1440
      });

      expect(workspaceFile.catalogs).toEqual({ default: { react: '^18.0.0' } });
      expect(workspaceFile.minimumReleaseAge).toEqual(1440);

      await workspaceFile.saveAsync(workspaceFilePath, { onlyIfChanged: true });

      expect(writtenContent).toEqual(
        ['catalogs:', '  default:', '    react: ^18.0.0', 'minimumReleaseAge: 1440', 'packages: []', ''].join(
          '\n'
        )
      );
    });
  });

  describe('catalog functionality', () => {
    it('generates workspace file with default catalog only', async () => {
      const workspaceFile: PnpmWorkspaceFile = new PnpmWorkspaceFile(workspaceFilePath);
      workspaceFile.addPackage(`${projectsDir}/app1`);

      workspaceFile.catalogs = {
        default: {
          react: '^18.0.0',
          'react-dom': '^18.0.0',
          typescript: '~5.3.0'
        }
      };

      await workspaceFile.saveAsync(workspaceFilePath, { onlyIfChanged: true });

      expect(writtenContent).toMatchSnapshot();
    });

    it('generates workspace file with named catalogs', async () => {
      const workspaceFile: PnpmWorkspaceFile = new PnpmWorkspaceFile(workspaceFilePath);
      workspaceFile.addPackage(`${projectsDir}/app1`);

      workspaceFile.catalogs = {
        default: {
          typescript: '~5.3.0'
        },
        frontend: {
          vue: '^3.4.0',
          'vue-router': '^4.2.0'
        },
        backend: {
          express: '^4.18.0',
          fastify: '^4.26.0'
        }
      };

      await workspaceFile.saveAsync(workspaceFilePath, { onlyIfChanged: true });

      expect(writtenContent).toMatchSnapshot();
    });

    it('handles empty catalog object', async () => {
      const workspaceFile: PnpmWorkspaceFile = new PnpmWorkspaceFile(workspaceFilePath);
      workspaceFile.addPackage(`${projectsDir}/app1`);

      workspaceFile.catalogs = {};

      await workspaceFile.saveAsync(workspaceFilePath, { onlyIfChanged: true });

      expect(writtenContent).toMatchSnapshot();
    });

    it('handles undefined catalog', async () => {
      const workspaceFile: PnpmWorkspaceFile = new PnpmWorkspaceFile(workspaceFilePath);
      workspaceFile.addPackage(`${projectsDir}/app1`);

      workspaceFile.catalogs = undefined;

      await workspaceFile.saveAsync(workspaceFilePath, { onlyIfChanged: true });

      expect(writtenContent).toMatchSnapshot();
    });

    it('handles scoped packages in catalogs', async () => {
      const workspaceFile: PnpmWorkspaceFile = new PnpmWorkspaceFile(workspaceFilePath);
      workspaceFile.addPackage(`${projectsDir}/app1`);

      workspaceFile.catalogs = {
        default: {
          '@types/node': '~22.9.4',
          '@types/cookies': '^0.7.7',
          '@rushstack/node-core-library': '~5.0.0'
        }
      };

      await workspaceFile.saveAsync(workspaceFilePath, { onlyIfChanged: true });

      expect(writtenContent).toMatchSnapshot();
    });

    it('can update catalogs after initial creation', async () => {
      const workspaceFile: PnpmWorkspaceFile = new PnpmWorkspaceFile(workspaceFilePath);
      workspaceFile.addPackage(`${projectsDir}/app1`);

      workspaceFile.catalogs = {
        default: {
          react: '^18.0.0'
        }
      };

      await workspaceFile.saveAsync(workspaceFilePath, { onlyIfChanged: true });

      // Update catalogs
      workspaceFile.catalogs = {
        default: {
          react: '^18.2.0',
          'react-dom': '^18.2.0'
        }
      };

      await workspaceFile.saveAsync(workspaceFilePath, { onlyIfChanged: true });

      expect(writtenContent).toMatchSnapshot();
    });
  });

  describe('allowBuilds functionality', () => {
    it('generates workspace file with allowBuilds', async () => {
      const workspaceFile: PnpmWorkspaceFile = new PnpmWorkspaceFile(workspaceFilePath);
      workspaceFile.addPackage(`${projectsDir}/app1`);

      workspaceFile.allowBuilds = {
        esbuild: true,
        '@parcel/watcher': true,
        fsevents: false
      };

      await workspaceFile.saveAsync(workspaceFilePath, { onlyIfChanged: true });

      expect(writtenContent).toMatchSnapshot();
    });

    it('generates workspace file with allowBuilds and catalogs', async () => {
      const workspaceFile: PnpmWorkspaceFile = new PnpmWorkspaceFile(workspaceFilePath);
      workspaceFile.addPackage(`${projectsDir}/app1`);

      workspaceFile.catalogs = {
        default: {
          react: '^18.0.0'
        }
      };

      workspaceFile.allowBuilds = {
        esbuild: true
      };

      await workspaceFile.saveAsync(workspaceFilePath, { onlyIfChanged: true });

      expect(writtenContent).toMatchSnapshot();
    });

    it('handles empty allowBuilds object', async () => {
      const workspaceFile: PnpmWorkspaceFile = new PnpmWorkspaceFile(workspaceFilePath);
      workspaceFile.addPackage(`${projectsDir}/app1`);

      workspaceFile.allowBuilds = {};

      await workspaceFile.saveAsync(workspaceFilePath, { onlyIfChanged: true });

      expect(writtenContent).toContain('allowBuilds: {}');
    });

    it('handles undefined allowBuilds', async () => {
      const workspaceFile: PnpmWorkspaceFile = new PnpmWorkspaceFile(workspaceFilePath);
      workspaceFile.addPackage(`${projectsDir}/app1`);

      workspaceFile.allowBuilds = undefined;

      await workspaceFile.saveAsync(workspaceFilePath, { onlyIfChanged: true });

      expect(writtenContent).not.toContain('allowBuilds');
    });
  });

  describe('overrides functionality', () => {
    it('generates workspace file with overrides', async () => {
      const workspaceFile: PnpmWorkspaceFile = new PnpmWorkspaceFile(workspaceFilePath);
      workspaceFile.addPackage(`${projectsDir}/app1`);

      workspaceFile.overrides = {
        'foo@1.0.0': '1.0.1',
        bar: '^2.0.0'
      };

      await workspaceFile.saveAsync(workspaceFilePath, { onlyIfChanged: true });

      expect(writtenContent).toContain('overrides:');
      expect(writtenContent).toMatchSnapshot();
    });

    it('handles undefined overrides', async () => {
      const workspaceFile: PnpmWorkspaceFile = new PnpmWorkspaceFile(workspaceFilePath);
      workspaceFile.addPackage(`${projectsDir}/app1`);

      workspaceFile.overrides = undefined;

      await workspaceFile.saveAsync(workspaceFilePath, { onlyIfChanged: true });

      expect(writtenContent).not.toContain('overrides');
    });
  });

  describe('packageExtensions functionality', () => {
    it('preserves precedence when a specific and a general selector both add the same dependency', async () => {
      const workspaceFile: PnpmWorkspaceFile = new PnpmWorkspaceFile(workspaceFilePath);
      workspaceFile.packageExtensions = {
        'debug@4': { dependencies: { 'color-name': '1.1.3' } },
        debug: { dependencies: { 'color-name': '1.1.4' } }
      };
      await workspaceFile.saveAsync(workspaceFilePath, {});
      const yaml: typeof import('js-yaml') = await import('js-yaml');
      const parsed = yaml.load(writtenContent!) as { packageExtensions: Record<string, unknown> };
      expect(Object.keys(parsed.packageExtensions)).toEqual(['debug@4', 'debug']);
    });

    it('generates workspace file with packageExtensions', async () => {
      const workspaceFile: PnpmWorkspaceFile = new PnpmWorkspaceFile(workspaceFilePath);
      workspaceFile.addPackage(`${projectsDir}/app1`);

      workspaceFile.packageExtensions = {
        'react@*': {
          dependencies: {
            foo: '1.0.0'
          }
        }
      };

      await workspaceFile.saveAsync(workspaceFilePath, { onlyIfChanged: true });

      expect(writtenContent).toContain('packageExtensions:');
      expect(writtenContent).toMatchSnapshot();
    });

    it('handles undefined packageExtensions', async () => {
      const workspaceFile: PnpmWorkspaceFile = new PnpmWorkspaceFile(workspaceFilePath);
      workspaceFile.addPackage(`${projectsDir}/app1`);

      workspaceFile.packageExtensions = undefined;

      await workspaceFile.saveAsync(workspaceFilePath, { onlyIfChanged: true });

      expect(writtenContent).not.toContain('packageExtensions');
    });
  });

  describe('peerDependencyRules functionality', () => {
    it('generates workspace file with peerDependencyRules', async () => {
      const workspaceFile: PnpmWorkspaceFile = new PnpmWorkspaceFile(workspaceFilePath);
      workspaceFile.addPackage(`${projectsDir}/app1`);

      workspaceFile.peerDependencyRules = {
        ignoreMissing: ['baz'],
        allowedVersions: {
          react: '18'
        }
      };

      await workspaceFile.saveAsync(workspaceFilePath, { onlyIfChanged: true });

      expect(writtenContent).toContain('peerDependencyRules:');
      expect(writtenContent).toMatchSnapshot();
    });

    it('handles undefined peerDependencyRules', async () => {
      const workspaceFile: PnpmWorkspaceFile = new PnpmWorkspaceFile(workspaceFilePath);
      workspaceFile.addPackage(`${projectsDir}/app1`);

      workspaceFile.peerDependencyRules = undefined;

      await workspaceFile.saveAsync(workspaceFilePath, { onlyIfChanged: true });

      expect(writtenContent).not.toContain('peerDependencyRules');
    });
  });

  describe('allowedDeprecatedVersions functionality', () => {
    it('generates workspace file with allowedDeprecatedVersions', async () => {
      const workspaceFile: PnpmWorkspaceFile = new PnpmWorkspaceFile(workspaceFilePath);
      workspaceFile.addPackage(`${projectsDir}/app1`);

      workspaceFile.allowedDeprecatedVersions = {
        querystring: '*'
      };

      await workspaceFile.saveAsync(workspaceFilePath, { onlyIfChanged: true });

      expect(writtenContent).toContain('allowedDeprecatedVersions:');
      expect(writtenContent).toMatchSnapshot();
    });

    it('handles undefined allowedDeprecatedVersions', async () => {
      const workspaceFile: PnpmWorkspaceFile = new PnpmWorkspaceFile(workspaceFilePath);
      workspaceFile.addPackage(`${projectsDir}/app1`);

      workspaceFile.allowedDeprecatedVersions = undefined;

      await workspaceFile.saveAsync(workspaceFilePath, { onlyIfChanged: true });

      expect(writtenContent).not.toContain('allowedDeprecatedVersions');
    });
  });

  describe('patchedDependencies functionality', () => {
    it('generates workspace file with patchedDependencies', async () => {
      const workspaceFile: PnpmWorkspaceFile = new PnpmWorkspaceFile(workspaceFilePath);
      workspaceFile.addPackage(`${projectsDir}/app1`);

      workspaceFile.patchedDependencies = {
        'lodash@4.17.21': 'patches/lodash@4.17.21.patch'
      };

      await workspaceFile.saveAsync(workspaceFilePath, { onlyIfChanged: true });

      expect(writtenContent).toContain('patchedDependencies:');
      expect(writtenContent).toMatchSnapshot();
    });

    it('handles undefined patchedDependencies', async () => {
      const workspaceFile: PnpmWorkspaceFile = new PnpmWorkspaceFile(workspaceFilePath);
      workspaceFile.addPackage(`${projectsDir}/app1`);

      workspaceFile.patchedDependencies = undefined;

      await workspaceFile.saveAsync(workspaceFilePath, { onlyIfChanged: true });

      expect(writtenContent).not.toContain('patchedDependencies');
    });
  });

  describe(PnpmWorkspaceFile.tryLoadAsync.name, () => {
    let mockReadFileAsync: jest.SpyInstance;

    describe('file exists', () => {
      beforeEach(() => {
        // Mock FileSystem.readFileAsync to return the content captured by the FileSystem.writeFile mock
        mockReadFileAsync = jest.spyOn(FileSystem, 'readFileAsync').mockImplementation(async () => {
          if (writtenContent === undefined) {
            throw new Error('File not found');
          }

          return writtenContent;
        });
      });

      afterEach(() => {
        mockReadFileAsync.mockRestore();
      });

      it('reads patchedDependencies from an existing workspace file', async () => {
        const workspaceFile: PnpmWorkspaceFile = new PnpmWorkspaceFile(workspaceFilePath);
        workspaceFile.addPackage(`${projectsDir}/app1`);
        workspaceFile.patchedDependencies = {
          'lodash@4.17.21': 'patches/lodash@4.17.21.patch'
        };
        await workspaceFile.saveAsync(workspaceFilePath, { onlyIfChanged: true });

        const loadedWorkspaceFile: PnpmWorkspaceFile | undefined =
          await PnpmWorkspaceFile.tryLoadAsync(workspaceFilePath);
        expect(loadedWorkspaceFile?.patchedDependencies).toEqual({
          'lodash@4.17.21': 'patches/lodash@4.17.21.patch'
        });
      });

      it('reads globalPnpmfile from an existing workspace file', async () => {
        const workspaceFile: PnpmWorkspaceFile = new PnpmWorkspaceFile(workspaceFilePath);
        workspaceFile.addPackage(`${projectsDir}/app1`);
        workspaceFile.globalPnpmfile = '/repo/common/temp/my-subspace/global-pnpmfile.cjs';
        await workspaceFile.saveAsync(workspaceFilePath, { onlyIfChanged: true });

        const loadedWorkspaceFile: PnpmWorkspaceFile | undefined =
          await PnpmWorkspaceFile.tryLoadAsync(workspaceFilePath);
        expect(loadedWorkspaceFile?.globalPnpmfile).toEqual(
          '/repo/common/temp/my-subspace/global-pnpmfile.cjs'
        );
      });

      it('returns undefined when the workspace file has no patchedDependencies', async () => {
        const workspaceFile: PnpmWorkspaceFile = new PnpmWorkspaceFile(workspaceFilePath);
        workspaceFile.addPackage(`${projectsDir}/app1`);
        await workspaceFile.saveAsync(workspaceFilePath, { onlyIfChanged: true });

        const loadedWorkspaceFile: PnpmWorkspaceFile | undefined =
          await PnpmWorkspaceFile.tryLoadAsync(workspaceFilePath);
        expect(loadedWorkspaceFile!.patchedDependencies).toBeUndefined();
      });
    });

    it("handles the case when the file doesn't exist", async () => {
      const loadedWorkspaceFile: PnpmWorkspaceFile | undefined = await PnpmWorkspaceFile.tryLoadAsync(
        `${__dirname}/file-that-does-not-exist.yaml`
      );
      expect(loadedWorkspaceFile).toBeUndefined();
    });
  });

  describe('combined pnpm 11 settings', () => {
    it('generates workspace file with all relocated settings together', async () => {
      const workspaceFile: PnpmWorkspaceFile = new PnpmWorkspaceFile(workspaceFilePath);
      workspaceFile.addPackage(`${projectsDir}/app1`);

      workspaceFile.catalogs = {
        default: {
          react: '^18.0.0'
        }
      };
      workspaceFile.allowBuilds = {
        esbuild: true
      };
      workspaceFile.overrides = {
        'foo@1.0.0': '1.0.1'
      };
      workspaceFile.packageExtensions = {
        'react@*': {
          dependencies: {
            foo: '1.0.0'
          }
        }
      };
      workspaceFile.peerDependencyRules = {
        allowedVersions: {
          react: '18'
        }
      };
      workspaceFile.allowedDeprecatedVersions = {
        querystring: '*'
      };
      workspaceFile.patchedDependencies = {
        'lodash@4.17.21': 'patches/lodash@4.17.21.patch'
      };
      workspaceFile.ignoredOptionalDependencies = ['fsevents'];
      workspaceFile.trustPolicy = 'no-downgrade';
      workspaceFile.trustPolicyExclude = ['chokidar@4.0.3'];
      workspaceFile.trustPolicyIgnoreAfter = 1440;

      await workspaceFile.saveAsync(workspaceFilePath, { onlyIfChanged: true });

      expect(writtenContent).toMatchSnapshot();
    });
  });

  describe('globalPnpmfile functionality', () => {
    it('generates workspace file with globalPnpmfile', async () => {
      const workspaceFile: PnpmWorkspaceFile = new PnpmWorkspaceFile(workspaceFilePath);
      workspaceFile.addPackage(`${projectsDir}/app1`);

      workspaceFile.globalPnpmfile = '/repo/common/temp/my-subspace/global-pnpmfile.cjs';

      await workspaceFile.saveAsync(workspaceFilePath, { onlyIfChanged: true });

      expect(writtenContent).toMatchSnapshot();
    });
  });

  describe('additionalSettings functionality', () => {
    it('writes additional settings together with the managed settings', async () => {
      const workspaceFile: PnpmWorkspaceFile = new PnpmWorkspaceFile(workspaceFilePath);
      workspaceFile.addPackage(`${projectsDir}/app1`);
      workspaceFile.allowBuilds = { esbuild: true };
      workspaceFile.additionalSettings = { nodeLinker: 'isolated', hoist: false, hoistPattern: [] };

      await workspaceFile.saveAsync(workspaceFilePath, { onlyIfChanged: true });

      expect(writtenContent).toEqual(
        [
          'allowBuilds:',
          '  esbuild: true',
          'hoist: false',
          'hoistPattern: []',
          'nodeLinker: isolated',
          'packages:',
          '  - projects/app1',
          ''
        ].join('\n')
      );
    });
  });

  describe('minimumReleaseAge functionality', () => {
    it('generates workspace file with minimumReleaseAge', async () => {
      const workspaceFile: PnpmWorkspaceFile = new PnpmWorkspaceFile(workspaceFilePath);
      workspaceFile.addPackage(`${projectsDir}/app1`);

      workspaceFile.minimumReleaseAge = 20160;

      await workspaceFile.saveAsync(workspaceFilePath, { onlyIfChanged: true });

      expect(writtenContent).toMatchSnapshot();
    });

    it('generates workspace file with minimumReleaseAge and minimumReleaseAgeExclude', async () => {
      const workspaceFile: PnpmWorkspaceFile = new PnpmWorkspaceFile(workspaceFilePath);
      workspaceFile.addPackage(`${projectsDir}/app1`);

      workspaceFile.minimumReleaseAge = 1440;
      workspaceFile.minimumReleaseAgeExclude = ['webpack', '@myorg/*'];

      await workspaceFile.saveAsync(workspaceFilePath, { onlyIfChanged: true });

      expect(writtenContent).toMatchSnapshot();
    });

    it('generates workspace file with minimumReleaseAgeExclude only', async () => {
      const workspaceFile: PnpmWorkspaceFile = new PnpmWorkspaceFile(workspaceFilePath);
      workspaceFile.addPackage(`${projectsDir}/app1`);

      workspaceFile.minimumReleaseAgeExclude = ['webpack'];

      await workspaceFile.saveAsync(workspaceFilePath, { onlyIfChanged: true });

      expect(writtenContent).toMatchSnapshot();
    });

    it('handles zero value for minimumReleaseAge', async () => {
      const workspaceFile: PnpmWorkspaceFile = new PnpmWorkspaceFile(workspaceFilePath);
      workspaceFile.addPackage(`${projectsDir}/app1`);

      workspaceFile.minimumReleaseAge = 0;

      await workspaceFile.saveAsync(workspaceFilePath, { onlyIfChanged: true });

      expect(writtenContent).toContain('minimumReleaseAge: 0');
    });

    it('handles undefined minimumReleaseAge', async () => {
      const workspaceFile: PnpmWorkspaceFile = new PnpmWorkspaceFile(workspaceFilePath);
      workspaceFile.addPackage(`${projectsDir}/app1`);

      workspaceFile.minimumReleaseAge = undefined;
      workspaceFile.minimumReleaseAgeExclude = undefined;

      await workspaceFile.saveAsync(workspaceFilePath, { onlyIfChanged: true });

      expect(writtenContent).not.toContain('minimumReleaseAge');
    });

    it('passes through an explicitly-set empty minimumReleaseAgeExclude', async () => {
      const workspaceFile: PnpmWorkspaceFile = new PnpmWorkspaceFile(workspaceFilePath);
      workspaceFile.addPackage(`${projectsDir}/app1`);

      workspaceFile.minimumReleaseAgeExclude = [];

      await workspaceFile.saveAsync(workspaceFilePath, { onlyIfChanged: true });

      expect(writtenContent).toContain('minimumReleaseAgeExclude: []');
    });

    it('omits an undefined minimumReleaseAgeExclude', async () => {
      const workspaceFile: PnpmWorkspaceFile = new PnpmWorkspaceFile(workspaceFilePath);
      workspaceFile.addPackage(`${projectsDir}/app1`);

      workspaceFile.minimumReleaseAgeExclude = undefined;

      await workspaceFile.saveAsync(workspaceFilePath, { onlyIfChanged: true });

      expect(writtenContent).not.toContain('minimumReleaseAgeExclude');
    });
  });

  describe('global virtual store functionality', () => {
    it('generates workspace file with enableGlobalVirtualStore', async () => {
      const workspaceFile: PnpmWorkspaceFile = new PnpmWorkspaceFile(workspaceFilePath);
      workspaceFile.addPackage(`${projectsDir}/app1`);
      workspaceFile.enableGlobalVirtualStore = true;

      await workspaceFile.saveAsync(workspaceFilePath, { onlyIfChanged: true });

      expect(writtenContent).toMatchSnapshot();
    });

    it('generates workspace file with enableGlobalVirtualStore, allowBuilds, and catalogs', async () => {
      const workspaceFile: PnpmWorkspaceFile = new PnpmWorkspaceFile(workspaceFilePath);
      workspaceFile.addPackage(`${projectsDir}/app1`);

      workspaceFile.catalogs = {
        default: {
          react: '^18.0.0'
        }
      };
      workspaceFile.allowBuilds = {
        esbuild: true
      };
      workspaceFile.enableGlobalVirtualStore = true;

      await workspaceFile.saveAsync(workspaceFilePath, { onlyIfChanged: true });

      expect(writtenContent).toMatchSnapshot();
    });

    it('omits enableGlobalVirtualStore when disabled', async () => {
      const workspaceFile: PnpmWorkspaceFile = new PnpmWorkspaceFile(workspaceFilePath);
      workspaceFile.addPackage(`${projectsDir}/app1`);
      workspaceFile.enableGlobalVirtualStore = false;

      await workspaceFile.saveAsync(workspaceFilePath, { onlyIfChanged: true });

      expect(writtenContent).not.toContain('enableGlobalVirtualStore');
    });
  });
});
