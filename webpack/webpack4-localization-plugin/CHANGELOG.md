# Change Log - @rushstack/webpack4-localization-plugin

This log was last generated on Thu, 31 Dec 2026 01:20:09 GMT and should not be manually modified.

## 0.20.39
Thu, 31 Dec 2026 01:20:09 GMT

_Version update only_

## 0.20.38
Wed, 30 Dec 2026 00:16:39 GMT

_Version update only_

## 0.20.37
Mon, 21 Dec 2026 01:01:45 GMT

_Version update only_

## 0.20.36
Tue, 15 Dec 2026 06:04:48 GMT

_Version update only_

## 0.20.35
Wed, 09 Dec 2026 01:19:41 GMT

### Patches

- Upgrade minimatch to ~11.0.9, which fixes GHSA-g3hv-75wg-m249 and GHSA-c859-jr93-m5j4. The range also allows 11.0.10, which fixes GHSA-3924-r96c-gp9w.

## 0.20.34
Fri, 27 Nov 2026 02:53:51 GMT

_Version update only_

## 0.20.33
Fri, 30 Oct 2026 21:34:21 GMT

_Version update only_

## 0.20.32
Tue, 27 Oct 2026 00:20:25 GMT

_Version update only_

## 0.20.31
Tue, 06 Oct 2026 00:04:37 GMT

_Version update only_

## 0.20.30
Mon, 28 Sep 2026 20:08:27 GMT

_Version update only_

## 0.20.29
Tue, 22 Sep 2026 17:35:41 GMT

_Version update only_

## 0.20.28
Mon, 14 Sep 2026 22:42:32 GMT

_Version update only_

## 0.20.27
Sat, 05 Sep 2026 00:15:08 GMT

_Version update only_

## 0.20.26
Fri, 21 Aug 2026 15:16:34 GMT

_Version update only_

## 0.20.25
Thu, 20 Aug 2026 00:16:38 GMT

_Version update only_

## 0.20.24
Fri, 14 Aug 2026 00:18:07 GMT

_Version update only_

## 0.20.23
Tue, 04 Aug 2026 00:17:24 GMT

_Version update only_

## 0.20.22
Tue, 21 Jul 2026 02:53:22 GMT

_Version update only_

## 0.20.21
Fri, 17 Jul 2026 00:16:00 GMT

_Version update only_

## 0.20.20
Thu, 16 Jul 2026 00:16:13 GMT

_Version update only_

## 0.20.19
Sat, 13 Jun 2026 00:16:19 GMT

_Version update only_

## 0.20.18
Mon, 08 Jun 2026 15:15:50 GMT

_Version update only_

## 0.20.17
Mon, 20 Apr 2026 23:31:13 GMT

_Version update only_

## 0.20.16
Mon, 20 Apr 2026 15:15:24 GMT

_Version update only_

## 0.20.15
Sat, 18 Apr 2026 03:47:10 GMT

_Version update only_

## 0.20.14
Sat, 18 Apr 2026 00:15:17 GMT

_Version update only_

## 0.20.13
Fri, 17 Apr 2026 15:14:57 GMT

_Version update only_

## 0.20.12
Fri, 10 Apr 2026 22:46:34 GMT

_Version update only_

## 0.20.11
Thu, 09 Apr 2026 00:15:07 GMT

_Version update only_

## 0.20.10
Sat, 04 Apr 2026 00:14:00 GMT

_Version update only_

## 0.20.9
Wed, 01 Apr 2026 15:13:38 GMT

_Version update only_

## 0.20.8
Tue, 31 Mar 2026 15:14:15 GMT

_Version update only_

## 0.20.7
Mon, 09 Mar 2026 15:14:08 GMT

### Patches

- Bump `minimatch` version from `10.2.1` to `10.2.3` to address CVE-2026-27903.

## 0.20.6
Wed, 25 Feb 2026 21:39:42 GMT

_Version update only_

## 0.20.5
Wed, 25 Feb 2026 00:34:30 GMT

_Version update only_

## 0.20.4
Tue, 24 Feb 2026 01:13:27 GMT

_Version update only_

## 0.20.3
Mon, 23 Feb 2026 00:42:21 GMT

_Version update only_

## 0.20.2
Fri, 20 Feb 2026 16:14:49 GMT

### Patches

- Bump minimatch from 10.1.2 to 10.2.1

## 0.20.1
Fri, 20 Feb 2026 00:15:04 GMT

### Patches

- Add `"node"` condition before `"import"` in the `"exports"` map so that Node.js uses the CJS output (which handles extensionless imports), while bundlers still use ESM via `"import"`. Fixes https://github.com/microsoft/rushstack/issues/5644.

## 0.20.0
Thu, 19 Feb 2026 00:04:53 GMT

### Minor changes

- Normalize package layout. CommonJS is now under `lib-commonjs`, DTS is now under `lib-dts`, and ESM is now under `lib-esm`. Imports to `lib` still work as before, handled by the `"exports"` field in `package.json`.

## 0.19.14
Sat, 07 Feb 2026 01:13:26 GMT

_Version update only_

## 0.19.13
Wed, 04 Feb 2026 20:42:47 GMT

### Patches

- Update minimatch dependency from 10.0.3 to 10.1.2

## 0.19.12
Wed, 04 Feb 2026 16:13:27 GMT

_Version update only_

## 0.19.11
Fri, 30 Jan 2026 01:16:13 GMT

_Version update only_

## 0.19.10
Thu, 08 Jan 2026 01:12:30 GMT

_Version update only_

## 0.19.9
Wed, 07 Jan 2026 01:12:25 GMT

_Version update only_

## 0.19.8
Mon, 05 Jan 2026 16:12:50 GMT

_Version update only_

## 0.19.7
Sat, 06 Dec 2025 01:12:28 GMT

_Version update only_

## 0.19.6
Fri, 21 Nov 2025 16:13:56 GMT

_Version update only_

## 0.19.5
Wed, 12 Nov 2025 01:12:56 GMT

_Version update only_

## 0.19.4
Tue, 04 Nov 2025 08:15:15 GMT

_Version update only_

## 0.19.3
Fri, 24 Oct 2025 00:13:38 GMT

_Version update only_

## 0.19.2
Wed, 22 Oct 2025 00:57:54 GMT

_Version update only_

## 0.19.1
Wed, 08 Oct 2025 00:13:29 GMT

_Version update only_

## 0.19.0
Fri, 03 Oct 2025 20:10:00 GMT

### Minor changes

- Normalize import of builtin modules to use the `node:` protocol.

## 0.18.114
Tue, 30 Sep 2025 23:57:45 GMT

_Version update only_

## 0.18.113
Tue, 30 Sep 2025 20:33:51 GMT

_Version update only_

## 0.18.112
Fri, 12 Sep 2025 15:13:07 GMT

_Version update only_

