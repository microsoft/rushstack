# Change Log - @microsoft/loader-load-themed-styles

This log was last generated on Thu, 31 Dec 2026 01:20:08 GMT and should not be manually modified.

## 2.2.38
Thu, 31 Dec 2026 01:20:08 GMT

_Version update only_

## 2.2.37
Wed, 30 Dec 2026 00:16:39 GMT

_Version update only_

## 2.2.36
Mon, 21 Dec 2026 01:01:45 GMT

_Version update only_

## 2.2.35
Tue, 15 Dec 2026 06:04:48 GMT

_Version update only_

## 2.2.34
Wed, 09 Dec 2026 01:19:41 GMT

_Version update only_

## 2.2.33
Fri, 27 Nov 2026 02:53:51 GMT

_Version update only_

## 2.2.32
Fri, 30 Oct 2026 21:34:20 GMT

_Version update only_

## 2.2.31
Tue, 27 Oct 2026 00:20:25 GMT

_Version update only_

## 2.2.30
Tue, 06 Oct 2026 00:04:37 GMT

_Version update only_

## 2.2.29
Mon, 28 Sep 2026 20:08:26 GMT

_Version update only_

## 2.2.28
Tue, 22 Sep 2026 17:35:41 GMT

_Version update only_

## 2.2.27
Mon, 14 Sep 2026 22:42:32 GMT

_Version update only_

## 2.2.26
Sat, 05 Sep 2026 00:15:08 GMT

_Version update only_

## 2.2.25
Fri, 21 Aug 2026 15:16:34 GMT

_Version update only_

## 2.2.24
Thu, 20 Aug 2026 00:16:38 GMT

_Version update only_

## 2.2.23
Fri, 14 Aug 2026 00:18:07 GMT

_Version update only_

## 2.2.22
Tue, 21 Jul 2026 02:53:22 GMT

_Version update only_

## 2.2.21
Fri, 17 Jul 2026 00:15:59 GMT

_Version update only_

## 2.2.20
Thu, 16 Jul 2026 00:16:13 GMT

_Version update only_

## 2.2.19
Sat, 13 Jun 2026 00:16:19 GMT

_Version update only_

## 2.2.18
Mon, 08 Jun 2026 15:15:49 GMT

_Version update only_

## 2.2.17
Mon, 20 Apr 2026 23:31:13 GMT

_Version update only_

## 2.2.16
Mon, 20 Apr 2026 15:15:24 GMT

_Version update only_

## 2.2.15
Sat, 18 Apr 2026 03:47:09 GMT

_Version update only_

## 2.2.14
Sat, 18 Apr 2026 00:15:16 GMT

_Version update only_

## 2.2.13
Fri, 17 Apr 2026 15:14:57 GMT

_Version update only_

## 2.2.12
Fri, 10 Apr 2026 22:46:34 GMT

_Version update only_

## 2.2.11
Thu, 09 Apr 2026 00:15:07 GMT

_Version update only_

## 2.2.10
Sat, 04 Apr 2026 00:14:00 GMT

_Version update only_

## 2.2.9
Wed, 01 Apr 2026 15:13:38 GMT

_Version update only_

## 2.2.8
Tue, 31 Mar 2026 15:14:14 GMT

_Version update only_

## 2.2.7
Mon, 09 Mar 2026 15:14:08 GMT

_Version update only_

## 2.2.6
Wed, 25 Feb 2026 21:39:42 GMT

_Version update only_

## 2.2.5
Wed, 25 Feb 2026 00:34:29 GMT

_Version update only_

## 2.2.4
Tue, 24 Feb 2026 01:13:27 GMT

_Version update only_

## 2.2.3
Mon, 23 Feb 2026 00:42:21 GMT

_Version update only_

## 2.2.2
Fri, 20 Feb 2026 16:14:49 GMT

_Version update only_

## 2.2.1
Fri, 20 Feb 2026 00:15:04 GMT

### Patches

- Add `"node"` condition before `"import"` in the `"exports"` map so that Node.js uses the CJS output (which handles extensionless imports), while bundlers still use ESM via `"import"`. Fixes https://github.com/microsoft/rushstack/issues/5644.

## 2.2.0
Thu, 19 Feb 2026 00:04:52 GMT

### Minor changes

- Normalize package layout. CommonJS is now under `lib-commonjs`, DTS is now under `lib-dts`, and ESM is now under `lib-esm`. Imports to `lib` still work as before, handled by the `"exports"` field in `package.json`.

## 2.1.125
Sat, 07 Feb 2026 01:13:26 GMT

_Version update only_

## 2.1.124
Wed, 04 Feb 2026 20:42:47 GMT

_Version update only_

## 2.1.123
Wed, 04 Feb 2026 16:13:27 GMT

_Version update only_

## 2.1.122
Fri, 30 Jan 2026 01:16:13 GMT

_Version update only_

## 2.1.121
Thu, 08 Jan 2026 01:12:30 GMT

_Version update only_

## 2.1.120
Wed, 07 Jan 2026 01:12:24 GMT

_Version update only_

## 2.1.119
Mon, 05 Jan 2026 16:12:49 GMT

_Version update only_

## 2.1.118
Sat, 06 Dec 2025 01:12:28 GMT

_Version update only_

## 2.1.117
Fri, 21 Nov 2025 16:13:56 GMT

_Version update only_

## 2.1.116
Wed, 12 Nov 2025 01:12:56 GMT

_Version update only_

## 2.1.115
Tue, 04 Nov 2025 08:15:14 GMT

_Version update only_

## 2.1.114
Fri, 24 Oct 2025 00:13:38 GMT

_Version update only_

## 2.1.113
Wed, 22 Oct 2025 00:57:54 GMT

_Version update only_

## 2.1.112
Wed, 08 Oct 2025 00:13:29 GMT

_Version update only_

## 2.1.111
Fri, 03 Oct 2025 20:10:00 GMT

_Version update only_

## 2.1.110
Tue, 30 Sep 2025 23:57:45 GMT

_Version update only_

## 2.1.109
Tue, 30 Sep 2025 20:33:51 GMT

_Version update only_

## 2.1.108
Fri, 12 Sep 2025 15:13:07 GMT

_Version update only_

## 2.1.107
Thu, 11 Sep 2025 00:22:31 GMT

_Version update only_

## 2.1.106
Tue, 19 Aug 2025 20:45:02 GMT

_Version update only_

## 2.1.105
Fri, 01 Aug 2025 00:12:48 GMT

_Version update only_

## 2.1.104
Wed, 23 Jul 2025 20:55:57 GMT

_Version update only_

## 2.1.103
Sat, 21 Jun 2025 00:13:15 GMT

_Version update only_

## 2.1.102
Tue, 13 May 2025 02:09:20 GMT

_Version update only_

## 2.1.101
Thu, 01 May 2025 15:11:33 GMT

_Version update only_

## 2.1.100
Thu, 01 May 2025 00:11:12 GMT

_Version update only_

## 2.1.99
Fri, 25 Apr 2025 00:11:32 GMT

_Version update only_

## 2.1.98
Mon, 21 Apr 2025 22:24:25 GMT

_Version update only_

## 2.1.97
Thu, 17 Apr 2025 00:11:21 GMT

_Version update only_

## 2.1.96
Tue, 15 Apr 2025 15:11:57 GMT

_Version update only_

## 2.1.95
Wed, 09 Apr 2025 00:11:03 GMT

_Version update only_

## 2.1.94
Fri, 04 Apr 2025 18:34:35 GMT

_Version update only_

## 2.1.93
Tue, 25 Mar 2025 15:11:15 GMT

_Version update only_

## 2.1.92
Wed, 12 Mar 2025 22:41:36 GMT

_Version update only_

## 2.1.91
Wed, 12 Mar 2025 00:11:31 GMT

_Version update only_

## 2.1.90
Tue, 11 Mar 2025 02:12:33 GMT

_Version update only_

## 2.1.89
Tue, 11 Mar 2025 00:11:25 GMT

_Version update only_

## 2.1.88
Sat, 01 Mar 2025 05:00:09 GMT

_Version update only_

## 2.1.87
Thu, 27 Feb 2025 01:10:39 GMT

_Version update only_

## 2.1.86
Wed, 26 Feb 2025 16:11:11 GMT

_Version update only_

## 2.1.85
Sat, 22 Feb 2025 01:11:12 GMT

_Version update only_

## 2.1.84
Wed, 19 Feb 2025 18:53:48 GMT

_Version update only_

## 2.1.83
Wed, 12 Feb 2025 01:10:52 GMT

_Version update only_

## 2.1.82
Thu, 30 Jan 2025 16:10:36 GMT

_Version update only_

## 2.1.81
Thu, 30 Jan 2025 01:11:42 GMT

_Version update only_

## 2.1.80
Thu, 09 Jan 2025 01:10:10 GMT

_Version update only_

## 2.1.79
Tue, 07 Jan 2025 22:17:32 GMT

_Version update only_

## 2.1.78
Sat, 14 Dec 2024 01:11:07 GMT

_Version update only_

## 2.1.77
Mon, 09 Dec 2024 20:31:43 GMT

_Version update only_

## 2.1.76
Tue, 03 Dec 2024 16:11:07 GMT

_Version update only_

