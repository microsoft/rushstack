# Change Log - @rushstack/heft-webpack4-plugin

This log was last generated on Thu, 31 Dec 2026 01:20:08 GMT and should not be manually modified.

## 1.2.39
Thu, 31 Dec 2026 01:20:08 GMT

_Version update only_

## 1.2.38
Wed, 30 Dec 2026 00:16:39 GMT

_Version update only_

## 1.2.37
Mon, 21 Dec 2026 01:01:45 GMT

_Version update only_

## 1.2.36
Tue, 15 Dec 2026 06:04:48 GMT

_Version update only_

## 1.2.35
Wed, 09 Dec 2026 01:19:41 GMT

_Version update only_

## 1.2.34
Fri, 27 Nov 2026 02:53:51 GMT

_Version update only_

## 1.2.33
Fri, 30 Oct 2026 21:34:21 GMT

_Version update only_

## 1.2.32
Tue, 27 Oct 2026 00:20:25 GMT

_Version update only_

## 1.2.31
Tue, 06 Oct 2026 00:04:37 GMT

### Patches

- In watch mode, wait up to 1 second for the file watcher to record pending changes before resuming, so Webpack no longer misses files that an upstream task just wrote or starts an extra compilation.

## 1.2.30
Mon, 28 Sep 2026 20:08:26 GMT

_Version update only_

## 1.2.29
Tue, 22 Sep 2026 17:35:41 GMT

_Version update only_

## 1.2.28
Mon, 14 Sep 2026 22:42:32 GMT

_Version update only_

## 1.2.27
Sat, 05 Sep 2026 00:15:08 GMT

_Version update only_

## 1.2.26
Fri, 21 Aug 2026 15:16:34 GMT

_Version update only_

## 1.2.25
Thu, 20 Aug 2026 00:16:38 GMT

_Version update only_

## 1.2.24
Fri, 14 Aug 2026 00:18:07 GMT

_Version update only_

## 1.2.23
Tue, 21 Jul 2026 02:53:22 GMT

_Version update only_

## 1.2.22
Fri, 17 Jul 2026 00:16:00 GMT

_Version update only_

## 1.2.21
Thu, 16 Jul 2026 00:16:13 GMT

_Version update only_

## 1.2.20
Sat, 13 Jun 2026 00:16:19 GMT

_Version update only_

## 1.2.19
Mon, 08 Jun 2026 15:15:50 GMT

_Version update only_

## 1.2.18
Mon, 20 Apr 2026 23:31:13 GMT

_Version update only_

## 1.2.17
Mon, 20 Apr 2026 15:15:24 GMT

_Version update only_

## 1.2.16
Sat, 18 Apr 2026 03:47:10 GMT

_Version update only_

## 1.2.15
Sat, 18 Apr 2026 00:15:17 GMT

_Version update only_

## 1.2.14
Fri, 17 Apr 2026 15:14:57 GMT

_Version update only_

## 1.2.13
Fri, 10 Apr 2026 22:46:34 GMT

_Version update only_

## 1.2.12
Thu, 09 Apr 2026 00:15:07 GMT

_Version update only_

## 1.2.11
Sat, 04 Apr 2026 00:14:00 GMT

_Version update only_

## 1.2.10
Thu, 02 Apr 2026 00:14:38 GMT

_Version update only_

## 1.2.9
Wed, 01 Apr 2026 15:13:38 GMT

_Version update only_

## 1.2.8
Tue, 31 Mar 2026 15:14:15 GMT

_Version update only_

## 1.2.7
Mon, 09 Mar 2026 15:14:08 GMT

_Version update only_

## 1.2.6
Wed, 25 Feb 2026 21:39:42 GMT

_Version update only_

## 1.2.5
Wed, 25 Feb 2026 00:34:29 GMT

_Version update only_

## 1.2.4
Tue, 24 Feb 2026 01:13:27 GMT

_Version update only_

## 1.2.3
Mon, 23 Feb 2026 00:42:21 GMT

_Version update only_

## 1.2.2
Fri, 20 Feb 2026 16:14:49 GMT

_Version update only_

## 1.2.1
Fri, 20 Feb 2026 00:15:04 GMT

### Patches

- Add `"node"` condition before `"import"` in the `"exports"` map so that Node.js uses the CJS output (which handles extensionless imports), while bundlers still use ESM via `"import"`. Fixes https://github.com/microsoft/rushstack/issues/5644.

## 1.2.0
Thu, 19 Feb 2026 00:04:53 GMT

### Minor changes

- Normalize package layout. CommonJS is now under `lib-commonjs`, DTS is now under `lib-dts`, and ESM is now under `lib-esm`. Imports to `lib` still work as before, handled by the `"exports"` field in `package.json`.

## 1.1.14
Sat, 07 Feb 2026 01:13:26 GMT

