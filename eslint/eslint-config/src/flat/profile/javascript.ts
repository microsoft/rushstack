// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

// This profile enables lint rules intended for a project that is written in plain JavaScript and has no
// tsconfig.json.  It applies the rules from the other profiles that do not depend on TypeScript syntax
// or type information.

import type { Linter } from 'eslint';
import { globalIgnores } from 'eslint/config';

import { commonConfig } from './_common';

// These are the plugin rules that are also useful for JavaScript.
const javascriptPluginRules: ReadonlySet<string> = new Set([
  '@rushstack/hoist-jest-mock',
  '@rushstack/security/no-unsafe-regexp',
  '@typescript-eslint/no-array-constructor',
  '@typescript-eslint/no-unused-vars',
  '@typescript-eslint/no-use-before-define',
  'promise/param-names'
]);

function isJavaScriptRule(name: string): boolean {
  // Use all rules from the ESLint core, except that "use strict" is only redundant when using the TypeScript
  // compiler or ECMAScript modules.
  return name.includes('/') ? javascriptPluginRules.has(name) : name !== 'strict';
}

function getJavaScriptGlobs(typescriptGlob: string): string[] {
  return typescriptGlob.endsWith('.tsx')
    ? [typescriptGlob.replace(/\.tsx$/, '.jsx')]
    : ['.js', '.cjs', '.mjs'].map((extension) => typescriptGlob.replace(/\.ts$/, extension));
}

const config: Linter.Config[] = [
  // Unlike the other profiles, "lib" is not ignored.  JavaScript projects often use it for their source code.
  globalIgnores(['dist/**', 'temp/**', 'coverage/**']) as Linter.Config
];

for (const { files, languageOptions, rules = {}, ...rest } of commonConfig) {
  // The entries without "files" are the global ignores for TypeScript projects.
  if (files) {
    config.push({
      ...rest,
      files: files.flat().flatMap(getJavaScriptGlobs),
      ...(languageOptions && {
        languageOptions: {
          parser: languageOptions.parser,
          parserOptions: { ecmaFeatures: { jsx: true } }
        }
      }),
      rules: Object.fromEntries(Object.entries(rules).filter(([name]) => isJavaScriptRule(name)))
    });
  }
}

export = config;