## 2.1.75
Sat, 23 Nov 2024 01:18:55 GMT

_Version update only_

## 2.1.74
Fri, 22 Nov 2024 01:10:43 GMT

_Version update only_

## 2.1.73
Thu, 24 Oct 2024 00:15:47 GMT

_Version update only_

## 2.1.72
Mon, 21 Oct 2024 18:50:10 GMT

_Version update only_

## 2.1.71
Thu, 17 Oct 2024 08:35:06 GMT

_Version update only_

## 2.1.70
Tue, 15 Oct 2024 00:12:31 GMT

_Version update only_

## 2.1.69
Wed, 02 Oct 2024 00:11:19 GMT

_Version update only_

## 2.1.68
Tue, 01 Oct 2024 00:11:28 GMT

_Version update only_

## 2.1.67
Mon, 30 Sep 2024 15:12:19 GMT

_Version update only_

## 2.1.66
Fri, 13 Sep 2024 00:11:42 GMT

_Version update only_

## 2.1.65
Tue, 10 Sep 2024 20:08:11 GMT

_Version update only_

## 2.1.64
Wed, 21 Aug 2024 05:43:04 GMT

_Version update only_

## 2.1.63
Mon, 12 Aug 2024 22:16:04 GMT

_Version update only_

## 2.1.62
Fri, 02 Aug 2024 17:26:42 GMT

_Version update only_

## 2.1.61
Sat, 27 Jul 2024 00:10:27 GMT

### Patches

- Include CHANGELOG.md in published releases again

## 2.1.60
Wed, 24 Jul 2024 00:12:14 GMT

_Version update only_

## 2.1.59
Wed, 17 Jul 2024 06:55:09 GMT

_Version update only_

## 2.1.58
Wed, 17 Jul 2024 00:11:19 GMT

_Version update only_

## 2.1.57
Tue, 16 Jul 2024 00:36:21 GMT

_Version update only_

## 2.1.56
Thu, 27 Jun 2024 21:01:36 GMT

_Version update only_

## 2.1.55
Mon, 03 Jun 2024 23:43:15 GMT

_Version update only_

## 2.1.54
Thu, 30 May 2024 00:13:05 GMT

_Version update only_

## 2.1.53
Wed, 29 May 2024 02:03:50 GMT

_Version update only_

## 2.1.52
Wed, 29 May 2024 00:10:52 GMT

_Version update only_

## 2.1.51
Tue, 28 May 2024 15:10:09 GMT

_Version update only_

## 2.1.50
Tue, 28 May 2024 00:09:47 GMT

_Version update only_

## 2.1.49
Sat, 25 May 2024 04:54:07 GMT

_Version update only_

## 2.1.48
Fri, 24 May 2024 00:15:08 GMT

_Version update only_

## 2.1.47
Thu, 23 May 2024 02:26:56 GMT

_Version update only_

## 2.1.46
Thu, 16 May 2024 15:10:22 GMT

_Version update only_

## 2.1.45
Wed, 15 May 2024 23:42:58 GMT

_Version update only_

## 2.1.44
Wed, 15 May 2024 06:04:17 GMT

_Version update only_

## 2.1.43
Fri, 10 May 2024 05:33:33 GMT

_Version update only_

## 2.1.42
Wed, 08 May 2024 22:23:50 GMT

_Version update only_

## 2.1.41
Mon, 06 May 2024 15:11:04 GMT

_Version update only_

## 2.1.40
Wed, 10 Apr 2024 15:10:09 GMT

_Version update only_

## 2.1.39
Tue, 19 Mar 2024 15:10:18 GMT

_Version update only_

## 2.1.38
Fri, 15 Mar 2024 00:12:40 GMT

_Version update only_

## 2.1.37
Tue, 05 Mar 2024 01:19:24 GMT

_Version update only_

## 2.1.36
Sun, 03 Mar 2024 20:58:13 GMT

_Version update only_

## 2.1.35
Sat, 02 Mar 2024 02:22:24 GMT

_Version update only_

## 2.1.34
Fri, 01 Mar 2024 01:10:08 GMT

_Version update only_

## 2.1.33
Thu, 29 Feb 2024 07:11:45 GMT

_Version update only_

## 2.1.32
Wed, 28 Feb 2024 16:09:27 GMT

_Version update only_

## 2.1.31
Sat, 24 Feb 2024 23:02:51 GMT

_Version update only_

## 2.1.30
Thu, 22 Feb 2024 01:36:09 GMT

_Version update only_

## 2.1.29
Wed, 21 Feb 2024 21:45:28 GMT

_Version update only_

## 2.1.28
Wed, 21 Feb 2024 08:55:47 GMT

_Version update only_

## 2.1.27
Tue, 20 Feb 2024 21:45:10 GMT

_Version update only_

## 2.1.26
Tue, 20 Feb 2024 16:10:52 GMT

_Version update only_

## 2.1.25
Mon, 19 Feb 2024 21:54:27 GMT

_Version update only_

## 2.1.24
Sat, 17 Feb 2024 06:24:35 GMT

_Version update only_

## 2.1.23
Thu, 08 Feb 2024 01:09:21 GMT

_Version update only_

## 2.1.22
Wed, 07 Feb 2024 01:11:18 GMT

_Version update only_

## 2.1.21
Mon, 05 Feb 2024 23:46:52 GMT

_Version update only_

## 2.1.20
Thu, 25 Jan 2024 01:09:30 GMT

_Version update only_

## 2.1.19
Tue, 23 Jan 2024 20:12:57 GMT

_Version update only_

## 2.1.18
Tue, 23 Jan 2024 16:15:05 GMT

_Version update only_

## 2.1.17
Tue, 16 Jan 2024 18:30:11 GMT

_Version update only_

## 2.1.16
Wed, 03 Jan 2024 00:31:18 GMT

_Version update only_

## 2.1.15
Wed, 20 Dec 2023 01:09:45 GMT

_Version update only_

## 2.1.14
Thu, 07 Dec 2023 03:44:13 GMT

_Version update only_

## 2.1.13
Tue, 05 Dec 2023 01:10:16 GMT

_Version update only_

## 2.1.12
Fri, 10 Nov 2023 18:02:04 GMT

_Version update only_

## 2.1.11
Wed, 01 Nov 2023 23:11:35 GMT

### Patches

- Fix line endings in published package.

## 2.1.10
Mon, 30 Oct 2023 23:36:37 GMT

_Version update only_

## 2.1.9
Sun, 01 Oct 2023 02:56:29 GMT

_Version update only_

## 2.1.8
Sat, 30 Sep 2023 00:20:51 GMT

_Version update only_

## 2.1.7
Thu, 28 Sep 2023 20:53:17 GMT

_Version update only_

## 2.1.6
Wed, 27 Sep 2023 00:21:38 GMT

_Version update only_

## 2.1.5
Tue, 26 Sep 2023 21:02:30 GMT

_Version update only_

## 2.1.4
Tue, 26 Sep 2023 09:30:33 GMT

### Patches

- Update type-only imports to include the type modifier.

## 2.1.3
Mon, 25 Sep 2023 23:38:28 GMT

_Version update only_

## 2.1.2
Fri, 22 Sep 2023 00:05:50 GMT

_Version update only_

## 2.1.1
Tue, 19 Sep 2023 15:21:52 GMT

_Version update only_

## 2.1.0
Fri, 15 Sep 2023 00:36:58 GMT

### Minor changes

- Update @types/node from 14 to 18

## 2.0.73
Wed, 13 Sep 2023 00:32:29 GMT

_Version update only_

## 2.0.72
Fri, 01 Sep 2023 04:53:58 GMT

_Version update only_

## 2.0.71
Tue, 08 Aug 2023 07:10:39 GMT

_Version update only_

## 2.0.70
Sat, 05 Aug 2023 00:20:19 GMT

_Version update only_

## 2.0.69
Fri, 04 Aug 2023 00:22:37 GMT

_Version update only_

## 2.0.68
Mon, 31 Jul 2023 15:19:05 GMT

_Version update only_

## 2.0.67
Sat, 29 Jul 2023 00:22:50 GMT

_Version update only_

## 2.0.66
Thu, 20 Jul 2023 20:47:28 GMT

_Version update only_

## 2.0.65
Wed, 19 Jul 2023 00:20:31 GMT

_Version update only_

## 2.0.64
Mon, 17 Jul 2023 15:20:25 GMT

_Version update only_

## 2.0.63
Fri, 14 Jul 2023 15:20:45 GMT

_Version update only_

## 2.0.62
Thu, 13 Jul 2023 00:22:37 GMT

_Version update only_

## 2.0.61
Wed, 12 Jul 2023 15:20:39 GMT

_Version update only_

## 2.0.60
Wed, 12 Jul 2023 00:23:29 GMT

_Version update only_

## 2.0.59
Fri, 07 Jul 2023 00:19:32 GMT

_Version update only_

## 2.0.58
Thu, 06 Jul 2023 00:16:19 GMT

_Version update only_

## 2.0.57
Tue, 04 Jul 2023 00:18:47 GMT

_Version update only_

## 2.0.56
Mon, 19 Jun 2023 22:40:21 GMT

_Version update only_

## 2.0.55
Thu, 15 Jun 2023 00:21:01 GMT

_Version update only_