_Version update only_

## 1.1.13
Wed, 04 Feb 2026 20:42:47 GMT

_Version update only_

## 1.1.12
Wed, 04 Feb 2026 16:13:27 GMT

_Version update only_

## 1.1.11
Fri, 30 Jan 2026 01:16:13 GMT

_Version update only_

## 1.1.10
Thu, 08 Jan 2026 01:12:30 GMT

_Version update only_

## 1.1.9
Wed, 07 Jan 2026 01:12:24 GMT

_Version update only_

## 1.1.8
Mon, 05 Jan 2026 16:12:49 GMT

_Version update only_

## 1.1.7
Sat, 06 Dec 2025 01:12:28 GMT

_Version update only_

## 1.1.6
Fri, 21 Nov 2025 16:13:56 GMT

_Version update only_

## 1.1.5
Wed, 12 Nov 2025 01:12:56 GMT

_Version update only_

## 1.1.4
Tue, 04 Nov 2025 08:15:14 GMT

_Version update only_

## 1.1.3
Fri, 24 Oct 2025 00:13:38 GMT

_Version update only_

## 1.1.2
Wed, 22 Oct 2025 00:57:54 GMT

_Version update only_

## 1.1.1
Wed, 08 Oct 2025 00:13:28 GMT

_Version update only_

## 1.1.0
Fri, 03 Oct 2025 20:09:59 GMT

### Minor changes

- Normalize import of builtin modules to use the `node:` protocol.

## 1.0.0
Tue, 30 Sep 2025 23:57:45 GMT

### Breaking changes

- Release Heft version 1.0.0

## 0.10.113
Tue, 30 Sep 2025 20:33:51 GMT

_Version update only_

## 0.10.112
Fri, 12 Sep 2025 15:13:07 GMT

_Version update only_

## 0.10.111
Thu, 11 Sep 2025 00:22:31 GMT

_Version update only_

## 0.10.110
Fri, 29 Aug 2025 00:08:01 GMT

_Version update only_

## 0.10.109
Tue, 26 Aug 2025 00:12:57 GMT

_Version update only_

## 0.10.108
Tue, 19 Aug 2025 20:45:02 GMT

_Version update only_

## 0.10.107
Fri, 01 Aug 2025 00:12:48 GMT

_Version update only_

## 0.10.106
Sat, 26 Jul 2025 00:12:22 GMT

_Version update only_

## 0.10.105
Wed, 23 Jul 2025 20:55:57 GMT

_Version update only_

## 0.10.104
Sat, 21 Jun 2025 00:13:15 GMT

_Version update only_

## 0.10.103
Tue, 13 May 2025 02:09:20 GMT

_Version update only_

## 0.10.102
Thu, 01 May 2025 15:11:33 GMT

_Version update only_

## 0.10.101
Thu, 01 May 2025 00:11:12 GMT

_Version update only_

## 0.10.100
Fri, 25 Apr 2025 00:11:32 GMT

_Version update only_

## 0.10.99
Mon, 21 Apr 2025 22:24:25 GMT

_Version update only_

## 0.10.98
Thu, 17 Apr 2025 00:11:21 GMT

_Version update only_

## 0.10.97
Tue, 15 Apr 2025 15:11:57 GMT

_Version update only_

## 0.10.96
Wed, 09 Apr 2025 00:11:03 GMT

_Version update only_

## 0.10.95
Fri, 04 Apr 2025 18:34:35 GMT

_Version update only_

## 0.10.94
Tue, 25 Mar 2025 15:11:15 GMT

_Version update only_

## 0.10.93
Wed, 12 Mar 2025 22:41:36 GMT

_Version update only_

## 0.10.92
Wed, 12 Mar 2025 00:11:32 GMT

_Version update only_

## 0.10.91
Tue, 11 Mar 2025 02:12:33 GMT

_Version update only_

## 0.10.90
Tue, 11 Mar 2025 00:11:25 GMT

_Version update only_

## 0.10.89
Sat, 01 Mar 2025 05:00:09 GMT

_Version update only_

## 0.10.88
Thu, 27 Feb 2025 01:10:39 GMT

_Version update only_

## 0.10.87
Wed, 26 Feb 2025 16:11:11 GMT

_Version update only_

## 0.10.86
Sat, 22 Feb 2025 01:11:12 GMT

_Version update only_

## 0.10.85
Wed, 19 Feb 2025 18:53:48 GMT

_Version update only_

## 0.10.84
Wed, 12 Feb 2025 01:10:52 GMT

_Version update only_

## 0.10.83
Thu, 30 Jan 2025 16:10:36 GMT

_Version update only_

## 0.10.82
Thu, 30 Jan 2025 01:11:42 GMT

_Version update only_