## 0.18.111
Thu, 11 Sep 2025 00:22:31 GMT

_Version update only_

## 0.18.110
Tue, 19 Aug 2025 20:45:02 GMT

_Version update only_

## 0.18.109
Fri, 01 Aug 2025 00:12:48 GMT

### Patches

- Upgrades the minimatch dependency from ~3.0.3 to 10.0.3 across the entire Rush monorepo to address a Regular Expression Denial of Service (ReDoS) vulnerability in the underlying brace-expansion dependency.

## 0.18.108
Wed, 23 Jul 2025 20:55:57 GMT

_Version update only_

## 0.18.107
Sat, 21 Jun 2025 00:13:15 GMT

_Version update only_

## 0.18.106
Tue, 13 May 2025 02:09:20 GMT

_Version update only_

## 0.18.105
Thu, 01 May 2025 15:11:33 GMT

_Version update only_

## 0.18.104
Thu, 01 May 2025 00:11:12 GMT

_Version update only_

## 0.18.103
Fri, 25 Apr 2025 00:11:32 GMT

_Version update only_

## 0.18.102
Mon, 21 Apr 2025 22:24:25 GMT

_Version update only_

## 0.18.101
Thu, 17 Apr 2025 00:11:21 GMT

_Version update only_

## 0.18.100
Tue, 15 Apr 2025 15:11:58 GMT

_Version update only_

## 0.18.99
Wed, 09 Apr 2025 00:11:03 GMT

_Version update only_

## 0.18.98
Fri, 04 Apr 2025 18:34:35 GMT

_Version update only_

## 0.18.97
Tue, 25 Mar 2025 15:11:16 GMT

_Version update only_

## 0.18.96
Wed, 12 Mar 2025 22:41:36 GMT

_Version update only_

## 0.18.95
Wed, 12 Mar 2025 00:11:32 GMT

_Version update only_

## 0.18.94
Tue, 11 Mar 2025 02:12:34 GMT

_Version update only_

## 0.18.93
Tue, 11 Mar 2025 00:11:25 GMT

_Version update only_

## 0.18.92
Sat, 01 Mar 2025 05:00:09 GMT

_Version update only_

## 0.18.91
Thu, 27 Feb 2025 16:10:47 GMT

_Version update only_

## 0.18.90
Thu, 27 Feb 2025 01:10:39 GMT

_Version update only_

## 0.18.89
Wed, 26 Feb 2025 16:11:11 GMT

_Version update only_

## 0.18.88
Sat, 22 Feb 2025 01:11:12 GMT

_Version update only_

## 0.18.87
Wed, 19 Feb 2025 18:53:48 GMT

_Version update only_

## 0.18.86
Wed, 12 Feb 2025 01:10:52 GMT

_Version update only_

## 0.18.85
Thu, 30 Jan 2025 16:10:36 GMT

_Version update only_

## 0.18.84
Thu, 30 Jan 2025 01:11:42 GMT

_Version update only_

## 0.18.83
Thu, 09 Jan 2025 01:10:10 GMT

_Version update only_

## 0.18.82
Tue, 07 Jan 2025 22:17:32 GMT

_Version update only_

## 0.18.81
Sat, 14 Dec 2024 01:11:07 GMT

_Version update only_

## 0.18.80
Mon, 09 Dec 2024 20:31:43 GMT

_Version update only_

## 0.18.79
Tue, 03 Dec 2024 16:11:08 GMT

_Version update only_

## 0.18.78
Sat, 23 Nov 2024 01:18:55 GMT

_Version update only_

## 0.18.77
Fri, 22 Nov 2024 01:10:43 GMT

_Version update only_

## 0.18.76
Thu, 24 Oct 2024 00:15:48 GMT

_Version update only_

## 0.18.75
Mon, 21 Oct 2024 18:50:10 GMT

_Version update only_

## 0.18.74
Thu, 17 Oct 2024 08:35:06 GMT

_Version update only_

## 0.18.73
Tue, 15 Oct 2024 00:12:31 GMT

_Version update only_

## 0.18.72
Wed, 02 Oct 2024 00:11:19 GMT

_Version update only_

## 0.18.71
Tue, 01 Oct 2024 00:11:28 GMT

_Version update only_

## 0.18.70
Mon, 30 Sep 2024 15:12:19 GMT

_Version update only_

## 0.18.69
Sat, 28 Sep 2024 00:11:41 GMT

_Version update only_

## 0.18.68
Fri, 13 Sep 2024 00:11:43 GMT

_Version update only_

## 0.18.67
Tue, 10 Sep 2024 20:08:11 GMT

_Version update only_

## 0.18.66
Mon, 26 Aug 2024 02:00:11 GMT

_Version update only_

## 0.18.65
Wed, 21 Aug 2024 16:24:51 GMT

_Version update only_

## 0.18.64
Wed, 21 Aug 2024 05:43:04 GMT

_Version update only_

## 0.18.63
Mon, 12 Aug 2024 22:16:04 GMT

_Version update only_

## 0.18.62
Fri, 02 Aug 2024 17:26:42 GMT

_Version update only_

## 0.18.61
Sat, 27 Jul 2024 00:10:27 GMT

### Patches

- Include CHANGELOG.md in published releases again

## 0.18.60
Wed, 24 Jul 2024 00:12:14 GMT

_Version update only_

## 0.18.59
Wed, 17 Jul 2024 06:55:09 GMT

_Version update only_

## 0.18.58
Wed, 17 Jul 2024 00:11:19 GMT

_Version update only_

## 0.18.57
Tue, 16 Jul 2024 00:36:22 GMT

_Version update only_

## 0.18.56
Thu, 27 Jun 2024 21:01:36 GMT

_Version update only_

## 0.18.55
Mon, 03 Jun 2024 23:43:15 GMT

_Version update only_

## 0.18.54
Thu, 30 May 2024 00:13:05 GMT

### Patches

- Include missing `type` modifiers on type-only exports.

## 0.18.53
Wed, 29 May 2024 02:03:51 GMT

_Version update only_

## 0.18.52
Wed, 29 May 2024 00:10:52 GMT

_Version update only_

## 0.18.51
Tue, 28 May 2024 15:10:09 GMT

_Version update only_

## 0.18.50
Tue, 28 May 2024 00:09:47 GMT

_Version update only_

## 0.18.49
Sat, 25 May 2024 04:54:07 GMT

_Version update only_

## 0.18.48
Fri, 24 May 2024 00:15:09 GMT

_Version update only_

## 0.18.47
Thu, 23 May 2024 02:26:56 GMT

_Version update only_

## 0.18.46
Thu, 16 May 2024 15:10:22 GMT

_Version update only_

## 0.18.45
Wed, 15 May 2024 23:42:58 GMT

_Version update only_

## 0.18.44
Wed, 15 May 2024 06:04:17 GMT

_Version update only_

