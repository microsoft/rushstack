# Startup test lifecycle hardening

## Problem and evidence

Two different lifecycle tests exhausted Jest's default 5-second timeout:

- The [original Node 26/Linux job](https://github.com/microsoft/rushstack/actions/runs/48381990267/job/148582191532)
  and [rerun Node 22/Linux job](https://github.com/microsoft/rushstack/actions/runs/48381990267/job/148605314119)
  failed the launcher-exit regression in `DaemonStartup.test.ts`.
- The [Node 26/Windows job](https://github.com/microsoft/rushstack/actions/runs/48386352670/job/148597806911)
  failed `connectOrStartDaemon.test.ts`'s `afterEach`, following the `restart-always` case.

The startup regression allows 10 seconds for `runDaemonStartupAsync`, but its
outer Jest timeout is only 5 seconds. It also relies on a launcher starting and
exiting while a real readiness attempt remains pending; each readiness attempt
has its own 1-second deadline.

There is a separate race in its PID-file handshake: file existence does not
prove that `writeFileSync` has finished writing the PID. Reading the newly
created, still-empty file produces `Number('') === 0`; on POSIX, the subsequent
`process.kill(0, 0)` probes the current process group instead of the launcher.
That poll cannot establish launcher exit. The CI logs do not establish whether
this race caused those particular failures, but the redesign removes it.

The restart test already has a 15-second body timeout. That does not change the
default timeout of its teardown hook. Teardown first joins starter processes,
then daemon processes, then startup-helper processes. The daemon and helper
groups each use process-exit waits that allow 5 seconds.

The same source passes other CI jobs and focused local runs. The CI errors do
not identify the exact stalled await or prove a production deadlock. The earlier
[slow-agent test fix](https://github.com/microsoft/rushstack/pull/6238) changes
different tests. This work addresses the identified test ordering and timeout
defects without claiming a previously unobserved runtime bug.

## Goals

1. Preserve the launcher-exit regression: a launcher exits during a pending
   readiness attempt, that attempt fails, and a subsequent attempt proves that
   a daemon is ready and releases the startup reservation.
2. Express that ordering with explicit process and promise events rather than
   requiring OS scheduling to fit within a 1-second handshake attempt.
3. Give the affected test and cleanup hook enough outer timeout headroom for
   their existing bounded operations.
4. Keep fixture ownership, process joins, assertions, and failures observable.

## Non-goals

- No changes to production daemon startup, restart, reservation, or retry logic.
- No changes to production timeouts, including the detached helper's readiness
  deadline.
- No global Jest timeout increase or blanket rewrite of neighboring tests.
- No new public API, dependency, generic fixture framework, or configurable
  process-wait helper.
- No change to the shared 5-second process-exit wait or zombie handling.
- No suppression of cleanup errors or replacement of exit joins with marker-file
  checks.
- No fix for the separate daemon-transport process-state assertion in the
  [later Node 26/Linux rerun](https://github.com/microsoft/rushstack/actions/runs/48381990267/job/148605314410):
  `DaemonProcessStat.test.ts`, "parses a command name that contains spaces and
  parentheses", reported an exited process instead of a live one.

## Proposed changes

### Deterministic launcher-exit regression

Keep a real Node.js launcher and a real socket server that answers hello/ping.
Use the existing test pattern of observing `node:child_process.spawn` through a
Jest spy to capture this test's launcher and its `close` promise.

Control only the first `DaemonClient.connectAsync` call:

1. The startup implementation spawns the launcher and samples its still-running
   state before making its first readiness call.
2. The first readiness call terminates the captured launcher, waits for its
   actual `close` event, then rejects with the typed disconnected error that the
   startup loop already retries.
3. Later calls use the real connection implementation against the listening
   fixture server, preserving its `DaemonClient` receiver.

This makes the first call remain pending across the observed launcher exit,
without depending on the first real handshake's 1-second deadline. Subsequent
real readiness attempts retain their production deadlines.

The spawn observer must match this test's exact launcher command and arguments,
and reject duplicate matches before spawning another launcher. Record ordering
facts in the first readiness call and assert them outside the mock: the launcher
was live on entry, and its close was observed before the first call failed.
Assert one matching launcher, exactly two readiness calls, a reservation still
present when the second call begins, successful real readiness, and final
reservation removal. Do not mock successful readiness or reservation release.
Preserve actual errors rather than reducing failures to their message strings.

Remove the now-unneeded launcher PID/exit marker files, PID-liveness polling,
and deliberately unanswered first socket connection from this test.
Bound observation of the captured launcher's close to 10 seconds, with a
PID-specific error, so the body settles and enters `finally` before its outer
Jest timer fires. Clear that timer after close, and give the launcher script a
finite 30-second self-expiry as a backstop if the test worker dies.

Restore all spies in `finally`, before awaiting failure-path cleanup, with
`jest.restoreAllMocks()` in `afterEach` as a second safeguard. Any captured
launcher still running on failure must be terminated and joined. Use nested
cleanup so sockets are destroyed and the server is closed even when joining
the launcher fails. Bound the failure-path join to 3 seconds, leaving headroom
after a failed 10-second readiness wait. Preserve the primary error and every
cleanup error, reporting multiple failures with `AggregateError` rather than
allowing a cleanup exception to replace the primary error.
Include each failure's message in the aggregate message and retain the primary
error as its cause: Jest's reporter does not expand the aggregate's `errors`
array, so retaining the objects alone would hide the PID-specific diagnostics.

Give this test an explicit 15-second Jest timeout, leaving headroom above the
10-second startup deadline. Keep the existing temporary-folder cleanup helper.

### Teardown timeout hierarchy

Give only `connectOrStartDaemon.test.ts`'s existing `afterEach` an explicit
15-second timeout. Preserve the existing cleanup order and 5-second per-process
waits, including assertions for stopped fixtures and recorded failures.

The outer hook then allows the two sequential process-wait groups to finish or
report a PID-specific timeout, plus teardown overhead. Do not increase the
restart test's already-sufficient body timeout as a substitute for fixing the
hook. Keep this edit in place without adding lines: this test file is already
at the repository's 2,000-line lint limit.

This fixes a defective outer timeout and unmasks the existing process-exit
diagnostic; it does not prove that every Windows cleanup stall will disappear.
A process that exceeds its own 5-second bound must still fail with its PID.
PID reuse and a genuinely slow or stuck fixture remain possible follow-up
investigations if that diagnostic appears.

### Documentation and change management

Keep this focused design with the package, without adding internal test guidance
to its published runtime README. Record the change as test-only using the
repository's normal Rush change-file convention (`type: none`, empty comment),
with no published behavior change.

The open [timeout-only PR](https://github.com/microsoft/rushstack/pull/6233)
changes the old startup test's outer budget to 30 seconds. This redesign
supersedes that approach by removing its PID polling and handshake-ordering
races. Link the PRs, but do not modify or close the existing PR without approval.

## Validation and acceptance

- Compile and lint the package using its existing Heft/Rush scripts.
- Run the launcher-exit regression and all four typed pre-execution restart
  variants together.
- Run the complete two affected test files after the targeted checks pass.
- Reproduce the old PID-file race with a controlled incomplete PID write before
  replacing the test; confirm that the new test has no PID-file handshake.
- Verify that the startup regression fails if the implementation checks the
  launcher's exited state after the failed attempt instead of preserving the
  pre-attempt sample; do not commit a production-code mutation.
- Use a controlled, temporary fault-injection check to make launcher-close
  observation exceed 5 seconds while remaining below the outer test deadline.
- Use a controlled, temporary fault-injection check to make the two sequential
  cleanup groups together exceed 5 seconds while each remains within its own
  process-wait budget. Inject delays at the test process-wait boundary, not in
  production, and describe this as a check of the outer hook budget only.
  Do not manufacture host CPU load on a shared machine.
- Do not commit artificial multi-second sleeps or tests that merely assert Jest
  timeout constants.
- Preserve real hello/ping readiness and reservation-release assertions, and
  verify all injected/ordinary fixture processes are joined.
- Repeat the launcher regression at least 50 times and the `restart-always`
  case at least 10 times, sequentially. Check only captured fixture PIDs and
  identities for leaks; do not inspect or signal unrelated shared-host processes.
- Run Windows and supported Node matrix validation through the PR's existing CI.
  Re-run the matrix at least once. Local Linux results must not be reported as
  Windows validation. If the unrelated transport assertion recurs, report it
  explicitly and rerun that job rather than fixing or masking it here. Do not
  call the matrix clean while any required job is failing.

## Judgment calls

The conservative scope is the two observed failure sites, not every integration
test. The chosen 15-second outer budgets match the nearby integration-test scale
while retaining the existing inner bounds. If review or validation shows that
these bounds are insufficient, revise the specific lifecycle design rather
than silently extending a global timeout or changing production behavior.
Leave the same hook pattern in sibling test files for a separately scoped
follow-up unless new failures directly implicate them.
