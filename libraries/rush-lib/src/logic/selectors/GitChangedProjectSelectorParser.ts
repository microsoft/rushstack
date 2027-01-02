// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import type { RushConfiguration } from '../../api/RushConfiguration';
import type { RushConfigurationProject } from '../../api/RushConfigurationProject';
import type { IEvaluateSelectorOptions, ISelectorParser } from './ISelectorParser';
import { type IGetChangedProjectsOptions, ProjectChangeAnalyzer } from '../ProjectChangeAnalyzer';

export interface IGitSelectorParserOptions {
  /**
   * If set to `true`, consider a project's external dependency installation layout as defined in the
   * package manager lockfile when determining if it has changed.
   */
  includeExternalDependencies: boolean;

  /**
   * If set to `true` apply the `incrementalBuildIgnoredGlobs` property in a project's `rush-project.json`
   * and exclude matched files from change detection.
   */
  enableFiltering: boolean;
  /** The variant whose lockfiles to compare, instead of the installed variant. */
  variant?: string;
  /** Optional request-owned project configuration reader. */
  getIncrementalBuildIgnoredGlobsAsync?: IGetChangedProjectsOptions['getIncrementalBuildIgnoredGlobsAsync'];
  /**
   * Collects the projects that the selector matches, even if a parameter such as `--to-except` excludes them.
   * With `enableFiltering`, the selector loads the configurations of these projects.
   */
  matchedProjects?: Set<RushConfigurationProject>;
}

export class GitChangedProjectSelectorParser implements ISelectorParser<RushConfigurationProject> {
  readonly #rushConfiguration: RushConfiguration;
  readonly #options: IGitSelectorParserOptions;

  public constructor(rushConfiguration: RushConfiguration, options: IGitSelectorParserOptions) {
    this.#rushConfiguration = rushConfiguration;
    this.#options = options;
  }

  public async evaluateSelectorAsync({
    unscopedSelector,
    terminal
  }: IEvaluateSelectorOptions): Promise<Iterable<RushConfigurationProject>> {
    const projectChangeAnalyzer: ProjectChangeAnalyzer = new ProjectChangeAnalyzer(this.#rushConfiguration);
    const { matchedProjects, ...analyzerOptions } = this.#options;

    const options: IGetChangedProjectsOptions = {
      terminal,
      targetBranchName: unscopedSelector,
      ...analyzerOptions
    };

    const projects: Set<RushConfigurationProject> =
      await projectChangeAnalyzer.getChangedProjectsAsync(options);
    for (const project of projects) {
      matchedProjects?.add(project);
    }
    return projects;
  }

  public getCompletions(): Iterable<string> {
    return [this.#rushConfiguration.repositoryDefaultBranch, 'HEAD~1', 'HEAD'];
  }
}
