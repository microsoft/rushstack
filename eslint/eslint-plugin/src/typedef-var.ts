// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import type { TSESLint, TSESTree } from '@typescript-eslint/utils';
import { AST_NODE_TYPES } from '@typescript-eslint/utils';

type MessageIds = 'expected-typedef' | 'expected-typedef-named';
interface ITypedefVarOptions {
  localVariables?: boolean;
  variableDeclarationIgnoreFunction?: boolean;
  parameter?: boolean;
  arrowParameter?: boolean;
}

type Options = [ITypedefVarOptions?];

const typedefVar: TSESLint.RuleModule<MessageIds, Options> = {
  defaultOptions: [{}],
  meta: {
    type: 'problem',
    messages: {
      'expected-typedef-named': 'Expected a type annotation.',
      'expected-typedef': 'Expected {{name}} to have a type annotation.'
    },
    schema: [
      {
        type: 'object',
        additionalProperties: false,
        properties: {
          localVariables: {
            type: 'boolean',
            description: 'Also require annotations for variables inside functions and methods.'
          },
          variableDeclarationIgnoreFunction: {
            type: 'boolean',
            description: 'Allow variables initialized directly with a function to omit their annotation.'
          },
          parameter: {
            type: 'boolean',
            description: 'Require annotations for named non-arrow function parameters.'
          },
          arrowParameter: {
            type: 'boolean',
            description: 'Require annotations for named arrow parameters except global Promise executors.'
          }
        }
      }
    ],
    docs: {
      description:
        'Require variable type annotations, with configurable local-variable and parameter checking',
      recommended: 'recommended',
      url: 'https://www.npmjs.com/package/@rushstack/eslint-plugin'
    } as TSESLint.RuleMetaDataDocs
  },

  create: (context: TSESLint.RuleContext<MessageIds, Options>) => {
    const [options = {}] = context.options;
    const {
      localVariables = false,
      variableDeclarationIgnoreFunction = true,
      parameter = false,
      arrowParameter = false
    } = options;

    // This rule implements the variableDeclarationIgnoreFunction=true behavior from
    // @typescript-eslint/typedef
    function isVariableDeclarationIgnoreFunction(node: TSESTree.Node): boolean {
      return (
        node.type === AST_NODE_TYPES.FunctionExpression ||
        node.type === AST_NODE_TYPES.ArrowFunctionExpression
      );
    }

    function getNodeName(node: TSESTree.Parameter | TSESTree.PropertyName): string | undefined {
      return node.type === AST_NODE_TYPES.Identifier ? node.name : undefined;
    }

    function checkParameters(node: TSESTree.FunctionLike): void {
      if (node.type === AST_NODE_TYPES.ArrowFunctionExpression ? !arrowParameter : !parameter) {
        return;
      }

      const { parent } = node;
      if (
        parent?.type === AST_NODE_TYPES.NewExpression &&
        parent.callee.type === AST_NODE_TYPES.Identifier &&
        parent.callee.name === 'Promise' &&
        parent.arguments[0] === node
      ) {
        // Resolve at the constructor, not inside the executor, which can introduce its own Promise binding.
        const sourceCode: TSESLint.SourceCode = context.sourceCode ?? context.getSourceCode();
        let scope: TSESLint.Scope.Scope | null = sourceCode.getScope?.(parent) ?? context.getScope().upper;
        let reference: TSESLint.Scope.Reference | undefined;
        while (scope) {
          reference = scope.references.find(
            (candidate: TSESLint.Scope.Reference) => candidate.identifier === parent.callee
          );
          if (reference) {
            break;
          }

          scope = scope.upper;
        }

        // Resolved references distinguish parameter initializers from bindings only visible in the body.
        if (
          !reference?.resolved?.defs.some(
            (definition: TSESLint.Scope.Definition) =>
              !('isVariableDefinition' in definition) || definition.isVariableDefinition === true
          )
        ) {
          return;
        }
      }

      for (const parameterNode of node.params) {
        const value: TSESTree.Parameter =
          parameterNode.type === AST_NODE_TYPES.TSParameterProperty ? parameterNode.parameter : parameterNode;
        const binding: TSESTree.Node = value.type === AST_NODE_TYPES.AssignmentPattern ? value.left : value;
        if (
          (binding.type === AST_NODE_TYPES.Identifier ||
            (binding.type === AST_NODE_TYPES.RestElement &&
              binding.argument.type === AST_NODE_TYPES.Identifier)) &&
          !binding.typeAnnotation
        ) {
          context.report({ node: binding, messageId: 'expected-typedef-named' });
        }
      }
    }

    return {
      FunctionDeclaration: checkParameters,
      FunctionExpression: checkParameters,
      ArrowFunctionExpression: checkParameters,
      TSDeclareFunction: checkParameters,
      TSEmptyBodyFunctionExpression: checkParameters,
      VariableDeclarator(node: TSESTree.VariableDeclarator): void {
        if (node.id.typeAnnotation) {
          // An explicit type declaration was provided
          return;
        }

        let { init } = node;
        while (init?.type === AST_NODE_TYPES.TSSatisfiesExpression) {
          init = init.expression;
        }

        if (
          init?.type === AST_NODE_TYPES.TSAsExpression &&
          init.typeAnnotation.type === AST_NODE_TYPES.TSTypeReference &&
          init.typeAnnotation.typeName.type === AST_NODE_TYPES.Identifier &&
          init.typeAnnotation.typeName.name === 'const'
        ) {
          // An `as const` type declaration was provided
          return;
        }

        // These are @typescript-eslint/typedef exemptions
        if (
          node.id.type === AST_NODE_TYPES.ArrayPattern /* ArrayDestructuring */ ||
          node.id.type === AST_NODE_TYPES.ObjectPattern /* ObjectDestructuring */ ||
          (variableDeclarationIgnoreFunction && node.init && isVariableDeclarationIgnoreFunction(node.init))
        ) {
          return;
        }

        // Ignore this case:
        //
        //   for (const NODE of thing) { }
        let current: TSESTree.Node | undefined = node.parent;
        while (current) {
          switch (current.type) {
            case AST_NODE_TYPES.VariableDeclaration:
              // Keep looking upwards
              current = current.parent;
              break;
            case AST_NODE_TYPES.ForOfStatement:
            case AST_NODE_TYPES.ForInStatement:
              // Stop traversing and don't report an error
              return;
            default:
              // Stop traversing
              current = undefined;
              break;
          }
        }

        // Is it a local variable?
        current = localVariables ? undefined : node.parent;
        while (current) {
          switch (current.type) {
            // function f() {
            //   const NODE = 123;
            // }
            case AST_NODE_TYPES.FunctionDeclaration:

            // class C {
            //   public m(): void {
            //     const NODE = 123;
            //   }
            // }
            // eslint-disable-next-line no-fallthrough
            case AST_NODE_TYPES.MethodDefinition:

            // let f = function() {
            //   const NODE = 123;
            // }
            // eslint-disable-next-line no-fallthrough
            case AST_NODE_TYPES.FunctionExpression:

            // let f = () => {
            //   const NODE = 123;
            // }
            // eslint-disable-next-line no-fallthrough
            case AST_NODE_TYPES.ArrowFunctionExpression:
              // Stop traversing and don't report an error
              return;
          }

          current = current.parent;
        }

        const nodeName: string | undefined = getNodeName(node.id);
        if (nodeName) {
          context.report({
            node,
            messageId: 'expected-typedef-named',
            data: { name: nodeName }
          });
        } else {
          context.report({
            node,
            messageId: 'expected-typedef'
          });
        }
      }
    };
  }
};

export { typedefVar };
