# Versioning without dependency updates

Applied version operations must preserve the repository's existing dependency selections. A release
should not upgrade an unrelated dependency just because its version range permits a newer release.

For PNPM workspace installs, `rush version --bump`, `rush version --ensure-version-policy`, and
`rush publish --apply` reconcile the active variant's affected lockfiles and `repo-state.json` files.
This reconciliation does not invoke PNPM, query a registry, or install dependencies. It updates
version-induced local-package metadata while retaining the existing dependency graph.

## What is updated

The reconciliation updates existing local package version fields, peer requirements, and workspace
importer specifiers where necessary. It preserves the native PNPM lockfile structure, comments,
formatting, package selections, integrity values, and peer-context references. It supports PNPM
lockfile formats 5, 6, and 9.

Cross-subspace injected packages are installed as external `file:` packages. Their peer requirements
therefore matter even when the peer has the same name as another Rush project. Updating a package
version can also update those requirements, which must be reflected in the consuming subspace's
lockfile and injected-dependency fingerprint.

The selected local package's new version must satisfy the new requirements in every locked peer
context. Registry-installed copies, including decoupled dependencies with the same package name,
are not upgraded or replaced with workspace projects.

## What is not updated

This is not a replacement for `rush update`. Changes to catalogs, preferred versions, the set of
dependencies, or other installation inputs require a separate dependency-maintenance operation.
The existing state must be consistent before versioning. If a changed requirement cannot be
satisfied by its locked dependency, or a lockfile cannot be edited safely, versioning fails rather
than silently running a resolver.

Plan such dependency changes in their own reviewed change. Do not repair a failure by regenerating
only `repo-state.json`: that would acknowledge a lockfile without making its installation metadata
consistent.

Dry-run publish operations do not write lockfiles or state files. Automatic `--target-branch`
operations include the generated files in their release commits, without staging unrelated
working-tree edits.

Automatic commits require clean manifests, changelogs, change files, and installation configuration.
Uncommitted edits to these release inputs are rejected before versioning, rather than being mixed
into the generated commit. Edits to unrelated source files can remain in the working tree.

## Migrating an older injected-peer fingerprint

Rush 5.183.0 began tracking ordinary cross-subspace injected peers that earlier versions normalized
to `workspace:*`. This affects repositories using ordinary peer ranges, not only PNPM catalogs or
PNPM 12.

When version policies are already satisfied, the following command can reconcile a recognized
older fingerprint and its local peer metadata without bumping a package:

```shell
rush version --ensure-version-policy
```

Migration validates the existing lockfile and the new peer requirements. It does not acknowledge
unrelated dependency changes. Review and commit any generated lockfile and state changes as part
of adopting the new Rush version.

## Publishing pipelines

A release-preparation pipeline should use this order:

1. Verify incoming change files.
2. Apply all version-policy bumps for the release.
3. Commit manifests, changelogs, consumed/generated change files, affected lockfiles, and state files.
4. Run `rush install` and build/test the resulting release commit.
5. Pack those outputs and associate the tarballs with that exact commit.

An installation after versioning consumes the frozen graph; it is not a dependency update. CI
should continue using `rush install` so that omitted generated files are detected.

Keep the final PR head, the built commit, and the identifier used to select publishing artifacts
aligned. Publishing an already validated artifact must not rebuild it from a newer branch head.

See also the [publishing guide](https://rushjs.io/pages/maintainer/publishing/) and the
[subspaces design](./rfcs/rfc-4230-rush-subspaces.md).
