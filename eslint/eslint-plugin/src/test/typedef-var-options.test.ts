// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import type { RuleTester } from '@typescript-eslint/rule-tester';
import type { TSESLint, TSESTree } from '@typescript-eslint/utils';

import { getRuleTesterWithoutProject } from './ruleTester';
import { typedefVar } from '../typedef-var';

const ruleTester: RuleTester = getRuleTesterWithoutProject();

ruleTester.run('typedef-var options', typedefVar, {
  valid: [
    { code: 'function f() { const local = 1; }' },
    { code: 'const f = (value) => value;' },
    { code: 'function f(value) {}' },
    { code: 'function f() { const local = 1; }', options: [{}] },
    {
      code: 'function f(value) { const local = 1; } const callback = (value) => value;',
      options: [{}]
    },
    { code: 'function f() { const local: number = 1; }', options: [{ localVariables: true }] },
    { code: 'for (const item of items) {} for (const key in input) {}', options: [{ localVariables: true }] },
    { code: 'const { value } = input; const [first] = items;', options: [{ localVariables: true }] },
    { code: 'const value = { x: 1 } as const satisfies { x: number };', options: [{ localVariables: true }] },
    { code: 'const f: () => void = () => {};', options: [{ variableDeclarationIgnoreFunction: false }] },
    { code: 'function f({ value }: IOptions, [first]: string[]) {}', options: [{ parameter: true }] },
    { code: 'items.map(({ value }) => value);', options: [{ arrowParameter: true }] },
    { code: 'function f(value: string = "", ...rest: string[]) {}', options: [{ parameter: true }] },
    {
      code: 'function f(...[first]) {} function g(...{ length }) {}',
      options: [{ parameter: true }]
    },
    {
      code: 'const f = (...[first]) => first; const g = (...{ length }) => length;',
      options: [{ arrowParameter: true }]
    },
    { code: 'class C { constructor(private value: string = "") {} }', options: [{ parameter: true }] },
    { code: 'new Promise<void>((resolve, reject) => resolve());', options: [{ arrowParameter: true }] },
    { code: 'new Promise(function (resolve, reject) { resolve(); });', options: [{ parameter: true }] },
    {
      code: 'type Promise = unknown; new Promise<void>((resolve) => resolve());',
      options: [{ arrowParameter: true }]
    },
    {
      code: 'interface Promise<T> {} new Promise<void>((resolve) => resolve());',
      languageOptions: { parserOptions: { sourceType: 'script' } },
      options: [{ arrowParameter: true }]
    },
    {
      code: 'type Promise = unknown; new Promise(function (resolve) {});',
      languageOptions: { parserOptions: { sourceType: 'script' } },
      options: [{ parameter: true }]
    },
    {
      code: 'function f(value = new Promise((resolve) => resolve())) { let Promise = other; }',
      options: [{ arrowParameter: true }]
    },
    {
      code: 'function f() { switch (new Promise((resolve) => resolve())) { default: const Promise = other; } }',
      options: [{ arrowParameter: true }]
    },
    {
      code: 'function f(value: unknown = new Promise(function Promise(resolve) { resolve(); })) { var Promise = other; }',
      options: [{ parameter: true }]
    },
    {
      code: 'declare function f(value: string): void; abstract class C { abstract f(value: string): void; }',
      options: [{ parameter: true }]
    },
    { code: 'declare function f(value): void; abstract class C { abstract f(value): void; }' },
    { code: 'new Promise((Promise) => Promise());', options: [{ arrowParameter: true }] },
    {
      code: 'new Promise((resolve) => { const Promise: string = ""; resolve(); });',
      options: [{ arrowParameter: true }]
    }
  ],
  invalid: [
    {
      code: 'function f() { const local = 1; }',
      options: [{ localVariables: true }],
      errors: [{ messageId: 'expected-typedef-named' }]
    },
    {
      code: 'class C { method() { const local = 1; } }',
      options: [{ localVariables: true }],
      errors: [{ messageId: 'expected-typedef-named' }]
    },
    {
      code: 'function f(value) {}',
      options: [{ parameter: true }],
      errors: [{ messageId: 'expected-typedef-named' }]
    },
    {
      code: 'declare function f(value): void;',
      options: [{ parameter: true }],
      errors: [{ messageId: 'expected-typedef-named' }]
    },
    {
      code: 'function f(value): void; function f(value: string): void {}',
      options: [{ parameter: true }],
      errors: [{ messageId: 'expected-typedef-named' }]
    },
    {
      code: 'abstract class C { abstract f(value): void; }',
      options: [{ parameter: true }],
      errors: [{ messageId: 'expected-typedef-named' }]
    },
    {
      code: 'const callback: Function = function (value) {};',
      options: [{ parameter: true }],
      errors: [{ messageId: 'expected-typedef-named' }]
    },
    {
      code: 'const f = () => {}; const g = function () {};',
      options: [{ variableDeclarationIgnoreFunction: false }],
      errors: [{ messageId: 'expected-typedef-named' }, { messageId: 'expected-typedef-named' }]
    },
    {
      code: 'function f() { const callback = () => {}; }',
      options: [{ localVariables: true, variableDeclarationIgnoreFunction: false }],
      errors: [{ messageId: 'expected-typedef-named' }]
    },
    {
      code: 'function f() { for (let index = 0; index < 3; index++) {} }',
      options: [{ localVariables: true }],
      errors: [{ messageId: 'expected-typedef-named' }]
    },
    {
      code: 'items.map((item, index) => index);',
      options: [{ arrowParameter: true }],
      errors: [{ messageId: 'expected-typedef-named' }, { messageId: 'expected-typedef-named' }]
    },
    {
      code: 'function f(value = "", ...rest) {}',
      options: [{ parameter: true }],
      errors: [{ messageId: 'expected-typedef-named' }, { messageId: 'expected-typedef-named' }]
    },
    {
      code: 'const f = (...rest) => rest;',
      options: [{ arrowParameter: true }],
      errors: [{ messageId: 'expected-typedef-named' }]
    },
    {
      code: 'class C { constructor(private value = "") {} }',
      options: [{ parameter: true }],
      errors: [{ messageId: 'expected-typedef-named' }]
    },
    {
      code: 'function f(Promise: Function) { new Promise((resolve) => resolve()); }',
      options: [{ arrowParameter: true }],
      errors: [{ messageId: 'expected-typedef-named' }]
    },
    {
      code: 'function Promise(executor: Function) {} interface Promise<T> {} new Promise((resolve) => resolve());',
      languageOptions: { parserOptions: { sourceType: 'script' } },
      options: [{ arrowParameter: true }],
      errors: [{ messageId: 'expected-typedef-named' }]
    },
    {
      code: 'function f(Promise: Function, value = new Promise((resolve) => resolve())) {}',
      options: [{ arrowParameter: true }],
      errors: [{ messageId: 'expected-typedef-named' }]
    },
    {
      code: 'function f(Promise: Function) { switch (new Promise((resolve) => resolve())) {} }',
      options: [{ arrowParameter: true }],
      errors: [{ messageId: 'expected-typedef-named' }]
    },
    {
      code: 'function f(Promise: Function) { { type Promise = unknown; new Promise((resolve) => resolve()); } }',
      options: [{ arrowParameter: true }],
      errors: [{ messageId: 'expected-typedef-named' }]
    },
    {
      code: 'const { Promise } = other; new Promise(function (resolve) {});',
      options: [{ parameter: true }],
      errors: [{ messageId: 'expected-typedef-named' }]
    }
  ]
});

