# Upgrade notes for @microsoft/rush

### Rush 5.184.0

The public `RepoStateFile.refreshState()` function has been made asynchronous in this release
and renamed to `RepoStateFile.refreshStateAsync()`. Callers must now await its result.

### Moving a workspace to PNPM 12

Upgrade `rushVersion` in `rush.json` and any project dependencies on `@microsoft/rush-lib` that
load the repository configuration before adding `pnpmWorkspaceSettings`. Older releases reject
the new field.

1. Enable `useWorkspaces` in `pnpm-config.json` and pin a stable `pnpmVersion` of 12.8.0 or later
   in the 12.x line. PNPM 11 and newer ignore most install settings in `.npmrc`. Move settings
   such as `hoist-pattern` and `virtual-store-dir-max-length` to `pnpmWorkspaceSettings` using
   camelCase names (`hoistPattern` and `virtualStoreDirMaxLength`). Use the dedicated
   `globalCatalogs` and `globalAllowBuilds` fields for catalogs and build-script approvals.
   See the credential migration below for private registries.
2. Keep PNPM 12's default v9 `pnpm-lock.yaml`. Rush does not support `lockfile.format: v13`,
   `gitBranchLockfile`, or `mergeGitBranchLockfilesBranchPattern` in `pnpmWorkspaceSettings`.
   Review the lockfile produced by `rush update` before adopting it. A format migration can also
   change resolved versions: compare importer references, peer dependencies, and patches, not just
   package counts. Autoinstallers have independent lockfiles; to update one, run
   `rush update-autoinstaller --name <name>` and review its changes separately. Keep the
   autoinstaller's hook present when generating its lockfile: PNPM checks its `pnpmfileChecksum`
   on frozen installs. Rush rechecks the installation when the default hook changes. PNPM 11+
   prefers `.pnpmfile.mjs` over `.pnpmfile.cjs` when both are present.
3. Use a clean checkout and run `rush install` followed by a representative production build.
   If `virtualStoreDir` is outside the subspace's `node_modules`, give the checkout a **new, empty
   virtual store** when changing PNPM layout settings such as `virtualStoreDirMaxLength`. Keep the old
   store for rollback. The content-addressable store (`storeDir` or `RUSH_PNPM_STORE_PATH`) can be
   reused; it is not the virtual store. When the previous layout is recorded in `.modules.yaml`,
   Rush checks for an in-place external store resize before invoking PNPM 12. Do not rely on this
   check after removing the install metadata. PNPM 12 can report a successful frozen install and create
   the new folders while dependencies still point at the old ones. Recreating only the subspace's
   `node_modules` is not sufficient. After a successful isolated install, Rush removes obsolete direct
   links in selected projects using the previous install records, including PNPM 8's v6 lockfile.
   For an in-place upgrade, preserve `last-install.flag`, `.modules.yaml` and the old virtual
   store's `lock.yaml`. Older Rush versions do not track every project's installation across
   successive filtered installs. Once those records are gone, Rush cannot identify leftover links.
   Check where Node resolves a dependency **from its parent**, not just whether the expected package
   folder exists. Rush skips the resize check and the link cleanup for installs that use PNPM's
   global virtual store (`RUSH_PNPM_ENABLE_GLOBAL_VIRTUAL_STORE`), which other checkouts share.
   If you use the [resolver-cache plugin](../../rush-plugins/rush-resolver-cache-plugin/README.md),
   use its supported isolated linker and upgrade its webpack consumer before using package-root links.
