# Change Log - @rushstack/rush-client-core

This log was last generated on Thu, 31 Dec 2026 01:20:09 GMT and should not be manually modified.

## 0.2.10
Thu, 31 Dec 2026 01:20:09 GMT

_Version update only_

## 0.2.9
Wed, 30 Dec 2026 00:16:39 GMT

_Version update only_

## 0.2.8
Mon, 21 Dec 2026 01:01:45 GMT

_Version update only_

## 0.2.7
Tue, 15 Dec 2026 06:04:48 GMT

_Version update only_

## 0.2.6
Wed, 09 Dec 2026 01:19:41 GMT

_Version update only_

## 0.2.5
Fri, 27 Nov 2026 02:53:51 GMT

_Version update only_

## 0.2.4
Fri, 30 Oct 2026 21:34:20 GMT

_Version update only_

## 0.2.3
Tue, 27 Oct 2026 00:20:25 GMT

_Version update only_

## 0.2.2
Tue, 06 Oct 2026 00:04:37 GMT

### Patches

- Make daemon startup, restart and crash recovery reliable: concurrent clients share one startup and connect as soon as it is ready, requests follow daemon restarts, and a liveness ping detects an unresponsive daemon. A crashed daemon's stale files are removed, and on Linux the operations it left running are stopped. Errors say why no daemon answered. After a daemon fails to start, clients wait 15 seconds before launching it again. Add APIs for restart reasons, queue details and crash reclaim.
- Fix the error reported for a crashed daemon, which included the stack of its crash report when FORCE_COLOR was set.

## 0.2.1
Wed, 30 Sep 2026 00:18:08 GMT

### Patches

- Make the daemon startup reservation bounded and verifiable: record owner and launcher PIDs, release it when the launcher exits before readiness, accept a ready daemon despite a reservation, reclaim stale reservations without waiting for the deadline, and include the launcher log's last error lines in startup failures.

## 0.2.0
Mon, 28 Sep 2026 20:08:26 GMT

### Minor changes

- Support one ownership-attested pre-execution restart retry, cancellation during handoff, and native mutation protocol admission.
- Introduce the opt-in daemon client with immutable requests, backpressured output, cancellation, raw input cleanup, private append-only launcher logs, serialized detached startup, and protocol-gated shutdown with bounded ownership-release coordination.
- Capture the native invocation kind, reject Rushx peers older than protocol 0.8 before request submission, and prevent fallback after output or stdin admission.
- Stream bounded stdin chunks only after admission and write credits, deliver ordered EOF, and preserve input for fallback to older peers.
- Replace a mismatched daemon implementation under the startup mutex using an explicit launcher and verified ownership, before submitting any request.

### Patches

- Add IConnectOrStartDaemonOptions.resolveStartCommandAsync so a start command is resolved only when a daemon must be started or replaced.
- Reclaim provably stale daemon artifacts (a socket without an ownership record, a corrupt record, or a Linux PID reused since the record was written) instead of permanently disabling the daemon, and add resetDaemonArtifactsAsync() as the explicit recovery path referenced by fail-closed messages.
- Retry daemon restarts with jittered backoff inside the admission deadline and return a `restartRetriesExhausted` fallback outcome instead of failing when successors keep restarting for other environments.
- Return the daemon shutdown acknowledgement, including its optional active request count, from DaemonClient.shutdownAsync().
- Join detached startup helper closure without prematurely disconnecting IPC, keep its cwd outside the launched workspace, and drain failed launcher processes before reporting startup failure.
- Reject in-process fallback after terminal control, even without a stdin source, while restoring raw mode and avoiding command replay.
- Hand detached daemon startup to an independent helper with a durable pre-bind reservation. Prevent duplicate launches after the starting client dies, preserve explicit launch commands and ownership-based restart, and fail closed on ambiguous launcher failures.
- Include the package MIT license and standard publication metadata, and enable the pack phase.
- Reuse the validated native Windows LockFile exclusion for startup instead of maintaining a separate pipe mutex, preserving durable crash reservations and fail-closed handoff behavior.
- Honor cancellation during daemon hello/pong readiness, close newly ready clients when cancellation wins, and preserve abort reasons instead of treating handshake failures as retryable.
- Use an OS-owned Windows startup mutex and keep sharing-denied ownership reads unknown until the existing handoff deadline, preserving fail-closed startup and no-replay behavior.
- Retry pre-request handshake resets within the startup deadline while a closing daemon retains resource ownership. Preserve fail-closed ownership checks and prohibit replay after execution begins.