## 0.18.43
Fri, 10 May 2024 05:33:34 GMT

_Version update only_

## 0.18.42
Wed, 08 May 2024 22:23:51 GMT

_Version update only_

## 0.18.41
Mon, 06 May 2024 15:11:04 GMT

_Version update only_

## 0.18.40
Wed, 10 Apr 2024 15:10:09 GMT

_Version update only_

## 0.18.39
Tue, 19 Mar 2024 15:10:18 GMT

_Version update only_

## 0.18.38
Fri, 15 Mar 2024 00:12:40 GMT

_Version update only_

## 0.18.37
Tue, 05 Mar 2024 01:19:24 GMT

_Version update only_

## 0.18.36
Sun, 03 Mar 2024 20:58:13 GMT

_Version update only_

## 0.18.35
Sat, 02 Mar 2024 02:22:24 GMT

_Version update only_

## 0.18.34
Fri, 01 Mar 2024 01:10:08 GMT

_Version update only_

## 0.18.33
Thu, 29 Feb 2024 07:11:46 GMT

_Version update only_

## 0.18.32
Wed, 28 Feb 2024 16:09:27 GMT

_Version update only_

## 0.18.31
Sat, 24 Feb 2024 23:02:51 GMT

_Version update only_

## 0.18.30
Thu, 22 Feb 2024 01:36:09 GMT

_Version update only_

## 0.18.29
Wed, 21 Feb 2024 21:45:28 GMT

_Version update only_

## 0.18.28
Wed, 21 Feb 2024 08:55:47 GMT

_Version update only_

## 0.18.27
Tue, 20 Feb 2024 21:45:10 GMT

_Version update only_

## 0.18.26
Tue, 20 Feb 2024 16:10:53 GMT

_Version update only_

## 0.18.25
Mon, 19 Feb 2024 21:54:27 GMT

_Version update only_

## 0.18.24
Sat, 17 Feb 2024 06:24:35 GMT

_Version update only_

## 0.18.23
Thu, 08 Feb 2024 01:09:21 GMT

_Version update only_

## 0.18.22
Wed, 07 Feb 2024 01:11:18 GMT

_Version update only_

## 0.18.21
Mon, 05 Feb 2024 23:46:52 GMT

_Version update only_

## 0.18.20
Thu, 25 Jan 2024 01:09:30 GMT

_Version update only_

## 0.18.19
Tue, 23 Jan 2024 20:12:58 GMT

_Version update only_

## 0.18.18
Tue, 23 Jan 2024 16:15:06 GMT

_Version update only_

## 0.18.17
Tue, 16 Jan 2024 18:30:10 GMT

_Version update only_

## 0.18.16
Wed, 03 Jan 2024 00:31:18 GMT

_Version update only_

## 0.18.15
Wed, 20 Dec 2023 01:09:46 GMT

_Version update only_

## 0.18.14
Thu, 07 Dec 2023 03:44:13 GMT

_Version update only_

## 0.18.13
Tue, 05 Dec 2023 01:10:16 GMT

_Version update only_

## 0.18.12
Fri, 10 Nov 2023 18:02:04 GMT

_Version update only_

## 0.18.11
Wed, 01 Nov 2023 23:11:36 GMT

### Patches

- Fix line endings in published package.

## 0.18.10
Mon, 30 Oct 2023 23:36:37 GMT

_Version update only_

## 0.18.9
Sun, 01 Oct 2023 02:56:30 GMT

_Version update only_

## 0.18.8
Sat, 30 Sep 2023 00:20:51 GMT

_Version update only_

## 0.18.7
Thu, 28 Sep 2023 20:53:17 GMT

_Version update only_

## 0.18.6
Wed, 27 Sep 2023 00:21:38 GMT

_Version update only_

## 0.18.5
Tue, 26 Sep 2023 21:02:30 GMT

_Version update only_

## 0.18.4
Tue, 26 Sep 2023 09:30:33 GMT

### Patches

- Update type-only imports to include the type modifier.

## 0.18.3
Mon, 25 Sep 2023 23:38:28 GMT

_Version update only_

## 0.18.2
Fri, 22 Sep 2023 00:05:51 GMT

_Version update only_

## 0.18.1
Tue, 19 Sep 2023 15:21:52 GMT

_Version update only_

## 0.18.0
Fri, 15 Sep 2023 00:36:58 GMT

### Minor changes

- Update @types/node from 14 to 18

## 0.17.47
Wed, 13 Sep 2023 00:32:29 GMT

_Version update only_

## 0.17.46
Thu, 07 Sep 2023 03:35:42 GMT

### Patches

- Update Webpack peerDependency to ~4.47.0.

## 0.17.45
Tue, 08 Aug 2023 07:10:40 GMT

_Version update only_

## 0.17.44
Sat, 05 Aug 2023 00:20:19 GMT

_Version update only_

## 0.17.43
Fri, 04 Aug 2023 00:22:37 GMT

_Version update only_

## 0.17.42
Mon, 31 Jul 2023 15:19:06 GMT

_Version update only_

## 0.17.41
Sat, 29 Jul 2023 00:22:51 GMT

_Version update only_

## 0.17.40
Thu, 20 Jul 2023 20:47:28 GMT

_Version update only_

## 0.17.39
Wed, 19 Jul 2023 00:20:31 GMT

_Version update only_

## 0.17.38
Fri, 14 Jul 2023 15:20:45 GMT

_Version update only_

## 0.17.37
Thu, 13 Jul 2023 00:22:37 GMT

_Version update only_

## 0.17.36
Wed, 12 Jul 2023 15:20:40 GMT

_Version update only_

## 0.17.35
Wed, 12 Jul 2023 00:23:29 GMT

_Version update only_

## 0.17.34
Fri, 07 Jul 2023 00:19:33 GMT

_Version update only_

## 0.17.33
Thu, 06 Jul 2023 00:16:20 GMT

_Version update only_

## 0.17.32
Tue, 04 Jul 2023 00:18:47 GMT

_Version update only_

## 0.17.31
Mon, 19 Jun 2023 22:40:21 GMT

_Version update only_

## 0.17.30
Thu, 15 Jun 2023 00:21:02 GMT

_Version update only_

## 0.17.29
Wed, 14 Jun 2023 00:19:42 GMT

_Version update only_

## 0.17.28
Tue, 13 Jun 2023 15:17:20 GMT

_Version update only_

## 0.17.27
Tue, 13 Jun 2023 01:49:02 GMT

_Version update only_

## 0.17.26
Fri, 09 Jun 2023 18:05:35 GMT

_Version update only_

## 0.17.25
Fri, 09 Jun 2023 15:23:15 GMT

_Version update only_

## 0.17.24
Fri, 09 Jun 2023 00:19:49 GMT

_Version update only_

## 0.17.23
Thu, 08 Jun 2023 15:21:17 GMT