## 2.0.54
Wed, 14 Jun 2023 00:19:42 GMT

_Version update only_

## 2.0.53
Tue, 13 Jun 2023 15:17:20 GMT

_Version update only_

## 2.0.52
Tue, 13 Jun 2023 01:49:01 GMT

_Version update only_

## 2.0.51
Fri, 09 Jun 2023 18:05:35 GMT

_Version update only_

## 2.0.50
Fri, 09 Jun 2023 15:23:15 GMT

_Version update only_

## 2.0.49
Fri, 09 Jun 2023 00:19:49 GMT

_Version update only_

## 2.0.48
Thu, 08 Jun 2023 15:21:17 GMT

_Version update only_

## 2.0.47
Thu, 08 Jun 2023 00:20:02 GMT

_Version update only_

## 2.0.46
Wed, 07 Jun 2023 22:45:16 GMT

_Version update only_

## 2.0.45
Tue, 06 Jun 2023 02:52:51 GMT

_Version update only_

## 2.0.44
Mon, 05 Jun 2023 21:45:21 GMT

_Version update only_

## 2.0.43
Fri, 02 Jun 2023 02:01:12 GMT

_Version update only_

## 2.0.42
Fri, 02 Jun 2023 00:24:45 GMT

_Version update only_

## 2.0.41
Mon, 29 May 2023 15:21:15 GMT

_Version update only_

## 2.0.40
Mon, 22 May 2023 06:34:33 GMT

_Version update only_

## 2.0.39
Fri, 12 May 2023 00:23:05 GMT

_Version update only_

## 2.0.38
Thu, 11 May 2023 00:17:21 GMT

_Version update only_

## 2.0.37
Thu, 04 May 2023 00:20:28 GMT

_Version update only_

## 2.0.36
Mon, 01 May 2023 15:23:19 GMT

_Version update only_

## 2.0.35
Sat, 29 Apr 2023 00:23:02 GMT

_Version update only_

## 2.0.34
Thu, 27 Apr 2023 17:18:42 GMT

_Version update only_

## 2.0.33
Thu, 20 Apr 2023 15:16:55 GMT

_Version update only_

## 2.0.32
Tue, 11 Apr 2023 00:23:22 GMT

_Version update only_

## 2.0.31
Fri, 07 Apr 2023 22:19:21 GMT

_Version update only_

## 2.0.30
Tue, 04 Apr 2023 22:36:28 GMT

_Version update only_

## 2.0.29
Sat, 18 Mar 2023 00:20:56 GMT

_Version update only_

## 2.0.28
Sat, 11 Mar 2023 01:24:51 GMT

_Version update only_

## 2.0.27
Fri, 10 Feb 2023 01:18:50 GMT

_Version update only_

## 2.0.26
Sun, 05 Feb 2023 03:02:02 GMT

_Version update only_

## 2.0.25
Wed, 01 Feb 2023 02:16:34 GMT

_Version update only_

## 2.0.24
Tue, 31 Jan 2023 01:23:23 GMT

_Version update only_

## 2.0.23
Mon, 30 Jan 2023 16:22:31 GMT

_Version update only_

## 2.0.22
Mon, 30 Jan 2023 00:55:44 GMT

_Version update only_

## 2.0.21
Thu, 26 Jan 2023 02:55:10 GMT

_Version update only_

## 2.0.20
Wed, 25 Jan 2023 07:26:55 GMT

_Version update only_

## 2.0.19
Sun, 22 Jan 2023 20:37:08 GMT

_Version update only_

## 2.0.18
Wed, 18 Jan 2023 22:44:12 GMT

_Version update only_

## 2.0.17
Tue, 20 Dec 2022 01:18:22 GMT

_Version update only_

## 2.0.16
Fri, 09 Dec 2022 16:18:28 GMT

_Version update only_

## 2.0.15
Fri, 02 Dec 2022 01:15:42 GMT

_Version update only_

## 2.0.14
Thu, 01 Dec 2022 03:22:36 GMT

_Version update only_

## 2.0.13
Tue, 29 Nov 2022 01:16:49 GMT

_Version update only_

## 2.0.12
Mon, 14 Nov 2022 05:15:01 GMT

### Patches

- Updating webpack/loader-utils to resolve github advisory CVE-2022-37601. https://github.com/advisories/GHSA-76p3-8jx3-jpfq

## 2.0.11
Tue, 08 Nov 2022 01:20:55 GMT

_Version update only_

## 2.0.10
Wed, 26 Oct 2022 15:16:29 GMT

_Version update only_

## 2.0.9
Wed, 26 Oct 2022 00:16:16 GMT

_Version update only_

## 2.0.8
Tue, 25 Oct 2022 00:20:44 GMT

_Version update only_

## 2.0.7
Mon, 17 Oct 2022 22:14:21 GMT

_Version update only_

## 2.0.6
Mon, 17 Oct 2022 15:16:00 GMT

_Version update only_

## 2.0.5
Fri, 14 Oct 2022 15:26:32 GMT

_Version update only_

## 2.0.4
Thu, 13 Oct 2022 00:20:15 GMT

_Version update only_

## 2.0.3
Tue, 11 Oct 2022 23:49:12 GMT

_Version update only_

## 2.0.2
Mon, 10 Oct 2022 15:23:44 GMT

_Version update only_

## 2.0.1
Sat, 08 Oct 2022 02:30:08 GMT

_Version update only_

## 2.0.0
Thu, 29 Sep 2022 07:13:06 GMT

### Breaking changes

- Make @microsoft/load-themed-styles a peer dependency.
- Remove the namedExport option.

## 1.9.180
Tue, 27 Sep 2022 22:17:20 GMT

_Version update only_

## 1.9.179
Wed, 21 Sep 2022 20:21:10 GMT

_Version update only_

## 1.9.178
Thu, 15 Sep 2022 00:18:51 GMT

_Version update only_

## 1.9.177
Tue, 13 Sep 2022 00:16:55 GMT

_Version update only_

## 1.9.176
Mon, 12 Sep 2022 22:27:48 GMT

_Version update only_

## 1.9.175
Fri, 02 Sep 2022 17:48:43 GMT

_Version update only_

## 1.9.174
Wed, 31 Aug 2022 01:45:06 GMT

_Version update only_

## 1.9.173
Wed, 31 Aug 2022 00:42:46 GMT

_Version update only_

## 1.9.172
Wed, 24 Aug 2022 03:01:22 GMT

_Version update only_

## 1.9.171
Wed, 24 Aug 2022 00:14:38 GMT

_Version update only_

## 1.9.170
Fri, 19 Aug 2022 00:17:19 GMT

_Version update only_

## 1.9.169
Wed, 10 Aug 2022 09:52:12 GMT

_Version update only_

## 1.9.168
Wed, 10 Aug 2022 08:12:16 GMT

_Version update only_

## 1.9.167
Wed, 03 Aug 2022 18:40:35 GMT

_Version update only_

## 1.9.166
Mon, 01 Aug 2022 02:45:32 GMT

_Version update only_

## 1.9.165
Thu, 21 Jul 2022 23:30:27 GMT

_Version update only_

## 1.9.164
Thu, 21 Jul 2022 00:16:14 GMT

_Version update only_

## 1.9.163
Wed, 13 Jul 2022 21:31:13 GMT

_Version update only_

## 1.9.162
Fri, 08 Jul 2022 15:17:46 GMT

_Version update only_

## 1.9.161
Mon, 04 Jul 2022 15:15:13 GMT

_Version update only_

## 1.9.160
Thu, 30 Jun 2022 04:48:53 GMT

_Version update only_

## 1.9.159
Tue, 28 Jun 2022 22:47:13 GMT

_Version update only_

## 1.9.158
Tue, 28 Jun 2022 03:30:39 GMT

### Patches

- Include a missing optional peer dependency on @types/webpack.

## 1.9.157
Tue, 28 Jun 2022 00:23:32 GMT

_Version update only_

## 1.9.156
Mon, 27 Jun 2022 18:43:09 GMT

_Version update only_

## 1.9.155
Sat, 25 Jun 2022 21:00:40 GMT

_Version update only_

## 1.9.154
Sat, 25 Jun 2022 01:54:29 GMT

_Version update only_

## 1.9.153
Fri, 24 Jun 2022 07:16:47 GMT

_Version update only_

## 1.9.152
Thu, 23 Jun 2022 22:14:24 GMT

_Version update only_

## 1.9.151
Fri, 17 Jun 2022 09:17:54 GMT

_Version update only_

## 1.9.150
Fri, 17 Jun 2022 00:16:18 GMT

### Patches

- Bump @types/webpack

## 1.9.149
Tue, 07 Jun 2022 09:37:04 GMT

_Version update only_

## 1.9.148
Wed, 25 May 2022 22:25:07 GMT

_Version update only_

## 1.9.147
Thu, 19 May 2022 15:13:20 GMT

_Version update only_

## 1.9.146
Wed, 18 May 2022 15:10:56 GMT

_Version update only_

## 1.9.145
Sat, 14 May 2022 03:01:27 GMT

_Version update only_

## 1.9.144
Tue, 10 May 2022 01:20:43 GMT

_Version update only_

## 1.9.143
Fri, 06 May 2022 18:54:42 GMT

_Version update only_

## 1.9.142
Wed, 04 May 2022 23:29:13 GMT