## 0.10.81
Thu, 09 Jan 2025 01:10:10 GMT

_Version update only_

## 0.10.80
Tue, 07 Jan 2025 22:17:32 GMT

_Version update only_

## 0.10.79
Sat, 14 Dec 2024 01:11:07 GMT

_Version update only_

## 0.10.78
Mon, 09 Dec 2024 20:31:43 GMT

_Version update only_

## 0.10.77
Tue, 03 Dec 2024 16:11:07 GMT

_Version update only_

## 0.10.76
Sat, 23 Nov 2024 01:18:55 GMT

_Version update only_

## 0.10.75
Fri, 22 Nov 2024 01:10:43 GMT

_Version update only_

## 0.10.74
Thu, 24 Oct 2024 00:15:47 GMT

_Version update only_

## 0.10.73
Mon, 21 Oct 2024 18:50:10 GMT

_Version update only_

## 0.10.72
Thu, 17 Oct 2024 08:35:06 GMT

_Version update only_

## 0.10.71
Tue, 15 Oct 2024 00:12:31 GMT

_Version update only_

## 0.10.70
Wed, 02 Oct 2024 00:11:19 GMT

_Version update only_

## 0.10.69
Tue, 01 Oct 2024 00:11:28 GMT

_Version update only_

## 0.10.68
Mon, 30 Sep 2024 15:12:19 GMT

_Version update only_

## 0.10.67
Sat, 21 Sep 2024 00:10:27 GMT

_Version update only_

## 0.10.66
Fri, 13 Sep 2024 00:11:42 GMT

_Version update only_

## 0.10.65
Tue, 10 Sep 2024 20:08:11 GMT

_Version update only_

## 0.10.64
Wed, 21 Aug 2024 05:43:04 GMT

_Version update only_

## 0.10.63
Mon, 12 Aug 2024 22:16:04 GMT

_Version update only_

## 0.10.62
Fri, 02 Aug 2024 17:26:42 GMT

_Version update only_

## 0.10.61
Sat, 27 Jul 2024 00:10:27 GMT

### Patches

- Include CHANGELOG.md in published releases again

## 0.10.60
Wed, 24 Jul 2024 00:12:14 GMT

_Version update only_

## 0.10.59
Wed, 17 Jul 2024 06:55:09 GMT

_Version update only_

## 0.10.58
Wed, 17 Jul 2024 00:11:19 GMT

_Version update only_

## 0.10.57
Tue, 16 Jul 2024 00:36:21 GMT

_Version update only_

## 0.10.56
Thu, 27 Jun 2024 21:01:36 GMT

_Version update only_

## 0.10.55
Mon, 03 Jun 2024 23:43:15 GMT

_Version update only_

## 0.10.54
Thu, 30 May 2024 00:13:05 GMT

_Version update only_

## 0.10.53
Wed, 29 May 2024 02:03:50 GMT

_Version update only_

## 0.10.52
Wed, 29 May 2024 00:10:52 GMT

_Version update only_

## 0.10.51
Tue, 28 May 2024 15:10:09 GMT

_Version update only_

## 0.10.50
Tue, 28 May 2024 00:09:47 GMT

_Version update only_

## 0.10.49
Sat, 25 May 2024 04:54:07 GMT

_Version update only_

## 0.10.48
Fri, 24 May 2024 00:15:08 GMT

_Version update only_

## 0.10.47
Thu, 23 May 2024 02:26:56 GMT

_Version update only_

## 0.10.46
Thu, 16 May 2024 15:10:22 GMT

_Version update only_

## 0.10.45
Wed, 15 May 2024 23:42:58 GMT

_Version update only_

## 0.10.44
Wed, 15 May 2024 06:04:17 GMT

_Version update only_

## 0.10.43
Fri, 10 May 2024 05:33:34 GMT

_Version update only_

## 0.10.42
Wed, 08 May 2024 22:23:50 GMT

_Version update only_

## 0.10.41
Mon, 06 May 2024 15:11:04 GMT

_Version update only_

## 0.10.40
Wed, 10 Apr 2024 15:10:09 GMT

_Version update only_

## 0.10.39
Tue, 19 Mar 2024 15:10:18 GMT

_Version update only_

## 0.10.38
Fri, 15 Mar 2024 00:12:40 GMT

_Version update only_

## 0.10.37
Tue, 05 Mar 2024 01:19:24 GMT

_Version update only_

## 0.10.36
Sun, 03 Mar 2024 20:58:13 GMT

_Version update only_

## 0.10.35
Sat, 02 Mar 2024 02:22:24 GMT

_Version update only_

## 0.10.34
Fri, 01 Mar 2024 01:10:08 GMT

_Version update only_

## 0.10.33
Thu, 29 Feb 2024 07:11:45 GMT

_Version update only_