4. Use `rush install --to <project>` to include workspace dependencies, or `--only <project>`
   to pass just the selected project to PNPM. When a filter excludes a linked workspace project,
   PNPM 12 (starting with 12.15) can reject a valid `workspace:` link as outdated. Rush checks
   the frozen lockfile with all workspace manifests visible, then installs with the original
   filters. Subspaces with injected dependencies instead use `--no-frozen-lockfile` with
   `--prefer-frozen-lockfile` after Rush's own validation, since PNPM can reject those dependencies
   even with all the manifests present. If PNPM changes a selected project's dependency graph,
   Rush warns and does not mark the install as current. Run `rush update` to save the new
   resolutions. Changes confined to unrelated projects do not invalidate a filtered install.

   If a `.pnpmfile.cjs` hook redirects a **published package's** dependency to a workspace project,
   PNPM may report `ERR_PNPM_LOCAL_SUBDEP_NOT_ALLOWED` during the filtered install. The second
   invocation verifies the lockfile without the live manifests used in the first check. Declare
   each intended redirect explicitly in `pnpm-config.json`, for example:

   ```json
   {
     "globalOverrides": {
       "published-parent@1.2.3>child-alias": "link:../../libraries/local-child"
     }
   }
   ```

   Resolve the path from the subspace's generated `pnpm-workspace.yaml` directory (`common/temp`
   in this example). Verify the parent version, dependency name and target against the intended
   hook behavior, not just the lockfile. Review the resulting lockfile and retest both a full
   install and `--only` when upgrading the parent or moving the project. If a selected project
   depends on that published parent, PNPM can also install dependencies of the redirected
   workspace project, even though Rush did not add it to the filter.

### PNPM catalogs and installation variants

After changing a catalog, run `rush update` for the default installation and `rush update --variant <name>`
for each affected named variant. Include subspaces that inject a project using the changed catalog, even
if their own catalog definitions did not change. The injected project's catalog references are resolved
before PNPM writes the consumer's lockfile.

With subspaces, a `rush update` that selects only some of a subspace's projects stops before running PNPM
if PNPM would leave the lockfile out of date for the other projects. Before PNPM 12, this happens when one
of them uses a changed catalog entry, including through a peer dependency that the `autoInstallPeers` setting
in `pnpm-config.json` installs or a reference that only its lockfile records. It also happens when one of them
has injected dependencies and the `package.json` files of those dependencies, or the catalogs of other
subspaces that they use, changed. Before PNPM 11.28.6, it also happens for a catalog entry that only
unselected projects use, because those versions remove it from the lockfile. If an earlier update already
removed such an entry, any catalog change stops the update, because Rush can't tell whether that entry
changed. Run `rush update --subspace <name>` or `rush update` without selecting projects instead, adding
`--variant <name>` for a named variant. Those updates don't always record a removed entry again;
`rush update --full --subspace <name>` does, but it also upgrades the other dependencies of the subspace.

When PNPM 10 or 11 installs a copy of an injected project from the same subspace, it doesn't update that
copy if only a catalog entry that the injected project uses changed, even if `rush update` selects every
project. Run `rush update --full` to update the copy, or use PNPM 12.

If your repository uses **both installation variants and injected dependencies**, run `rush update`
for the default installation and `rush update --variant <name>` for each named variant once after
upgrading. Commit the updated `repo-state.json` and any changed lockfiles. Older versions stored
the hash from whichever variant was updated last, so even a matching hash cannot confirm that the
default lockfile is current. Repositories without named variants keep their existing injected hash.
To remove all of the variants, refresh the default installation first; once the last variant is removed,
the default installation needs one more `rush update`. If `repo-state.json` still records an injected
dependencies hash after the injected dependencies were removed, `rush install` now reports the lockfile as
out of date. Run `rush update` for that installation once to remove the hash.

`rush install --check-only` no longer selects an installed variant. In repositories using subspaces and
variants, Rush records the installed variant in each subspace's `last-install.flag`. The first install
after upgrading replaces older flags. If an update stops partway through, the next install can tell
which subspaces still need to switch variants.

Keep shared lockfile writes enabled during updates. In particular, remove `saveLockfile: false`
on PNPM 10 and 11 and `useLockfile: false` on PNPM 10 from `pnpmWorkspaceSettings`. If a `beforeInstall`
plugin changes PNPM inputs, Rush rechecks them before replacing the temporary lockfiles or switching
the installed variant, including during a frozen `rush install`.
The hook receives the requested variant as its third argument; the installed variant still reflects the
previous installation until this check passes.

