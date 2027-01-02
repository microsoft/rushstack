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
   Move the packages from `globalOnlyBuiltDependencies` and `globalNeverBuiltDependencies` into
   `globalAllowBuilds` (PNPM 10.26 and newer accept it too). Don't combine the map with either list.
   For compatibility with older `rush init` files, Rush ignores an empty `globalNeverBuiltDependencies`
   alongside the map on PNPM 11 and newer. `globalAllowBuilds` requires `useWorkspaces` and cannot be combined with
   `onlyBuiltDependenciesFile`: PNPM 10 can run a script from that file despite an explicit denial.
   `dangerouslyAllowAllBuilds` permits unlisted packages to build. Rush blocks it, including from
   `PNPM_CONFIG_DANGEROUSLY_ALLOW_ALL_BUILDS`, when PNPM cannot enforce individual denials. Rush also
   rejects that variable and `rush-pnpm` options such as `--config.dangerously-allow-all-builds` if
   `pnpmWorkspaceSettings` sets `dangerouslyAllowAllBuilds` to `false`.
   PNPM 12.12 honors package-name denials, but versions before 12.23
   can still build `pkg@lab:1.0.0` from a named registry despite `"pkg@1.0.0": false`. Rush rejects
   both blanket grants and conflicting registry-specific approvals in that case. Remove the grant
   or upgrade to PNPM 12.23 or newer. On PNPM 12.15 through 12.22, if you use version-specific
   denials, keep grants in the workspace rather than delegating them to a config dependency via
   `include`. Rush cannot check that dependency before installing it. These checks also apply to
   `pnpmWorkspaceSettings.permissions` and to `rush-pnpm` commands that can install or rebuild dependencies.
   On PNPM 12.11 and newer, Rush rejects a `permissions` build grant that overrides a denial for the
   same selector in `globalAllowBuilds`, including when both rules come from a local YAML file.
   This includes `permissions.rules` starting in PNPM 12.24. Rush checks the generated workspace
   against configured denials after `beforeInstall` hooks run. On PNPM 10, this also covers grants
   in the generated `package.json`, denylist mode (even an empty `neverBuiltDependencies` permits
   unlisted packages), and `.npmrc` grants that become active if a hook removes the build policy.
   To use `rush-pnpm approve-builds`, migrate file-based approvals into the subspace configuration
   and remove `onlyBuiltDependenciesFile` and any `dangerouslyAllowAllBuilds: true` setting.
   The command records approvals and denials in the subspace's own `pnpm-config.json`, leaving any file it
   `extends` unchanged. If the child has no `globalAllowBuilds` of its own, Rush saves only the new
   decisions with `"$globalAllowBuilds.inheritanceType": "merge"` so later parent revocations apply.
   Use a separate file, not the common fallback or a symbolic or hard link to
   a shared file. Rush blocks approvals if the file resolves to a path outside the repository.
   Rush also checks whether the common configuration or another subspace inherits
   the affected settings through `extends`. If Rush cannot determine who inherits the policy, it
   blocks approvals and identifies the configuration to fix.
   Rush checks `rush.json` and `subspaces.json` for changes from the start of configuration loading
   until PNPM starts and again before each save. Even a comment edit to either file counts. Rush also
   stops before saving if `useWorkspaces` changed. Finish any running Rush install before approving
   builds. Rush holds the repository lock while PNPM records decisions and until the following
   `rush update` finishes, because even `rush install --check-only` can overwrite PNPM's answers.
   `rush-pnpm` commands that change the installation, such as `remove`, `prune`, `rebuild` and `fetch`, take
   the lock as well, and fail while another Rush command holds it. `ci`, `clean-install`, `install-clean`
   and `ic`, which install again starting with PNPM 11, are rejected like `install`.
   For commands that run scripts, such as `run` and `exec`, Rush sets PNPM's `verifyDepsBeforeRun`,
   which defaults to `install` starting with PNPM 11, to `warn` so that only Rush changes the installation.
   Explicit `false`, `warn` and `error`
   are kept, and Rush passes them in the environment so that a `--config.verify-deps-before-run` argument
   cannot install.
   If PNPM records an approval that a denial in `pnpm-config.json` covers, Rush saves none of the decisions
   and asks you to run `rush update` to restore the generated files.
   The update reloads the saved settings, catalogs and project manifests, including those of
   injected dependencies from other subspaces. The next daemon build discards previous incremental
   results if PNPM could have rebuilt a pending package, even if the policy is unchanged.
   A PNPM 12 argument error alone does not invalidate those results.
   Run `rush update` after changing approvals, denials or `pnpmWorkspaceSettings.ignoreScripts`.
   Naming a package in `approve-builds` cannot override an existing denial, even for a specific
   version or local tarball. An explicit denial such as `approve-builds '!pkg'` replaces an existing
   approval in `globalAllowBuilds`. If the prompt or `--all` groups a pending version with a
   denied version under one package name, edit the per-version entries in `globalAllowBuilds` manually.
   For stale pending builds, run `rush install --purge`.
   Rush checks for stale decisions, including PNPM 10 lists in `package.json` that workspace settings
   override, before PNPM can rebuild a previously approved package without prompting.
   Use literal build setting names in `pnpmWorkspaceSettings`. On PNPM 10.7 through 11, an
   interpolated key such as `${POLICY}` can replace a build rule. Rush rejects these keys when
   approving builds or installing with an existing build policy. Package selectors inside
   `globalAllowBuilds` are literal, not environment variable references.
   On PNPM 10 and 11, edit approvals manually when `ignoreScripts` is in effect, including via the
   environment or PNPM 10's `.npmrc`. The approval command can run scripts despite that setting.
   On PNPM 10, move build rules from `unsupportedPackageJsonSettings.pnpm` and active
   `only-built-dependencies[]` grants from `.npmrc` to the dedicated fields in `pnpm-config.json`.
   Run the command from the selected workspace instead of passing `--dir`, `-C` (including
   `-C<path>`), `--prefix`, `--lockfile-directory`, `--shrinkwrap-directory` or their abbreviations.
   Use `rush-pnpm --subspace <name>` to select another workspace. Rush sets `NPM_CONFIG_WORKSPACE_DIR`
   and, on PNPM 11 and newer, `PNPM_CONFIG_WORKSPACE_DIR` to the selected subspace's temporary folder
   even if the shell or `environmentVariables` specifies another workspace.
   On PNPM 11 starting with 11.0.6, unset `PNPM_CONFIG_DIR` and its `npm_config_dir` alias in
   the shell and in `environmentVariables`. They can redirect `rush-pnpm` to another project
   even when Rush pins the workspace. Starting in 11.29, this also affects `approve-builds`:
   a filter (including the implicit one from `recursiveInstall: false`) can skip the pending build.
   Even a value of `.` can cause `--filter .` to match nothing.
   When PNPM accepts a recursive prefix (`recursive`, `multi` or `m`), Rush still checks and saves
   the approvals.
   If Rush cannot tell which command follows a prefix, put each command before its options.
   Keep `sharedWorkspaceLockfile` enabled and remove settings that redirect pending builds or
   saved decisions, such as `lockfileDir`, `modulesDir` or PNPM 11's `settingsDir`.
   On PNPM 12, remove `PNPM_CONFIG_ALLOW_BUILDS` and its
   `npm_config_allow_builds` alias: they replace the workspace policy, even during a regular install.
   For the same reason, `rush-pnpm` rejects `--config.allow-builds` on commands that can install or rebuild.
   PNPM 12.15+ installs honor `ignoreScripts: true` in local YAML includes even if the environment
   sets it to `false`. Remove that override if the setting comes from a config dependency that Rush
   cannot read before installing. Keep build settings and hooks out of `include` when using
   `approve-builds`. If a PNPM plugin or custom pnpmfile can change settings through
   `updateConfig`, edit the decisions manually
   and run `rush update`. Rush's generated pnpmfile shims do not expose `updateConfig`.
   On PNPM 12.11 and newer, `rush-pnpm` blocks `approve` and `permissions approve` because they
   write to generated files. Edit `pnpmWorkspaceSettings.permissions` manually, or migrate the build
   rules to `globalAllowBuilds`, remove `permissions` and run `rush update` before using `approve-builds`.
   PNPM 12.30 and newer can add optional Node peers for builds targeting different Node versions.
   Rush reports unsaved settings even on a retry or if the build or save fails. On success Rush saves
   the decisions but stops before the update would overwrite the generated settings. Merge the reported extensions
   into `globalPackageExtensions` and, if reported, set `projectScopedOptionalPeers: true` in
   `pnpmWorkspaceSettings` in the subspace's `pnpm-config.json`, then run `rush update`.
   Rush checks the effective build policy under the lock before starting PNPM and before each save.
   If `ignoreScripts` changes during the prompt, even in your user configuration, Rush stops before
   writing the decisions to `pnpm-config.json` or running `rush update`.
   On PNPM 10.x, keep approval and denial selectors disjoint: for example, `"pkg": false` does not
   override `"pkg@1.2.3": true`. Rush rejects these conflicts rather than saving an ineffective denial.
   With the legacy lists, Rush saves approvals in `globalOnlyBuiltDependencies` and denials in
   `pnpmWorkspaceSettings.ignoredBuiltDependencies` in one file replacement. Saving denials requires
   `useWorkspaces` and PNPM 10.6 or newer. If either list cannot be saved, Rush leaves both lists
   unchanged, reports the unsaved decisions and exits nonzero without running `rush update`.
   PNPM 10 does not rebuild an installed package when its legacy approval changes. Run
   `rush install --purge` afterwards or migrate to `globalAllowBuilds` with PNPM 10.26 or newer.
   The command stops before running PNPM if it could not
   record the result, for example when `pnpm-config.json` cannot be written, for
   `globalNeverBuiltDependencies` without `globalOnlyBuiltDependencies` on PNPM 10, or when a legacy
   list that a file it `extends` defines (even one that is not a list) would become visible again. If
   PNPM fails after recording decisions or Rush cannot merge or save the answers, Rush lists the decisions
   still to record and where to put them. On PNPM 12 this includes approvals recorded with scripts
   disabled. Rush withholds approvals if script suppression changed or it cannot verify the current
   policy. Add the reported decisions manually to the subspace's own file; running the command
   again may not ask about the same packages. An `inheritanceType`
   that you set on these settings is honored (`replace` is kept, `merge` keeps the entries and `null`
   masks that the file has). A list, map or `pnpmWorkspaceSettings` that the file hides with `null`,
   including `ignoredBuiltDependencies` hidden inside merged `pnpmWorkspaceSettings`, is written with
   `replace` when it gets a value, even if the inherited value is empty, so that it keeps hiding what
   the file `extends`, also entries that are added there later. The `inheritanceType` is removed
   together with a setting that the command removes, and the settings that the file `extends` are not
   validated on their own, only the merged result. Rush omits `$<name>.inheritanceType` keys from
   `pnpm-workspace.yaml` at every level of `pnpmWorkspaceSettings`, including objects in arrays.
   This also applies if the parent drops its settings. Before saving, Rush loads a copy from a private
   temporary folder and checks that the merged settings match the requested values. Each save
   rechecks the source for edits before replacing `pnpm-config.json` with a completed copy in the same
   folder. External editors do not take the Rush lock, so avoid simultaneous edits. Before running PNPM,
   Rush checks that the file is writable and that it can create and remove a copy in that folder.
   If cleanup still fails after retries, Rush reports the temporary file path and the original save error.
   An explicit empty list or map is saved as such, because it is not the same as no setting.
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
   Rush checks for an in-place external store resize before starting the PNPM 12 install. This includes
   layouts restored from a cache by a `beforeInstall` plugin. If Rush refuses the resize, it keeps
   the previous temporary lockfile and installed variant. PNPM 10 and early PNPM 11 do not record
   whether a virtual store is private or shared, and PNPM places either kind at `virtualStoreDir`, or
   at `storeDir/links` by default for a global store. On those versions, or if PNPM 12's workspace
   state is missing, Rush checks the store unless a matching `last-install.flag` confirms a global store.
   Do not rely on this check after removing `.modules.yaml`.
   PNPM 12 can report a successful frozen install and create the new folders while dependencies
   still point at the old ones. Recreating only the subspace's
   `node_modules` is not sufficient. After a successful isolated install, Rush removes obsolete direct
   links in selected projects using the previous install records, including PNPM 8's v6 lockfile.
   For an in-place upgrade, preserve `last-install.flag`, `.modules.yaml` and the old virtual
   store's `lock.yaml`. Older Rush versions do not track every project's installation across
   successive filtered installs. Once those records are gone, Rush cannot identify leftover links.
   Check where Node resolves a dependency **from its parent**, not just whether the expected package
   folder exists. Rush skips the resize check and the link cleanup for installs that use PNPM's
   global virtual store (`RUSH_PNPM_ENABLE_GLOBAL_VIRTUAL_STORE`), which other checkouts share. With
   that store, Rush still removes project links that it rejected after a pnpmfile hook added them.
   If you use the [resolver-cache plugin](../../rush-plugins/rush-resolver-cache-plugin/README.md),
   use its supported isolated linker and upgrade its webpack consumer before using package-root links.