## 0.10.32
Wed, 28 Feb 2024 16:09:27 GMT

_Version update only_

## 0.10.31
Sat, 24 Feb 2024 23:02:51 GMT

_Version update only_

## 0.10.30
Thu, 22 Feb 2024 01:36:09 GMT

_Version update only_

## 0.10.29
Wed, 21 Feb 2024 21:45:28 GMT

_Version update only_

## 0.10.28
Wed, 21 Feb 2024 08:55:47 GMT

_Version update only_

## 0.10.27
Tue, 20 Feb 2024 21:45:10 GMT

_Version update only_

## 0.10.26
Tue, 20 Feb 2024 16:10:52 GMT

_Version update only_

## 0.10.25
Mon, 19 Feb 2024 21:54:26 GMT

_Version update only_

## 0.10.24
Sat, 17 Feb 2024 06:24:35 GMT

_Version update only_

## 0.10.23
Thu, 08 Feb 2024 01:09:21 GMT

_Version update only_

## 0.10.22
Wed, 07 Feb 2024 01:11:18 GMT

_Version update only_

## 0.10.21
Mon, 05 Feb 2024 23:46:52 GMT

_Version update only_

## 0.10.20
Thu, 25 Jan 2024 01:09:30 GMT

_Version update only_

## 0.10.19
Tue, 23 Jan 2024 20:12:57 GMT

_Version update only_

## 0.10.18
Tue, 23 Jan 2024 16:15:05 GMT

_Version update only_

## 0.10.17
Tue, 16 Jan 2024 18:30:11 GMT

_Version update only_

## 0.10.16
Wed, 03 Jan 2024 00:31:18 GMT

_Version update only_

## 0.10.15
Wed, 20 Dec 2023 01:09:45 GMT

_Version update only_

## 0.10.14
Thu, 07 Dec 2023 03:44:13 GMT

_Version update only_

## 0.10.13
Tue, 05 Dec 2023 01:10:16 GMT

_Version update only_

## 0.10.12
Fri, 10 Nov 2023 18:02:04 GMT

_Version update only_

## 0.10.11
Wed, 01 Nov 2023 23:11:35 GMT

### Patches

- Fix line endings in published package.

## 0.10.10
Mon, 30 Oct 2023 23:36:37 GMT

_Version update only_

## 0.10.9
Sun, 01 Oct 2023 02:56:29 GMT

_Version update only_

## 0.10.8
Sat, 30 Sep 2023 00:20:51 GMT

_Version update only_

## 0.10.7
Thu, 28 Sep 2023 20:53:17 GMT

_Version update only_

## 0.10.6
Wed, 27 Sep 2023 00:21:38 GMT

_Version update only_

## 0.10.5
Tue, 26 Sep 2023 21:02:30 GMT

_Version update only_

## 0.10.4
Tue, 26 Sep 2023 09:30:33 GMT

### Patches

- Update type-only imports to include the type modifier.

## 0.10.3
Mon, 25 Sep 2023 23:38:28 GMT

_Version update only_

## 0.10.2
Fri, 22 Sep 2023 00:05:50 GMT

_Version update only_

## 0.10.1
Tue, 19 Sep 2023 15:21:52 GMT

_Version update only_

## 0.10.0
Fri, 15 Sep 2023 00:36:58 GMT

### Minor changes

- Update @types/node from 14 to 18

## 0.9.1
Wed, 13 Sep 2023 00:32:29 GMT

_Version update only_

## 0.9.0
Thu, 07 Sep 2023 03:35:42 GMT

### Minor changes

- Update Webpack peerDependency to ~4.47.0 and removes the warning about Node <v18, as Webpack 4.47.0 fixes the underlying issue.

## 0.8.0
Sat, 12 Aug 2023 00:21:48 GMT

### Minor changes

- Display a warning if Node.js 17 or newer is used without the "--openssl-legacy-provider" workaround

## 0.7.14
Tue, 08 Aug 2023 07:10:39 GMT

_Version update only_

## 0.7.13
Mon, 31 Jul 2023 15:19:05 GMT

_Version update only_

## 0.7.12
Sat, 29 Jul 2023 00:22:51 GMT

_Version update only_

## 0.7.11
Thu, 20 Jul 2023 20:47:28 GMT

_Version update only_

## 0.7.10
Wed, 19 Jul 2023 00:20:31 GMT

_Version update only_

## 0.7.9
Fri, 14 Jul 2023 15:20:45 GMT

_Version update only_

## 0.7.8
Thu, 13 Jul 2023 00:22:37 GMT

_Version update only_

## 0.7.7
Wed, 12 Jul 2023 15:20:39 GMT

_Version update only_

## 0.7.6
Wed, 12 Jul 2023 00:23:29 GMT

_Version update only_

## 0.7.5
Fri, 07 Jul 2023 00:19:32 GMT