PNPM `updateConfig` hooks can change these settings after Rush checks them. On PNPM 10.8 and newer, an update
that needs to refresh the lockfile stops if PNPM would load a pnpmfile other than Rush's that may have this hook.
Rush loads a global pnpmfile, for example from `global-pnpmfile` in `.npmrc` or a `PNPM_CONFIG_GLOBAL_PNPMFILE`
environment variable, in a separate process. Rush checks for `updateConfig` only in the exports that your
PNPM version loads. Rush doesn't load a global pnpmfile when `ignorePnpmfile` is set, so the update stops.
On PNPM 10.13 and newer, it also stops for PNPM plugins in `configDependencies`. Remove them while
updating the lockfile. On PNPM 10, specify
`configDependencies` in `pnpmWorkspaceSettings`, not in `unsupportedPackageJsonSettings`.

Change pnpmfiles, overrides, catalogs, `configDependencies`, `autoInstallPeers` and `excludeLinksFromLockfile`
before running `rush install` or `rush update`.
Rush stops if a `beforeInstall` plugin changes these inputs or the settings that select pnpmfiles after Rush
checks the dependencies. This includes `auto-install-peers` when Rush delegates it to `.npmrc` and workspace
keys expanded from environment variables on PNPM 10.7 through 11.x.
On those versions, Rush rejects keys in `pnpmWorkspaceSettings` that expand to `globalPnpmfile`.
Rush reserves this setting for its cross-subspace dependency rewrites.
If you use a global pnpmfile, set the environment variables declared in `pnpm-config.json` before
running Rush. The plugin may still change other settings, such as credentials. On PNPM 9 and 10,
Rush checks the generated `package.json` overrides, including `resolutions` and `pnpm.overrides` from
`unsupportedPackageJsonSettings`. On PNPM 11 and newer, Rush deletes a `.pnpmfile.mjs` file in its temporary
workspace folder, since PNPM would load it instead of Rush's pnpmfile. Do not replace Rush's generated
shim using `PNPM_CONFIG_PNPMFILE` or an included `pnpmfile` setting. Put project hooks in the Rush
configuration folder's `.pnpmfile.cjs` instead. If projects depend on another subspace through `workspace:`
or an alias that Rush rewrites, keep Rush's generated global pnpmfile enabled. Remove `ignorePnpmfile`
and any `globalPnpmfile` override, including `PNPM_CONFIG_GLOBAL_PNPMFILE`, for those installs.

With subspaces enabled, PNPM now applies `preferredVersions` after the workspace `readPackage` hook,
including when the hook is asynchronous. Run `rush update` and commit any changed lockfiles if dependencies
previously kept a wider range.

Changing the active global pnpmfile's path or contents causes Rush to run PNPM again.
If your global hook reads an environment variable, declare it in `environmentVariables` in the
repository's `pnpm-config.json`. Rush tracks the effective values of all variables declared there
when a user global pnpmfile is active, even if the hook only changes transitive dependencies.
For example, changing an inherited value triggers a new resolution unless `override: true`
replaces it with the configured value. Rush stores only a fingerprint in the local install flag.
On a fresh clone or after `rush purge`, the first `rush install` records
the current global pnpmfile so that unchanged installs and `rush install --check-only` can reuse the lockfile.
Each variant's first `rush update` resolves dependencies with that hook. Rush also adopts the current pnpmfile
when upgrading from an older version that didn't record it. Rush tracks the installed lockfile for each
variant so it knows when to run PNPM again. `--check-only` doesn't require a local install after pulling
a new lockfile or switching variants. After the hook changes, run `rush update` for the default variant
and `rush update --variant <name>` for each named variant. A frozen install can reuse a variant's old
lockfile but doesn't replace that update. Before PNPM 12, a filtered update doesn't resolve every project either.
Rush checks `excludeLinksFromLockfile` with a `readPackage`-only global hook. If the effective setting
depends on `updateConfig` or a hook that PNPM hasn't installed yet, Rush leaves that check to PNPM.

