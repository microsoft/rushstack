// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import type { DumpOptions, LoadOptions } from 'js-yaml';

import { Import } from '@rushstack/node-core-library';

import { PNPM_SHRINKWRAP_YAML_FORMAT } from './PnpmYamlCommon';

const yamlModule: typeof import('js-yaml') = Import.lazy('js-yaml', require);

export function parsePnpmYaml(contents: string, options?: LoadOptions): unknown {
  return yamlModule.load(contents, options);
}

export function serializePnpmYaml(
  value: unknown,
  options: DumpOptions = PNPM_SHRINKWRAP_YAML_FORMAT
): string {
  return yamlModule.dump(value, options);
}