_Version update only_

## 0.17.22
Thu, 08 Jun 2023 00:20:03 GMT

_Version update only_

## 0.17.21
Wed, 07 Jun 2023 22:45:17 GMT

_Version update only_

## 0.17.20
Tue, 06 Jun 2023 02:52:51 GMT

_Version update only_

## 0.17.19
Mon, 05 Jun 2023 21:45:21 GMT

_Version update only_

## 0.17.18
Fri, 02 Jun 2023 02:01:13 GMT

_Version update only_

## 0.17.17
Mon, 29 May 2023 15:21:15 GMT

_Version update only_

## 0.17.16
Mon, 22 May 2023 06:34:33 GMT

_Version update only_

## 0.17.15
Fri, 12 May 2023 00:23:05 GMT

_Version update only_

## 0.17.14
Thu, 04 May 2023 00:20:29 GMT

_Version update only_

## 0.17.13
Mon, 01 May 2023 15:23:19 GMT

_Version update only_

## 0.17.12
Sat, 29 Apr 2023 00:23:03 GMT

_Version update only_

## 0.17.11
Thu, 27 Apr 2023 17:18:43 GMT

_Version update only_

## 0.17.10
Thu, 20 Apr 2023 15:16:55 GMT

_Version update only_

## 0.17.9
Tue, 11 Apr 2023 00:23:22 GMT

_Version update only_

## 0.17.8
Fri, 07 Apr 2023 22:19:22 GMT

_Version update only_

## 0.17.7
Tue, 04 Apr 2023 22:36:28 GMT

_Version update only_

## 0.17.6
Thu, 23 Mar 2023 15:24:08 GMT

_Version update only_

## 0.17.5
Wed, 22 Mar 2023 20:48:30 GMT

_Version update only_

## 0.17.4
Sat, 18 Mar 2023 00:20:56 GMT

_Version update only_

## 0.17.3
Sat, 11 Mar 2023 01:24:51 GMT

_Version update only_

## 0.17.2
Fri, 10 Feb 2023 01:18:51 GMT

_Version update only_

## 0.17.1
Sun, 05 Feb 2023 03:02:02 GMT

### Patches

- Change the peer dependency selector on `@types/node` to a wildcard (`*`).

## 0.17.0
Wed, 01 Feb 2023 02:16:34 GMT

### Minor changes

- Bump @types/node peerDependency to ^14.18.36.

## 0.16.0
Mon, 30 Jan 2023 16:22:30 GMT

### Minor changes

- Move the @types/node dependency to an optional peerDependency.

## 0.15.45
Mon, 30 Jan 2023 00:55:44 GMT

_Version update only_

## 0.15.44
Thu, 26 Jan 2023 02:55:10 GMT

_Version update only_

## 0.15.43
Wed, 25 Jan 2023 07:26:55 GMT

_Version update only_

## 0.15.42
Wed, 18 Jan 2023 22:44:12 GMT

_Version update only_

## 0.15.41
Tue, 20 Dec 2022 01:18:22 GMT

_Version update only_

## 0.15.40
Fri, 09 Dec 2022 16:18:28 GMT

_Version update only_

## 0.15.39
Fri, 02 Dec 2022 01:15:42 GMT

_Version update only_

## 0.15.38
Thu, 01 Dec 2022 03:22:36 GMT

_Version update only_

## 0.15.37
Tue, 29 Nov 2022 01:16:49 GMT

_Version update only_

## 0.15.36
Mon, 14 Nov 2022 05:15:02 GMT

### Patches

- Updating webpack/loader-utils to resolve github advisory CVE-2022-37601. https://github.com/advisories/GHSA-76p3-8jx3-jpfq

## 0.15.35
Tue, 08 Nov 2022 01:20:56 GMT

_Version update only_

## 0.15.34
Wed, 26 Oct 2022 00:16:16 GMT

_Version update only_

## 0.15.33
Tue, 25 Oct 2022 00:20:44 GMT

_Version update only_

## 0.15.32
Mon, 17 Oct 2022 22:14:21 GMT

_Version update only_

## 0.15.31
Mon, 17 Oct 2022 15:16:00 GMT

_Version update only_

## 0.15.30
Fri, 14 Oct 2022 15:26:32 GMT

_Version update only_

## 0.15.29
Thu, 13 Oct 2022 00:20:15 GMT

_Version update only_

## 0.15.28
Tue, 11 Oct 2022 23:49:12 GMT

_Version update only_

## 0.15.27
Mon, 10 Oct 2022 15:23:44 GMT

_Version update only_

## 0.15.26
Thu, 29 Sep 2022 07:13:06 GMT

_Version update only_

## 0.15.25
Tue, 27 Sep 2022 22:17:20 GMT

_Version update only_

## 0.15.24
Wed, 21 Sep 2022 20:21:10 GMT

_Version update only_

## 0.15.23
Thu, 15 Sep 2022 00:18:52 GMT

_Version update only_

## 0.15.22
Tue, 13 Sep 2022 00:16:55 GMT

_Version update only_

## 0.15.21
Mon, 12 Sep 2022 22:27:48 GMT

_Version update only_

## 0.15.20
Fri, 02 Sep 2022 17:48:43 GMT

_Version update only_

## 0.15.19
Wed, 31 Aug 2022 01:45:06 GMT

_Version update only_

## 0.15.18
Wed, 31 Aug 2022 00:42:46 GMT

_Version update only_

## 0.15.17
Wed, 24 Aug 2022 03:01:22 GMT

_Version update only_

## 0.15.16
Wed, 24 Aug 2022 00:14:38 GMT

_Version update only_

## 0.15.15
Fri, 19 Aug 2022 00:17:20 GMT

_Version update only_

## 0.15.14
Wed, 10 Aug 2022 09:52:12 GMT

_Version update only_

## 0.15.13
Wed, 10 Aug 2022 08:12:16 GMT

_Version update only_

## 0.15.12
Wed, 03 Aug 2022 18:40:35 GMT

_Version update only_

## 0.15.11
Mon, 01 Aug 2022 02:45:32 GMT

_Version update only_

## 0.15.10
Thu, 21 Jul 2022 23:30:27 GMT

_Version update only_

## 0.15.9
Thu, 21 Jul 2022 00:16:14 GMT

_Version update only_

## 0.15.8
Wed, 13 Jul 2022 21:31:13 GMT

_Version update only_

## 0.15.7
Fri, 08 Jul 2022 15:17:47 GMT

_Version update only_

## 0.15.6
Mon, 04 Jul 2022 15:15:13 GMT

_Version update only_

## 0.15.5
Thu, 30 Jun 2022 04:48:54 GMT

_Version update only_

## 0.15.4
Tue, 28 Jun 2022 22:47:14 GMT

_Version update only_

## 0.15.3
Tue, 28 Jun 2022 00:23:32 GMT