_Version update only_

## 0.7.4
Thu, 06 Jul 2023 00:16:19 GMT

_Version update only_

## 0.7.3
Tue, 04 Jul 2023 00:18:47 GMT

_Version update only_

## 0.7.2
Mon, 19 Jun 2023 22:40:21 GMT

_Version update only_

## 0.7.1
Thu, 15 Jun 2023 00:21:01 GMT

_Version update only_

## 0.7.0
Wed, 14 Jun 2023 00:19:41 GMT

### Minor changes

- Move loading of webpack config file into the `onLoadConfiguration` hook to allow other plugins to define fallback behavior, rather than only overriding the config file.

## 0.6.10
Tue, 13 Jun 2023 15:17:20 GMT

_Version update only_

## 0.6.9
Tue, 13 Jun 2023 01:49:02 GMT

_Version update only_

## 0.6.8
Fri, 09 Jun 2023 18:05:35 GMT

_Version update only_

## 0.6.7
Fri, 09 Jun 2023 15:23:15 GMT

_Version update only_

## 0.6.6
Fri, 09 Jun 2023 00:19:49 GMT

_Version update only_

## 0.6.5
Thu, 08 Jun 2023 15:21:17 GMT

_Version update only_

## 0.6.4
Thu, 08 Jun 2023 00:20:02 GMT

_Version update only_

## 0.6.3
Wed, 07 Jun 2023 22:45:17 GMT

_Version update only_

## 0.6.2
Tue, 06 Jun 2023 02:52:51 GMT

_Version update only_

## 0.6.1
Mon, 05 Jun 2023 21:45:21 GMT

_Version update only_

## 0.6.0
Fri, 02 Jun 2023 02:01:12 GMT

### Minor changes

- Refactor for multi-phase Heft. See @rushstack/heft/UPGRADING.md.

## 0.5.48
Mon, 29 May 2023 15:21:15 GMT

_Version update only_

## 0.5.47
Mon, 22 May 2023 06:34:33 GMT

_Version update only_

## 0.5.46
Fri, 12 May 2023 00:23:05 GMT

_Version update only_

## 0.5.45
Thu, 04 May 2023 00:20:28 GMT

_Version update only_

## 0.5.44
Mon, 01 May 2023 15:23:19 GMT

_Version update only_

## 0.5.43
Sat, 29 Apr 2023 00:23:03 GMT

_Version update only_

## 0.5.42
Thu, 27 Apr 2023 17:18:43 GMT

_Version update only_

## 0.5.41
Tue, 04 Apr 2023 22:36:28 GMT

_Version update only_

## 0.5.40
Sat, 18 Mar 2023 00:20:56 GMT

_Version update only_

## 0.5.39
Fri, 10 Feb 2023 01:18:51 GMT

_Version update only_

## 0.5.38
Sun, 05 Feb 2023 03:02:02 GMT

_Version update only_

## 0.5.37
Wed, 01 Feb 2023 02:16:34 GMT

_Version update only_

## 0.5.36
Mon, 30 Jan 2023 16:22:31 GMT

_Version update only_

## 0.5.35
Mon, 30 Jan 2023 00:55:44 GMT

_Version update only_

## 0.5.34
Thu, 26 Jan 2023 02:55:10 GMT

_Version update only_

## 0.5.33
Wed, 25 Jan 2023 07:26:55 GMT

_Version update only_

## 0.5.32
Wed, 18 Jan 2023 22:44:12 GMT

_Version update only_

## 0.5.31
Tue, 20 Dec 2022 01:18:22 GMT

_Version update only_

## 0.5.30
Fri, 09 Dec 2022 16:18:28 GMT

_Version update only_

## 0.5.29
Fri, 02 Dec 2022 01:15:41 GMT

### Patches

- Log errors and warnings from nested compilations.

## 0.5.28
Tue, 29 Nov 2022 01:16:49 GMT

_Version update only_

## 0.5.27
Tue, 08 Nov 2022 01:20:56 GMT

_Version update only_

## 0.5.26
Wed, 26 Oct 2022 00:16:16 GMT

_Version update only_

## 0.5.25
Tue, 25 Oct 2022 00:20:44 GMT

### Patches

- Set WebSocket port to match http port.

## 0.5.24
Mon, 17 Oct 2022 22:14:21 GMT

_Version update only_

## 0.5.23
Mon, 17 Oct 2022 15:16:00 GMT

_Version update only_

## 0.5.22
Fri, 14 Oct 2022 15:26:32 GMT

_Version update only_

## 0.5.21
Thu, 13 Oct 2022 00:20:15 GMT

_Version update only_

## 0.5.20
Tue, 11 Oct 2022 23:49:12 GMT

_Version update only_

## 0.5.19
Mon, 10 Oct 2022 15:23:44 GMT