4. Use `rush install --to <project>` to include workspace dependencies, or `--only <project>`
   to pass just the selected project to PNPM. When a filter excludes a linked workspace project,
   PNPM 12 (starting with 12.15) can reject a valid `workspace:` link as outdated. Rush checks
   the frozen lockfile with all workspace manifests visible before switching variants or removing
   existing links and packages. If the check succeeds, Rush installs with the original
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

Before running PNPM for a filtered `rush update`, Rush checks whether it would leave the lockfile out of
date for other projects in the same subspace. If so, Rush stops. Before PNPM 12, this happens when one
of them uses a changed catalog entry, including through a peer dependency that the `autoInstallPeers` setting
in `pnpm-config.json` installs or a reference that only its lockfile records. It also happens when one of them
has injected dependencies and the `package.json` files of those dependencies, or the catalogs of other
subspaces that they use, changed. Before PNPM 11.28.6, it also happens for a catalog entry that only
unselected projects use, because those versions remove it from the lockfile. If an earlier update already
removed such an entry, any catalog change stops the update, because Rush can't tell whether that entry
changed. Run `rush update --subspace <name>` or `rush update` without selecting projects instead, adding
`--variant <name>` for a named variant. Those updates don't always record a removed entry again;
`rush update --full --subspace <name>` does, but it also upgrades the other dependencies of the subspace.
Rush checks catalog references after applying pnpmfile hooks. A `beforeInstall` plugin or configuration
dependency can change a hook's behavior after this check. In that case, Rush checks the references again
after PNPM runs and refuses to save a lockfile that would leave an unselected project out of date.
On PNPM 10 and 11, if a hook needs a configuration dependency that isn't installed yet, update the whole
subspace before filtering by project.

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

