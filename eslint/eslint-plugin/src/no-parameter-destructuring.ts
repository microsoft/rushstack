// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import { AST_NODE_TYPES, type TSESLint, type TSESTree } from '@typescript-eslint/utils';

type MessageIds = 'parameter-destructuring';
interface INoParameterDestructuringOptions {
  allowExpressionBodyArrowFunctions?: boolean;
}

type Options = [INoParameterDestructuringOptions?];

const noParameterDestructuringRule: TSESLint.RuleModule<MessageIds, Options> = {
  defaultOptions: [{}],
  meta: {
    type: 'suggestion',
    schema: [
      {
        type: 'object',
        additionalProperties: false,
        properties: {
          allowExpressionBodyArrowFunctions: {
            type: 'boolean',
            description: 'Allow destructured parameters in arrow functions without a block body.'
          }
        }
      }
    ],
    messages: {
      'parameter-destructuring':
        'Use a named parameter and destructure it inside the body with an explicit const or let declaration.'
    },
    docs: {
      description: 'Disallow destructuring in function parameters',
      url: 'https://www.npmjs.com/package/@rushstack/eslint-plugin'
    }
  },
  create: (context: TSESLint.RuleContext<MessageIds, Options>) => {
    const [options = {}] = context.options;
    const { allowExpressionBodyArrowFunctions = false } = options;

    function checkPattern(node: TSESTree.ObjectPattern | TSESTree.ArrayPattern): void {
      let parameter: TSESTree.Node = node;
      while (parameter.parent) {
        const parent: TSESTree.Node = parameter.parent;
        if (
          (parent.type === AST_NODE_TYPES.AssignmentPattern && parent.left === parameter) ||
          (parent.type === AST_NODE_TYPES.RestElement && parent.argument === parameter) ||
          (parent.type === AST_NODE_TYPES.TSParameterProperty && parent.parameter === parameter)
        ) {
          parameter = parent;
        } else {
          break;
        }
      }

      const owner: TSESTree.Node | undefined = parameter.parent;
      if (
        allowExpressionBodyArrowFunctions &&
        owner?.type === AST_NODE_TYPES.ArrowFunctionExpression &&
        owner.body.type !== AST_NODE_TYPES.BlockStatement
      ) {
        return;
      }

      if (
        owner &&
        'params' in owner &&
        owner.params.some((candidate: TSESTree.Node) => candidate === parameter)
      ) {
        context.report({ node, messageId: 'parameter-destructuring' });
      }
    }

    return {
      ObjectPattern: checkPattern,
      ArrayPattern: checkPattern
    };
  }
};

export { noParameterDestructuringRule };
