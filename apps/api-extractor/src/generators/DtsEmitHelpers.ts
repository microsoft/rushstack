// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import * as ts from 'typescript';

import { InternalError } from '@rushstack/node-core-library';

import type { CollectorEntity } from '../collector/CollectorEntity';
import { AstImport, AstImportKind } from '../analyzer/AstImport';
import { AstDeclaration } from '../analyzer/AstDeclaration';
import type { Collector } from '../collector/Collector';
import type { Span } from '../analyzer/Span';
import type { IndentedWriter } from './IndentedWriter';
import { SourceFileLocationFormatter } from '../analyzer/SourceFileLocationFormatter';
import { TypeScriptHelpers } from '../analyzer/TypeScriptHelpers';
import { SyntaxHelpers } from '../analyzer/SyntaxHelpers';
import { ExtractorMessageId } from '../api/ExtractorMessageId';

function getReferencedName(entity: CollectorEntity): string {
  const { nameForEmit } = entity;
  if (!nameForEmit) {
    throw new InternalError('referencedEntry.nameForEmit is undefined');
  }
  return nameForEmit;
}

function collectIdentifiers(body: string): Set<string> {
  const names: Set<string> = new Set();
  function visit(node: ts.Node): void {
    if (ts.isIdentifier(node)) {
      names.add(node.text);
    } else {
      ts.forEachChild(node, visit);
    }
  }

  // Parse only the emitted declarations: trimming comments and string contents are not references.
  visit(
    ts.createSourceFile('body.d.ts', body, {
      languageVersion: ts.ScriptTarget.Latest,
      jsDocParsingMode: ts.JSDocParsingMode.ParseNone
    })
  );
  return names;
}

/**
 * Some common code shared between DtsRollupGenerator and ApiReportGenerator.
 */
export class DtsEmitHelpers {
  public static emitImports(writer: IndentedWriter, collector: Collector, trimmedBody?: string): void {
    const names: Set<string> | undefined =
      trimmedBody === undefined ? undefined : collectIdentifiers(trimmedBody);
    for (const entity of collector.entities) {
      if (entity.astEntity instanceof AstImport && (!names || names.has(getReferencedName(entity)))) {
        DtsEmitHelpers.emitImport(writer, entity, entity.astEntity);
      }
    }
  }

  public static emitImport(
    writer: IndentedWriter,
    collectorEntity: CollectorEntity,
    astImport: AstImport
  ): void {
    const importPrefix: string = astImport.isTypeOnlyEverywhere ? 'import type' : 'import';

    switch (astImport.importKind) {
      case AstImportKind.DefaultImport:
        if (collectorEntity.nameForEmit !== astImport.exportName) {
          writer.write(`${importPrefix} { default as ${collectorEntity.nameForEmit} }`);
        } else {
          writer.write(`${importPrefix} ${astImport.exportName}`);
        }
        writer.writeLine(` from '${astImport.modulePath}';`);
        break;
      case AstImportKind.NamedImport:
        if (collectorEntity.nameForEmit === astImport.exportName) {
          writer.write(`${importPrefix} { ${astImport.exportName} }`);
        } else {
          writer.write(`${importPrefix} { ${astImport.exportName} as ${collectorEntity.nameForEmit} }`);
        }
        writer.writeLine(` from '${astImport.modulePath}';`);
        break;
      case AstImportKind.StarImport:
        writer.writeLine(
          `${importPrefix} * as ${collectorEntity.nameForEmit} from '${astImport.modulePath}';`
        );
        break;
      case AstImportKind.EqualsImport:
        writer.writeLine(
          `${importPrefix} ${collectorEntity.nameForEmit} = require('${astImport.modulePath}');`
        );
        break;
      case AstImportKind.ImportType:
        if (!astImport.exportName) {
          writer.writeLine(
            `${importPrefix} * as ${collectorEntity.nameForEmit} from '${astImport.modulePath}';`
          );
        } else {
          const topExportName: string = astImport.exportName.split('.')[0];
          if (collectorEntity.nameForEmit === topExportName) {
            writer.write(`${importPrefix} { ${topExportName} }`);
          } else {
            writer.write(`${importPrefix} { ${topExportName} as ${collectorEntity.nameForEmit} }`);
          }
          writer.writeLine(` from '${astImport.modulePath}';`);
        }
        break;
      default:
        throw new InternalError('Unimplemented AstImportKind');
    }
  }

  public static emitNamedExport(
    writer: IndentedWriter,
    exportName: string,
    collectorEntity: CollectorEntity
  ): void {
    const localName: string = getReferencedName(collectorEntity);
    if (exportName === ts.InternalSymbolName.Default) {
      writer.writeLine(`export default ${localName};`);
    } else if (localName !== exportName) {
      writer.writeLine(`export { ${localName} as ${exportName} }`);
    } else {
      writer.writeLine(`export { ${exportName} }`);
    }
  }