On PNPM 11 and newer, Rush compares `configDependencies` with the configuration lockfile document.
PNPM 11 expands environment variables in workspace setting names before this comparison; PNPM 12 does not.
On PNPM 12.15 and newer, `include` can select `configDependencies` from a local YAML file instead of
the workspace root. Resolve the file path relative to the generated `pnpm-workspace.yaml`.
PNPM removes undeclared entries starting with 11.28.7 in the 11.x line and 12.15.0 in the 12.x line.
If PNPM retains an old integrity pin or tarball URL, check the configured version, integrity and URL and
run `rush update --full` from a clean install. PNPM can omit a tarball URL that matches the package's registry.
If PNPM replaces a shared global pnpmfile while updating a config dependency, Rush records the installed
version and loads it afresh when checking the next subspace.
Rush checks the global pnpmfile before PNPM installs config dependencies, so a wrapper that imports a
not-yet-installed config dependency fails on a fresh checkout. Install the dependency before enabling
the wrapper. Rush doesn't track modules imported by the global pnpmfile or undeclared environment
variables. If changing one of those inputs affects dependency resolution, change the
contents of the global pnpmfile too, then run `rush update` for each affected variant.

Rush checks dependencies with the catalogs and overrides that it provides to PNPM. On PNPM 12.15 and newer,
`pnpmWorkspaceSettings` can't `include` the `catalog`, `catalogs` or `overrides` settings; use `globalCatalogs`
and `globalOverrides` instead. PNPM requires an explicit list of settings for a config dependency, not `'*'`,
and that list can't include `pnpmfile` or `globalPnpmfile`.
Omit `ignorePnpmfile` from that list and set it in `pnpmWorkspaceSettings` instead, unless the
`PNPM_CONFIG_IGNORE_PNPMFILE` environment variable sets it. In an included `globalPnpmfile` path, PNPM treats
`$` and `~` literally and resolves paths starting with either from the workspace root, not the included file.
On PNPM 11.28 through 11.x and PNPM 12.7 and newer,
override selectors that differ only by surrounding whitespace must have the same value, because the lockfile
records only one of them. After reordering competing overrides, run `rush update --full` because
PNPM can reuse transitive resolutions from the previous order during an incremental update.

`rush deploy` reads a subspace's PNPM settings and loads its hooks only when extracting a package from
that subspace's PNPM install folder. It applies the global pnpmfile before the workspace pnpmfile and
preferred versions, including asynchronous `readPackage` hooks. The extractor does not apply these transforms
to projects outside that folder. With `omitPnpmWorkaroundLinks` enabled, `rush deploy` skips loading
pnpmfiles entirely.

### PNPM 11.6.0 and newer: migrate project `.npmrc` credentials

PNPM 11.5.3 stopped expanding environment variables in registry credentials and request destinations
from a project or workspace `.npmrc`. The `provideNpmrcCredentialsViaEnvironment` Rush experiment
cannot work with PNPM 11.5.3 through versions earlier than 11.6.0 and must be disabled for those
versions. Use trusted user-level `.npmrc` credentials instead, or upgrade to PNPM 11.6.0 or newer.

Before upgrading to PNPM 11.6.0 or newer, replace committed credential settings such as:

```ini
//registry.npmjs.org/:_authToken=${NPM_TOKEN}
```

with one of PNPM's trusted configuration mechanisms. The direct, file-free replacement is an
environment variable whose name includes the registry:

```text
pnpm_config_//registry.npmjs.org/:_authToken=<token>
```

The `/`, `:`, and `.` characters are part of the environment variable name. Operating-system child
process environments, including Windows environments, can carry these names, but many shells reject
them as assignment identifiers. On POSIX systems, use `env` rather than `export`:

```sh
env "pnpm_config_//registry.npmjs.org/:_authToken=$NPM_TOKEN" rush install
```

CI systems may also provide an environment configuration interface that accepts arbitrary names. Rush
preserves the exact casing of URL-scoped `pnpm_config_//...` names on Windows because registry paths can
be case-sensitive.

If the shell or CI system restricts environment variable names, use one of PNPM's other supported
approaches:

- Write the credential to the user-level PNPM auth configuration before invoking Rush, for example
  `pnpm config set "//registry.npmjs.org/:_authToken" "$NPM_TOKEN"`.
