// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import { type INpmPackageTreeNode, readNpmPackageTreeAsync } from '../readNpmPackageTreeAsync';

function writePackageJson(folderPath: string, name: string): void {
  fs.mkdirSync(folderPath, { recursive: true });
  fs.writeFileSync(path.join(folderPath, 'package.json'), JSON.stringify({ name, version: '1.0.0' }));
}

function getChildNames(node: INpmPackageTreeNode): string[] {
  return node.children.map((child) => child.package.name ?? path.basename(child.path));
}

describe(readNpmPackageTreeAsync.name, () => {
  let tempFolder: string;

  beforeEach(() => {
    tempFolder = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'rush-npm-tree-')));
  });

  afterEach(() => {
    fs.rmSync(tempFolder, { recursive: true, force: true });
  });

  it('reads nested, scoped and symlinked packages', async () => {
    const rootFolder: string = path.join(tempFolder, 'root');
    writePackageJson(rootFolder, 'root');
    writePackageJson(path.join(rootFolder, 'node_modules', 'b'), 'b');
    writePackageJson(path.join(rootFolder, 'node_modules', 'b', 'node_modules', 'c'), 'c');
    writePackageJson(path.join(rootFolder, 'node_modules', '@scope', 'a'), '@scope/a');
    fs.mkdirSync(path.join(rootFolder, 'node_modules', '.bin'));

    const linkTargetFolder: string = path.join(tempFolder, 'link-target');
    writePackageJson(linkTargetFolder, 'linked');
    writePackageJson(path.join(linkTargetFolder, 'node_modules', 'd'), 'd');
    fs.symlinkSync(linkTargetFolder, path.join(rootFolder, 'node_modules', 'linked'), 'junction');

    const root: INpmPackageTreeNode = await readNpmPackageTreeAsync(rootFolder);

    expect(root.package.name).toEqual('root');
    expect(root.error).toBeUndefined();
    expect(getChildNames(root)).toEqual(['@scope/a', 'b', 'linked']);

    const [scoped, b, linked] = root.children;
    expect(scoped.path).toEqual(path.join(rootFolder, 'node_modules', '@scope', 'a'));
    expect(getChildNames(b)).toEqual(['c']);

    expect(linked.isLink).toBe(true);
    expect(linked.path).toEqual(path.join(rootFolder, 'node_modules', 'linked'));
    expect(linked.realpath).toEqual(linkTargetFolder);
    expect(getChildNames(linked)).toEqual(['d']);
  });

  it('records an error for a folder without a package.json file', async () => {
    const rootFolder: string = path.join(tempFolder, 'root');
    writePackageJson(rootFolder, 'root');
    fs.mkdirSync(path.join(rootFolder, 'node_modules', 'no-package-json'), { recursive: true });

    const root: INpmPackageTreeNode = await readNpmPackageTreeAsync(rootFolder);

    expect(root.children).toHaveLength(1);
    expect(root.children[0].error).toBeDefined();
    expect(root.children[0].package).toEqual({});
  });
});