  public static getNamespaceExportClause(exportName: string, entity: CollectorEntity): string {
    const localName: string = getReferencedName(entity);
    if (localName === exportName) {
      return localName;
    }

    const safeExportName: string = SyntaxHelpers.isSafeUnquotedMemberIdentifier(exportName)
      ? exportName
      : JSON.stringify(exportName);
    return `${localName} as ${safeExportName}`;
  }

  public static emitStarExports(writer: IndentedWriter, collector: Collector): void {
    if (collector.starExportedExternalModulePaths.length > 0) {
      writer.writeLine();
      for (const starExportedExternalModulePath of collector.starExportedExternalModulePaths) {
        writer.writeLine(`export * from "${starExportedExternalModulePath}";`);
      }
    }
  }

  public static modifyIdentifierSpan(collector: Collector, span: Span): void {
    const entity: CollectorEntity | undefined = collector.tryGetEntityForNode(span.node as ts.Identifier);
    if (entity) {
      span.modification.prefix = getReferencedName(entity);
    }
  }

  /**
   * Given the span for a declaration keyword, adds the entity's name after it if the declaration is an unnamed
   * default export (e.g. "export default function (): void;" or "export default class { }").
   * These have no identifier for modifyIdentifierSpan() to rename, and without the "default" keyword
   * the name is required.
   */
  public static addNameIfMissing(keywordSpan: Span, entity: CollectorEntity): void {
    const declaration: ts.Node = keywordSpan.node.parent;
    if ((ts.isFunctionDeclaration(declaration) || ts.isClassDeclaration(declaration)) && !declaration.name) {
      keywordSpan.modification.suffix = ` ${getReferencedName(entity)}`;
      // Write "function f()" instead of "function f ()"
      keywordSpan.modification.omitSeparatorAfter = ts.isFunctionDeclaration(declaration);
    }
  }

  public static modifyImportTypeSpan(
    collector: Collector,
    span: Span,
    astDeclaration: AstDeclaration,
    modifyNestedSpan: (childSpan: Span, childAstDeclaration: AstDeclaration) => void
  ): void {
    const node: ts.ImportTypeNode = span.node as ts.ImportTypeNode;
    const referencedEntity: CollectorEntity | undefined = collector.tryGetEntityForNode(node);

    if (referencedEntity) {
      const localName: string = getReferencedName(referencedEntity);

      let typeArgumentsText: string = '';

      if (node.typeArguments && node.typeArguments.length > 0) {
        // Type arguments have to be processed and written to the document
        const lessThanTokenPos: number = span.children.findIndex(
          (childSpan) => childSpan.node.kind === ts.SyntaxKind.LessThanToken
        );
        const greaterThanTokenPos: number = span.children.findIndex(
          (childSpan) => childSpan.node.kind === ts.SyntaxKind.GreaterThanToken
        );

        if (lessThanTokenPos < 0 || greaterThanTokenPos <= lessThanTokenPos) {
          throw new InternalError(
            `Invalid type arguments: ${node.getText()}\n` +
              SourceFileLocationFormatter.formatDeclaration(node)
          );
        }

        const typeArgumentsSpans: Span[] = span.children.slice(lessThanTokenPos + 1, greaterThanTokenPos);

        // Apply modifications to Span elements of typeArguments
        typeArgumentsSpans.forEach((childSpan) => {
          const childAstDeclaration: AstDeclaration = AstDeclaration.isSupportedSyntaxKind(childSpan.kind)
            ? collector.astSymbolTable.getChildAstDeclarationByNode(childSpan.node, astDeclaration)
            : astDeclaration;

          modifyNestedSpan(childSpan, childAstDeclaration);
        });

        const typeArgumentsStrings: string[] = typeArgumentsSpans.map((childSpan) =>
          childSpan.getModifiedText()
        );
        typeArgumentsText = `<${typeArgumentsStrings.join(', ')}>`;
      }

      const separatorAfter: string = /(\s*)$/.exec(span.getText())?.[1] ?? '';

      if (
        referencedEntity.astEntity instanceof AstImport &&
        referencedEntity.astEntity.importKind === AstImportKind.ImportType &&
        referencedEntity.astEntity.exportName
      ) {
        // For an ImportType with a namespace chain, only the top namespace is imported.
        // Must add the original nested qualifiers to the rolled up import.
        const qualifiersText: string = node.qualifier?.getText() ?? '';
        const nestedQualifiersStart: number = qualifiersText.indexOf('.');
        // Including the leading "."
        const nestedQualifiersText: string =
          nestedQualifiersStart >= 0 ? qualifiersText.substring(nestedQualifiersStart) : '';

        const replacement: string = `${localName}${nestedQualifiersText}${typeArgumentsText}${separatorAfter}`;

        span.modification.skipAll();
        span.modification.prefix = replacement;
      } else {
        // Replace with internal symbol or AstImport
        span.modification.skipAll();
        span.modification.prefix = `${localName}${typeArgumentsText}${separatorAfter}`;
      }
    } else if (ts.isLiteralTypeNode(node.argument) && ts.isStringLiteral(node.argument.literal)) {
      // The import was not resolved to a rolled up entity, so its span gets emitted verbatim. A relative
      // path is meaningless in the rollup, which does not preserve the original file layout, so the
      // emitted .d.ts would not compile. Report that instead of leaving the user to discover it later.
      const modulePath: string = node.argument.literal.text;
      if (modulePath.startsWith('.')) {
        collector.messageRouter.addAnalyzerIssue(
          ExtractorMessageId.UnresolvedImportPath,
          `The inline import path "${modulePath}" could not be resolved, so it would be emitted unchanged` +
            ` into the .d.ts rollup, where it does not resolve to anything. Import the symbol at the top` +
            ` of the file instead of using an inline import() type.`,
          astDeclaration
        );
      }
    }
  }