Neither `rush install --check-only` nor `rush install --resolution-only` selects an installed variant.
Whether `--resolution-only` succeeds or fails, Rush restores the previous temporary lockfiles and does
not run `afterInstall` plugins. The resolved result is not saved in `common/temp/pnpm-lock.yaml` or
the corresponding subspace file. Rush stages the temporary lockfiles before removing packages linked by
`rush link-package` or `rush bridge-package` for a `beforeInstall` plugin. This prevents a cache restore from overwriting
the linked projects' files. If staging fails, the links and pnpm-sync metadata stay intact. If the plugin restores
different temporary lockfiles, Rush stages the requested lockfile again before validating and installing it.
If the plugin throws, Rush keeps the previous installed variant and restores its temporary lockfiles. Rush
replaces the restored files rather than writing through links to the plugin's cache. When a settings query
needs the current lockfile or a full update keeps the previous preinstall lockfile visible to a plugin,
Rush gives it a private copy.

Without PNPM workspaces, if a diagnostic run stages a registry package in place of a local dependency,
`rush link` keeps linking the local project until PNPM installs the replacement. If the project no longer
exists, run `rush update` before linking. If the install flag is missing or unreadable, run `rush install`
before `rush link`, even with `--force`.

PNPM can change `node_modules/.pnpm-config` even during a frozen lockfile check, resolution-only run
or, on PNPM 10 and 11, a settings query. When restoring the temporary lockfiles, Rush invalidates both
the install and link flags if PNPM could have changed these configuration packages or if Rush started
removing links or running a `beforeInstall` plugin. Run `rush install` before running `rush link` or
building again in these cases. If Rush cannot restore the previous settings or lockfiles, it also
invalidates both flags, even for `--check-only`. Run `rush install --purge` in that case.

