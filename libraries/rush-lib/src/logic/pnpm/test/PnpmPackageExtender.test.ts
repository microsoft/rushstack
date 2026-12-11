// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import type { IPackageJson } from '@rushstack/node-core-library';

import { createPackageExtender } from '../PnpmPackageExtender';

type PackageJsonTransform = (packageJson: IPackageJson) => IPackageJson;

function getExtender(...args: Parameters<typeof createPackageExtender>): PackageJsonTransform {
  const extender: PackageJsonTransform | undefined = createPackageExtender(...args);
  if (!extender) {
    throw new Error('Expected a package extender');
  }
  return extender;
}

describe(createPackageExtender.name, () => {
  it('returns undefined when there are no package extensions', () => {
    expect(createPackageExtender(undefined)).toBeUndefined();
    expect(createPackageExtender({})).toBeUndefined();
  });

  it('merges all four fields into a package selected by name', () => {
    const extend: PackageJsonTransform = getExtender({
      'lib-a': {
        dependencies: { 'lib-b': '^2.0.0' },
        optionalDependencies: { 'lib-c': '^3.0.0' },
        peerDependencies: { 'lib-d': '*' },
        peerDependenciesMeta: { 'lib-d': { optional: true } }
      }
    });

    expect(extend({ name: 'lib-a', version: '1.0.0', dependencies: { 'lib-x': '1.0.0' } })).toEqual({
      name: 'lib-a',
      version: '1.0.0',
      dependencies: { 'lib-b': '^2.0.0', 'lib-x': '1.0.0' },
      optionalDependencies: { 'lib-c': '^3.0.0' },
      peerDependencies: { 'lib-d': '*' },
      peerDependenciesMeta: { 'lib-d': { optional: true } }
    });
  });

  it('applies a selector with a version range only to versions that satisfy it', () => {
    const extend: PackageJsonTransform = getExtender({
      'lib-a@^1.0.0': { dependencies: { 'lib-b': '^2.0.0' } }
    });

    expect(extend({ name: 'lib-a', version: '1.4.0' }).dependencies).toEqual({ 'lib-b': '^2.0.0' });
    expect(extend({ name: 'lib-a', version: '2.0.0' }).dependencies).toBeUndefined();
  });

  it('reads the scope of a scoped package as part of its name', () => {
    const extend: PackageJsonTransform = getExtender({
      '@scope/lib-a': { dependencies: { 'lib-b': '^2.0.0' } },
      '@scope/lib-c@>=3': { dependencies: { 'lib-d': '^4.0.0' } }
    });

    expect(extend({ name: '@scope/lib-a', version: '1.0.0' }).dependencies).toEqual({ 'lib-b': '^2.0.0' });
    expect(extend({ name: '@scope/lib-c', version: '3.1.0' }).dependencies).toEqual({ 'lib-d': '^4.0.0' });
    expect(extend({ name: '@scope/lib-c', version: '2.9.0' }).dependencies).toBeUndefined();
    expect(extend({ name: 'lib-a', version: '1.0.0' }).dependencies).toBeUndefined();
  });

  it("keeps the package's own entry when the extension declares the same dependency", () => {
    const extend: PackageJsonTransform = getExtender({
      'lib-a': { dependencies: { 'lib-b': '^2.0.0', 'lib-c': '^3.0.0' } }
    });

    expect(
      extend({ name: 'lib-a', version: '1.0.0', dependencies: { 'lib-b': '1.0.0' } }).dependencies
    ).toEqual({ 'lib-b': '1.0.0', 'lib-c': '^3.0.0' });
  });

  it('applies every selector that matches the package', () => {
    const extend: PackageJsonTransform = getExtender({
      'lib-a': { dependencies: { 'lib-b': '^2.0.0' } },
      'lib-a@1': { peerDependencies: { 'lib-c': '*' } },
      'lib-a@2': { dependencies: { 'lib-d': '^4.0.0' } }
    });

    const result: IPackageJson = extend({ name: 'lib-a', version: '1.0.0' });
    expect(result.dependencies).toEqual({ 'lib-b': '^2.0.0' });
    expect(result.peerDependencies).toEqual({ 'lib-c': '*' });
  });

  it('does not modify its input', () => {
    const extend: PackageJsonTransform = getExtender({
      'lib-a': { dependencies: { 'lib-b': '^2.0.0' } }
    });
    const input: IPackageJson = { name: 'lib-a', version: '1.0.0', dependencies: { 'lib-x': '1.0.0' } };
    const unrelated: IPackageJson = { name: 'lib-z', version: '1.0.0' };

    expect(extend(input)).not.toBe(input);
    expect(input).toEqual({ name: 'lib-a', version: '1.0.0', dependencies: { 'lib-x': '1.0.0' } });
    expect(extend(unrelated)).toBe(unrelated);
  });
});