_Version update only_

## 0.15.2
Mon, 27 Jun 2022 18:43:09 GMT

_Version update only_

## 0.15.1
Sat, 25 Jun 2022 21:00:40 GMT

_Version update only_

## 0.15.0
Sat, 25 Jun 2022 01:54:29 GMT

### Minor changes

- Add an option to output typings to additional output folders.

## 0.14.6
Fri, 24 Jun 2022 07:16:47 GMT

_Version update only_

## 0.14.5
Thu, 23 Jun 2022 22:14:24 GMT

### Patches

- Rename from @rushstack/localization-plugin.

## 0.14.4
Fri, 17 Jun 2022 09:17:54 GMT

_Version update only_

## 0.14.3
Fri, 17 Jun 2022 00:16:18 GMT

### Patches

- Bump @types/webpack

## 0.14.2
Thu, 16 Jun 2022 22:49:55 GMT

_Version update only_

## 0.14.1
Thu, 16 Jun 2022 00:20:22 GMT

_Version update only_

## 0.14.0
Tue, 14 Jun 2022 23:11:36 GMT

### Minor changes

- (BREAKING CHANGE) Move the `ignoreString` option from the `typingsGeneration` object to the root of the options object. It is now used to remove strings from both typings and from loc file parsing.

## 0.13.2
Tue, 14 Jun 2022 00:17:29 GMT

_Version update only_

## 0.13.1
Tue, 07 Jun 2022 09:37:05 GMT

_Version update only_

## 0.13.0
Fri, 03 Jun 2022 00:11:05 GMT

### Minor changes

- Add the ability to tweak string comments in generated typings.
- Include an option to ignore strings from typings generation.

## 0.12.0
Wed, 01 Jun 2022 23:31:32 GMT

### Minor changes

- Extract utilities to @rushstack/localization-utilitiles.

## 0.11.1
Wed, 25 May 2022 22:25:07 GMT

_Version update only_

## 0.11.0
Tue, 24 May 2022 15:12:19 GMT

### Minor changes

- Add support for .resjson files

## 0.10.21
Thu, 19 May 2022 15:13:20 GMT

_Version update only_

## 0.10.20
Wed, 18 May 2022 15:10:56 GMT

_Version update only_

## 0.10.19
Sat, 14 May 2022 03:01:27 GMT

_Version update only_

## 0.10.18
Tue, 10 May 2022 01:20:43 GMT

_Version update only_

## 0.10.17
Fri, 06 May 2022 18:54:42 GMT

_Version update only_

## 0.10.16
Wed, 04 May 2022 23:29:13 GMT

_Version update only_

## 0.10.15
Wed, 04 May 2022 02:35:33 GMT

_Version update only_

## 0.10.14
Wed, 27 Apr 2022 01:19:20 GMT

_Version update only_

## 0.10.13
Tue, 26 Apr 2022 00:10:15 GMT

_Version update only_

## 0.10.12
Sat, 23 Apr 2022 02:13:07 GMT

_Version update only_

## 0.10.11
Fri, 15 Apr 2022 00:12:36 GMT

_Version update only_

## 0.10.10
Wed, 13 Apr 2022 15:12:41 GMT

_Version update only_

## 0.10.9
Tue, 12 Apr 2022 23:29:34 GMT

_Version update only_

## 0.10.8
Tue, 12 Apr 2022 02:58:32 GMT

_Version update only_

## 0.10.7
Sat, 09 Apr 2022 19:07:48 GMT

_Version update only_

## 0.10.6
Sat, 09 Apr 2022 02:24:26 GMT

### Patches

- Rename the "master" branch to "main".

## 0.10.5
Fri, 08 Apr 2022 20:05:59 GMT

_Version update only_

## 0.10.4
Wed, 06 Apr 2022 22:35:23 GMT

_Version update only_

## 0.10.3
Thu, 31 Mar 2022 02:06:05 GMT

_Version update only_

## 0.10.2
Sat, 19 Mar 2022 08:05:38 GMT

_Version update only_

## 0.10.1
Tue, 15 Mar 2022 19:15:54 GMT

_Version update only_

## 0.10.0
Wed, 16 Feb 2022 07:15:28 GMT

### Minor changes

- Add an option to ignore missing RESX comments.

## 0.9.15
Fri, 11 Feb 2022 10:30:25 GMT

_Version update only_

## 0.9.14
Tue, 25 Jan 2022 01:11:07 GMT

_Version update only_

## 0.9.13
Fri, 21 Jan 2022 01:10:41 GMT

_Version update only_

## 0.9.12
Thu, 20 Jan 2022 02:43:46 GMT

_Version update only_

## 0.9.11
Wed, 05 Jan 2022 16:07:47 GMT

_Version update only_

## 0.9.10
Mon, 27 Dec 2021 16:10:40 GMT

_Version update only_

## 0.9.9
Tue, 14 Dec 2021 19:27:51 GMT

_Version update only_

## 0.9.8
Fri, 10 Dec 2021 01:09:33 GMT

_Version update only_

## 0.9.7
Thu, 09 Dec 2021 20:34:41 GMT

_Version update only_

## 0.9.6
Thu, 09 Dec 2021 00:21:54 GMT

_Version update only_

## 0.9.5
Wed, 08 Dec 2021 19:05:08 GMT

_Version update only_

## 0.9.4
Wed, 08 Dec 2021 16:14:05 GMT

_Version update only_

## 0.9.3
Mon, 06 Dec 2021 16:08:33 GMT

_Version update only_

## 0.9.2
Fri, 03 Dec 2021 03:05:22 GMT

_Version update only_

## 0.9.1
Tue, 30 Nov 2021 20:18:41 GMT

_Version update only_

## 0.9.0
Mon, 29 Nov 2021 07:26:16 GMT

### Minor changes

- (BREAKING CHANGE) Remove "filesToIgnore" option in favor of "globsToIgnore."

## 0.8.0
Tue, 16 Nov 2021 16:08:01 GMT

### Minor changes

- Accept .resx.json as an alternative strings file extension.

## 0.7.13
Thu, 11 Nov 2021 01:17:03 GMT

_Version update only_

## 0.7.12
Wed, 10 Nov 2021 16:09:47 GMT

_Version update only_

## 0.7.11
Sat, 06 Nov 2021 00:09:13 GMT

_Version update only_

## 0.7.10
Fri, 05 Nov 2021 15:09:18 GMT

_Version update only_

## 0.7.9
Thu, 28 Oct 2021 00:08:22 GMT

_Version update only_

## 0.7.8
Wed, 27 Oct 2021 00:08:15 GMT

### Patches

- Update the package.json repository field to include the directory property.

## 0.7.7
Wed, 13 Oct 2021 15:09:55 GMT

_Version update only_

## 0.7.6
Fri, 08 Oct 2021 09:35:07 GMT

_Version update only_