_Version update only_

## 1.9.141
Tue, 26 Apr 2022 00:10:15 GMT

_Version update only_

## 1.9.140
Sat, 23 Apr 2022 02:13:06 GMT

_Version update only_

## 1.9.139
Fri, 15 Apr 2022 00:12:36 GMT

_Version update only_

## 1.9.138
Wed, 13 Apr 2022 15:12:40 GMT

_Version update only_

## 1.9.137
Tue, 12 Apr 2022 23:29:34 GMT

_Version update only_

## 1.9.136
Tue, 12 Apr 2022 02:58:32 GMT

_Version update only_

## 1.9.135
Sat, 09 Apr 2022 19:07:48 GMT

_Version update only_

## 1.9.134
Sat, 09 Apr 2022 02:24:26 GMT

### Patches

- Rename the "master" branch to "main".

## 1.9.133
Fri, 08 Apr 2022 20:05:59 GMT

_Version update only_

## 1.9.132
Wed, 06 Apr 2022 22:35:23 GMT

_Version update only_

## 1.9.131
Thu, 31 Mar 2022 02:06:05 GMT

_Version update only_

## 1.9.130
Sat, 19 Mar 2022 08:05:37 GMT

_Version update only_

## 1.9.129
Tue, 15 Mar 2022 19:15:53 GMT

_Version update only_

## 1.9.128
Tue, 15 Feb 2022 01:39:45 GMT

_Version update only_

## 1.9.127
Fri, 11 Feb 2022 10:30:25 GMT

_Version update only_

## 1.9.126
Tue, 25 Jan 2022 01:11:07 GMT

_Version update only_

## 1.9.125
Fri, 21 Jan 2022 01:10:41 GMT

_Version update only_

## 1.9.124
Thu, 20 Jan 2022 02:43:46 GMT

_Version update only_

## 1.9.123
Wed, 05 Jan 2022 16:07:47 GMT

_Version update only_

## 1.9.122
Mon, 27 Dec 2021 16:10:40 GMT

_Version update only_

## 1.9.121
Tue, 14 Dec 2021 19:27:51 GMT

_Version update only_

## 1.9.120
Fri, 10 Dec 2021 01:09:33 GMT

_Version update only_

## 1.9.119
Thu, 09 Dec 2021 20:34:41 GMT

_Version update only_

## 1.9.118
Thu, 09 Dec 2021 00:21:54 GMT

_Version update only_

## 1.9.117
Wed, 08 Dec 2021 19:05:08 GMT

_Version update only_

## 1.9.116
Wed, 08 Dec 2021 16:14:05 GMT

_Version update only_

## 1.9.115
Mon, 06 Dec 2021 16:08:33 GMT

_Version update only_

## 1.9.114
Fri, 03 Dec 2021 03:05:22 GMT

_Version update only_

## 1.9.113
Tue, 30 Nov 2021 20:18:41 GMT

_Version update only_

## 1.9.112
Mon, 29 Nov 2021 07:26:16 GMT

_Version update only_

## 1.9.111
Sat, 06 Nov 2021 00:09:13 GMT

_Version update only_

## 1.9.110
Fri, 05 Nov 2021 15:09:18 GMT

_Version update only_

## 1.9.109
Thu, 28 Oct 2021 23:48:23 GMT

_Version update only_

## 1.9.108
Thu, 28 Oct 2021 00:08:22 GMT

_Version update only_

## 1.9.107
Wed, 27 Oct 2021 00:08:15 GMT

### Patches

- Update the package.json repository field to include the directory property.

## 1.9.106
Wed, 13 Oct 2021 15:09:54 GMT

_Version update only_

## 1.9.105
Fri, 08 Oct 2021 09:35:07 GMT

_Version update only_

## 1.9.104
Fri, 08 Oct 2021 08:08:34 GMT

_Version update only_

## 1.9.103
Thu, 07 Oct 2021 23:43:12 GMT

_Version update only_

## 1.9.102
Thu, 07 Oct 2021 07:13:35 GMT

_Version update only_

## 1.9.101
Wed, 06 Oct 2021 15:08:26 GMT

_Version update only_

## 1.9.100
Wed, 06 Oct 2021 02:41:48 GMT

_Version update only_

## 1.9.99
Tue, 05 Oct 2021 15:08:38 GMT

_Version update only_

## 1.9.98
Mon, 04 Oct 2021 15:10:18 GMT

_Version update only_

## 1.9.97
Fri, 24 Sep 2021 00:09:29 GMT

_Version update only_

## 1.9.96
Thu, 23 Sep 2021 00:10:40 GMT

### Patches

- Upgrade the `@types/node` dependency to version to version 12.

## 1.9.95
Wed, 22 Sep 2021 03:27:12 GMT

_Version update only_

## 1.9.94
Wed, 22 Sep 2021 00:09:32 GMT

_Version update only_

## 1.9.93
Sat, 18 Sep 2021 03:05:57 GMT

_Version update only_

## 1.9.92
Tue, 14 Sep 2021 01:17:04 GMT

_Version update only_

## 1.9.91
Mon, 13 Sep 2021 15:07:05 GMT

_Version update only_

## 1.9.90
Fri, 10 Sep 2021 15:08:28 GMT

_Version update only_

## 1.9.89
Wed, 08 Sep 2021 19:06:22 GMT

_Version update only_

## 1.9.88
Wed, 08 Sep 2021 00:08:03 GMT

_Version update only_

## 1.9.87
Fri, 03 Sep 2021 00:09:10 GMT

_Version update only_

## 1.9.86
Tue, 31 Aug 2021 00:07:11 GMT

_Version update only_

## 1.9.85
Fri, 27 Aug 2021 00:07:25 GMT

_Version update only_

## 1.9.84
Fri, 20 Aug 2021 15:08:10 GMT

_Version update only_

## 1.9.83
Fri, 13 Aug 2021 00:09:14 GMT

_Version update only_

## 1.9.82
Thu, 12 Aug 2021 18:11:18 GMT

_Version update only_

## 1.9.81
Thu, 12 Aug 2021 01:28:38 GMT

_Version update only_

## 1.9.80
Wed, 11 Aug 2021 23:14:17 GMT

_Version update only_

## 1.9.79
Wed, 11 Aug 2021 00:07:21 GMT

_Version update only_

## 1.9.78
Sat, 31 Jul 2021 00:52:11 GMT

_Version update only_

## 1.9.77
Tue, 27 Jul 2021 22:31:02 GMT

_Version update only_

## 1.9.76
Wed, 14 Jul 2021 15:06:29 GMT

_Version update only_

## 1.9.75
Tue, 13 Jul 2021 23:00:33 GMT

_Version update only_

## 1.9.74
Mon, 12 Jul 2021 23:08:26 GMT

_Version update only_

## 1.9.73
Thu, 08 Jul 2021 23:41:17 GMT

_Version update only_

## 1.9.72
Thu, 08 Jul 2021 06:00:48 GMT

_Version update only_

## 1.9.71
Thu, 01 Jul 2021 15:08:27 GMT

_Version update only_

## 1.9.70
Wed, 30 Jun 2021 19:16:19 GMT

_Version update only_

## 1.9.69
Wed, 30 Jun 2021 15:06:54 GMT

_Version update only_

## 1.9.68
Wed, 30 Jun 2021 01:37:17 GMT

_Version update only_

## 1.9.67
Fri, 25 Jun 2021 00:08:28 GMT

_Version update only_

## 1.9.66
Fri, 18 Jun 2021 06:23:05 GMT

_Version update only_

## 1.9.65
Wed, 16 Jun 2021 18:53:52 GMT

_Version update only_

## 1.9.64
Wed, 16 Jun 2021 15:07:24 GMT

_Version update only_

## 1.9.63
Tue, 15 Jun 2021 20:38:35 GMT

_Version update only_

## 1.9.62
Fri, 11 Jun 2021 23:26:16 GMT

_Version update only_

## 1.9.61
Fri, 11 Jun 2021 00:34:02 GMT

_Version update only_

## 1.9.60
Thu, 10 Jun 2021 15:08:16 GMT

_Version update only_

## 1.9.59
Fri, 04 Jun 2021 19:59:53 GMT

_Version update only_

## 1.9.58
Fri, 04 Jun 2021 15:08:20 GMT

_Version update only_

## 1.9.57
Fri, 04 Jun 2021 00:08:34 GMT

_Version update only_

## 1.9.56
Tue, 01 Jun 2021 18:29:26 GMT

_Version update only_

## 1.9.55
Sat, 29 May 2021 01:05:06 GMT

_Version update only_

## 1.9.54
Fri, 28 May 2021 06:19:58 GMT

_Version update only_

## 1.9.53
Tue, 25 May 2021 00:12:21 GMT

_Version update only_

## 1.9.52
Wed, 19 May 2021 00:11:39 GMT

_Version update only_

## 1.9.51
Thu, 13 May 2021 01:52:46 GMT

_Version update only_

## 1.9.50
Tue, 11 May 2021 22:19:17 GMT

_Version update only_

## 1.9.49
Mon, 03 May 2021 15:10:28 GMT

_Version update only_

## 1.9.48
Thu, 29 Apr 2021 23:26:50 GMT

_Version update only_

## 1.9.47
Thu, 29 Apr 2021 01:07:29 GMT