In each selected subspace, builds check the link flag and require an install flag for the current
checkout, installed variant, package manager, store and workspace settings, as `rush install` does.
Like `rush install`, they ask for `rush install --purge` when the store path has changed. Because builds compare
the store path and the global virtual store, set `RUSH_PNPM_STORE_PATH` and `RUSH_PNPM_ENABLE_GLOBAL_VIRTUAL_STORE`
the same way for builds as for `rush install`. This includes CI steps after the install and the environment
in which a Rush daemon starts. Builds don't
compare the Node.js version, `.npmrc` or pnpmfile. You can build only installed projects, including
dependencies selected by `--include-phase-deps`. Phased commands with `--install` or `alwaysInstall`
install the subspaces of selected projects and their phase dependencies. A `git:` selector compares the
lockfiles of the requested variant, even when no subspace needs an install. Even when `--only` skips
building a phase dependency, its `shrinkwrap-deps.json` contributes to the build cache key.
To load project configurations, Rush also installs the subspaces of dependencies with `config/rig.json`
or `config/rush-project.json`, even outside the phase graph. This includes local configuration providers
and their dependencies. Rush follows `extends` from the selected rig profile or a package configuration
through linked directories, shared files and other projects.
In watch mode with `includeAllProjectsInWatchGraph`, automatic installation covers every project's
subspace so Rush can load all rigs, even when no projects are initially selected.

Rush checks the operations enabled for each watch or daemon iteration before running them, including
operations enabled by plugins. The daemon checks each request under the repository lock so that an
install can finish first and an invalid subspace does not block unrelated requests in the same batch.
`daemon graph resume` checks enabled operations under the same lock and leaves the iteration paused
if installation needs repair.
A filtered install that is already up-to-date preserves the previous installation's full set of projects.
To repair one subspace, run `rush install --subspace <name>`, adding `--variant <variant>` only if the
installed variant is still defined in `rush.json`.

A pnpmfile can load its hooks from a configuration dependency (`configDependencies` in `pnpmWorkspaceSettings`).
Rush checks how these hooks change the projects using the packages PNPM actually installed, before accepting
the installation or saving an updated lockfile. Like PNPM, Rush runs pnpmfile hooks, with or without configuration
dependencies, in the subspace's temporary folder with PNPM's environment, including `environmentVariables` from
`pnpm-config.json` and the settings that Rush passes to PNPM, such as `ignoreScripts`. When a `beforeInstall` plugin or a
configuration dependency can change the hooks, for example through a module that a pnpmfile loads, Rush checks the
projects again after PNPM runs, using the environment passed to PNPM after the plugin ran.
Even without a pnpmfile, Rush keeps a record of new links until lockfile validation, post-install
writes and `afterInstall` plugins succeed and Rush marks the installation current.
If pnpm-sync preparation, an `afterInstall` plugin or the final link check fails, even when the installation was
already up to date, Rush clears both success flags so that the next `rush install` runs PNPM even if no inputs
changed. If Rush stops before these steps finish, `rush-install-unfinished.flag` remains in the subspace's
temporary folder. Builds and `rush link` then reject the installation, and the next `rush install` runs PNPM.
If PNPM fails or Rush rejects the result, the next installation removes
undeclared links to Rush projects only if they appeared during the failed installation and have not been
replaced since. If Rush was interrupted before it could record those links or the record is corrupt, it
reports unverified links for manual review instead of deleting them. Rush remembers the interruption
until it can check all projects, including skipped projects and previously inaccessible folders.
If a folder in a link's path is redirected, Rush names the link instead of
removing it, and checks again during the next installation that runs PNPM. If Rush cannot read or remove an entry, it
names the entry instead of failing the installation, and the next installation runs PNPM so that Rush checks again.

