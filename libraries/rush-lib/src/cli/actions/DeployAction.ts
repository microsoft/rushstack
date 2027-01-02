// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import * as path from 'node:path';

import { FileSystem } from '@rushstack/node-core-library';
import type { ITerminal } from '@rushstack/terminal';
import type { CommandLineFlagParameter, CommandLineStringParameter } from '@rushstack/ts-command-line';
import type {
  PackageExtractor,
  IExtractorProjectConfiguration,
  IExtractorSubspace
} from '@rushstack/package-extractor';

import { BaseRushAction } from './BaseRushAction';
import type { RushCommandLineParser } from '../RushCommandLineParser';
import { getPnpmInstallSettingsAsync } from '../../logic/pnpm/PnpmLinkExclusion';
import type { IPnpmHookProcessOptions } from '../../logic/pnpm/PnpmfileConfiguration';
import {
  startPnpmManifestTransformerAsync,
  type TransformPnpmManifest
} from '../../logic/pnpm/PnpmProjectTransformer';
import type { ILogger } from '../../pluginFramework/logging/Logger';
import type {
  DeployScenarioConfiguration,
  IDeployScenarioProjectJson
} from '../../logic/deploy/DeployScenarioConfiguration';
import type { RushConfigurationProject } from '../../api/RushConfigurationProject';
import type { Subspace } from '../../api/Subspace';

export class DeployAction extends BaseRushAction {
  readonly #logger: ILogger;
  readonly #scenario: CommandLineStringParameter;
  readonly #project: CommandLineStringParameter;
  readonly #overwrite: CommandLineFlagParameter;
  readonly #targetFolder: CommandLineStringParameter;
  readonly #createArchivePath: CommandLineStringParameter;
  readonly #createArchiveOnly: CommandLineFlagParameter;