_Version update only_

## 1.9.46
Fri, 23 Apr 2021 22:00:07 GMT

_Version update only_

## 1.9.45
Fri, 23 Apr 2021 15:11:20 GMT

_Version update only_

## 1.9.44
Wed, 21 Apr 2021 15:12:28 GMT

_Version update only_

## 1.9.43
Tue, 20 Apr 2021 04:59:51 GMT

_Version update only_

## 1.9.42
Thu, 15 Apr 2021 02:59:25 GMT

_Version update only_

## 1.9.41
Mon, 12 Apr 2021 15:10:29 GMT

_Version update only_

## 1.9.40
Thu, 08 Apr 2021 20:41:54 GMT

_Version update only_

## 1.9.39
Thu, 08 Apr 2021 06:05:32 GMT

_Version update only_

## 1.9.38
Thu, 08 Apr 2021 00:10:18 GMT

_Version update only_

## 1.9.37
Tue, 06 Apr 2021 15:14:22 GMT

_Version update only_

## 1.9.36
Wed, 31 Mar 2021 15:10:36 GMT

_Version update only_

## 1.9.35
Mon, 29 Mar 2021 05:02:06 GMT

_Version update only_

## 1.9.34
Fri, 19 Mar 2021 22:31:38 GMT

_Version update only_

## 1.9.33
Wed, 17 Mar 2021 05:04:38 GMT

_Version update only_

## 1.9.32
Fri, 12 Mar 2021 01:13:27 GMT

_Version update only_

## 1.9.31
Wed, 10 Mar 2021 06:23:29 GMT

_Version update only_

## 1.9.30
Wed, 10 Mar 2021 05:10:06 GMT

_Version update only_

## 1.9.29
Thu, 04 Mar 2021 01:11:31 GMT

_Version update only_

## 1.9.28
Tue, 02 Mar 2021 23:25:05 GMT

_Version update only_

## 1.9.27
Fri, 05 Feb 2021 16:10:42 GMT

_Version update only_

## 1.9.26
Fri, 22 Jan 2021 05:39:22 GMT

_Version update only_

## 1.9.25
Thu, 21 Jan 2021 04:19:00 GMT

_Version update only_

## 1.9.24
Wed, 13 Jan 2021 01:11:06 GMT

_Version update only_

## 1.9.23
Fri, 08 Jan 2021 07:28:50 GMT

_Version update only_

## 1.9.22
Wed, 06 Jan 2021 16:10:43 GMT

_Version update only_

## 1.9.21
Mon, 14 Dec 2020 16:12:21 GMT

_Version update only_

## 1.9.20
Thu, 10 Dec 2020 23:25:50 GMT

_Version update only_

## 1.9.19
Sat, 05 Dec 2020 01:11:23 GMT

_Version update only_

## 1.9.18
Tue, 01 Dec 2020 01:10:38 GMT

_Version update only_

## 1.9.17
Mon, 30 Nov 2020 16:11:50 GMT

_Version update only_

## 1.9.16
Wed, 18 Nov 2020 08:19:54 GMT

_Version update only_

## 1.9.15
Wed, 18 Nov 2020 06:21:58 GMT

_Version update only_

## 1.9.14
Tue, 17 Nov 2020 01:17:38 GMT

_Version update only_

## 1.9.13
Mon, 16 Nov 2020 01:57:58 GMT

_Version update only_

## 1.9.12
Fri, 13 Nov 2020 01:11:01 GMT

_Version update only_

## 1.9.11
Thu, 12 Nov 2020 01:11:10 GMT

_Version update only_

## 1.9.10
Wed, 11 Nov 2020 01:08:58 GMT

_Version update only_

## 1.9.9
Tue, 10 Nov 2020 23:13:11 GMT

_Version update only_

## 1.9.8
Tue, 10 Nov 2020 16:11:42 GMT

_Version update only_

## 1.9.7
Sun, 08 Nov 2020 22:52:49 GMT

_Version update only_

## 1.9.6
Fri, 06 Nov 2020 16:09:30 GMT

_Version update only_

## 1.9.5
Tue, 03 Nov 2020 01:11:18 GMT

_Version update only_

## 1.9.4
Mon, 02 Nov 2020 16:12:05 GMT

_Version update only_

## 1.9.3
Fri, 30 Oct 2020 06:38:39 GMT

_Version update only_

## 1.9.2
Fri, 30 Oct 2020 00:10:14 GMT

_Version update only_

## 1.9.1
Thu, 29 Oct 2020 06:14:19 GMT

_Version update only_

## 1.9.0
Thu, 29 Oct 2020 00:11:33 GMT

### Minor changes

- Update Webpack dependency to ~4.44.2

## 1.8.86
Wed, 28 Oct 2020 01:18:03 GMT

_Version update only_

## 1.8.85
Tue, 27 Oct 2020 15:10:13 GMT

_Version update only_

## 1.8.84
Sat, 24 Oct 2020 00:11:19 GMT

_Version update only_

## 1.8.83
Wed, 21 Oct 2020 05:09:44 GMT

_Version update only_

## 1.8.82
Wed, 21 Oct 2020 02:28:17 GMT

_Version update only_

## 1.8.81
Fri, 16 Oct 2020 23:32:58 GMT

_Version update only_

## 1.8.80
Thu, 15 Oct 2020 00:59:08 GMT

_Version update only_

## 1.8.79
Wed, 14 Oct 2020 23:30:14 GMT

_Version update only_

## 1.8.78
Tue, 13 Oct 2020 15:11:28 GMT

_Version update only_

## 1.8.77
Mon, 12 Oct 2020 15:11:16 GMT

_Version update only_

## 1.8.76
Fri, 09 Oct 2020 15:11:09 GMT

_Version update only_

## 1.8.75
Tue, 06 Oct 2020 00:24:06 GMT

_Version update only_

## 1.8.74
Mon, 05 Oct 2020 22:36:57 GMT

_Version update only_

## 1.8.73
Mon, 05 Oct 2020 15:10:42 GMT

_Version update only_

## 1.8.72
Fri, 02 Oct 2020 00:10:59 GMT

_Version update only_

## 1.8.71
Thu, 01 Oct 2020 20:27:16 GMT

_Version update only_

## 1.8.70
Thu, 01 Oct 2020 18:51:21 GMT

_Version update only_

## 1.8.69
Wed, 30 Sep 2020 18:39:17 GMT

_Version update only_

## 1.8.68
Wed, 30 Sep 2020 06:53:53 GMT

### Patches

- Update README.md

## 1.8.67
Tue, 22 Sep 2020 05:45:57 GMT

_Version update only_

## 1.8.66
Tue, 22 Sep 2020 01:45:31 GMT

_Version update only_

## 1.8.65
Tue, 22 Sep 2020 00:08:53 GMT

_Version update only_

## 1.8.64
Sat, 19 Sep 2020 04:37:27 GMT

_Version update only_

## 1.8.63
Sat, 19 Sep 2020 03:33:07 GMT

_Version update only_

## 1.8.62
Fri, 18 Sep 2020 22:57:24 GMT

_Version update only_

## 1.8.61
Fri, 18 Sep 2020 21:49:53 GMT

_Version update only_

## 1.8.60
Wed, 16 Sep 2020 05:30:26 GMT

_Version update only_

## 1.8.59
Tue, 15 Sep 2020 01:51:37 GMT

_Version update only_

## 1.8.58
Mon, 14 Sep 2020 15:09:48 GMT

_Version update only_

## 1.8.57
Sun, 13 Sep 2020 01:53:20 GMT

_Version update only_

## 1.8.56
Fri, 11 Sep 2020 02:13:35 GMT

_Version update only_

## 1.8.55
Wed, 09 Sep 2020 03:29:01 GMT

_Version update only_

## 1.8.54
Wed, 09 Sep 2020 00:38:48 GMT

_Version update only_

## 1.8.53
Mon, 07 Sep 2020 07:37:37 GMT

_Version update only_

## 1.8.52
Sat, 05 Sep 2020 18:56:35 GMT

_Version update only_

## 1.8.51
Fri, 04 Sep 2020 15:06:28 GMT

_Version update only_

## 1.8.50
Thu, 03 Sep 2020 15:09:59 GMT

_Version update only_

## 1.8.49
Wed, 02 Sep 2020 23:01:13 GMT

_Version update only_

## 1.8.48
Wed, 02 Sep 2020 15:10:17 GMT

_Version update only_

## 1.8.47
Thu, 27 Aug 2020 11:27:06 GMT

_Version update only_

## 1.8.46
Tue, 25 Aug 2020 00:10:12 GMT

_Version update only_

## 1.8.45
Mon, 24 Aug 2020 07:35:21 GMT

_Version update only_

## 1.8.44
Sat, 22 Aug 2020 05:55:43 GMT

_Version update only_

## 1.8.43
Fri, 21 Aug 2020 01:21:18 GMT

_Version update only_

## 1.8.42
Thu, 20 Aug 2020 18:41:47 GMT

_Version update only_

## 1.8.41
Thu, 20 Aug 2020 15:13:53 GMT

_Version update only_

## 1.8.40
Tue, 18 Aug 2020 23:59:42 GMT

_Version update only_

## 1.8.39
Tue, 18 Aug 2020 03:03:24 GMT