After an interruption, try `rush install` first. `rush install --purge` discards the recovery records
in `common/temp` but can leave project links behind. Use it if Rush reports that it could not restore
the previous installation files. The separate `rush purge` command also removes project `node_modules` folders.

Rush does not check pnpmfiles that PNPM 10.13 or newer loads from plugin configuration
dependencies (`pnpm-plugin-*`, `@pnpm/plugin-*` or `@scope/pnpm-plugin-*`). With a pnpmfile, `rush install --check-only`
reports the same build policy errors as `rush install`, since the hooks receive the same environment.
On a fresh checkout, `--check-only` checks the workspace importers without installing a configuration
dependency that supplies the global pnpmfile. Run `rush install` before `rush install --check-only` if an
installed package is missing its pnpmfile or a hook needs a missing configuration package or one of its
bundled or optional dependencies. PNPM doesn't install a configuration package's other dependencies, so
Rush reports those missing imports directly. Rush also waits to check the hooks until after installation
when the installed configuration doesn't match the requested resolution, including a changed specifier on
`rush update` or a range or dist-tag that `rush update --full` resolves again.
A generated subspace shim alone does not require an install flag for `--check-only`.
A missing configuration package that the pnpmfile doesn't import does not prevent
a lockfile check, and `rush install` still runs PNPM to restore it, even without a pnpmfile. With PNPM 10.8 or newer,
Rush rejects a global pnpmfile with an `updateConfig` hook, which could change PNPM's settings after Rush checks them. If Rush can
only load it after PNPM installs its configuration dependencies, Rush rejects the installation before it marks the
installation as successful or saves the lockfile.

PNPM 11 and later record configuration dependencies in a separate document at the start of the lockfile.
Rush compares this document with `configDependencies` before installing and before saving an updated lockfile.
PNPM 11 expands environment variables in workspace setting names before this comparison; PNPM 12 does not.
On PNPM 12.15 and newer, `include` can select `configDependencies` from a local YAML file instead of
the workspace root. Resolve the file path relative to the generated `pnpm-workspace.yaml`.
If the document is missing, or after adding, changing or removing a configuration dependency, run
`rush update` to save the new graph. PNPM removes
undeclared entries starting with 11.28.7 in the 11.x line and 12.15.0 in the 12.x line. Older versions
can retain them. If an entry pins an integrity (`1.0.0+sha512-...`, also in the `integrity` of a `tarball`
entry) that the lockfile doesn't record, PNPM rejects it even after a version change. PNPM can also retain
an old tarball URL when only the URL changes. Check the version, integrity and URL, then run `rush update --full`
to replace the locked resolution. A pin that matches the locked version and integrity, for example of a range
that the lockfile resolved, needs no update if the URL also matches. PNPM can omit a tarball URL that matches
the package's registry.

`rush-pnpm` now takes the repository lock even for queries. Wait for other Rush commands to finish
before running it. Some PNPM versions can delete packages during `dedupe --check` or run project
scripts for commands such as `build --help`. Only standalone `-h`, `--help`, `-v` and `--version`
skip locking. A phased command that already holds the lock can still run `rush-pnpm pack` in
parallel across projects while that command is active, including from persistent workers that
are reused between runs and from the operations of a daemon's execution lease, even for a command that
is safe to run alongside other Rush commands. When run from the command line, such a command doesn't hold
the lock, so `rush-pnpm pack` in its operations waits for the packs of its other operations instead.
These rules also apply when PNPM resolves a prefix such as `pm`, `with current` or `recursive` to `pack`.
If Rush cannot identify `pack` behind a prefix and other options, it stops; put each command before its
options, for example `rush-pnpm m run --parallel pack` to run a `pack` script in each project.
For recursive and filtered packs, Rush excludes the generated workspace package (`rush-common` by
default) so PNPM archives the selected projects without including private temp files or active locks.
Run `rush-pnpm pack` from a project, not with `--workspace-root` or from the generated workspace itself.
Rush also checks directory arguments (`--dir`, `-C`, `--prefix` and local package paths on PNPM 12),
including symbolic links and junctions to the generated workspace or to that of another subspace. It reads
their values as PNPM does,
for example `~/` in `--prefix`, and environment variables in `--config.prefix` on PNPM 9 and 10.
On PNPM 11, Rush also checks the `PNPM_CONFIG_DIR` environment variable, which selects the directory
when no argument does. Rush passes `npm_config_dir` and `pnpm_config_dir` to PNPM 11 under that name.
`pnpmWorkspaceSettings` cannot set `dir`, which PNPM 10 would use to pack or run commands in another
folder than the project; Rush rejects it. Pass `--dir` to `rush-pnpm` for a single command instead.
Automatic installs wait until the last parallel pack and its lifecycle scripts finish. A pack that
starts during an automatic install stops instead of reading packages that can change underneath it.
Rush keeps the lock through any follow-up update and reports a failure
if that update fails even if PNPM succeeded. Automatic installs of commands that run alongside other
Rush commands (`safeForSimultaneousRushProcesses`) wait for `rush-pnpm`, other installs and purges.
If the package manager version or settings such as catalogs, build approvals, npm or Yarn options,
`ensureConsistentVersions` or preferred versions changed, or another command
installed a different variant, the waiting command stops to avoid installing with stale settings. Run it again. `rush-pnpm`, `rush install`,
`rush update`, `rush add`, `rush remove`, `rush upgrade-interactive` and `rush purge` stop while such an
automatic install is running. A Rush command that
`rush-pnpm` or an install starts, for example through `rush-pnpm exec` or a lifecycle script, cannot
install dependencies until that command finishes, so it fails instead of waiting; run it separately. This also applies
through Rush commands in other repositories, and to a folder reached through another path, such as a
junction or symbolic link.