  /**
   * Checks if an export keyword is part of an ExportDeclaration inside a namespace
   * (e.g., "export { Foo, Bar };" inside "declare namespace SDK { ... }").
   * In that case, the export keyword must be preserved, otherwise the output is invalid TypeScript.
   */
  public static isExportKeywordInNamespaceExportDeclaration(node: ts.Node): boolean {
    if (node.parent && ts.isExportDeclaration(node.parent)) {
      const moduleBlock: ts.ModuleBlock | undefined = TypeScriptHelpers.findFirstParent(
        node,
        ts.SyntaxKind.ModuleBlock
      );
      if (moduleBlock) {
        return true;
      }
    }
    return false;
  }

  /**
   * Given an array that includes some parameter nodes, this returns an array of the same length;
   * elements that are not undefined correspond to a parameter that should be renamed.
   */
  public static forEachParameterToNormalize(
    nodes: ArrayLike<ts.Node>,
    action: (parameter: ts.ParameterDeclaration, syntheticName: string | undefined) => void
  ): void {
    let actionIndex: number = 0;

    // Optimistically assume that no parameters need to be normalized
    for (actionIndex = 0; actionIndex < nodes.length; ++actionIndex) {
      const parameter: ts.Node = nodes[actionIndex];
      if (!ts.isParameter(parameter)) {
        continue;
      }
      action(parameter, undefined);
      if (ts.isObjectBindingPattern(parameter.name) || ts.isArrayBindingPattern(parameter.name)) {
        // Our optimistic assumption was not true; we'll need to stop and calculate alreadyUsedNames
        break;
      }
    }

    if (actionIndex === nodes.length) {
      // Our optimistic assumption was true
      return;
    }

    // First, calculate alreadyUsedNames
    const alreadyUsedNames: string[] = [];

    for (let index: number = 0; index < nodes.length; ++index) {
      const parameter: ts.Node = nodes[index];
      if (!ts.isParameter(parameter)) {
        continue;
      }

      if (!(ts.isObjectBindingPattern(parameter.name) || ts.isArrayBindingPattern(parameter.name))) {
        alreadyUsedNames.push(parameter.name.text.trim());
      }
    }

    // Now continue with the rest of the actions
    for (; actionIndex < nodes.length; ++actionIndex) {
      const parameter: ts.Node = nodes[actionIndex];
      if (!ts.isParameter(parameter)) {
        continue;
      }

      if (ts.isObjectBindingPattern(parameter.name) || ts.isArrayBindingPattern(parameter.name)) {
        // Examples:
        //
        //      function f({ y, z }: { y: string, z: string })
        // ---> function f(input: { y: string, z: string })
        //
        //      function f(x: number, [a, b]: [number, number])
        // ---> function f(x: number, input: [number, number])
        //
        // Example of a naming collision:
        //
        //      function f({ a }: { a: string }, { b }: { b: string }, input2: string)
        // ---> function f(input: { a: string }, input3: { b: string }, input2: string)
        const baseName: string = 'input';
        let counter: number = 2;

        let syntheticName: string = baseName;
        while (alreadyUsedNames.includes(syntheticName)) {
          syntheticName = `${baseName}${counter++}`;
        }
        alreadyUsedNames.push(syntheticName);

        action(parameter, syntheticName);
      } else {
        action(parameter, undefined);
      }
    }
  }

  public static normalizeParameterNames(signatureSpan: Span): void {
    const syntheticNamesByNode: Map<ts.Node, string> = new Map();

    DtsEmitHelpers.forEachParameterToNormalize(
      signatureSpan.node.getChildren(),
      (parameter: ts.ParameterDeclaration, syntheticName: string | undefined): void => {
        if (syntheticName !== undefined) {
          syntheticNamesByNode.set(parameter.name, syntheticName);
        }
      }
    );

    if (syntheticNamesByNode.size > 0) {
      signatureSpan.forEach((childSpan: Span): void => {
        const syntheticName: string | undefined = syntheticNamesByNode.get(childSpan.node);
        if (syntheticName !== undefined) {
          childSpan.modification.prefix = syntheticName;
          childSpan.modification.suffix = '';
          childSpan.modification.omitChildren = true;
        }
      });
    }
  }
}
