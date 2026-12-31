// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import type { DumpOptions, LoadOptions } from 'js-yaml';

import { Objects } from '@rushstack/node-core-library';

import { PNPM_SHRINKWRAP_YAML_FORMAT } from './PnpmYamlCommon';

export interface IPnpmYamlCodec {
  parse(contents: string, options?: LoadOptions): unknown;
  /**
   * Parses every document, such as a PNPM 12 configuration dependency lockfile followed by the
   * workspace lockfile.
   */
  parseAll(contents: string, options?: LoadOptions): unknown[];
  serialize(value: unknown, options?: DumpOptions): string;
}

interface IYamlNode {
  start: number;
  end: number;
  kind: string | undefined;
  value: unknown;
  children: IYamlNode[];
}

interface IScalarEdit {
  start: number;
  end: number;
  text: string;
}

export interface IPnpmNativePackageSnapshot {
  resolution?: { directory?: string };
  version?: string;
  dependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
  peerDependenciesMeta?: Record<string, { optional?: boolean }>;
}

export interface IPnpmNativeImporter {
  specifiers?: Record<string, string>;
  dependencies?: Record<string, string | { specifier: string; version: string }>;
  devDependencies?: Record<string, string | { specifier: string; version: string }>;
  optionalDependencies?: Record<string, string | { specifier: string; version: string }>;
}

export interface IPnpmNativeLockfile {
  lockfileVersion: string | number;
  importers?: Record<string, IPnpmNativeImporter>;
  packages?: Record<string, IPnpmNativePackageSnapshot>;
  snapshots?: Record<string, IPnpmNativePackageSnapshot>;
}

/**
 * Edits native lockfile scalars without normalizing its importers, snapshots, or formatting.
 */
export class PnpmLockfileEditor {
  public readonly data: IPnpmNativeLockfile;

  readonly #contents: string;
  readonly #root: IYamlNode;
  readonly #edits: Map<number, IScalarEdit> = new Map();
  readonly #yaml: IPnpmYamlCodec;

