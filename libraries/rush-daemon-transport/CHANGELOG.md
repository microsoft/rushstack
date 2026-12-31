# Change Log - @rushstack/rush-daemon-transport

This log was last generated on Thu, 31 Dec 2026 01:20:09 GMT and should not be manually modified.

## 0.4.9
Thu, 31 Dec 2026 01:20:09 GMT

_Version update only_

## 0.4.8
Wed, 30 Dec 2026 00:16:38 GMT

_Version update only_

## 0.4.7
Mon, 21 Dec 2026 01:01:45 GMT

_Version update only_

## 0.4.6
Tue, 15 Dec 2026 06:04:48 GMT

_Version update only_

## 0.4.5
Wed, 09 Dec 2026 01:19:41 GMT

_Version update only_

## 0.4.4
Fri, 27 Nov 2026 02:53:51 GMT

_Version update only_

## 0.4.3
Fri, 30 Oct 2026 21:34:21 GMT

_Version update only_

## 0.4.2
Tue, 27 Oct 2026 00:20:25 GMT

_Version update only_

## 0.4.1
Tue, 06 Oct 2026 00:04:37 GMT

### Patches

- Meet in `/tmp/rushd-<uid>` (or `$RUSHD_RUNTIME_DIR/rushd-<uid>`) whatever `TMPDIR` or `XDG_RUNTIME_DIR` says, reject unsafe runtime folders and socket paths that are too long, and on Linux stop a dead daemon's orphaned operation process groups only when they provably belong to it. Fix frame sends that could hang after a half-close, and close errors that kept a stopped daemon alive. Add `checkSocket()`, `releaseForExit()` and `sendFrameWrittenAsync()`.

## 0.4.0
Mon, 28 Sep 2026 20:08:26 GMT

### Minor changes

- Retain daemon ownership while connections stop, refuse a still-live owner, and make endpoint release idempotent across successor startup.

### Patches

- When reclaiming the socket of a daemon that died uncleanly (SIGKILL/OOM), terminate the operation processes still running in its process group (SIGTERM, then SIGKILL after a grace period) so a successor daemon does not re-run them concurrently.
- Close a newly bound endpoint if publishing daemon ownership fails, avoiding an orphaned listener after failed startup.

## 0.3.2
Tue, 22 Sep 2026 17:35:41 GMT

_Version update only_

## 0.3.1
Mon, 14 Sep 2026 22:42:32 GMT

_Version update only_

## 0.3.0
Sat, 05 Sep 2026 00:15:08 GMT

### Minor changes

- Serialize and backpressure asynchronous incoming frame handlers.

### Patches

- Add an internal abortive close path for stalled daemon connection shutdown.

## 0.2.2
Fri, 21 Aug 2026 15:16:34 GMT

_Version update only_

## 0.2.1
Thu, 20 Aug 2026 00:16:38 GMT

_Version update only_

## 0.2.0
Tue, 18 Aug 2026 00:18:33 GMT

### Minor changes

- Initial release: workspace-key hashing (sha256 of canonical root + rushVersion + startupOptions), per-user runtime-dir socket/pipe path derivation, net listener/connector with backpressure, and PID/lockfile handling with stale-socket reclaim.