_Version update only_

## 1.8.38
Mon, 17 Aug 2020 05:31:53 GMT

_Version update only_

## 1.8.37
Mon, 17 Aug 2020 04:53:23 GMT

_Version update only_

## 1.8.36
Thu, 13 Aug 2020 09:26:40 GMT

_Version update only_

## 1.8.35
Thu, 13 Aug 2020 04:57:38 GMT

_Version update only_

## 1.8.34
Wed, 12 Aug 2020 00:10:05 GMT

### Patches

- Updated project to build with Heft

## 1.8.33
Wed, 05 Aug 2020 18:27:32 GMT

_Version update only_

## 1.8.32
Fri, 03 Jul 2020 15:09:04 GMT

_Version update only_

## 1.8.31
Fri, 03 Jul 2020 05:46:42 GMT

_Version update only_

## 1.8.30
Sat, 27 Jun 2020 00:09:38 GMT

_Version update only_

## 1.8.29
Fri, 26 Jun 2020 22:16:39 GMT

_Version update only_

## 1.8.28
Thu, 25 Jun 2020 06:43:35 GMT

_Version update only_

## 1.8.27
Wed, 24 Jun 2020 09:50:48 GMT

_Version update only_

## 1.8.26
Wed, 24 Jun 2020 09:04:28 GMT

_Version update only_

## 1.8.25
Mon, 15 Jun 2020 22:17:18 GMT

_Version update only_

## 1.8.24
Fri, 12 Jun 2020 09:19:21 GMT

_Version update only_

## 1.8.23
Wed, 10 Jun 2020 20:48:30 GMT

_Version update only_

## 1.8.22
Mon, 01 Jun 2020 08:34:17 GMT

_Version update only_

## 1.8.21
Sat, 30 May 2020 02:59:54 GMT

_Version update only_

## 1.8.20
Thu, 28 May 2020 05:59:02 GMT

_Version update only_

## 1.8.19
Wed, 27 May 2020 05:15:11 GMT

_Version update only_

## 1.8.18
Tue, 26 May 2020 23:00:25 GMT

_Version update only_

## 1.8.17
Fri, 22 May 2020 15:08:42 GMT

_Version update only_

## 1.8.16
Thu, 21 May 2020 23:09:44 GMT

_Version update only_

## 1.8.15
Thu, 21 May 2020 15:42:00 GMT

_Version update only_

## 1.8.14
Tue, 19 May 2020 15:08:19 GMT

_Version update only_

## 1.8.13
Fri, 15 May 2020 08:10:59 GMT

_Version update only_

## 1.8.12
Wed, 06 May 2020 08:23:45 GMT

_Version update only_

## 1.8.11
Sat, 02 May 2020 00:08:16 GMT

_Version update only_

## 1.8.10
Wed, 08 Apr 2020 04:07:33 GMT

_Version update only_

## 1.8.9
Fri, 03 Apr 2020 15:10:15 GMT

_Version update only_

## 1.8.8
Sun, 29 Mar 2020 00:04:12 GMT

_Version update only_

## 1.8.7
Sat, 28 Mar 2020 00:37:16 GMT

_Version update only_

## 1.8.6
Wed, 18 Mar 2020 15:07:47 GMT

_Version update only_

## 1.8.5
Tue, 17 Mar 2020 23:55:58 GMT

_Version update only_

## 1.8.4
Tue, 28 Jan 2020 02:23:44 GMT

_Version update only_

## 1.8.3
Fri, 24 Jan 2020 00:27:39 GMT

_Version update only_

## 1.8.2
Thu, 23 Jan 2020 01:07:56 GMT

_Version update only_

## 1.8.1
Tue, 21 Jan 2020 21:56:13 GMT

_Version update only_

## 1.8.0
Sun, 19 Jan 2020 02:26:52 GMT

### Minor changes

- Upgrade Node typings to Node 10

## 1.7.211
Fri, 17 Jan 2020 01:08:23 GMT

_Version update only_

## 1.7.210
Tue, 14 Jan 2020 01:34:15 GMT

_Version update only_

## 1.7.209
Sat, 11 Jan 2020 05:18:23 GMT

_Version update only_

## 1.7.208
Fri, 10 Jan 2020 03:07:47 GMT

_Version update only_

## 1.7.207
Thu, 09 Jan 2020 06:44:13 GMT

_Version update only_

## 1.7.206
Wed, 08 Jan 2020 00:11:31 GMT

_Version update only_

## 1.7.205
Mon, 23 Dec 2019 16:08:05 GMT

_Version update only_

## 1.7.204
Wed, 04 Dec 2019 23:17:55 GMT

_Version update only_

## 1.7.203
Tue, 03 Dec 2019 03:17:44 GMT

_Version update only_

## 1.7.202
Sun, 24 Nov 2019 00:54:04 GMT

_Version update only_

## 1.7.201
Wed, 20 Nov 2019 06:14:28 GMT

_Version update only_

## 1.7.200
Fri, 15 Nov 2019 04:50:50 GMT

_Version update only_

## 1.7.199
Mon, 11 Nov 2019 16:07:56 GMT

_Version update only_

## 1.7.198
Wed, 06 Nov 2019 22:44:18 GMT

_Version update only_

## 1.7.197
Tue, 05 Nov 2019 06:49:29 GMT

_Version update only_

## 1.7.196
Tue, 05 Nov 2019 01:08:39 GMT

_Version update only_

## 1.7.195
Fri, 25 Oct 2019 15:08:54 GMT

_Version update only_

## 1.7.194
Tue, 22 Oct 2019 06:24:44 GMT

_Version update only_

## 1.7.193
Mon, 21 Oct 2019 05:22:43 GMT

_Version update only_

## 1.7.192
Fri, 18 Oct 2019 15:15:01 GMT

_Version update only_

## 1.7.191
Sun, 06 Oct 2019 00:27:39 GMT

_Version update only_

## 1.7.190
Fri, 04 Oct 2019 00:15:22 GMT

_Version update only_

## 1.7.189
Sun, 29 Sep 2019 23:56:29 GMT

### Patches

- Update repository URL

## 1.7.188
Wed, 25 Sep 2019 15:15:31 GMT

_Version update only_

## 1.7.187
Tue, 24 Sep 2019 02:58:49 GMT

_Version update only_

## 1.7.186
Mon, 23 Sep 2019 15:14:55 GMT

_Version update only_

## 1.7.185
Fri, 20 Sep 2019 21:27:22 GMT

_Version update only_

## 1.7.184
Wed, 11 Sep 2019 19:56:23 GMT

_Version update only_

## 1.7.183
Tue, 10 Sep 2019 22:32:23 GMT

_Version update only_

## 1.7.182
Tue, 10 Sep 2019 20:38:33 GMT

_Version update only_

## 1.7.181
Wed, 04 Sep 2019 18:28:06 GMT

_Version update only_

## 1.7.180
Wed, 04 Sep 2019 15:15:37 GMT

_Version update only_

## 1.7.179
Wed, 04 Sep 2019 01:43:31 GMT

_Version update only_

## 1.7.178
Fri, 30 Aug 2019 00:14:32 GMT

_Version update only_

## 1.7.177
Mon, 12 Aug 2019 15:15:14 GMT

_Version update only_

## 1.7.176
Thu, 08 Aug 2019 15:14:17 GMT

_Version update only_

## 1.7.175
Thu, 08 Aug 2019 00:49:05 GMT

_Version update only_

## 1.7.174
Mon, 05 Aug 2019 22:04:32 GMT

_Version update only_

## 1.7.173
Tue, 23 Jul 2019 19:14:38 GMT

_Version update only_

## 1.7.172
Tue, 23 Jul 2019 01:13:01 GMT

_Version update only_

## 1.7.171
Mon, 22 Jul 2019 19:13:10 GMT

_Version update only_

## 1.7.170
Fri, 12 Jul 2019 19:12:46 GMT

_Version update only_

## 1.7.169
Thu, 11 Jul 2019 19:13:08 GMT

_Version update only_

## 1.7.168
Tue, 09 Jul 2019 19:13:24 GMT

_Version update only_

## 1.7.167
Mon, 08 Jul 2019 19:12:18 GMT

_Version update only_

## 1.7.166
Sat, 29 Jun 2019 02:30:10 GMT

_Version update only_

## 1.7.165
Wed, 12 Jun 2019 19:12:33 GMT

_Version update only_

## 1.7.164
Tue, 11 Jun 2019 00:48:06 GMT

_Version update only_

## 1.7.163
Thu, 06 Jun 2019 22:33:36 GMT

_Version update only_

## 1.7.162
Wed, 05 Jun 2019 19:12:34 GMT

_Version update only_

## 1.7.161
Tue, 04 Jun 2019 05:51:54 GMT

_Version update only_

## 1.7.160
Mon, 27 May 2019 04:13:44 GMT

_Version update only_

## 1.7.159
Mon, 13 May 2019 02:08:35 GMT

_Version update only_

## 1.7.158
Thu, 09 May 2019 19:12:31 GMT

_Version update only_

## 1.7.157
Mon, 06 May 2019 20:46:22 GMT

_Version update only_

## 1.7.156
Mon, 06 May 2019 19:34:54 GMT

_Version update only_

