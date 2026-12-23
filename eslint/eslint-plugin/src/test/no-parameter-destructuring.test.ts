// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import type { RuleTester } from '@typescript-eslint/rule-tester';

import { getRuleTesterWithoutProject } from './ruleTester';
import { noParameterDestructuringRule } from '../no-parameter-destructuring';

const ruleTester: RuleTester = getRuleTesterWithoutProject();

ruleTester.run('no-parameter-destructuring', noParameterDestructuringRule, {
  valid: [
    'function f(input: IOptions) { const { value } = input; return value; }',
    'function f(values: string[]) { let [first] = values; first = "updated"; return first; }',
    'const { value } = input; const [first] = values;',
    'items.map((item) => { const { value } = item; return value; });',
    {
      code: 'promise.then(({ a }) => a);',
      options: [{ allowExpressionBodyArrowFunctions: true }]
    },
    {
      code: 'promise.then(async ({ a, b }) => await c(a, b));',
      options: [{ allowExpressionBodyArrowFunctions: true }]
    },
    {
      code: 'items.map(([first] = []) => first);',
      options: [{ allowExpressionBodyArrowFunctions: true }]
    },
    {
      code: 'const f = (...[first]) => first;',
      options: [{ allowExpressionBodyArrowFunctions: true }]
    }
  ],
  invalid: [
    {
      code: 'function f({ value }, [first]) {}',
      errors: [{ messageId: 'parameter-destructuring' }, { messageId: 'parameter-destructuring' }]
    },
    {
      code: 'const f = function ({ value }) {};',
      errors: [{ messageId: 'parameter-destructuring' }]
    },
    {
      code: 'items.map(({ value }) => value);',
      errors: [{ messageId: 'parameter-destructuring' }]
    },
    {
      code: 'items.map(({ value }) => value);',
      options: [{ allowExpressionBodyArrowFunctions: false }],
      errors: [{ messageId: 'parameter-destructuring' }]
    },
    {
      code: 'promise.then(({ a }) => { return a; }); promise.then(async ({ a, b }) => { return await c(a, b); });',
      options: [{ allowExpressionBodyArrowFunctions: true }],
      errors: [{ messageId: 'parameter-destructuring' }, { messageId: 'parameter-destructuring' }]
    },
    {
      code: 'function f({ value }) {} const g = function ({ value }) {};',
      options: [{ allowExpressionBodyArrowFunctions: true }],
      errors: [{ messageId: 'parameter-destructuring' }, { messageId: 'parameter-destructuring' }]
    },
    {
      code: 'items.map((item) => (({ value }) => { return value; }));',
      options: [{ allowExpressionBodyArrowFunctions: true }],
      errors: [{ messageId: 'parameter-destructuring' }]
    },
    {
      code: 'test("page", async ({ page }) => {});',
      errors: [{ messageId: 'parameter-destructuring' }]
    },
    {
      code: 'function f({ value } = defaults) {}',
      errors: [{ messageId: 'parameter-destructuring' }]
    },
    {
      code: 'function f([first] = []) {}',
      errors: [{ messageId: 'parameter-destructuring' }]
    },
    {
      code: 'function f(...[first, second]) {}',
      errors: [{ messageId: 'parameter-destructuring' }]
    },
    {
      code: 'class C { constructor({ value }) {} method([first]) {} }',
      errors: [{ messageId: 'parameter-destructuring' }, { messageId: 'parameter-destructuring' }]
    },
    {
      code: 'function f({ nested: { value } }) {}',
      errors: [{ messageId: 'parameter-destructuring' }]
    },
    {
      code: 'type Handler = ({ value }: IOptions) => void; declare function f([first]: string[]): void;',
      errors: [{ messageId: 'parameter-destructuring' }, { messageId: 'parameter-destructuring' }]
    },
    {
      code: 'function Panel({ title }: IProps) { return <h1>{title}</h1>; }',
      filename: 'example.tsx',
      errors: [{ messageId: 'parameter-destructuring' }]
    }
  ]
});