## 0.7.5
Fri, 08 Oct 2021 08:08:34 GMT

_Version update only_

## 0.7.4
Thu, 07 Oct 2021 23:43:12 GMT

_Version update only_

## 0.7.3
Thu, 07 Oct 2021 07:13:35 GMT

_Version update only_

## 0.7.2
Wed, 06 Oct 2021 15:08:26 GMT

_Version update only_

## 0.7.1
Wed, 06 Oct 2021 02:41:48 GMT

_Version update only_

## 0.7.0
Tue, 05 Oct 2021 15:08:38 GMT

### Minor changes

- Use ITerminal instead of Terminal to allow for compatibility with other versions of @rushstack/node-core-library.

## 0.6.58
Mon, 04 Oct 2021 15:10:18 GMT

_Version update only_

## 0.6.57
Fri, 24 Sep 2021 00:09:29 GMT

_Version update only_

## 0.6.56
Thu, 23 Sep 2021 00:10:41 GMT

### Patches

- Upgrade the `@types/node` dependency to version to version 12.

## 0.6.55
Wed, 22 Sep 2021 03:27:12 GMT

_Version update only_

## 0.6.54
Wed, 22 Sep 2021 00:09:32 GMT

_Version update only_

## 0.6.53
Sat, 18 Sep 2021 03:05:57 GMT

_Version update only_

## 0.6.52
Tue, 14 Sep 2021 01:17:04 GMT

_Version update only_

## 0.6.51
Mon, 13 Sep 2021 15:07:05 GMT

_Version update only_

## 0.6.50
Fri, 10 Sep 2021 15:08:28 GMT

_Version update only_

## 0.6.49
Wed, 08 Sep 2021 19:06:22 GMT

_Version update only_

## 0.6.48
Wed, 08 Sep 2021 00:08:03 GMT

_Version update only_

## 0.6.47
Fri, 03 Sep 2021 00:09:10 GMT

_Version update only_

## 0.6.46
Tue, 31 Aug 2021 00:07:11 GMT

_Version update only_

## 0.6.45
Fri, 27 Aug 2021 00:07:25 GMT

_Version update only_

## 0.6.44
Fri, 20 Aug 2021 15:08:10 GMT

_Version update only_

## 0.6.43
Fri, 13 Aug 2021 00:09:14 GMT

_Version update only_

## 0.6.42
Thu, 12 Aug 2021 18:11:18 GMT

_Version update only_

## 0.6.41
Thu, 12 Aug 2021 01:28:38 GMT

_Version update only_

## 0.6.40
Wed, 11 Aug 2021 23:14:17 GMT

_Version update only_

## 0.6.39
Wed, 11 Aug 2021 00:07:21 GMT

_Version update only_

## 0.6.38
Sat, 31 Jul 2021 00:52:11 GMT

_Version update only_

## 0.6.37
Wed, 14 Jul 2021 15:06:29 GMT

_Version update only_

## 0.6.36
Tue, 13 Jul 2021 23:00:33 GMT

_Version update only_

## 0.6.35
Mon, 12 Jul 2021 23:08:26 GMT

_Version update only_

## 0.6.34
Thu, 08 Jul 2021 23:41:17 GMT

_Version update only_

## 0.6.33
Thu, 08 Jul 2021 06:00:48 GMT

_Version update only_

## 0.6.32
Thu, 01 Jul 2021 15:08:27 GMT

_Version update only_

## 0.6.31
Wed, 30 Jun 2021 19:16:19 GMT

_Version update only_

## 0.6.30
Wed, 30 Jun 2021 15:06:54 GMT

_Version update only_

## 0.6.29
Wed, 30 Jun 2021 01:37:17 GMT

_Version update only_

## 0.6.28
Fri, 25 Jun 2021 00:08:28 GMT

_Version update only_

## 0.6.27
Fri, 18 Jun 2021 06:23:05 GMT

_Version update only_

## 0.6.26
Wed, 16 Jun 2021 18:53:52 GMT

_Version update only_

## 0.6.25
Wed, 16 Jun 2021 15:07:24 GMT

_Version update only_

## 0.6.24
Tue, 15 Jun 2021 20:38:35 GMT

_Version update only_

## 0.6.23
Fri, 11 Jun 2021 23:26:16 GMT

_Version update only_

## 0.6.22
Fri, 11 Jun 2021 00:34:02 GMT

_Version update only_

## 0.6.21
Thu, 10 Jun 2021 15:08:16 GMT

_Version update only_

## 0.6.20
Fri, 04 Jun 2021 19:59:53 GMT

_Version update only_

## 0.6.19
Fri, 04 Jun 2021 15:08:20 GMT

_Version update only_

## 0.6.18
Fri, 04 Jun 2021 00:08:34 GMT

_Version update only_

## 0.6.17
Tue, 01 Jun 2021 18:29:26 GMT

_Version update only_

## 0.6.16
Sat, 29 May 2021 01:05:06 GMT

_Version update only_

## 0.6.15
Fri, 28 May 2021 06:19:58 GMT

_Version update only_

## 0.6.14
Tue, 25 May 2021 00:12:21 GMT

_Version update only_

## 0.6.13
Wed, 19 May 2021 00:11:39 GMT

_Version update only_

## 0.6.12
Thu, 13 May 2021 01:52:47 GMT

_Version update only_

## 0.6.11
Tue, 11 May 2021 22:19:17 GMT

_Version update only_

## 0.6.10
Mon, 03 May 2021 15:10:28 GMT

_Version update only_

## 0.6.9
Thu, 29 Apr 2021 23:26:50 GMT

_Version update only_

## 0.6.8
Thu, 29 Apr 2021 01:07:29 GMT

_Version update only_

## 0.6.7
Fri, 23 Apr 2021 22:00:07 GMT

_Version update only_

## 0.6.6
Fri, 23 Apr 2021 15:11:21 GMT

_Version update only_

## 0.6.5
Wed, 21 Apr 2021 15:12:28 GMT

_Version update only_

## 0.6.4
Tue, 20 Apr 2021 04:59:51 GMT

_Version update only_

## 0.6.3
Thu, 15 Apr 2021 02:59:25 GMT

_Version update only_

## 0.6.2
Mon, 12 Apr 2021 15:10:29 GMT

_Version update only_

## 0.6.1
Thu, 08 Apr 2021 20:41:54 GMT

_Version update only_

## 0.6.0
Thu, 08 Apr 2021 06:05:31 GMT

### Minor changes

- Fix parameter name typo.

## 0.5.38
Thu, 08 Apr 2021 00:10:18 GMT

_Version update only_

## 0.5.37
Tue, 06 Apr 2021 15:14:22 GMT

_Version update only_

## 0.5.36
Wed, 31 Mar 2021 15:10:36 GMT

_Version update only_

## 0.5.35
Mon, 29 Mar 2021 05:02:07 GMT

