// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import * as ts from 'typescript';

/**
 * Helpers for validating various text string formats.
 */
export class SyntaxHelpers {
  /**
   * A named export may be a keyword, but a local declaration in a module needs a strict-mode binding.
   */
  public static canEmitAsIdentifier(name: string, asBinding: boolean): boolean {
    const scanner: ts.Scanner = ts.createScanner(
      ts.ScriptTarget.Latest,
      false,
      ts.LanguageVariant.Standard,
      name
    );
    const token: ts.SyntaxKind = scanner.scan();
    if (
      scanner.getTextPos() !== name.length ||
      scanner.getTokenValue() !== name ||
      (token !== ts.SyntaxKind.Identifier &&
        (token < ts.SyntaxKind.FirstKeyword || token > ts.SyntaxKind.LastKeyword))
    ) {
      return false;
    }

    return (
      !asBinding ||
      ((token === ts.SyntaxKind.Identifier || token > ts.SyntaxKind.LastFutureReservedWord) &&
        token !== ts.SyntaxKind.AwaitKeyword &&
        name !== 'arguments' &&
        name !== 'eval')
    );
  }

  /**
   * TypeScript treats these keywords as predefined types or type operators when used in a bare type
   * reference. They may still name value declarations or appear on the exported side of an alias.
   */
  public static isTypeReferenceKeyword(name: string): boolean {
    return /^(?:any|bigint|boolean|infer|intrinsic|keyof|never|number|object|readonly|string|symbol|undefined|unique|unknown|void)$/.test(
      name
    );
  }

  /**
   * Tests whether the input string is safe to use as an ECMAScript identifier without quotes.
   *
   * @remarks
   * For example:
   *
   * ```ts
   * class X {
   *   public okay: number = 1;
   *   public "not okay!": number = 2;
   * }
   * ```
   *
   * A precise check is extremely complicated and highly dependent on the ECMAScript standard version
   * and how faithfully the interpreter implements it.  To keep things simple, `isSafeUnquotedMemberIdentifier()`
   * conservatively accepts any identifier that would be valid with ECMAScript 5, and returns false otherwise.
   */
  public static isSafeUnquotedMemberIdentifier(identifier: string): boolean {
    if (identifier.length === 0) {
      return false; // cannot be empty
    }

    if (!ts.isIdentifierStart(identifier.charCodeAt(0), ts.ScriptTarget.ES5)) {
      return false;
    }

    for (let i: number = 1; i < identifier.length; i++) {
      if (!ts.isIdentifierPart(identifier.charCodeAt(i), ts.ScriptTarget.ES5)) {
        return false;
      }
    }

    return true;
  }

  /**
   * Given an arbitrary input string, return a regular TypeScript identifier name.
   *
   * @remarks
   * Example input:  "api-extractor-lib1-test"
   * Example output: "apiExtractorLib1Test"
   */
  public static makeCamelCaseIdentifier(input: string): string {
    const parts: string[] = input.split(/\W+/).filter((x) => x.length > 0);
    if (parts.length === 0) {
      return '_';
    }

    for (let i: number = 0; i < parts.length; ++i) {
      let part: string = parts[i];
      if (part.toUpperCase() === part) {
        // Preserve existing case unless the part is all upper-case
        part = part.toLowerCase();
      }
      if (i === 0) {
        // If the first part starts with a number, prepend "_"
        if (/[0-9]/.test(part.charAt(0))) {
          part = '_' + part;
        }
      } else {
        // Capitalize the first letter of each part, except for the first one
        part = part.charAt(0).toUpperCase() + part.slice(1);
      }
      parts[i] = part;
    }
    return parts.join('');
  }
}
