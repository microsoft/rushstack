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
The generator does not empty this folder. Multiple generators can share it if their output paths do not overlap.

### `secondaryGeneratedTsFolders = [...]`

Optionally emit the same declarations into additional folders. Declaration maps, when enabled, are rooted
independently for each folder.

### `getTypingsRelativePath = (relativePath: string) => string`

Optionally map a **real input** to a declaration path relative to each generated typings folder.
The default is `${relativePath}.d.ts`. The result must be a nonempty downward-relative path ending in
`.d.ts`; absolute paths and `..` segments are not allowed. The callback must be deterministic and must
not read or modify files.

Mapped legacy batches and standalone watching also validate output ownership. Full scans replace the
in-memory input registry; partial batches can retire a conflicting owner whose previously observed real
source file no longer exists. Virtual inputs that were never on disk retain their ownership.
Standalone watching serializes batches with unlink cleanup, preserving other owners' shared paths
while removing the deleted input's exclusive companions. Do not call generation methods concurrently
with a running standalone watcher. These checks do not provide cross-process ownership or legacy
restart reconciliation.
Mapped standalone watching conservatively preserves paths shared under case-insensitive comparison.
A case-only rename on a case-sensitive filesystem can therefore leave an old declaration behind;
use snapshot reconciliation when complete cleanup across renames and restarts is required.

For example:

```TypeScript
getTypingsRelativePath: (relativePath: string) => `${relativePath}.sized.d.ts`
```

This generates `nested/diagram.svg.sized.d.ts` from the real input `nested/diagram.svg`.
Another generator can still emit `nested/diagram.svg.d.ts`
for ordinary URL imports in the same folder. No virtual input filenames or wildcard module declarations
are needed. Reads and parser arguments still refer to the real SVG, and declaration maps point back to it.

### `getAdditionalOutputFiles = (relativePath: string) => string[]`

List companion files produced by the parser, such as JavaScript wrappers. This does not redirect the
primary declaration or emit the companions. `getOutputFilePaths()` includes these files and the possible
declaration outputs, including `.d.ts.map` files when `generateDeclarationMaps` is enabled.
An explicitly registered companion map takes precedence over a built-in map at the **exact same path**.
Case-variant aliases are rejected for portability, including aliases from the same input.

### `generateDeclarationMaps = true | false`

When enabled, a parser can return `{ typingsData, declarationMappings }` instead of a string to emit a
declaration map. Parsers returning strings or no mappings do not emit maps.
When the parser supplies mappings and registers its own map, that map is preserved and referenced by
the declaration instead of being overwritten. Every registered map required for emission must exist
before any declaration is written. String parser results are not given additional map references.

### `fileExtensions = [...]`

This property enumerates the file extensions that should be handled.

### `parseAndGenerateTypings = (fileContents: TFileContents, filePath: string, relativePath: string) => string | Promise<string>`

This property is used to specify the function that should be called on every file for which typings
are being generated. In watch mode, this is called on every file creation and file update. It should
return TypeScript declarations for the file it is called with.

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

## Externally managed watching

`generateTypingsAsync()` discovers all matching inputs. For compatibility, `generateTypingsAsync([])`
also performs a full scan; a nonempty array processes only those inputs. Neither form infers removals.
`runWatcherAsync()` owns a standalone watcher and removes outputs when it observes an unlink.

For hosts such as Heft that already own the watcher, use `reconcileTypingsAsync()` with a **complete
snapshot** of current inputs and a persistent state file unique to this generator. Keep the pending
change set outside the task's run callback, and clear it only after a successful reconciliation:

```TypeScript
const pendingChanges: Set<string> = new Set();

async function runIncrementalAsync(): Promise<void> {
  const files = await watchGlobAsync(generator.inputFileGlob, {
    cwd: generator.sourceFolderPath,
    ignore: [...generator.ignoredFileGlobs],
    absolute: false
  });
  for (const [file, state] of files) {
    if (state.changed) {
      pendingChanges.add(file);
    }
  }

  await generator.reconcileTypingsAsync({
    inputFilePaths: [...files.keys()],
    changedFilePaths: [...pendingChanges],
    stateFilePath: `${taskSession.tempFolderPath}/asset-typings.json`
  });
  pendingChanges.clear();
}
```

