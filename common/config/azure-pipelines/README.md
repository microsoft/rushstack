# Preparing and publishing releases

There are two version-bump/ESRP publishing pairs:

| Cohort | Bump definition | Bump pipeline | ESRP pipeline |
| --- | --- | --- | --- |
| Independently versioned Rushstack packages | 10 | `npm-publish.yaml` | `esrp-publish-rushstack.yaml` |
| Rush, including pending independent package changes | 12 | `npm-publish-rush.yaml` | `esrp-publish-rush.yaml` |

Both use `templates/bump-versions-stages.yaml` and `templates/esrp-publish-stages.yaml`.

## Required Rush version

Land these pipeline changes only when the pinned Rush release includes surgical version-induced
PNPM lockfile/state reconciliation. The original Rush 5.183.0 does not include that behavior.
Adopting the fixed release also requires its matching installer lockfile, standard bootstrap
scripts, and generated installation metadata.

Release preparation must not run `rush update` as a substitute: resolving unrelated dependency
versions during a package-version operation is not appropriate.

## Preparation order

The shared bump stage verifies incoming changes, applies the required version-policy bumps,
commits all release files, finalizes any generated change-file commit, and then builds/tests that
commit. A frozen `rush install` remains part of build validation.

`publish-release.js commit-version-bumps` includes registered projects' manifests/changelogs,
change files, version policies, and both subspaces' PNPM lockfiles/state files. Unexpected source
edits fail preparation instead of being swept into an automated commit. Repeating finalization
preserves the distinction between no-op runs and cleanup-only commits.

In the non-Rush flow, `publish-cohort.js partition-changes` temporarily excludes Rush lockstep
entries. `restore-changes` restores those unconsumed entries, including entries from mixed files,
without restoring changes consumed by this release or undoing package versions.

After building, the only permitted tracked-tree mutation is the existing `rush-lib` packaging
transformation. It is not committed. All other source changes, or any change to HEAD after
finalization, fail preparation.

## Artifact identity

The invariant is:

```text
releaseCommitSha = built commit = final PR head = SHA in bump-versions|<SHA>
```

Artifact metadata records the original `Build.SourceVersion` separately as `sourceCommitSha`
(`commitHash` remains its compatibility alias). It also records the originating pipeline project,
definition, and run ID.

ESRP starts from the merged PR's original head SHA, not its merge/squash SHA. It finds a completed,
successful bump run tagged with that SHA, downloads that run's metadata, and checks all identity
fields before allowing the release stage to download and publish its tarballs. Definitions 10
and 12 cannot be interchanged.

## Recovery

When using `BumpPipelineRunIdOverride`, set `CommitShaOverride` to the exact built bump commit SHA
in the replacement run's metadata. In this mode it is not the merge commit used for a normal PR
lookup. The selected run must belong to the correct bump definition and project, and its metadata
must match the explicitly requested SHA and run ID.

Recovery runs made before this metadata contract need to be regenerated. Do not fabricate metadata
or hand-edit a bot PR independently of its packed artifacts.
