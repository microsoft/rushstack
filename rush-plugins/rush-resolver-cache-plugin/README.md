# @rushstack/rush-resolver-cache-plugin

A Rush plugin that runs after successful dependency installation and generates a cache file to optimize node module resolution.

When this plugin is installed, it will produce a file called `resolver-cache.json` in the temp directory of the default subspace, e.g. `<repo>/common/temp/default/resolver-cache.json`

To use this file, load it, call JSON.parse, and pass the result as the `cacheData` property to the `WorkspaceLayoutCache` constructor from `@rushstack/webpack-workspace-resolve-plugin`.

## Requirements

The plugin supports repos that use PNPM 8, 9, 10, 11, or 12. In addition to the `pnpm-lock.yaml` file, it reads:

- The `node_modules/.modules.yaml` file that PNPM writes to the temp folder of the subspace, to find the PNPM store and the
  `virtualStoreDir` and `virtualStoreDirMaxLength` settings that PNPM used for the installation.
- The package index in the PNPM store, to find nested `package.json` files in the installed packages. PNPM 11 and newer keep
  this index in a SQLite database, which the plugin reads with the `node:sqlite` module of Node.js 22.13.0 and newer. If the
  plugin cannot read the index, it scans the installed packages instead, which is slower.

For PNPM 12 workspaces, the plugin reads the lockfile in the subspace's temp folder. This keeps the cache
pointing at the installed package even if a filtered install replaces a workspace link with an injected copy.

The cache is regenerated after each successful install, including installs that change only the PNPM version, virtual-store
settings, or optional package availability. Immutable package file lists are cached separately.
Regeneration does not repair installed links. When migrating an external virtual store, follow the
[clean-install instructions](../../apps/rush/UPGRADING.md#moving-a-workspace-to-pnpm-12) before using the cache.

Rush requires PNPM 12.8.0 or newer for PNPM 12 installations; earlier releases can create broken workspace links.
Release-specific PNPM 11/12 folder encoders require a stable (non-prerelease) version.
The plugin does not support PNPM's hoisted or PnP node linker, or its global virtual store. The plugin reports an error after
an install that uses the global virtual store, whether Rush enabled it with `RUSH_PNPM_ENABLE_GLOBAL_VIRTUAL_STORE` or
the PNPM settings `enableGlobalVirtualStore` or `virtualStoreType: global` selected it, even if `virtualStoreDir` moves it.
An isolated virtual store at a custom `virtualStoreDir` and the shared content-addressable store are supported.
For package-root links (`link:<root>/...`), the generated cache uses the version 2 context format.
Upgrade `@rushstack/webpack-workspace-resolve-plugin` to a version that supports this format before using
the cache; older versions cannot read it. Targets may omit `package.json` or its `name` field.