- Put the `${NPM_TOKEN}` setting in the user's `~/.npmrc` or a trusted file selected by
  `NPM_CONFIG_USERCONFIG`.
- In CI, set `PNPM_CONFIG_NPMRC_AUTH_FILE` to the absolute path of a job-specific file outside
  the checkout containing only the approved registry settings and credential placeholders.
  This file replaces the `~/.npmrc` fallback, so include any other required registries.
  Do not point it at a repository-controlled `.npmrc`.

Dynamic registry and proxy URLs must also move out of the project `.npmrc` and into trusted user,
global, CLI, or environment configuration.

### Experimental Rush reporter opt-in

Rush 5 keeps the existing terminal output by default. Maintainers can evaluate the new reporter path for one
invocation with `--reporter=<name>` or for a repository with `"useRushReporter": true` in
`common/config/rush/experiments.json`.

Use `RUSH_REPORTER=legacy` for an immediate reporter-only rollback. Environment-based automatic AI selection
and the planned Rush 6 default change are not enabled yet.

See the [experimental Rush reporter guide](../../docs/rush/reporter.md) for the control precedence, stdout and
stderr contracts, full-log and privacy behavior, cross-version prerequisite, and reproducible demo.

### Rush 5.135.0

This release of Rush deprecates the `rush-project.json`'s `operationSettings.sharding.shardOperationSettings`
option in favor of defining a separate operation with a `:shard` suffix. This will only affect projects that
have opted into sharding and have custom sharded operation settings.

To migrate,
**`rush-project.json`** (OLD)
```json
{
  "operationSettings": [
    {
      "operationName": "_phase:build",
      "sharding": {
        "count": 4,
        "shardOperationSettings": {
          "weight": 4
        }
      },
    }
  ]
}
```

**`rush-project.json`** (NEW)
```json
{
  "operationSettings": [
    {
      "operationName": "_phase:build",
      "sharding": {
        "count": 4,
      },
    },
    {
      "operationName": "_phase:build:shard", // note the suffix here
      "weight": 4
    }
  ]
}
```

### Rush 5.60.0

This release of Rush includes a breaking change for the experiment build cache feature. It only affects
monorepos with `buildCacheEnabled=true` in `experiments.json`.

The `<project-root>/config/rush-project.json` file format has changed. The new schema introduces
a concept of "operations" and an `operationSettings` property. An operation
is a command or phase that is invoked in a project. The top-level `projectOutputFolderNames` property
has been removed in favor of a per-operation `outputFolderNames` property. The `phaseOptions` and
`buildCacheOptions` properties have also been removed in favor of a per-operation properties.

Converting to the new format: Although JSON fields have been moved/renamed, their meanings
are essentially the same.

**`rush-project.json`** (OLD)

```js
{
  "incrementalBuildIgnoredGlobs": ["temp/**"],
  "projectOutputFolderNames": ["output-folder-1", "output-folder-2"],
  "phaseOptions": [
    {
      "phaseName": "_phase:build",
      "projectOutputFolderNames": ["output-folder-a", "output-folder-b"]
    }
  ],
  "buildCacheOptions": {
    "disableBuildCache": false,
    "optionsForCommands": [
      {
        "commandName": "test",
        "disableBuildCache": true
      }
    ]
  }
}
```

**`rush-project.json`** (NEW)

```js
{
  "incrementalBuildIgnoredGlobs": ["temp/**"],

  "disableBuildCacheForProject": false,  // formerly buildCacheOptions.disableBuildCache

  "operationSettings": [  // formerly phaseOptions
    {
      "operationName": "build",

      // The "build" operation's output folder names were previously defined
      // in the top-level `projectOutputFolderNames` property.
      "outputFolderNames": ["output-folder-1", "output-folder-2"]
    },
    {
      "operationName": "_phase:build",  // formerly phaseName
      "outputFolderNames": ["output-folder-a", "output-folder-b"]
    },
    {
      "operationName": "test",
      "disableBuildCacheForOperation": true
    }
  ]
}
```

For details see [issue #2300](https://github.com/microsoft/rushstack/issues/2300#issuecomment-1012622369).