`rush-pnpm patch-commit`, `patch-remove` and `approve-builds` require a `pnpm-config.json` in the
selected subspace's configuration folder. If a subspace only inherits the common configuration,
Rush now stops before running PNPM rather than applying changes it cannot save for that subspace.
This also applies to commands such as `pm approve-builds`. If Rush cannot identify the command
behind a prefix, put the command before its options, for example `rush-pnpm update --latest`
instead of putting options between `pm` and `update`. Rush also stops these commands behind a
`with <version>` prefix that selects another PNPM version, which can save changes where Rush does
not read them; use `with current`.
The `upgrade` alias syncs catalog changes back to `pnpm-config.json`
just like `update` and `up`. Rush applies only the entries PNPM changed on top of the current
`pnpm-config.json`, preserving unrelated edits, including edits saved while PNPM was running.
If such an edit changed or removed an entry that PNPM also changed, Rush stops without saving the catalogs;
run `rush update`, then run the command again.
Help and version requests do not copy stale patch, approval or catalog settings back to the configuration.

If a catalog update, patch or build approval fails to save, fix the error and retry the same command.
Rush restores the generated inputs, including pending approvals, but keeps settings that a failed follow-up
install regenerated, such as a build denied in the meantime. If PNPM itself fails during
`approve-builds`, Rush lists the decisions it discarded and restores the pending builds, so the retry asks
about those packages again; add the decisions manually only if Rush reports that it could not restore them.
If such a command fails after PNPM started, the next `rush install` reinstalls from scratch, as after an
interrupted install, because PNPM may have left packages partially built.
If the process is interrupted before
Rush saves the result, the next locked `rush-pnpm` command restores them using the saved patch files
and mappings. A regular `rush install` or `rush update` also handles the interruption before it copies
the committed patches and runs PNPM: it discards patch files published without their mappings and patch
subfolders that PNPM generated, restores deleted ones,
and lets the next approval use the new installation's pending builds. It then reinstalls from scratch,
as after an interrupted install. Rush keeps and reports an unpublished
patch file that changed after the interruption, or that an older Rush version did not record, instead of
deleting it. An abrupt exit while writing a committed patch can leave a `.tmp` file beside it, which Rush
does not delete because it cannot tell that file apart from an unrelated one. `rush install --check-only`
leaves recovery pending, but the retry uses the inputs it regenerated, so it keeps settings changed in
the meantime, such as a denied build. If an automatic install without the repository lock encounters a pending
command, let that command finish and run `rush install` before retrying. Builds also reject a pending
command in a selected subspace, even if its previous link flag still exists. If Rush cannot read
`rush-pnpm-rollback.json` in the subspace temp folder, it stops rather than discarding the file.
`rush purge` and `--purge` also stop while that file exists in the common temp folder or any subspace
temp folder, because purging would delete it; run `rush install` or `rush update` first. If the current
configuration no longer uses that folder, for example after enabling, disabling or removing subspaces,
restore the configuration that the command ran with first.
On PNPM 10, resolve any conflict between `globalOnlyBuiltDependencies` and
`globalNeverBuiltDependencies` before retrying. On PNPM 11
and newer, saving approvals migrates legacy build lists to `globalAllowBuilds`, keeping unrelated
denials. Undecided packages stay pending. If the follow-up install fails after saving approvals, Rush
keeps the latest pending list. Review newly reported packages or fix the error and run `rush update`.