## 1.7.155
Mon, 06 May 2019 19:11:16 GMT

_Version update only_

## 1.7.154
Tue, 30 Apr 2019 23:08:02 GMT

_Version update only_

## 1.7.153
Tue, 16 Apr 2019 11:01:37 GMT

_Version update only_

## 1.7.152
Fri, 12 Apr 2019 06:13:17 GMT

_Version update only_

## 1.7.151
Thu, 11 Apr 2019 07:14:01 GMT

_Version update only_

## 1.7.150
Tue, 09 Apr 2019 05:31:01 GMT

_Version update only_

## 1.7.149
Mon, 08 Apr 2019 19:12:53 GMT

_Version update only_

## 1.7.148
Sat, 06 Apr 2019 02:05:51 GMT

_Version update only_

## 1.7.147
Fri, 05 Apr 2019 04:16:17 GMT

_Version update only_

## 1.7.146
Wed, 03 Apr 2019 02:58:33 GMT

_Version update only_

## 1.7.145
Tue, 02 Apr 2019 01:12:02 GMT

_Version update only_

## 1.7.144
Sat, 30 Mar 2019 22:27:16 GMT

_Version update only_

## 1.7.143
Thu, 28 Mar 2019 19:14:27 GMT

_Version update only_

## 1.7.142
Tue, 26 Mar 2019 20:54:18 GMT

_Version update only_

## 1.7.141
Sat, 23 Mar 2019 03:48:31 GMT

_Version update only_

## 1.7.140
Thu, 21 Mar 2019 04:59:11 GMT

_Version update only_

## 1.7.139
Thu, 21 Mar 2019 01:15:32 GMT

_Version update only_

## 1.7.138
Wed, 20 Mar 2019 19:14:49 GMT

_Version update only_

## 1.7.137
Mon, 18 Mar 2019 04:28:43 GMT

_Version update only_

## 1.7.136
Fri, 15 Mar 2019 19:13:25 GMT

_Version update only_

## 1.7.135
Wed, 13 Mar 2019 19:13:14 GMT

_Version update only_

## 1.7.134
Wed, 13 Mar 2019 01:14:05 GMT

_Version update only_

## 1.7.133
Mon, 11 Mar 2019 16:13:36 GMT

_Version update only_

## 1.7.132
Tue, 05 Mar 2019 17:13:11 GMT

_Version update only_

## 1.7.131
Mon, 04 Mar 2019 17:13:19 GMT

_Version update only_

## 1.7.130
Wed, 27 Feb 2019 22:13:58 GMT

_Version update only_

## 1.7.129
Wed, 27 Feb 2019 17:13:17 GMT

_Version update only_

## 1.7.128
Mon, 18 Feb 2019 17:13:23 GMT

_Version update only_

## 1.7.127
Tue, 12 Feb 2019 17:13:12 GMT

_Version update only_

## 1.7.126
Mon, 11 Feb 2019 10:32:37 GMT

_Version update only_

## 1.7.125
Mon, 11 Feb 2019 03:31:55 GMT

_Version update only_

## 1.7.124
Wed, 30 Jan 2019 20:49:12 GMT

_Version update only_

## 1.7.123
Sat, 19 Jan 2019 03:47:47 GMT

_Version update only_

## 1.7.122
Tue, 15 Jan 2019 17:04:09 GMT

_Version update only_

## 1.7.121
Thu, 10 Jan 2019 01:57:53 GMT

_Version update only_

## 1.7.120
Mon, 07 Jan 2019 17:04:07 GMT

_Version update only_

## 1.7.119
Wed, 19 Dec 2018 05:57:33 GMT

_Version update only_

## 1.7.118
Fri, 14 Dec 2018 20:51:51 GMT

_Version update only_

## 1.7.117
Thu, 13 Dec 2018 02:58:11 GMT

_Version update only_

## 1.7.116
Wed, 12 Dec 2018 17:04:19 GMT

_Version update only_

## 1.7.115
Sat, 08 Dec 2018 06:35:36 GMT

_Version update only_

## 1.7.114
Fri, 07 Dec 2018 17:04:56 GMT

_Version update only_

## 1.7.113
Mon, 03 Dec 2018 17:04:06 GMT

_Version update only_

## 1.7.112
Fri, 30 Nov 2018 23:34:58 GMT

_Version update only_

## 1.7.111
Thu, 29 Nov 2018 07:02:09 GMT

_Version update only_

## 1.7.110
Thu, 29 Nov 2018 00:35:39 GMT

_Version update only_

## 1.7.109
Wed, 28 Nov 2018 19:29:53 GMT

_Version update only_

## 1.7.108
Wed, 28 Nov 2018 02:17:11 GMT

_Version update only_

## 1.7.107
Fri, 16 Nov 2018 21:37:10 GMT

_Version update only_

## 1.7.106
Fri, 16 Nov 2018 00:59:00 GMT

_Version update only_

## 1.7.105
Fri, 09 Nov 2018 23:07:39 GMT

_Version update only_

## 1.7.104
Wed, 07 Nov 2018 21:04:35 GMT

_Version update only_

## 1.7.103
Wed, 07 Nov 2018 17:03:03 GMT

_Version update only_

## 1.7.102
Mon, 05 Nov 2018 17:04:24 GMT

_Version update only_

## 1.7.101
Thu, 01 Nov 2018 21:33:52 GMT

_Version update only_

## 1.7.100
Thu, 01 Nov 2018 19:32:52 GMT

_Version update only_

## 1.7.99
Wed, 31 Oct 2018 21:17:50 GMT

_Version update only_

## 1.7.98
Wed, 31 Oct 2018 17:00:55 GMT

_Version update only_

## 1.7.97
Sat, 27 Oct 2018 03:45:51 GMT

_Version update only_

## 1.7.96
Sat, 27 Oct 2018 02:17:18 GMT

_Version update only_

## 1.7.95
Sat, 27 Oct 2018 00:26:56 GMT

_Version update only_

## 1.7.94
Thu, 25 Oct 2018 23:20:40 GMT

_Version update only_

## 1.7.93
Thu, 25 Oct 2018 08:56:02 GMT

_Version update only_

## 1.7.92
Wed, 24 Oct 2018 16:03:10 GMT

_Version update only_

## 1.7.91
Thu, 18 Oct 2018 05:30:14 GMT

_Version update only_

## 1.7.90
Thu, 18 Oct 2018 01:32:21 GMT

_Version update only_

## 1.7.89
Wed, 17 Oct 2018 21:04:49 GMT

_Version update only_

## 1.7.88
Wed, 17 Oct 2018 14:43:24 GMT

_Version update only_

## 1.7.87
Thu, 11 Oct 2018 23:26:07 GMT

_Version update only_

## 1.7.86
Tue, 09 Oct 2018 06:58:02 GMT

_Version update only_

## 1.7.85
Mon, 08 Oct 2018 16:04:27 GMT

_Version update only_

## 1.7.84
Sun, 07 Oct 2018 06:15:56 GMT

### Patches

- Update documentation

## 1.7.83
Fri, 28 Sep 2018 16:05:35 GMT

_Version update only_

## 1.7.82
Wed, 26 Sep 2018 21:39:40 GMT

_Version update only_

## 1.7.81
Mon, 24 Sep 2018 23:06:40 GMT

_Version update only_

## 1.7.80
Mon, 24 Sep 2018 16:04:28 GMT

_Version update only_

## 1.7.79
Fri, 21 Sep 2018 16:04:42 GMT

_Version update only_

## 1.7.78
Thu, 20 Sep 2018 23:57:21 GMT

_Version update only_

## 1.7.77
Tue, 18 Sep 2018 21:04:55 GMT

_Version update only_

## 1.7.76
Mon, 10 Sep 2018 23:23:01 GMT

_Version update only_

## 1.7.75
Thu, 06 Sep 2018 01:25:26 GMT

### Patches

- Update "repository" field in package.json

## 1.7.74
Tue, 04 Sep 2018 21:34:10 GMT

_Version update only_

## 1.7.73
Mon, 03 Sep 2018 16:04:46 GMT

_Version update only_

## 1.7.72
Thu, 30 Aug 2018 22:47:34 GMT

_Version update only_

## 1.7.71
Thu, 30 Aug 2018 19:23:16 GMT

_Version update only_

## 1.7.70
Thu, 30 Aug 2018 18:45:12 GMT

_Version update only_

## 1.7.69
Thu, 30 Aug 2018 04:42:01 GMT

_Version update only_

## 1.7.68
Thu, 30 Aug 2018 04:24:41 GMT

_Version update only_

## 1.7.67
Wed, 29 Aug 2018 21:43:23 GMT

_Version update only_

## 1.7.66
Wed, 29 Aug 2018 20:34:33 GMT

_Version update only_

## 1.7.65
Wed, 29 Aug 2018 06:36:50 GMT

_Version update only_

## 1.7.64
Thu, 23 Aug 2018 18:18:53 GMT

### Patches

- Republish all packages in web-build-tools to resolve GitHub issue #782

## 1.7.63
Wed, 22 Aug 2018 20:58:58 GMT

_Version update only_

## 1.7.62
Wed, 22 Aug 2018 16:03:25 GMT

_Version update only_

## 1.7.61
Tue, 21 Aug 2018 16:04:38 GMT

_Version update only_

