// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import type { RushConfigurationProject } from '../../../api/RushConfigurationProject';
import type { Subspace } from '../../../api/Subspace';
import { getSubspaceInstallOrder } from '../doBasicInstallAsync';

describe(getSubspaceInstallOrder.name, () => {
  // Each subspace has one project, which depends on the projects of the listed subspaces.
  const providers: Record<string, string[]> = { app: ['tools'], tools: ['lib'], lib: ['tools'] };

  function getOrder(selection: string[], edges: Record<string, string[]> = providers): string[] {
    const subspaces: Map<string, Subspace> = new Map();
    const dependencies: Map<string, Set<RushConfigurationProject>> = new Map();
    for (const name of Object.keys(edges)) {
      const project = { dependencyProjects: new Set() } as unknown as RushConfigurationProject;
      const subspace = { subspaceName: name, getProjects: () => [project] } as unknown as Subspace;
      Object.assign(project, { subspace });
      subspaces.set(name, subspace);
      dependencies.set(name, project.dependencyProjects as Set<RushConfigurationProject>);
    }
    for (const [name, names] of Object.entries(edges)) {
      for (const provider of names) {
        dependencies.get(name)!.add(subspaces.get(provider)!.getProjects()[0]);
      }
    }
    return getSubspaceInstallOrder(new Set(selection.map((name) => subspaces.get(name)!))).map(
      ({ subspaceName }) => subspaceName
    );
  }

  it('installs the subspaces of dependencies first', () => {
    expect(getOrder(['app', 'tools', 'lib'], { app: ['tools'], tools: ['lib'], lib: [] })).toEqual([
      'lib',
      'tools',
      'app'
    ]);
  });

  it.each([
    [{ app: ['tools'], tools: ['lib'], lib: [] }, ['lib', 'tools', 'app']],
    [providers, ['lib', 'tools', 'app']]
  ])('adds the subspaces of dependencies that were not selected %j', (edges, expected) => {
    expect(getOrder(['app'], edges)).toEqual(expected);
  });

  it.each([
    [
      ['app', 'tools', 'lib'],
      ['lib', 'tools', 'app']
    ],
    [
      ['lib', 'app', 'tools'],
      ['tools', 'lib', 'app']
    ]
  ])('breaks a cycle in selection order %j and installs its consumers after it', (selection, expected) => {
    expect(getOrder(selection)).toEqual(expected);
  });
});