_Version update only_

## 0.5.18
Thu, 29 Sep 2022 07:13:06 GMT

_Version update only_

## 0.5.17
Tue, 27 Sep 2022 22:17:20 GMT

_Version update only_

## 0.5.16
Wed, 21 Sep 2022 20:21:10 GMT

_Version update only_

## 0.5.15
Thu, 15 Sep 2022 00:18:51 GMT

_Version update only_

## 0.5.14
Tue, 13 Sep 2022 00:16:55 GMT

_Version update only_

## 0.5.13
Mon, 12 Sep 2022 22:27:48 GMT

_Version update only_

## 0.5.12
Fri, 02 Sep 2022 17:48:43 GMT

_Version update only_

## 0.5.11
Wed, 31 Aug 2022 01:45:06 GMT

_Version update only_

## 0.5.10
Wed, 31 Aug 2022 00:42:46 GMT

_Version update only_

## 0.5.9
Wed, 24 Aug 2022 03:01:22 GMT

_Version update only_

## 0.5.8
Wed, 24 Aug 2022 00:14:38 GMT

_Version update only_

## 0.5.7
Fri, 19 Aug 2022 00:17:19 GMT

_Version update only_

## 0.5.6
Wed, 10 Aug 2022 09:52:12 GMT

_Version update only_

## 0.5.5
Wed, 10 Aug 2022 08:12:16 GMT

_Version update only_

## 0.5.4
Wed, 03 Aug 2022 18:40:35 GMT

_Version update only_

## 0.5.3
Mon, 01 Aug 2022 02:45:32 GMT

_Version update only_

## 0.5.2
Thu, 21 Jul 2022 23:30:27 GMT

_Version update only_

## 0.5.1
Thu, 21 Jul 2022 00:16:14 GMT

_Version update only_

## 0.5.0
Wed, 13 Jul 2022 21:31:13 GMT

### Minor changes

- Upgrade to webpack-dev-server@4

## 0.4.33
Fri, 08 Jul 2022 15:17:47 GMT

_Version update only_

## 0.4.32
Mon, 04 Jul 2022 15:15:13 GMT

_Version update only_

## 0.4.31
Thu, 30 Jun 2022 04:48:54 GMT

_Version update only_

## 0.4.30
Tue, 28 Jun 2022 22:47:14 GMT

_Version update only_

## 0.4.29
Tue, 28 Jun 2022 00:23:32 GMT

_Version update only_

## 0.4.28
Mon, 27 Jun 2022 18:43:09 GMT

_Version update only_

## 0.4.27
Sat, 25 Jun 2022 21:00:40 GMT

_Version update only_

## 0.4.26
Sat, 25 Jun 2022 01:54:29 GMT

_Version update only_

## 0.4.25
Fri, 24 Jun 2022 07:16:47 GMT

_Version update only_

## 0.4.24
Thu, 23 Jun 2022 22:14:25 GMT

_Version update only_

## 0.4.23
Fri, 17 Jun 2022 09:17:54 GMT

_Version update only_

## 0.4.22
Fri, 17 Jun 2022 00:16:18 GMT

### Patches

- Bump @types/webpack

## 0.4.21
Tue, 14 Jun 2022 00:17:29 GMT

### Patches

- add optional peer depedency on webpack types

## 0.4.20
Tue, 07 Jun 2022 09:37:05 GMT

_Version update only_

## 0.4.19
Wed, 25 May 2022 22:25:07 GMT

_Version update only_

## 0.4.18
Thu, 19 May 2022 15:13:20 GMT

_Version update only_

## 0.4.17
Sat, 14 May 2022 03:01:27 GMT

_Version update only_

## 0.4.16
Tue, 10 May 2022 01:20:43 GMT

_Version update only_

## 0.4.15
Fri, 06 May 2022 18:54:42 GMT

### Patches

- Fix an issue where Heft will crash if the Webpack configuration is an empty array.

## 0.4.14
Wed, 04 May 2022 23:29:13 GMT

_Version update only_

## 0.4.13
Tue, 26 Apr 2022 00:10:15 GMT

_Version update only_

## 0.4.12
Sat, 23 Apr 2022 02:13:07 GMT

_Version update only_

## 0.4.11
Fri, 15 Apr 2022 00:12:36 GMT

_Version update only_

## 0.4.10
Wed, 13 Apr 2022 15:12:41 GMT

_Version update only_

## 0.4.9
Tue, 12 Apr 2022 23:29:34 GMT

_Version update only_

## 0.4.8
Tue, 12 Apr 2022 02:58:32 GMT

_Version update only_

## 0.4.7
Sat, 09 Apr 2022 19:07:48 GMT

_Version update only_

## 0.4.6
Sat, 09 Apr 2022 02:24:26 GMT

