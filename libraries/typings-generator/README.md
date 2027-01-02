# @rushstack/typings-generator

## Installation

`npm install @rushstack/typings-generator --save-dev`

## Overview

This is a utility for generating typings for non-TS files. It can operate in either a single-run mode or
a watch mode. It is designed to generate `.d.ts` files with a specified generation function for all files matching
specified file extensions, with an option to ignore individual files.

## Usage

```TypeScript
import { TypingsGenerator } from '@rushstack/typings-generator';

const typingsGenerator: TypingsGenerator = new TypingsGenerator({
  srcFolder: '/repo/package/src',
  generatedTsFolder: '/repo/package/temp/generated-typings',
  fileExtensions: ['file-extension'],
  parseAndGenerateTypings: (fileContents: string, filePath: string) => {
    const parsedFile = parseFile(fileContents);
    const typings: string = generateTypings(parsedFile);
    return typings;
  }
});

// To run once before a compilation:
await typingsGenerator.generateTypingsAsync();

// To start a watcher:
await typingsGenerator.runWatcherAsync();
```

```TypeScript
import { TypingsGenerator } from '@rushstack/typings-generator';

const assetTypingsGenerator: TypingsGenerator<false> = new TypingsGenerator<false>({
  srcFolder: '/repo/package/src',
  generatedTsFolder: '/repo/package/temp/generated-typings',
  fileExtensions: ['.jpg'],
  parseAndGenerateTypings: (fileContents: false, filePath: string) => {
    const typings: string = 'declare const path: string;\nexport default path;';
    return typings;
  },
  // Don't read files at all
  readFile: (filePath: string, relativePath: string): false => false
});

// To run once before a compilation:
await assetTypingsGenerator.generateTypingsAsync();

// To start a watcher:
await assetTypingsGenerator.runWatcherAsync();
```

## Options

### `srcFolder = '...'`

This property is used as the source root folder for discovery of files for which typings should be generated.

### `generatedTsFolder = '...'`