_Version update only_

## 0.5.34
Fri, 19 Mar 2021 22:31:38 GMT

_Version update only_

## 0.5.33
Wed, 17 Mar 2021 05:04:38 GMT

_Version update only_

## 0.5.32
Fri, 12 Mar 2021 01:13:27 GMT

_Version update only_

## 0.5.31
Wed, 10 Mar 2021 06:23:29 GMT

_Version update only_

## 0.5.30
Wed, 10 Mar 2021 05:10:06 GMT

_Version update only_

## 0.5.29
Thu, 04 Mar 2021 01:11:31 GMT

_Version update only_

## 0.5.28
Tue, 02 Mar 2021 23:25:05 GMT

_Version update only_

## 0.5.27
Fri, 05 Feb 2021 16:10:42 GMT

_Version update only_

## 0.5.26
Fri, 22 Jan 2021 05:39:22 GMT

_Version update only_

## 0.5.25
Thu, 21 Jan 2021 04:19:00 GMT

_Version update only_

## 0.5.24
Wed, 13 Jan 2021 01:11:06 GMT

_Version update only_

## 0.5.23
Fri, 08 Jan 2021 07:28:50 GMT

_Version update only_

## 0.5.22
Wed, 06 Jan 2021 16:10:43 GMT

_Version update only_

## 0.5.21
Mon, 14 Dec 2020 16:12:21 GMT

_Version update only_

## 0.5.20
Thu, 10 Dec 2020 23:25:50 GMT

_Version update only_

## 0.5.19
Tue, 08 Dec 2020 01:10:30 GMT

_Version update only_

## 0.5.18
Sat, 05 Dec 2020 01:11:23 GMT

_Version update only_

## 0.5.17
Tue, 01 Dec 2020 01:10:38 GMT

_Version update only_

## 0.5.16
Mon, 30 Nov 2020 16:11:50 GMT

_Version update only_

## 0.5.15
Wed, 18 Nov 2020 08:19:54 GMT

_Version update only_

## 0.5.14
Wed, 18 Nov 2020 06:21:58 GMT

_Version update only_

## 0.5.13
Tue, 17 Nov 2020 01:17:38 GMT

_Version update only_

## 0.5.12
Mon, 16 Nov 2020 01:57:58 GMT

_Version update only_

## 0.5.11
Fri, 13 Nov 2020 01:11:01 GMT

_Version update only_

## 0.5.10
Thu, 12 Nov 2020 01:11:10 GMT

_Version update only_

## 0.5.9
Wed, 11 Nov 2020 01:08:58 GMT

_Version update only_

## 0.5.8
Tue, 10 Nov 2020 23:13:11 GMT

_Version update only_

## 0.5.7
Tue, 10 Nov 2020 16:11:42 GMT

_Version update only_

## 0.5.6
Sun, 08 Nov 2020 22:52:49 GMT

_Version update only_

## 0.5.5
Fri, 06 Nov 2020 16:09:30 GMT

_Version update only_

## 0.5.4
Tue, 03 Nov 2020 01:11:19 GMT

_Version update only_

## 0.5.3
Mon, 02 Nov 2020 16:12:05 GMT

_Version update only_

## 0.5.2
Fri, 30 Oct 2020 06:38:39 GMT

_Version update only_

## 0.5.1
Fri, 30 Oct 2020 00:10:14 GMT

_Version update only_

## 0.5.0
Thu, 29 Oct 2020 06:14:19 GMT

### Minor changes

- Upgrade @types/tapable

## 0.4.0
Thu, 29 Oct 2020 00:11:33 GMT

### Minor changes

- Update Webpack dependency to ~4.44.2

## 0.3.85
Wed, 28 Oct 2020 01:18:03 GMT

_Version update only_

## 0.3.84
Tue, 27 Oct 2020 15:10:14 GMT

_Version update only_

## 0.3.83
Sat, 24 Oct 2020 00:11:18 GMT

_Version update only_

## 0.3.82
Wed, 21 Oct 2020 05:09:44 GMT

_Version update only_

## 0.3.81
Wed, 21 Oct 2020 02:28:17 GMT

_Version update only_

## 0.3.80
Fri, 16 Oct 2020 23:32:58 GMT

_Version update only_

## 0.3.79
Thu, 15 Oct 2020 00:59:08 GMT

_Version update only_

## 0.3.78
Wed, 14 Oct 2020 23:30:14 GMT

_Version update only_

## 0.3.77
Tue, 13 Oct 2020 15:11:28 GMT

_Version update only_

## 0.3.76
Mon, 12 Oct 2020 15:11:16 GMT

_Version update only_

## 0.3.75
Fri, 09 Oct 2020 15:11:09 GMT

_Version update only_

## 0.3.74
Tue, 06 Oct 2020 00:24:06 GMT

_Version update only_

## 0.3.73
Mon, 05 Oct 2020 22:36:57 GMT

_Version update only_

## 0.3.72
Mon, 05 Oct 2020 15:10:42 GMT

_Version update only_

## 0.3.71
Fri, 02 Oct 2020 00:10:59 GMT

_Version update only_

## 0.3.70
Thu, 01 Oct 2020 20:27:16 GMT

_Version update only_

## 0.3.69
Thu, 01 Oct 2020 18:51:21 GMT

_Version update only_

## 0.3.68
Wed, 30 Sep 2020 18:39:17 GMT

_Version update only_

## 0.3.67
Wed, 30 Sep 2020 06:53:53 GMT

### Patches

- Update README.md

## 0.3.66
Tue, 22 Sep 2020 05:45:57 GMT

_Version update only_

## 0.3.65
Tue, 22 Sep 2020 01:45:31 GMT

_Version update only_

## 0.3.64
Tue, 22 Sep 2020 00:08:53 GMT

_Version update only_

## 0.3.63
Sat, 19 Sep 2020 04:37:27 GMT

_Version update only_

## 0.3.62
Sat, 19 Sep 2020 03:33:07 GMT

_Version update only_

## 0.3.61
Fri, 18 Sep 2020 22:57:24 GMT

_Version update only_

## 0.3.60
Fri, 18 Sep 2020 21:49:53 GMT

_Version update only_

## 0.3.59
Wed, 16 Sep 2020 05:30:26 GMT

_Version update only_

## 0.3.58
Tue, 15 Sep 2020 01:51:37 GMT

_Version update only_

## 0.3.57
Mon, 14 Sep 2020 15:09:48 GMT

_Version update only_

## 0.3.56
Sun, 13 Sep 2020 06:39:08 GMT

### Patches

- Handle webpack dev server hot updates.

## 0.3.55
Sun, 13 Sep 2020 01:53:20 GMT

### Patches

- Update typings generator dependency.

## 0.3.54
Fri, 11 Sep 2020 02:13:35 GMT

_Version update only_