Patch commands update only changed files and mappings. Rush saves new patch files before the mappings
that refer to them and deletes removed files only afterward. Rush writes each patch file completely or
not at all, and keeps a file that another mapping still uses, including mappings that refer to a committed file directly. If
PNPM deletes such a file while Rush then refuses the change or the command fails, Rush restores it.
Rush only restores missing files, and keeps patch files edited in the meantime. Restoring and replacing
committed patches and saving `pnpm-config.json` require hard links. Rush moves the original into a
temporary `.<filename>.rush-pnpm-backup` folder beside the file and checks the version it actually moved.
It therefore stops instead of replacing a committed patch file or a `pnpm-config.json` catalog change for
a file that has other hard links, whose other names would keep the old contents; replace the hard link with
a copy or a symbolic link. A build approval replaces a hard-linked `pnpm-config.json` after checking which
subspaces share it, so only the replacement is saved.
Rush checks again before removing the backup in case an editor wrote through an open file handle.
If the process stops during publication or another save prevents restoration, wait for any active command
to finish, compare `original` in that folder with the current file, restore any missing edits and remove
the backup folder before retrying. Rush refuses to load `pnpm-config.json`, including the target of a
linked file and every file that it extends, while such a backup folder exists, so that no command applies
the published file while an edit, for example a denial, is still unresolved. If the folder contains no
`original` file, for example after a crash, no edit is waiting; once no other command is saving the file,
remove the empty folder.
Rush saves the mappings on top of `pnpm-config.json` as it is when the patch files are written. If
another edit changed the mapping of the same patch, or the committed patch file that Rush would replace or add,
while PNPM was running, Rush stops and keeps the edit; run the command again. This also applies
when a commit only changes a patch's contents, and to an edit saved while Rush writes the patch files. Rush
keeps and reports a removed patch file that was edited while the command was running. `rush-pnpm patch-commit` does not support `--patches-dir`,
because Rush saves patches in the subspace's `pnpm-patches` folder. Rush also checks where PNPM saved each
new or changed patch, and stops if a setting from the environment, a configuration file or
`pnpmWorkspaceSettings` made PNPM save it elsewhere or in a subfolder; remove the setting and run the command again. If PNPM
rewrites a patch file that a mapping refers to directly, Rush refreshes the lockfile, also when PNPM then
fails and when retrying or installing after an interruption. On PNPM 10 and older, Rush does not edit
`unsupportedPackageJsonSettings`. It stops `patch-commit` and `patch-remove` if a mapping there would
override the change; change the mapping there and run `rush update` instead.

Rush does not move or delete PNPM's patch edit
folders: clean installs and `rush purge` keep `node_modules/.pnpm_patches` in the subspace's temp folder.
Purging stops instead if the edits, or Rush's records of lockfiles that a patch change has not been applied
to, are reachable only through a symbolic link or junction in the Rush temp folder, which purging would
remove. Move the edits outside the temp folder, or run `rush update` for the recorded lockfiles, then
purge again. A clean install or its retry also stops if the subspace's `node_modules` is itself such a link
and contains the edits, since keeping them would empty the folder that it links to; move or delete the
edits and run the command again. If `.pnpm_patches` is a link, the edits it leads to, and any link on the way,
must stay where the operation does not delete them: a clean install stops if they are inside the subspace's
`node_modules`, `rush purge` and `rush install --purge` if they are in the Rush temp folder, and `rush purge` also if they are
in a project's `node_modules`; `rush purge --unsafe` also stops if they are in the global Rush folder or the global
PNPM store. PNPM 10
leaves the edit folder occupied even after `patch-commit`. To avoid blocking a future `patch`,
`rush-pnpm patch-remove` refuses to remove a patch while a matching default edit folder is nonempty.
This also applies to version ranges, package-wide patches and the folders that PNPM names after
GitHub-hosted dependencies. A folder named after a version counts even if its `package.json` changed.
A folder named after a version range or a version written differently, such as the one PNPM creates for
`rush-pnpm patch pkg@1` or `rush-pnpm patch pkg@v1.0.0` of a GitHub-hosted dependency, counts for the
package that PNPM recorded for it.
Move the reported folder outside the Rush temp folder to keep your edits, then retry the removal.

On PNPM 9 and newer, `rush install --check-only` compares each selected lockfile's patch hashes with
the configured patches, including in a fresh checkout. For PNPM 9 and 10 this includes patch mappings
from `unsupportedPackageJsonSettings.pnpm.patchedDependencies`. On PNPM 12, Rush checks a valid
`PNPM_CONFIG_PATCHED_DEPENDENCIES` JSON map instead of the configured patches, including an empty map
that clears them. Invalid overrides are ignored. On PNPM 12.15 and newer, Rush also checks
`patchedDependencies` from local YAML includes relative to the included file. A `readPackage` hook or
an include that supplies only `excludeLinksFromLockfile` does not prevent checking patch contents.
`rush-pnpm update`, `patch-commit`, `patch-remove`, `remove`, `link`, `dedupe`, `prune`, and scripts such as
`exec`, `run` and `test` stop if a local YAML include, whether in the configuration or still in the generated
workspace, sets `patchedDependencies.unused: prune`, because PNPM would delete patch files and edit the included
file, which Rush cannot restore if the command fails. Use another value there. `rush update` does not stop, so
commit your files first to review what PNPM prunes.
`rush-pnpm patch-commit` and `patch-remove` also stop if a local YAML include owns `patchedDependencies`, because PNPM
would write the mapping there, which Rush neither journals nor saves to `pnpm-config.json`. Use
`globalPatchedDependencies` instead, or edit the included file by hand.
If a patch belongs to a missing configuration dependency, run `rush install` to restore it and
check its contents against the lockfile before using `--check-only`. If the patch is still missing,
check that the configured package version ships the file at the specified path. If a configuration
dependency or hook prevents Rush from verifying configured or recorded patches, `--check-only` reports that
it cannot verify them and a regular install or update runs PNPM instead of skipping it.
Run `rush update` for each affected variant.
If the follow-up install fails, retry the patch commit or run `rush update`. The retry compares your
edits with the saved patch, so you can also revert the change. Retrying an unchanged patch refreshes the
lockfile only if PNPM writes the patch again. Help requests and commands that PNPM rejects without
writing the patch do not refresh the lockfile.