  public constructor(parser: RushCommandLineParser) {
    super({
      actionName: 'deploy',
      summary:
        'Prepares a deployment by copying a subset of Rush projects and their dependencies' +
        ' to a target folder',
      documentation:
        'After building the repo, "rush deploy" can be used to prepare a deployment by copying' +
        ' a subset of Rush projects and their dependencies to a target folder, which can then be uploaded to' +
        ' a production server.  The "rush deploy" behavior is specified by a scenario config file that must' +
        ' be created first, using the "rush init-deploy" command.',
      parser,

      // It is okay to invoke multiple instances of "rush deploy" simultaneously, if they are writing
      // to different target folders.
      safeForSimultaneousRushProcesses: true
    });

    this.#logger = this.rushSession.getLogger('deploy');

    this.#project = this.defineStringParameter({
      parameterLongName: '--project',
      parameterShortName: '-p',
      argumentName: 'PROJECT_NAME',
      description:
        'Specifies the name of the main Rush project to be deployed. It must appear in the' +
        ' "deploymentProjectNames" setting in the deployment config file.'
    });

    this.#scenario = this.defineStringParameter({
      parameterLongName: '--scenario',
      parameterShortName: '-s',
      argumentName: 'SCENARIO_NAME',
      description:
        'By default, the deployment configuration is specified in "common/config/rush/deploy.json".' +
        ' You can use "--scenario" to specify an alternate name. The name must be lowercase and separated by dashes.' +
        ' For example, if SCENARIO_NAME is "web", then the config file would be "common/config/rush/deploy-web.json".'
    });

    this.#overwrite = this.defineFlagParameter({
      parameterLongName: '--overwrite',
      description:
        'By default, deployment will fail if the target folder is not empty.  SPECIFYING THIS FLAG' +
        ' WILL RECURSIVELY DELETE EXISTING CONTENTS OF THE TARGET FOLDER.'
    });

    this.#targetFolder = this.defineStringParameter({
      parameterLongName: '--target-folder',
      parameterShortName: '-t',
      argumentName: 'PATH',
      environmentVariable: 'RUSH_DEPLOY_TARGET_FOLDER',
      description:
        'By default, files are deployed to the "common/deploy" folder inside the Rush repo.' +
        ' Use this parameter to specify a different location. ' +
        ' WARNING: USE CAUTION WHEN COMBINING WITH "--overwrite"'
    });

    this.#createArchivePath = this.defineStringParameter({
      parameterLongName: '--create-archive',
      argumentName: 'ARCHIVE_PATH',
      description:
        'If specified, after the deployment has been prepared, "rush deploy"' +
        ' will create an archive containing the contents of the target folder.' +
        ' The newly created archive file will be placed according to the designated path, relative' +
        ' to the target folder. Supported file extensions: .zip, .tar, .tar.gz, .tgz'
    });

    this.#createArchiveOnly = this.defineFlagParameter({
      parameterLongName: '--create-archive-only',
      description:
        'If specified, "rush deploy" will only create an archive containing the contents of the target folder.' +
        ' The target folder will not be modified other than to create the archive file.'
    });
  }

  protected async runAsync(): Promise<void> {
    const scenarioName: string | undefined = this.#scenario.value;
    const { DeployScenarioConfiguration } = await import('../../logic/deploy/DeployScenarioConfiguration');
    const scenarioFilePath: string = DeployScenarioConfiguration.getConfigFilePath(
      scenarioName,
      this.rushConfiguration
    );
    const scenarioConfiguration: DeployScenarioConfiguration = DeployScenarioConfiguration.loadFromFile(
      this.#logger.terminal,
      scenarioFilePath,
      this.rushConfiguration
    );

    let mainProjectName: string | undefined = this.#project.value;
    if (!mainProjectName) {
      if (scenarioConfiguration.json.deploymentProjectNames.length === 1) {
        // If there is only one project, then "--project" is optional
        mainProjectName = scenarioConfiguration.json.deploymentProjectNames[0];
      } else {
        throw new Error(
          `The ${path.basename(scenarioFilePath)} configuration specifies multiple items for` +
            ` "deploymentProjectNames". Use the "--project" parameter to indicate the project to be deployed.`
        );
      }
    } else {
      if (scenarioConfiguration.json.deploymentProjectNames.indexOf(mainProjectName) < 0) {
        throw new Error(
          `The project "${mainProjectName}" does not appear in the list of "deploymentProjectNames"` +
            ` from ${path.basename(scenarioFilePath)}.`
        );
      }
    }

    const targetRootFolder: string = this.#targetFolder.value
      ? path.resolve(this.#targetFolder.value)
      : path.join(this.rushConfiguration.commonFolder, 'deploy');

    const createArchiveFilePath: string | undefined = this.#createArchivePath.value
      ? path.resolve(targetRootFolder, this.#createArchivePath.value)
      : undefined;

    const createArchiveOnly: boolean = this.#createArchiveOnly.value;

    /**
     * Subspaces that will be involved in deploy process.
     * Each subspace may have its own configurations
     */
    const subspaces: Map<string, IExtractorSubspace> = new Map();

    const rushConfigurationProject: RushConfigurationProject | undefined =
      this.rushConfiguration.getProjectByName(mainProjectName);
    if (!rushConfigurationProject) {
      throw new Error(`The specified deployment project "${mainProjectName}" was not found in rush.json`);
    }

    const projects: RushConfigurationProject[] = this.rushConfiguration.projects;
    const stopHooks: AbortController = new AbortController();
    if (this.rushConfiguration.isPnpm && !scenarioConfiguration.json.omitPnpmWorkaroundLinks) {
      for (const { subspace } of projects) {
        const { subspaceName } = subspace;
        if (subspaces.has(subspaceName)) {
          continue;
        }

        // The extractor may visit several packages concurrently, or none in an uninstalled subspace.
        const pnpmInstallFolder: string = subspace.getSubspaceTempFolderPath();
        let transformPromise: Promise<TransformPnpmManifest | undefined> | undefined;
        const transformPackageJsonAsync: TransformPnpmManifest = async (packageJson) => {
          stopHooks.signal.throwIfAborted();
          transformPromise ??= this.#startPnpmTransformAsync(subspace, pnpmInstallFolder, stopHooks.signal);
          const transform: TransformPnpmManifest | undefined = await transformPromise;
          return transform?.(packageJson) ?? packageJson;
        };
        subspaces.set(subspaceName, {
          subspaceName,
          pnpmInstallFolder,
          transformPackageJson: transformPackageJsonAsync
        });
      }
    }

    // Construct the project list for the deployer
    const projectConfigurations: IExtractorProjectConfiguration[] = [];
    for (const project of projects) {
      const scenarioProjectJson: IDeployScenarioProjectJson | undefined =
        scenarioConfiguration.projectJsonsByName.get(project.packageName);
      projectConfigurations.push({
        projectName: project.packageName,
        projectFolder: project.projectFolder,
        additionalProjectsToInclude: scenarioProjectJson?.additionalProjectsToInclude,
        additionalDependenciesToInclude: scenarioProjectJson?.additionalDependenciesToInclude,
        dependenciesToExclude: scenarioProjectJson?.dependenciesToExclude,
        patternsToInclude: scenarioProjectJson?.patternsToInclude,
        patternsToExclude: scenarioProjectJson?.patternsToExclude
      });
    }

    // Call the deploy manager
    const { PackageExtractor } = await import(
      /* webpackChunkName: 'PackageExtractor' */
      '@rushstack/package-extractor'
    );
    const deployManager: PackageExtractor = new PackageExtractor();
    try {
      await deployManager.extractAsync({
        terminal: this.#logger.terminal,
        overwriteExisting: !!this.#overwrite.value,
        includeDevDependencies: scenarioConfiguration.json.includeDevDependencies,
        includeNpmIgnoreFiles: scenarioConfiguration.json.includeNpmIgnoreFiles,
        folderToCopy: scenarioConfiguration.json.folderToCopy,
        linkCreation: scenarioConfiguration.json.linkCreation,
        sourceRootFolder: this.rushConfiguration.rushJsonFolder,
        targetRootFolder,
        mainProjectName,
        projectConfigurations,
        dependencyConfigurations: scenarioConfiguration.json.dependencySettings,
        createArchiveFilePath,
        archiveTempFolder: this.rushConfiguration.commonTempFolder,
        createArchiveOnly,
        subspaces: Array.from(subspaces.values())
      });
    } finally {
      // Stop the processes that run the PNPM hooks, including any that are still loading them.
      stopHooks.abort(new Error('The PNPM hooks were stopped after the deployment.'));
    }
  }

  async #startPnpmTransformAsync(
    subspace: Subspace,
    pnpmInstallFolder: string,
    abortSignal: AbortSignal
  ): Promise<TransformPnpmManifest | undefined> {
    // Like installation, treat a missing .npmrc file as empty, since PNPM still reads the user settings.
    let npmrcText: string = '';
    try {
      npmrcText = await FileSystem.readFileAsync(`${pnpmInstallFolder}/.npmrc`);
    } catch (error) {
      if (!FileSystem.isNotExistError(error)) {
        throw error;
      }
    }

    const { rushConfiguration } = this;
    const terminal: ITerminal = this.#logger.terminal;
    return await startPnpmManifestTransformerAsync(
      rushConfiguration,
      subspace,
      await rushConfiguration.getCurrentlyInstalledVariantAsync(),
      await getPnpmInstallSettingsAsync(rushConfiguration, subspace, npmrcText, terminal),
      // Like installation, run a user's hooks from the workspace with its configuration environment.
      async (): Promise<IPnpmHookProcessOptions> => {
        const [
          { getHookEnvironment },
          { getPnpmWorkspaceInstallEnvironmentAsync, readGeneratedWorkspaceAsync }
        ] = await Promise.all([
          import('../../logic/installManager/PnpmConfigurationChecks'),
          import('../../logic/pnpm/PnpmBuildPolicy')
        ]);
        return {
          cwd: pnpmInstallFolder,
          env: getHookEnvironment(
            rushConfiguration,
            await getPnpmWorkspaceInstallEnvironmentAsync(
              rushConfiguration,
              subspace,
              // The installation already checked the build policy.
              { suppressOutput: true, terminal, skipBuildPolicyCheck: true },
              // PNPM read the workspace file that Rush wrote, which a "beforeInstall" plugin can change.
              await readGeneratedWorkspaceAsync(pnpmInstallFolder)
            )
          )
        };
      },
      abortSignal
    );
  }
}
