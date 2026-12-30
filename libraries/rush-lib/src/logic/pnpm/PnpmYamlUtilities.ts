// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import type { DumpOptions, LoadOptions } from 'js-yaml';

import { PNPM_SHRINKWRAP_YAML_FORMAT } from './PnpmYamlCommon';

export class PnpmYamlUtilities {
  readonly #yaml: typeof import('js-yaml');

  private constructor(yaml: typeof import('js-yaml')) {
    this.#yaml = yaml;
  }

  public static async createAsync(): Promise<PnpmYamlUtilities> {
    return new PnpmYamlUtilities(await import('js-yaml'));
  }

  public parse(contents: string, options?: LoadOptions): unknown {
    return this.#yaml.load(contents, options);
  }

  public serialize(value: unknown, options: DumpOptions = PNPM_SHRINKWRAP_YAML_FORMAT): string {
    return this.#yaml.dump(value, options);
  }
}