Rush records the installed variant in each subspace's `last-install.flag`, including an explicit default.
The first `rush install` or `rush update` in each subspace after upgrading, other than a check-only or
resolution-only run, replaces older flags with a clean install, even if no variants are currently
configured. This prevents reuse of a named installation after switching
branches or removing the last variant. If an update stops partway through, the next install can tell
which subspaces still need to switch variants.

Keep shared lockfile writes enabled during updates. In particular, remove `saveLockfile: false`
on PNPM 10 and 11 and `useLockfile: false` on PNPM 10 from `pnpmWorkspaceSettings`. If a `beforeInstall`
plugin changes PNPM inputs, Rush rechecks them before switching the installed variant, including
during a frozen `rush install`. Without a `beforeInstall` plugin, Rush checks the settings before
removing local links.
The hook receives the requested variant as its third argument and can read its temporary lockfile
when one was prepared. Rush restores the previous temporary lockfiles on refusal.
For workspace installs that use `--frozen-lockfile` with the `usePnpmFrozenLockfileForRushInstall`
experiment, PNPM checks the lockfile with `--lockfile-only` before Rush switches variants or removes
packages. This adds one PNPM invocation unless the install is already up to date. If PNPM rejects the
lockfile, for example after an `autoInstallPeers` change, run `rush update` for that variant.

PNPM `updateConfig` hooks can change these settings after Rush checks them. On PNPM 10.8 and newer, an update
that needs to refresh the lockfile stops if PNPM would load a pnpmfile other than Rush's that may have this hook.
Rush loads a global pnpmfile, for example from `global-pnpmfile` in `.npmrc` or a `PNPM_CONFIG_GLOBAL_PNPMFILE`
environment variable, in a separate process. Rush checks for `updateConfig` only in the exports that your
PNPM version loads. If it can't load the pnpmfile only because it imports a configuration dependency that
PNPM hasn't installed yet, Rush checks it after the installation instead. For other load errors, fix the
reported error before running `rush update` again. Rush doesn't load a global
pnpmfile when `ignorePnpmfile` is set, so the update stops.
On PNPM 10.13 and newer, it also stops for PNPM plugins in `configDependencies`. Remove them while
updating the lockfile. On PNPM 10, specify
`configDependencies` in `pnpmWorkspaceSettings`, not in `unsupportedPackageJsonSettings`.

Change pnpmfiles, overrides, catalogs, `configDependencies`, `autoInstallPeers` and `excludeLinksFromLockfile`
before running `rush install` or `rush update`.
Rush stops if a `beforeInstall` plugin changes these inputs or the settings that select pnpmfiles after Rush
checks the dependencies. This includes `auto-install-peers` when Rush delegates it to `.npmrc` and workspace
keys expanded from environment variables on PNPM 10.7 through 11.x.
The plugin may still change other settings, such as credentials. On PNPM 9 and 10,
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
On a fresh clone or after `rush purge`, the first `rush install` records
the current global pnpmfile so that unchanged installs and `rush install --check-only` can reuse the lockfile.
Each variant's first `rush update` resolves dependencies with that hook. Rush also adopts the current pnpmfile
when upgrading from an older version that didn't record it. Rush tracks the installed lockfile for each
variant so it knows when to run PNPM again. `--check-only` doesn't require a local install after pulling
a new lockfile or switching variants. After the hook changes, run `rush update` for the default variant
and `rush update --variant <name>` for each named variant. A frozen install can reuse a variant's old
lockfile but doesn't replace that update. Before PNPM 12, a filtered update doesn't resolve every project either.
Rush checks `excludeLinksFromLockfile` with a `readPackage`-only global hook. If the effective setting
depends on a hook that PNPM hasn't installed yet, Rush leaves that setting check to PNPM.
If PNPM replaces a shared global pnpmfile while updating a config dependency, Rush records the installed
version and loads it afresh when checking the next subspace.
Rush tracks the global pnpmfile itself, not the modules it imports or the environment
variables its hooks read. If changing one of those inputs affects dependency resolution, change the
contents of the global pnpmfile too, then run `rush update` for each affected variant.

Rush checks dependencies with the catalogs and overrides that it provides to PNPM. On PNPM 12.15 and newer,
`pnpmWorkspaceSettings` can't `include` the `catalog`, `catalogs` or `overrides` settings; use `globalCatalogs`
and `globalOverrides` instead. PNPM requires an explicit list of settings for a config dependency, not `'*'`,
and that list can't include `pnpmfile` or `globalPnpmfile`, even when hooks are ignored or overridden.
Include `globalPnpmfile` from a local file instead.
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