const legacyScopeRule: typeof typedefVar = {
  ...typedefVar,
  create(context: Parameters<typeof typedefVar.create>[0]): TSESLint.RuleListener {
    const sourceCode: TSESLint.SourceCode = context.sourceCode;
    let currentNode: TSESTree.Node = sourceCode.ast;
    const legacySourceCode: TSESLint.SourceCode = Object.create(sourceCode, {
      getScope: { value: undefined }
    });
    const legacyContext: typeof context = Object.create(context, {
      sourceCode: { value: undefined },
      getSourceCode: { value: (): TSESLint.SourceCode => legacySourceCode },
      getScope: { value: (): TSESLint.Scope.Scope => sourceCode.getScope(currentNode) }
    });
    const listeners: TSESLint.RuleListener = typedefVar.create(legacyContext);
    return {
      ...listeners,
      FunctionExpression(node: TSESTree.FunctionExpression): void {
        currentNode = node;
        listeners.FunctionExpression?.(node);
      },
      ArrowFunctionExpression(node: TSESTree.ArrowFunctionExpression): void {
        currentNode = node;
        listeners.ArrowFunctionExpression?.(node);
      }
    };
  }
};

ruleTester.run('typedef-var legacy scope', legacyScopeRule, {
  valid: [
    { code: 'new Promise(function Promise(resolve) { resolve(); });', options: [{ parameter: true }] },
    {
      code: 'type Promise = unknown; new Promise(function Promise(resolve) { resolve(); });',
      options: [{ parameter: true }]
    },
    {
      code: 'interface Promise<T> {} new Promise<void>((resolve) => resolve());',
      languageOptions: { parserOptions: { sourceType: 'script' } },
      options: [{ arrowParameter: true }]
    },
    {
      code: 'type Promise = unknown; new Promise(function (resolve) {});',
      languageOptions: { parserOptions: { sourceType: 'script' } },
      options: [{ parameter: true }]
    },
    {
      code: 'function f(value = new Promise((resolve) => resolve())) { let Promise = other; }',
      options: [{ arrowParameter: true }]
    },
    {
      code: 'function f() { switch (new Promise((resolve) => resolve())) { default: const Promise = other; } }',
      options: [{ arrowParameter: true }]
    },
    {
      code: 'function f(value: unknown = new Promise(function Promise(resolve) { resolve(); })) { var Promise = other; }',
      options: [{ parameter: true }]
    }
  ],
  invalid: [
    {
      code: 'function Promise(executor: Function) {} interface Promise<T> {} new Promise(function (resolve) {});',
      languageOptions: { parserOptions: { sourceType: 'script' } },
      options: [{ parameter: true }],
      errors: [{ messageId: 'expected-typedef-named' }]
    },
    {
      code: 'function f(Promise: Function) { new Promise(function Promise(resolve) { resolve(); }); }',
      options: [{ parameter: true }],
      errors: [{ messageId: 'expected-typedef-named' }]
    },
    {
      code: 'function f(Promise: Function) { new Promise((resolve) => resolve()); }',
      options: [{ arrowParameter: true }],
      errors: [{ messageId: 'expected-typedef-named' }]
    },
    {
      code: 'function f(Promise: Function, value = new Promise((resolve) => resolve())) {}',
      options: [{ arrowParameter: true }],
      errors: [{ messageId: 'expected-typedef-named' }]
    },
    {
      code: 'function f(Promise: Function) { switch (new Promise((resolve) => resolve())) {} }',
      options: [{ arrowParameter: true }],
      errors: [{ messageId: 'expected-typedef-named' }]
    }
  ]
});