## 1.7.60
Thu, 09 Aug 2018 21:58:02 GMT

_Version update only_

## 1.7.59
Thu, 09 Aug 2018 21:03:22 GMT

_Version update only_

## 1.7.58
Thu, 09 Aug 2018 16:04:24 GMT

_Version update only_

## 1.7.57
Tue, 07 Aug 2018 22:27:31 GMT

_Version update only_

## 1.7.56
Thu, 26 Jul 2018 23:53:43 GMT

_Version update only_

## 1.7.55
Thu, 26 Jul 2018 16:04:17 GMT

_Version update only_

## 1.7.54
Wed, 25 Jul 2018 21:02:57 GMT

_Version update only_

## 1.7.53
Fri, 20 Jul 2018 16:04:52 GMT

_Version update only_

## 1.7.52
Tue, 17 Jul 2018 16:02:52 GMT

_Version update only_

## 1.7.51
Fri, 13 Jul 2018 19:04:50 GMT

_Version update only_

## 1.7.50
Tue, 03 Jul 2018 21:03:31 GMT

_Version update only_

## 1.7.49
Fri, 29 Jun 2018 02:56:51 GMT

_Version update only_

## 1.7.48
Sat, 23 Jun 2018 02:21:20 GMT

_Version update only_

## 1.7.47
Fri, 22 Jun 2018 16:05:15 GMT

_Version update only_

## 1.7.46
Thu, 21 Jun 2018 08:27:29 GMT

_Version update only_

## 1.7.45
Tue, 19 Jun 2018 19:35:11 GMT

_Version update only_

## 1.7.44
Fri, 08 Jun 2018 08:43:52 GMT

_Version update only_

## 1.7.43
Tue, 05 Jun 2018 21:04:43 GMT

### Patches

- Updated getter comment

## 1.7.42
Thu, 31 May 2018 01:39:33 GMT

_Version update only_

## 1.7.41
Tue, 15 May 2018 02:26:45 GMT

_Version update only_

## 1.7.40
Tue, 15 May 2018 00:18:10 GMT

_Version update only_

## 1.7.39
Fri, 11 May 2018 22:43:14 GMT

_Version update only_

## 1.7.38
Fri, 04 May 2018 00:42:38 GMT

_Version update only_

## 1.7.37
Tue, 01 May 2018 22:03:20 GMT

_Version update only_

## 1.7.36
Fri, 27 Apr 2018 03:04:32 GMT

_Version update only_

## 1.7.35
Fri, 20 Apr 2018 16:06:11 GMT

_Version update only_

## 1.7.34
Thu, 19 Apr 2018 21:25:56 GMT

_Version update only_

## 1.7.33
Thu, 19 Apr 2018 17:02:06 GMT

_Version update only_

## 1.7.32
Fri, 06 Apr 2018 16:03:14 GMT

### Patches

- Upgrade types for webpack@~3.11.0 compatibility

## 1.7.31
Tue, 03 Apr 2018 16:05:29 GMT

_Version update only_

## 1.7.30
Mon, 02 Apr 2018 16:05:24 GMT

_Version update only_

## 1.7.29
Tue, 27 Mar 2018 01:34:25 GMT

_Version update only_

## 1.7.28
Mon, 26 Mar 2018 19:12:42 GMT

_Version update only_

## 1.7.27
Sun, 25 Mar 2018 01:26:19 GMT

_Version update only_

## 1.7.26
Fri, 23 Mar 2018 00:34:53 GMT

_Version update only_

## 1.7.25
Thu, 22 Mar 2018 18:34:13 GMT

_Version update only_

## 1.7.24
Tue, 20 Mar 2018 02:44:45 GMT

_Version update only_

## 1.7.23
Sat, 17 Mar 2018 02:54:22 GMT

_Version update only_

## 1.7.22
Thu, 15 Mar 2018 20:00:50 GMT

_Version update only_

## 1.7.21
Thu, 15 Mar 2018 16:05:43 GMT

_Version update only_

## 1.7.20
Tue, 13 Mar 2018 23:11:32 GMT

_Version update only_

## 1.7.19
Mon, 12 Mar 2018 20:36:19 GMT

### Patches

- Locked down some "@types/" dependency versions to avoid upgrade conflicts

## 1.7.18
Tue, 06 Mar 2018 17:04:51 GMT

_Version update only_

## 1.7.17
Fri, 02 Mar 2018 01:13:59 GMT

_Version update only_

## 1.7.16
Tue, 27 Feb 2018 22:05:57 GMT

_Version update only_

## 1.7.15
Wed, 21 Feb 2018 22:04:19 GMT

_Version update only_

## 1.7.14
Wed, 21 Feb 2018 03:13:29 GMT

_Version update only_

## 1.7.13
Sat, 17 Feb 2018 02:53:49 GMT

_Version update only_

## 1.7.12
Fri, 16 Feb 2018 22:05:23 GMT

_Version update only_

## 1.7.11
Fri, 16 Feb 2018 17:05:11 GMT

_Version update only_

## 1.7.10
Wed, 07 Feb 2018 17:05:11 GMT

_Version update only_

## 1.7.9
Fri, 26 Jan 2018 22:05:30 GMT

_Version update only_

## 1.7.8
Fri, 26 Jan 2018 17:53:38 GMT

### Patches

- Force a patch bump in case the previous version was an empty package

## 1.7.7
Fri, 26 Jan 2018 00:36:51 GMT

_Version update only_

## 1.7.6
Tue, 23 Jan 2018 17:05:28 GMT

_Version update only_

## 1.7.5
Thu, 18 Jan 2018 03:23:46 GMT

_Version update only_

## 1.7.4
Thu, 18 Jan 2018 00:48:06 GMT

_Version update only_

## 1.7.3
Wed, 17 Jan 2018 10:49:31 GMT

_Version update only_

## 1.7.2
Fri, 12 Jan 2018 03:35:22 GMT

_Version update only_

## 1.7.1
Thu, 11 Jan 2018 22:31:51 GMT

_Version update only_

## 1.7.0
Wed, 10 Jan 2018 20:40:01 GMT

### Minor changes

- Upgrade to Node 8

## 1.6.13
Sun, 07 Jan 2018 05:12:08 GMT

_Version update only_

## 1.6.12
Fri, 05 Jan 2018 20:26:45 GMT

_Version update only_

## 1.6.11
Fri, 05 Jan 2018 00:48:41 GMT

_Version update only_

## 1.6.10
Fri, 22 Dec 2017 17:04:46 GMT

_Version update only_

## 1.6.9
Tue, 12 Dec 2017 03:33:26 GMT

_Version update only_

## 1.6.8
Thu, 30 Nov 2017 23:59:09 GMT

_Version update only_

## 1.6.7
Thu, 30 Nov 2017 23:12:21 GMT

_Version update only_

## 1.6.6
Wed, 29 Nov 2017 17:05:37 GMT

_Version update only_

## 1.6.5
Tue, 28 Nov 2017 23:43:55 GMT

_Version update only_

## 1.6.4
Mon, 13 Nov 2017 17:04:50 GMT

_Version update only_

## 1.6.3
Mon, 06 Nov 2017 17:04:18 GMT

_Version update only_

## 1.6.2
Thu, 02 Nov 2017 16:05:24 GMT

### Patches

- lock the reference version between web build tools projects

## 1.6.1
Tue, 24 Oct 2017 18:17:12 GMT

_Version update only_

## 1.6.0
Fri, 22 Sep 2017 01:04:02 GMT

### Minor changes

- Upgrade to es6

## 1.5.2
Thu, 21 Sep 2017 20:34:26 GMT

### Patches

- Upgrade webpack to 3.6.0.

## 1.5.1
Thu, 31 Aug 2017 18:41:18 GMT

_Version update only_

## 1.5.0
Wed, 30 Aug 2017 22:08:21 GMT

### Minor changes

- Upgrade to webpack 3.X.

## 1.4.3
Wed, 30 Aug 2017 01:04:34 GMT

_Version update only_

## 1.4.2
Tue, 22 Aug 2017 13:04:22 GMT

_Version update only_

## 1.4.1
Tue, 15 Aug 2017 19:04:14 GMT

### Patches

- Force a patch bump for publishing

## 1.4.0
Tue, 08 Aug 2017 23:10:36 GMT

### Minor changes

- Add "async" configuration option to call loadStyles in async mode.

## 1.3.1
Fri, 21 Jul 2017 01:02:30 GMT

_Version update only_

## 1.3.0
Wed, 28 Jun 2017 22:32:16 GMT

### Minor changes

- Adding `namedExport` option to allow css modules to be exported under a named export (such as "default")

## 1.2.0
Fri, 05 May 2017 22:42:12 GMT

### Minor changes

- Upgrading load-themed-styles to 1.4.0.

## 1.1.0
Fri, 21 Apr 2017 20:55:41 GMT

### Minor changes

- Updating to load-themed-styles version 1.3.0

## 1.0.2
Tue, 28 Feb 2017 02:01:29 GMT

### Patches

- Updating loader-utils to 1.0.2

## 1.0.1
Tue, 07 Feb 2017 14:32:21 GMT

### Patches

- Updating npmignore.

## 1.0.0
Tue, 07 Feb 2017 05:26:57 GMT

### Breaking changes

- Releasing major version.