- Omit `changedFilePaths` to reprocess all current inputs. An empty changed list does **not** scan or
  re-emit unchanged, complete outputs, even after restarting the generator.
- Retain and replay changed paths until reconciliation succeeds, even if the host resets its change
  flags after a failed run. Validation or an initial state-save failure can occur before pending work
  is recorded. Alternatively, omit `changedFilePaths` after any rejection. If a restart loses the
  host's change history, omit it on the first call after restarting.
- An empty `inputFilePaths` snapshot removes this generator's recorded outputs, including the last
  declaration, maps, secondary copies and companions. Never pass a partial batch as this snapshot.
- New inputs, missing confirmed outputs and failed or interrupted inputs are processed even if the
  changed list is empty. Registered dependency changes invalidate their transitive live consumers;
  dependency records survive restarts. Changed paths may be absolute or relative to `srcFolder`.
- Input paths must be downward-relative. Reconciliation rejects case-insensitive output collisions
  within a snapshot for portability, even on a case-sensitive filesystem.
- Output paths must be exclusively owned by this generator. Separate state files do not detect or
  coordinate overlapping writers. Do not overlap calls or use another emission API on the same outputs.
  Built-in map paths are claimed only when maps are enabled; explicitly listed map companions remain
  parser-owned. Disabling maps retires only maps recorded by earlier reconciliation.
- The state file must be absolute. Keep it alongside cached outputs with the same relative folder
  layout; outputs must be on the same volume. Companion paths must be absolute, but can be outside
  the generated typings folders. No output may be under `srcFolder` or overwrite the state file or its
  `.tmp` sibling.
- Existing output directories cannot become declaration files automatically. Such a transition is
  rejected before replacing ownership; remove the obsolete empty directory explicitly or choose a
  different mapping. A recorded file can become a directory when it is safely retired first.
- Symbolic links strictly below the common ancestor of an output and its state folder, and links at
  output/state/temp files themselves, are rejected before mutation. Shared namespace links at or
  above that ancestor are allowed, but resolved source and state paths remain protected. Changes to
  links made during a run are not detected; concurrent filesystem writers are unsupported.

Ownership is saved atomically before generation, so outputs from failed or interrupted work can be
retried or removed after a restart. Reconciliation waits for all started parsers before rejecting and
preserves successful work. It is not a transaction: a failure can leave some files updated. Corrupt or
unsupported state is an error, not a clean build.
Parser failures include each input path and cause in the aggregate message, preserving the original
error as the individual failure's `cause`.

Returning `undefined` still means **skip emission**, not delete existing declarations. Existing confirmed
outputs must remain present and applicable, and declarations must exist in every output folder or none.
If a skipped parser leaves incomplete outputs, reconciliation rejects with a request to invalidate the
parser cache. Inputs that previously emitted declarations must also emit after adding declaration folders
or enabling built-in maps; a cached skip cannot approve newly planned declarations or maps.
Parsers that cache their own results must stage cache updates until reconciliation resolves
and roll them back if it rejects.

### Migration

Existing generation and standalone-watcher calls keep their behavior. A Heft adapter can replace
virtual-input rewriting, an empty-batch guard and its own output-pruning glob with the snapshot call above.
Retain Heft's watcher and any content/version caching; adapt parser-cache commits as described above.
The existing static-asset Heft plugin is not switched to this API by this change.

The first reconciliation adopts explicitly planned output paths and generates all current inputs.
It cannot discover declarations for inputs removed before an ownership file existed. During migration,
remove only the adapter's known legacy outputs once, or reconcile them with its previous configuration.
Never empty a folder shared with another generator.

Mapping, map-generation and output-folder changes are reconciled using the recorded output layout.
After changing parser behavior, the source root or other content options, omit `changedFilePaths` to force
regeneration. If the state is deliberately removed, clean the owner's obsolete outputs at the same time.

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
