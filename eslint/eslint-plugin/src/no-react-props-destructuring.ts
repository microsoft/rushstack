// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import { AST_NODE_TYPES, ASTUtils, type TSESLint, type TSESTree } from '@typescript-eslint/utils';

type MessageIds = 'props-in-body';
type ReactFunction =
  | TSESTree.FunctionDeclaration
  | TSESTree.FunctionExpression
  | TSESTree.ArrowFunctionExpression;

const noReactPropsDestructuringRule: TSESLint.RuleModule<MessageIds, []> = {
  defaultOptions: [],
  meta: {
    type: 'suggestion',
    schema: [],
    messages: {
      'props-in-body':
        'Accept a props parameter and destructure it inside the component body, rather than in the signature.'
    },
    docs: {
      description: 'Disallow destructuring React component props in function parameter lists',
      url: 'https://www.npmjs.com/package/@rushstack/eslint-plugin'
    }
  },
  create: (context: TSESLint.RuleContext<MessageIds, []>) => {
    const jsxFunctions: Set<ReactFunction> = new Set();
    const sourceCode: TSESLint.SourceCode = context.sourceCode ?? context.getSourceCode();

    function reactImport(identifier: TSESTree.Identifier): string | undefined {
      const scope: TSESLint.Scope.Scope = sourceCode.getScope?.(identifier) ?? context.getScope();
      const variable: TSESLint.Scope.Variable | null = ASTUtils.findVariable(scope, identifier);
      if (!variable) {
        return identifier.name === 'React' ? '*' : identifier.name === 'JSX' ? 'JSX' : undefined;
      }

      const definition: TSESLint.Scope.Definition | undefined = variable?.defs[0];
      if (
        definition?.type !== 'ImportBinding' ||
        definition.parent.type !== AST_NODE_TYPES.ImportDeclaration ||
        definition.parent.source.value !== 'react'
      ) {
        return undefined;
      }

      const { node } = definition;
      return node.type === AST_NODE_TYPES.ImportSpecifier
        ? node.imported.type === AST_NODE_TYPES.Identifier
          ? node.imported.name
          : node.imported.value
        : '*';
    }

    function isReactType(annotation: TSESTree.TypeNode | undefined, names: readonly string[]): boolean {
      if (annotation?.type === AST_NODE_TYPES.TSUnionType) {
        return annotation.types.some((type: TSESTree.TypeNode) => isReactType(type, names));
      }

      if (annotation?.type !== AST_NODE_TYPES.TSTypeReference) {
        return false;
      }

      const { typeName } = annotation;
      if (typeName.type === AST_NODE_TYPES.Identifier) {
        const imported: string | undefined = reactImport(typeName);
        return !!imported && names.includes(imported);
      }

      if (
        names.includes('ReactElement') &&
        typeName.type === AST_NODE_TYPES.TSQualifiedName &&
        typeName.right.name === 'Element'
      ) {
        const namespace: TSESTree.EntityName | TSESTree.ThisExpression = typeName.left;
        if (namespace.type === AST_NODE_TYPES.Identifier) {
          const imported: string | undefined = reactImport(namespace);
          if (imported === 'JSX') {
            return true;
          }
        } else if (
          namespace.type === AST_NODE_TYPES.TSQualifiedName &&
          namespace.left.type === AST_NODE_TYPES.Identifier &&
          reactImport(namespace.left) === '*' &&
          namespace.right.name === 'JSX'
        ) {
          return true;
        }
      }

      return (
        typeName.type === AST_NODE_TYPES.TSQualifiedName &&
        typeName.left.type === AST_NODE_TYPES.Identifier &&
        reactImport(typeName.left) === '*' &&
        names.includes(typeName.right.name)
      );
    }

    function isReactWrapper(call: TSESTree.CallExpression): boolean {
      const { callee } = call;
      if (callee.type === AST_NODE_TYPES.Identifier) {
        const imported: string | undefined = reactImport(callee);
        return imported === 'memo' || imported === 'forwardRef';
      }

      return (
        callee.type === AST_NODE_TYPES.MemberExpression &&
        !callee.computed &&
        callee.object.type === AST_NODE_TYPES.Identifier &&
        reactImport(callee.object) === '*' &&
        callee.property.type === AST_NODE_TYPES.Identifier &&
        (callee.property.name === 'memo' || callee.property.name === 'forwardRef')
      );
    }

    function recordJsx(node: TSESTree.JSXElement | TSESTree.JSXFragment): void {
      let owner: TSESTree.Node | undefined = node.parent;
      while (owner) {
        if (
          owner.type === AST_NODE_TYPES.FunctionDeclaration ||
          owner.type === AST_NODE_TYPES.FunctionExpression ||
          owner.type === AST_NODE_TYPES.ArrowFunctionExpression
        ) {
          jsxFunctions.add(owner);
          return;
        }

        owner = owner.parent;
      }
    }

    function checkFunction(node: ReactFunction): void {
      const parameter: TSESTree.Parameter | undefined = node.params[0];
      const binding: TSESTree.Node | undefined =
        parameter?.type === AST_NODE_TYPES.AssignmentPattern ? parameter.left : parameter;
      if (binding?.type !== AST_NODE_TYPES.ObjectPattern) {
        return;
      }

      let owner: TSESTree.Node = node;
      let wrapped: boolean = false;
      while (owner.parent?.type === AST_NODE_TYPES.CallExpression && owner.parent.arguments[0] === owner) {
        if (!isReactWrapper(owner.parent)) {
          break;
        }

        wrapped = true;
        owner = owner.parent;
      }

      const declaration: TSESTree.VariableDeclarator | undefined =
        owner.parent?.type === AST_NODE_TYPES.VariableDeclarator ? owner.parent : undefined;
      const name: string | undefined =
        node.id?.name ||
        (declaration?.id.type === AST_NODE_TYPES.Identifier ? declaration.id.name : undefined);
      const functionComponent: boolean = isReactType(declaration?.id.typeAnnotation?.typeAnnotation, [
        'FC',
        'FunctionComponent'
      ]);
      const componentResult: boolean =
        jsxFunctions.has(node) || isReactType(node.returnType?.typeAnnotation, ['ReactElement', 'ReactNode']);
      if (
        functionComponent ||
        (componentResult &&
          (wrapped ||
            /^[A-Z]/.test(name ?? '') ||
            owner.parent?.type === AST_NODE_TYPES.ExportDefaultDeclaration))
      ) {
        context.report({ node: binding, messageId: 'props-in-body' });
      }
    }

    return {
      JSXElement: recordJsx,
      JSXFragment: recordJsx,
      'FunctionDeclaration:exit': checkFunction,
      'FunctionExpression:exit': checkFunction,
      'ArrowFunctionExpression:exit': checkFunction
    };
  }
};

export { noReactPropsDestructuringRule };