This property specifies the folder in which `.d.ts` files should be dropped. It is recommended
that this be a folder parallel to the source folder, specified in addition to the source folder in the
[`rootDirs` `tsconfig.json` option](https://www.typescriptlang.org/docs/handbook/compiler-options.html).
The generator does not empty this folder. Output paths should be exclusively owned by their generator;
multiple generators may share a folder when their output paths do not overlap.

### `secondaryGeneratedTsFolders = [...]`

Optionally emit the same declarations into additional folders while preserving the source-relative layout.
Declaration maps, when enabled, are rooted independently for each folder.

### `typingsFileSuffix = '...'`

Optionally append a filename suffix before `.d.ts`, without changing the source-relative folder layout.
The default is an empty string. With `typingsFileSuffix: '.sized'`, a real input `nested/diagram.svg`
produces `nested/diagram.svg.sized.d.ts` in every configured generated typings folder.

A separate generator can still emit `nested/diagram.svg.d.ts` for the ordinary URL import.
This supports file-specific import variants such as `./nested/diagram.svg.sized` without virtual input
filenames or wildcard module declarations. Reads and parser arguments still refer to the real source,
and declaration maps point back to it. The suffix must not contain path separators or characters
that are invalid in Windows filenames, including control characters. Unicode line separators U+2028
and U+2029 are also rejected because they would break a declaration map's `sourceMappingURL` comment.
This option does not change discovery, batch or watch behavior.

### `fileExtensions = [...]`

This property enumerates the file extensions that should be handled.

### `parseAndGenerateTypings = (fileContents: TFileContents, filePath: string, relativePath: string) => string | IGeneratedTypings | undefined | Promise<string | IGeneratedTypings | undefined>`

This property is used to specify the function that should be called on every file for which typings
are being generated. In watch mode, this is called on every file creation and file update. It should
return TypeScript declarations for the file it is called with.
It can also return an `IGeneratedTypings` object containing `typingsData` and optional `declarationMappings`
for declaration maps, or `undefined` to skip emission. Any of these results may be returned asynchronously.

### `readFile = (filePath: string, relativePath: string) => TFileContents | Promise<TFileContents>`

This property allows customizing the process by which files are read from the specified paths.
Use cases include:
- Disabling reads altogether, if the typings don't depend on file content
- Reading from an alternate data source
- Reading files with a different encoding than 'utf-8'

### `terminal`

Optionally provide a [Terminal](https://github.com/microsoft/rushstack/blob/main/libraries/terminal/src/Terminal.ts)
object for logging. If one isn't provided, logs will go to the console.

### `globsToIgnore`

Optionally, provide an array of globs matching files that should be ignored. These globs are evaluated
under [`srcFolder`](#srcFolder--)

### Declaration-map output enumeration

When `generateDeclarationMaps` is enabled, `getOutputFilePaths()` includes possible `.d.ts.map` paths
alongside declarations and additional outputs, for every configured output folder. A listed map may
not exist if the parser did not provide declaration positions. The standalone watcher's unlink cleanup
uses this enumeration to remove maps together with their declarations.

## Batch and watch behavior

`generateTypingsAsync()` discovers all matching inputs. Passing an empty array also performs a full scan;
a nonempty array processes only the supplied paths, relative to `srcFolder`.
Neither form infers removed inputs or deletes stale declarations.

Use `generateTypingsForFilesAsync(relativeInputPaths)` when a host already knows which files changed.
The argument is required, no discovery occurs, and an empty array is a no-op:

```TypeScript
await generator.generateTypingsForFilesAsync(changedInputPaths);
```

Paths are relative to `srcFolder`, and registered consumers are reprocessed as with the existing
batch method. Reading, parsing and error logging are unchanged. This method does not handle deletions.
The existing `generateTypingsAsync([])` full-scan behavior is preserved for compatibility.

`runWatcherAsync()` owns a standalone watcher and removes enumerated outputs when it observes an unlink.
Change bursts are processed after a 100 ms debounce. Output-enumeration and deletion failures during
unlink cleanup are logged to the configured terminal instead of escaping as unhandled listener rejections.
Hosts that already own a watcher must handle removed inputs separately; invoking the batch method does
not run the standalone unlink handler.

A parser returning `undefined` skips emission and leaves existing declarations untouched. This is not
a request to delete the input's outputs, and parsers that cache their own content should account for it.

### Explicit deletion for externally managed watchers

Hosts that own watching can call `deleteTypingsAsync(deletedInputPaths)` with source-relative input
filenames. It removes only those inputs' enumerated declarations, enabled maps, secondary copies and
additional outputs. Filename suffixes are applied automatically. Missing outputs are ignored, and
`deleteTypingsAsync([])` does nothing.

```TypeScript
await generator.deleteTypingsAsync(['nested/removed.svg']);
```

All supplied input paths are validated before deletion starts; absolute paths and upward traversal
are rejected. Output paths and additional files must be exclusively owned by this generator.
The method does not scan or empty output folders, infer removals, regenerate dependents or persist
input history. A host such as Heft must compare its input snapshots and handle restart cleanup itself.
Deletion failures reject the returned promise; some outputs may already have been removed.
All output deletions finish before the first deletion error is rethrown, so a failed batch cannot
continue deleting files after the host starts a later run.

## `StringValuesTypingsGenerator`

There is an extension of this utility specifically for file types where typings should be a simple
set of exported string values. This is useful for file types like CSS and RESX. This class takes
the same options as the standard `TypingsGenerator`, with one additional option ([`exportAsDefault`](#exportAsDefault--)) and a different return value for `parseAndGenerateTypings`.

### `parseAndGenerateTypings = (fileContents: string, filePath: string) => { typings: ({ exportName: string, comment?: string })[] } | Promise<{ typings: ({ exportName: string, comment?: string })[] }>`

This function should behave the same as the `parseAndGenerateTypings` function for the standard
`TypingsGenerator`, except that it should return an object with a `typings` property, set to
an array of objects with an `exportName` property and an optional `comment` property.
See the example below.

#### Example return value:

```TypeScript
{
  typings: [
    {
      exportName: 'myExport'
    },
    {
      exportName: 'myOtherExport',
      comment: 'This is the other export'
    }
  ]
}
```

#### Example generated declaration file:

```TypeScript
// This file was generated by a tool. Modifying it will produce unexpected behavior

export declare const myExport: string;

/**
 * This is the other export
 */
export declare const myOtherExport: string;

```

### `exportAsDefault = true | false`

If this option is set to `true`, the typings will be exported wrapped in a `default` property. This
allows the file to be imported by using the `import myFile from './myFile.my-extension';` syntax instead of
the `import { myExport } from './myFile.my-extension';` or the `import * as myFile from './myFile.my-extension';`
syntax. This style of export is not recommended as it can prevent tree-shaking optimization.

### `exportAsDefaultInterfaceName = true | false`

When `exportAsDefault` is true, this optional setting determines the interface name
for the default wrapped export. For example, in the Sass Typings plugin, the interface name
is set to `IExportStyles`. If not specified, the interface name will be `IExport`.
(This setting is ignored when `exportAsDefault` is false).

## Links

- [CHANGELOG.md](https://github.com/microsoft/rushstack/blob/main/libraries/typings-generator/CHANGELOG.md) - Find
  out what's new in the latest version
- [API Reference](https://api.rushstack.io/pages/typings-generator/)

`@rushstack/typings-generator` is part of the [Rush Stack](https://rushstack.io/) family of projects.