  private constructor(contents: string, yaml: IPnpmYamlCodec) {
    this.#yaml = yaml;
    this.#contents = contents;
    // js-yaml excludes an initial BOM from its listener positions.
    const positionOffset: number = contents.startsWith('\uFEFF') ? 1 : 0;
    const stack: IYamlNode[] = [];
    let root: IYamlNode | undefined;

    this.data = this.#yaml.parse(contents, {
      listener: (event, state) => {
        if (event === 'open') {
          stack.push({
            start: state.position + positionOffset,
            end: state.position + positionOffset,
            kind: undefined,
            value: undefined,
            children: []
          });
        } else {
          const node: IYamlNode = stack.pop()!;
          node.end = state.position + positionOffset;
          node.kind = state.kind ?? undefined;
          node.value = state.result;
          if (stack.length > 0) {
            stack[stack.length - 1].children.push(node);
          } else {
            root = node;
          }
        }
      }
    }) as IPnpmNativeLockfile;

    if (!root || root.kind !== 'mapping' || !this.data || !this.data.lockfileVersion) {
      throw new Error('Expected a PNPM lockfile mapping.');
    }

    this.#root = root;
  }

  public static async createAsync(contents: string): Promise<PnpmLockfileEditor> {
    return new PnpmLockfileEditor(contents, await PnpmLockfileEditor.loadYamlAsync());
  }

  /**
   * Loads the shared codec for native edits and normalized lockfile hashing.
   */
  public static async loadYamlAsync(): Promise<IPnpmYamlCodec> {
    const yaml: typeof import('js-yaml') = await import('js-yaml');
    return {
      parse: (contents: string, options?: LoadOptions): unknown => yaml.load(contents, options),
      parseAll: (contents: string, options?: LoadOptions): unknown[] =>
        yaml.loadAll(contents, undefined, options),
      serialize: (value: unknown, options: DumpOptions = PNPM_SHRINKWRAP_YAML_FORMAT): string =>
        yaml.dump(value, options)
    };
  }

  /**
   * Replace an existing string scalar at a mapping path. Structural changes and shared anchors are
   * rejected so the remaining lockfile text and dependency selections can stay unchanged.
   */
  public updateScalar(propertyPath: readonly string[], value: string): void {
    let node: IYamlNode = this.#root;
    let parent: Record<string, unknown> = this.data as unknown as Record<string, unknown>;

    for (let index: number = 0; index < propertyPath.length; index++) {
      if (node.kind !== 'mapping' || this.#hasAnchor(node)) {
        throw new Error(`Cannot safely edit the lockfile field "${propertyPath.join('.')}".`);
      }

      const property: string = propertyPath[index];
      let child: IYamlNode | undefined;
      for (let childIndex: number = 0; childIndex + 1 < node.children.length; childIndex += 2) {
        if (String(node.children[childIndex].value) === property) {
          child = node.children[childIndex + 1];
          break;
        }
      }

      if (!child) {
        throw new Error(`Cannot find the lockfile field "${propertyPath.join('.')}".`);
      }

      if (index + 1 === propertyPath.length) {
        node = child;
      } else {
        parent = parent[property] as Record<string, unknown>;
        node = child;
      }
    }

    if (node.kind !== 'scalar' || this.#hasAnchor(node) || typeof node.value !== 'string') {
      throw new Error(`Cannot safely edit the lockfile field "${propertyPath.join('.')}".`);
    }

    if (node.value === value) {
      this.#edits.delete(node.start);
      parent[propertyPath[propertyPath.length - 1]] = value;
      return;
    }

    const original: string = this.#contents.slice(node.start, node.end);
    const leading: string = this.#getLeadingTrivia(original);
    const trailing: string = original.match(/\s*$/)?.[0] ?? '';
    const scalar: string = original.slice(leading.length, original.length - trailing.length);
    if (/^[&*!]/.test(scalar)) {
      throw new Error(`Cannot safely edit an anchored or tagged lockfile scalar.`);
    }
    if (/^[>|]/.test(scalar)) {
      throw new Error('Cannot safely edit a block-style lockfile scalar.');
    }

    const quote: "'" | '"' | undefined = scalar.startsWith("'")
      ? "'"
      : scalar.startsWith('"')
        ? '"'
        : undefined;
    const text: string = this.#yaml
      .serialize(value, {
        ...PNPM_SHRINKWRAP_YAML_FORMAT,
        lineWidth: -1,
        quotingType: quote ?? "'",
        forceQuotes: quote !== undefined || /[,[\]{}]/.test(value)
      })
      .trimEnd();

    this.#edits.set(node.start, {
      start: node.start + leading.length,
      end: node.end - trailing.length,
      text
    });
    parent[propertyPath[propertyPath.length - 1]] = value;
  }

  /**
   * Apply the recorded scalar edits and verify that no other parsed YAML values changed.
   */
  public serialize(): string {
    let result: string = this.#contents;
    let previousStart: number = result.length;
    for (const edit of [...this.#edits.values()].sort((a, b) => b.start - a.start)) {
      if (edit.end > previousStart) {
        throw new Error('Overlapping PNPM lockfile edits are not supported.');
      }
      result = result.slice(0, edit.start) + edit.text + result.slice(edit.end);
      previousStart = edit.start;
    }

    if (!Objects.areDeepEqual(this.#yaml.parse(result), this.data)) {
      throw new Error('The version update would make unrelated changes to the PNPM lockfile.');
    }

    return result;
  }

  #hasAnchor(node: IYamlNode): boolean {
    const contents: string = this.#contents.slice(node.start, node.end);
    return /^[&*!]/.test(contents.slice(this.#getLeadingTrivia(contents).length));
  }

  #getLeadingTrivia(contents: string): string {
    return contents.match(/^(?:\s|#[^\r\n]*(?:\r\n|\r|\n|$))*/)?.[0] ?? '';
  }
}
