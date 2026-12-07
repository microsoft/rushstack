// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import * as path from 'node:path';

import { FileConstants, FileSystem, JsonFile } from '@rushstack/node-core-library';

import type { IRushTempPackageJson } from '../base/BasePackage';

/**
 * A package folder found by {@link readNpmPackageTreeAsync}.
 */
export interface INpmPackageTreeNode {
  /**
   * The package.json contents, or an empty object if it could not be read.
   */
  package: IRushTempPackageJson;

  /**
   * The folder path, as reached through its parent's node_modules folder.
   */
  path: string;

  /**
   * The folder path with symlinks resolved.
   */
  realpath: string;

  /**
   * True if `path` is a symlink.
   */
  isLink: boolean;

  /**
   * The error from resolving the folder or reading its package.json file, if any.
   */
  error: Error | undefined;

  /**
   * The packages in this package's node_modules folder, sorted by package name.
   * Nodes with the same `realpath` share this array.
   */
  children: INpmPackageTreeNode[];
}

/**
 * Reads the package folder tree under `rootFolderPath`, following the same rules as the deprecated
 * "read-package-tree" package that this replaces:
 *
 * - The children of a package are the folders in its node_modules folder, including scoped
 *   folders such as `@scope/name`, and excluding names that start with ".".
 * - A symlinked package shares its children with its target folder.
 * - Each real folder is only walked once.
 * - An error reading a package.json file is recorded in the node's `error` field.
 */
export async function readNpmPackageTreeAsync(rootFolderPath: string): Promise<INpmPackageTreeNode> {
  const childrenByRealPath: Map<string, INpmPackageTreeNode[]> = new Map();
  const walkedRealPaths: Set<string> = new Set();

  const rootRealPath: string = await FileSystem.getRealPathAsync(rootFolderPath);
  const root: INpmPackageTreeNode = await _loadNodeAsync(
    rootFolderPath,
    rootRealPath,
    childrenByRealPath
  );

  const queue: INpmPackageTreeNode[] = [root];
  for (let node: INpmPackageTreeNode | undefined = queue.shift(); node; node = queue.shift()) {
    if (walkedRealPaths.has(node.realpath)) {
      continue;
    }
    walkedRealPaths.add(node.realpath);

    await _loadChildrenAsync(node, childrenByRealPath);
    for (const child of node.children) {
      if (!walkedRealPaths.has(child.realpath)) {
        queue.push(child);
      }
    }
  }

  return root;
}

async function _loadChildrenAsync(
  node: INpmPackageTreeNode,
  childrenByRealPath: Map<string, INpmPackageTreeNode[]>
): Promise<void> {
  const nodeModulesFolderPath: string = path.join(node.path, 'node_modules');
  let nodeModulesRealPath: string;
  let childNames: string[];
  try {
    nodeModulesRealPath = await FileSystem.getRealPathAsync(nodeModulesFolderPath);
    childNames = await _readPackageFolderNamesAsync(nodeModulesFolderPath);
  } catch (error) {
    if (FileSystem.isNotExistError(error as Error) || FileSystem.isNotDirectoryError(error as Error)) {
      // A package without a node_modules folder has no children
      return;
    }
    throw error;
  }

  const children: INpmPackageTreeNode[] = await Promise.all(
    childNames.map(async (childName: string) => {
      const childPhysicalPath: string = path.join(nodeModulesRealPath, childName);
      let childRealPath: string;
      try {
        childRealPath = await FileSystem.getRealPathAsync(childPhysicalPath);
      } catch (error) {
        // For example, a broken symlink
        return {
          package: {} as IRushTempPackageJson,
          path: path.join(nodeModulesFolderPath, childName),
          realpath: childPhysicalPath,
          isLink: false,
          error: error as Error,
          children: _getChildrenArray(childPhysicalPath, childrenByRealPath)
        };
      }

      const child: INpmPackageTreeNode = await _loadNodeAsync(
        path.join(nodeModulesFolderPath, childName),
        childRealPath,
        childrenByRealPath
      );
      child.isLink = childPhysicalPath !== childRealPath;
      return child;
    })
  );

  node.children.push(...children);
  node.children.sort(_compareNodes);
}

async function _loadNodeAsync(
  logicalPath: string,
  realPath: string,
  childrenByRealPath: Map<string, INpmPackageTreeNode[]>
): Promise<INpmPackageTreeNode> {
  let packageJson: IRushTempPackageJson = {} as IRushTempPackageJson;
  let error: Error | undefined;
  try {
    packageJson = await JsonFile.loadAsync(path.join(realPath, FileConstants.PackageJson));
  } catch (e) {
    error = e as Error;
  }

  return {
    package: packageJson,
    path: logicalPath,
    realpath: realPath,
    isLink: false,
    error,
    children: _getChildrenArray(realPath, childrenByRealPath)
  };
}

function _getChildrenArray(
  realPath: string,
  childrenByRealPath: Map<string, INpmPackageTreeNode[]>
): INpmPackageTreeNode[] {
  let children: INpmPackageTreeNode[] | undefined = childrenByRealPath.get(realPath);
  if (!children) {
    children = [];
    childrenByRealPath.set(realPath, children);
  }
  return children;
}

/**
 * Returns the folder names in a node_modules folder, with each scoped package as `@scope/name`.
 */
async function _readPackageFolderNamesAsync(nodeModulesFolderPath: string): Promise<string[]> {
  const result: string[] = [];
  for (const name of await FileSystem.readFolderItemNamesAsync(nodeModulesFolderPath)) {
    if (name.startsWith('.')) {
      continue;
    }

    if (name.startsWith('@')) {
      let scopedNames: string[];
      try {
        scopedNames = await FileSystem.readFolderItemNamesAsync(path.join(nodeModulesFolderPath, name));
      } catch (error) {
        if (FileSystem.isNotDirectoryError(error as Error)) {
          continue;
        }
        throw error;
      }

      for (const scopedName of scopedNames) {
        if (!scopedName.startsWith('.')) {
          result.push(`${name}/${scopedName}`);
        }
      }
    } else {
      result.push(name);
    }
  }

  return result;
}

function _compareNodes(a: INpmPackageTreeNode, b: INpmPackageTreeNode): number {
  const aKey: string = a.package.name ? a.package.name.toLowerCase() : a.path;
  const bKey: string = b.package.name ? b.package.name.toLowerCase() : b.path;
  return aKey > bKey ? 1 : aKey < bKey ? -1 : 0;
}