### Patches

- Rename the "master" branch to "main".

## 0.4.5
Fri, 08 Apr 2022 20:05:59 GMT

_Version update only_

## 0.4.4
Wed, 06 Apr 2022 22:35:23 GMT

_Version update only_

## 0.4.3
Thu, 31 Mar 2022 02:06:05 GMT

_Version update only_

## 0.4.2
Sat, 19 Mar 2022 08:05:38 GMT

_Version update only_

## 0.4.1
Tue, 15 Mar 2022 19:15:53 GMT

_Version update only_

## 0.4.0
Fri, 11 Feb 2022 10:30:25 GMT

### Minor changes

- Change "webpack" to be a peer dependency instead of a regular dependency; this avoids a situation where Heft might import a different version of Webpack from the consuming project or its rig

## 0.3.32
Tue, 25 Jan 2022 01:11:07 GMT

_Version update only_

## 0.3.31
Fri, 21 Jan 2022 01:10:41 GMT

_Version update only_

## 0.3.30
Thu, 20 Jan 2022 02:43:46 GMT

_Version update only_

## 0.3.29
Wed, 05 Jan 2022 16:07:47 GMT

_Version update only_

## 0.3.28
Mon, 27 Dec 2021 16:10:40 GMT

_Version update only_

## 0.3.27
Tue, 14 Dec 2021 19:27:51 GMT

_Version update only_

## 0.3.26
Thu, 09 Dec 2021 20:34:41 GMT

_Version update only_

## 0.3.25
Thu, 09 Dec 2021 00:21:54 GMT

_Version update only_

## 0.3.24
Wed, 08 Dec 2021 19:05:08 GMT

_Version update only_

## 0.3.23
Wed, 08 Dec 2021 16:14:05 GMT

_Version update only_

## 0.3.22
Mon, 06 Dec 2021 16:08:33 GMT

_Version update only_

## 0.3.21
Fri, 03 Dec 2021 03:05:22 GMT

_Version update only_

## 0.3.20
Tue, 30 Nov 2021 20:18:41 GMT

_Version update only_

## 0.3.19
Mon, 29 Nov 2021 07:26:16 GMT

_Version update only_

## 0.3.18
Sat, 06 Nov 2021 00:09:13 GMT

_Version update only_

## 0.3.17
Fri, 05 Nov 2021 15:09:18 GMT

_Version update only_

## 0.3.16
Thu, 28 Oct 2021 00:08:22 GMT

_Version update only_

## 0.3.15
Wed, 27 Oct 2021 00:08:15 GMT

### Patches

- Update the package.json repository field to include the directory property.

## 0.3.14
Wed, 13 Oct 2021 15:09:54 GMT

_Version update only_

## 0.3.13
Fri, 08 Oct 2021 09:35:07 GMT

_Version update only_

## 0.3.12
Fri, 08 Oct 2021 08:08:34 GMT

_Version update only_

## 0.3.11
Thu, 07 Oct 2021 23:43:12 GMT

_Version update only_

## 0.3.10
Thu, 07 Oct 2021 07:13:35 GMT

_Version update only_

## 0.3.9
Wed, 06 Oct 2021 15:08:26 GMT

_Version update only_

## 0.3.8
Wed, 06 Oct 2021 02:41:48 GMT

_Version update only_

## 0.3.7
Tue, 05 Oct 2021 15:08:38 GMT

_Version update only_

## 0.3.6
Mon, 04 Oct 2021 15:10:18 GMT

_Version update only_

## 0.3.5
Fri, 24 Sep 2021 00:09:29 GMT

_Version update only_

## 0.3.4
Thu, 23 Sep 2021 00:10:40 GMT

### Patches

- Upgrade the `@types/node` dependency to version to version 12.

## 0.3.3
Wed, 22 Sep 2021 03:27:12 GMT

_Version update only_

## 0.3.2
Wed, 22 Sep 2021 00:09:32 GMT

_Version update only_

## 0.3.1
Sat, 18 Sep 2021 03:05:57 GMT

_Version update only_

## 0.3.0
Tue, 14 Sep 2021 01:17:04 GMT

### Minor changes

- Improve the type declaration for IWebpackBundleSubstageProperties.webpackConfiguration

## 0.2.14
Mon, 13 Sep 2021 15:07:05 GMT

_Version update only_

## 0.2.13
Fri, 10 Sep 2021 15:08:28 GMT

_Version update only_

## 0.2.12
Wed, 08 Sep 2021 19:06:22 GMT

_Version update only_

## 0.2.11
Wed, 08 Sep 2021 00:08:03 GMT

_Version update only_

## 0.2.10
Fri, 03 Sep 2021 00:09:10 GMT

_Version update only_

## 0.2.9
Tue, 31 Aug 2021 00:07:11 GMT

