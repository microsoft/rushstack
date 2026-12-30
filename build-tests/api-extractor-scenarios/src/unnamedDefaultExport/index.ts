// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import * as functionNamespace from './unnamedFunction';
import * as classNamespace from './unnamedClass';

export { functionNamespace, classNamespace };
export { default as renamedFunction } from './unnamedOverloads';
export { default as RenamedClass } from './unnamedAbstractClass';

/** @public */
export default function (): void {}