## 0.3.53
Wed, 09 Sep 2020 03:29:01 GMT

_Version update only_

## 0.3.52
Wed, 09 Sep 2020 00:38:48 GMT

_Version update only_

## 0.3.51
Mon, 07 Sep 2020 07:37:37 GMT

_Version update only_

## 0.3.50
Sat, 05 Sep 2020 18:56:35 GMT

_Version update only_

## 0.3.49
Fri, 04 Sep 2020 15:06:28 GMT

_Version update only_

## 0.3.48
Thu, 03 Sep 2020 15:09:59 GMT

_Version update only_

## 0.3.47
Wed, 02 Sep 2020 23:01:13 GMT

_Version update only_

## 0.3.46
Wed, 02 Sep 2020 15:10:17 GMT

_Version update only_

## 0.3.45
Thu, 27 Aug 2020 11:27:06 GMT

_Version update only_

## 0.3.44
Tue, 25 Aug 2020 00:10:12 GMT

_Version update only_

## 0.3.43
Mon, 24 Aug 2020 07:35:20 GMT

_Version update only_

## 0.3.42
Sat, 22 Aug 2020 05:55:43 GMT

_Version update only_

## 0.3.41
Fri, 21 Aug 2020 01:21:18 GMT

_Version update only_

## 0.3.40
Thu, 20 Aug 2020 18:41:47 GMT

_Version update only_

## 0.3.39
Thu, 20 Aug 2020 15:13:53 GMT

_Version update only_

## 0.3.38
Tue, 18 Aug 2020 23:59:42 GMT

_Version update only_

## 0.3.37
Tue, 18 Aug 2020 03:03:24 GMT

_Version update only_

## 0.3.36
Mon, 17 Aug 2020 05:31:53 GMT

_Version update only_

## 0.3.35
Mon, 17 Aug 2020 04:53:23 GMT

_Version update only_

## 0.3.34
Thu, 13 Aug 2020 09:26:40 GMT

_Version update only_

## 0.3.33
Thu, 13 Aug 2020 04:57:38 GMT

_Version update only_

## 0.3.32
Wed, 12 Aug 2020 00:10:05 GMT

### Patches

- Updated project to build with Heft

## 0.3.31
Wed, 05 Aug 2020 18:27:32 GMT

_Version update only_

## 0.3.30
Fri, 24 Jul 2020 20:40:38 GMT

### Patches

- Fix broken peer dependency specifier

## 0.3.29
Wed, 15 Jul 2020 15:09:42 GMT

### Patches

- Fix specification of optional peerDependencies.

## 0.3.28
Tue, 14 Jul 2020 19:32:58 GMT

### Patches

- Fix the way the loc file typings are generated in watch mode for large projects.
- Make @types/webpack an optionalPeerDependency instead of a peerDependency.

## 0.3.27
Tue, 07 Jul 2020 00:09:39 GMT

### Patches

- Fix an issue where the localization plugin would throw if resolveMissingTranslatedStrings returns undefined for a locale.

## 0.3.26
Fri, 03 Jul 2020 15:09:04 GMT

_Version update only_

## 0.3.25
Fri, 03 Jul 2020 05:46:42 GMT

_Version update only_

## 0.3.24
Sat, 27 Jun 2020 00:09:38 GMT

_Version update only_

## 0.3.23
Fri, 26 Jun 2020 22:16:39 GMT

_Version update only_

## 0.3.22
Thu, 25 Jun 2020 06:43:35 GMT

_Version update only_

## 0.3.21
Wed, 24 Jun 2020 09:50:48 GMT

_Version update only_

## 0.3.20
Wed, 24 Jun 2020 09:04:28 GMT

_Version update only_

## 0.3.19
Mon, 15 Jun 2020 22:17:18 GMT

_Version update only_

## 0.3.18
Fri, 12 Jun 2020 09:19:21 GMT

_Version update only_

## 0.3.17
Wed, 10 Jun 2020 20:48:30 GMT

_Version update only_

## 0.3.16
Mon, 01 Jun 2020 08:34:17 GMT

_Version update only_

## 0.3.15
Sat, 30 May 2020 02:59:54 GMT

_Version update only_

## 0.3.14
Thu, 28 May 2020 05:59:02 GMT

_Version update only_

## 0.3.13
Wed, 27 May 2020 05:15:11 GMT

_Version update only_

## 0.3.12
Tue, 26 May 2020 23:00:25 GMT

_Version update only_

## 0.3.11
Fri, 22 May 2020 15:08:42 GMT

### Patches

- Remove unnecessary jju dependency.

## 0.3.10
Thu, 21 May 2020 23:09:44 GMT

_Version update only_

## 0.3.9
Thu, 21 May 2020 15:42:00 GMT

_Version update only_

## 0.3.8
Tue, 19 May 2020 15:08:20 GMT

_Version update only_

## 0.3.7
Fri, 15 May 2020 08:10:59 GMT

_Version update only_

## 0.3.6
Wed, 13 May 2020 19:10:53 GMT

### Patches

- Fix encoding of tab characters.

## 0.3.5
Wed, 06 May 2020 08:23:45 GMT

_Version update only_

## 0.3.4
Sat, 02 May 2020 00:08:16 GMT

_Version update only_

## 0.3.3
Fri, 01 May 2020 05:15:06 GMT

### Patches

- Don't trim RESX text elements.

## 0.3.2
Wed, 08 Apr 2020 08:11:13 GMT

### Patches

- Fix an issue where the chunk URL generation code would mark some localized chunks as non-localized.

## 0.3.1
Wed, 08 Apr 2020 04:07:33 GMT

_Version update only_

## 0.3.0
Mon, 06 Apr 2020 05:52:56 GMT

### Minor changes

- Add support for normalization of newlines in RESX files.

### Patches

- Fix an issue where some characters weren't escaped correctly.
- Fix sourcemap filenames.

## 0.2.2
Fri, 03 Apr 2020 15:10:15 GMT

_Version update only_

## 0.2.1
Sun, 29 Mar 2020 00:04:12 GMT

_Version update only_

## 0.2.0
Sat, 28 Mar 2020 01:38:47 GMT

### Minor changes

- Fix a few RESX parsing issues and improve translated strings resolution.

## 0.1.4
Sat, 28 Mar 2020 00:37:16 GMT

_Version update only_

## 0.1.3
Wed, 18 Mar 2020 15:07:47 GMT

_Version update only_

## 0.1.2
Tue, 17 Mar 2020 23:55:58 GMT

### Patches

- Replace dependencies whose NPM scope was renamed from `@microsoft` to `@rushstack`

## 0.1.1
Thu, 12 Mar 2020 15:08:44 GMT

### Patches

- Extract the TypingsGenerator logic to a new package.

## 0.1.0
Thu, 27 Feb 2020 02:15:03 GMT

### Minor changes

- Initial implementation of plugin.