_Version update only_

## 0.2.8
Fri, 27 Aug 2021 00:07:25 GMT

_Version update only_

## 0.2.7
Fri, 20 Aug 2021 15:08:10 GMT

_Version update only_

## 0.2.6
Fri, 13 Aug 2021 00:09:14 GMT

_Version update only_

## 0.2.5
Thu, 12 Aug 2021 18:11:18 GMT

_Version update only_

## 0.2.4
Thu, 12 Aug 2021 01:28:38 GMT

_Version update only_

## 0.2.3
Wed, 11 Aug 2021 23:14:17 GMT

_Version update only_

## 0.2.2
Wed, 11 Aug 2021 00:07:21 GMT

_Version update only_

## 0.2.1
Sat, 31 Jul 2021 00:52:11 GMT

_Version update only_

## 0.2.0
Tue, 27 Jul 2021 22:31:02 GMT

### Minor changes

- Update webpack to be lazy-loaded.

## 0.1.38
Wed, 14 Jul 2021 15:06:29 GMT

_Version update only_

## 0.1.37
Tue, 13 Jul 2021 23:00:33 GMT

_Version update only_

## 0.1.36
Mon, 12 Jul 2021 23:08:26 GMT

_Version update only_

## 0.1.35
Thu, 08 Jul 2021 23:41:17 GMT

_Version update only_

## 0.1.34
Thu, 08 Jul 2021 06:00:48 GMT

_Version update only_

## 0.1.33
Thu, 01 Jul 2021 15:08:27 GMT

_Version update only_

## 0.1.32
Wed, 30 Jun 2021 19:16:19 GMT

_Version update only_

## 0.1.31
Wed, 30 Jun 2021 15:06:54 GMT

_Version update only_

## 0.1.30
Wed, 30 Jun 2021 01:37:17 GMT

_Version update only_

## 0.1.29
Fri, 25 Jun 2021 00:08:28 GMT

_Version update only_

## 0.1.28
Fri, 18 Jun 2021 06:23:05 GMT

_Version update only_

## 0.1.27
Wed, 16 Jun 2021 18:53:52 GMT

_Version update only_

## 0.1.26
Wed, 16 Jun 2021 15:07:24 GMT

_Version update only_

## 0.1.25
Tue, 15 Jun 2021 20:38:35 GMT

_Version update only_

## 0.1.24
Fri, 11 Jun 2021 23:26:16 GMT

_Version update only_

## 0.1.23
Fri, 11 Jun 2021 00:34:02 GMT

_Version update only_

## 0.1.22
Thu, 10 Jun 2021 15:08:16 GMT

_Version update only_

## 0.1.21
Fri, 04 Jun 2021 19:59:53 GMT

_Version update only_

## 0.1.20
Fri, 04 Jun 2021 15:08:20 GMT

_Version update only_

## 0.1.19
Fri, 04 Jun 2021 00:08:34 GMT

_Version update only_

## 0.1.18
Tue, 01 Jun 2021 18:29:26 GMT

_Version update only_

## 0.1.17
Sat, 29 May 2021 01:05:06 GMT

_Version update only_

## 0.1.16
Fri, 28 May 2021 06:19:58 GMT

_Version update only_

## 0.1.15
Tue, 25 May 2021 00:12:21 GMT

_Version update only_

## 0.1.14
Wed, 19 May 2021 00:11:39 GMT

_Version update only_

## 0.1.13
Thu, 13 May 2021 01:52:46 GMT

_Version update only_

## 0.1.12
Tue, 11 May 2021 22:19:17 GMT

_Version update only_

## 0.1.11
Mon, 03 May 2021 15:10:28 GMT

_Version update only_

## 0.1.10
Thu, 29 Apr 2021 23:26:50 GMT

_Version update only_

## 0.1.9
Thu, 29 Apr 2021 01:07:29 GMT

_Version update only_

## 0.1.8
Fri, 23 Apr 2021 22:00:07 GMT

_Version update only_

## 0.1.7
Fri, 23 Apr 2021 15:11:21 GMT

_Version update only_

## 0.1.6
Wed, 21 Apr 2021 15:12:28 GMT

_Version update only_

## 0.1.5
Tue, 20 Apr 2021 04:59:51 GMT

_Version update only_

## 0.1.4
Thu, 15 Apr 2021 02:59:25 GMT

_Version update only_

## 0.1.3
Mon, 12 Apr 2021 15:10:29 GMT

_Version update only_

## 0.1.2
Thu, 08 Apr 2021 20:41:54 GMT

### Patches

- Clean up README.

## 0.1.1
Thu, 08 Apr 2021 06:05:32 GMT

_Version update only_

## 0.1.0
Thu, 08 Apr 2021 00:10:18 GMT

### Minor changes

- Initial project creation.

