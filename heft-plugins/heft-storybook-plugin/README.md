# @rushstack/heft-storybook-plugin

This is a Heft plugin for using the [Storybook](https://storybook.js.org/) tool for developing and testing
UI components.

## Supported Storybook versions

Set `cliCallingConvention` to match the Storybook major version installed by your storykit:

| Storybook | `cliCallingConvention` | Default CLI package |
| --- | --- | --- |
| 6 | `storybook6` | `@storybook/react` |
| 7 | `storybook7` (default) | `@storybook/cli` |
| 8 | `storybook8` | `storybook` |
| 9 | `storybook9` | `storybook` |
| 10 | `storybook10` | `storybook` |
| 11 | `storybook11` | `storybook` |

For example, the task plugin options for Storybook 11 are:

```json
{
  "storykitPackageName": "my-storykit",
  "cliCallingConvention": "storybook11",
  "staticBuildOutputFolder": "dist-storybook"
}
```

The storykit provides the Storybook dependencies. It can be a separate package, or the current project's own
package name. A self-storykit uses normal Node dependency resolution, including dependencies hoisted to an
ancestor `node_modules` folder. When switching from a separate storykit, Heft removes the old
`.storybook/node_modules` link without deleting a real user-installed directory.

Storybook 10 requires Node.js 20.19+ or 22.12+; Storybook 11 requires Node.js 22.12+. Both require valid ES
module configuration and presets, such as `.storybook/main.mjs` using `export default`. Storybook 11's docgen
requires the TypeScript 5.9 or 6.x API. These are Storybook requirements; projects using earlier Storybook
versions do not need to upgrade their runtime or configuration.

## Development server

Run Heft in watch/serve mode with `--storybook`, for example `heft build-watch --serve --storybook`.
The phase must also include a Webpack or Rspack task to provide the `--serve` parameter.

Storybook 10 and 11 dev servers run in a managed subprocess so their asynchronous ES module CLI does not
modify Heft's command-line arguments. The server stays running across rebuilds and honors `cwdPackageName`.
Earlier versions retain their existing in-process launch behavior.

If a subprocess exits unexpectedly, Heft reports the error, terminates remaining workers in its POSIX process
group, and starts another server on the next rebuild.
That requires an input watched by Heft, such as a TypeScript or copy-files task dependency, to change.
Without watched inputs, restart Heft manually. Normal Heft shutdown terminates the server and its child
processes; forcibly killing Heft with `SIGKILL` bypasses this cleanup.

Use `--no-open` to suppress automatic browser launch. For Storybook 11 this is already the default, so Heft
does not forward the deprecated CLI flag.

## Links

- [CHANGELOG.md](
  https://github.com/microsoft/rushstack/blob/main/heft-plugins/heft-storybook-plugin/CHANGELOG.md) - Find
  out what's new in the latest version
- [@rushstack/heft](https://www.npmjs.com/package/@rushstack/heft) - Heft is a config-driven toolchain that invokes popular tools such as TypeScript, ESLint, Jest, Webpack, and API Extractor.

Heft is part of the [Rush Stack](https://rushstack.io/) family of projects.
