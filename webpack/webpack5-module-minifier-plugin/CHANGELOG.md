# Change Log - @rushstack/webpack5-module-minifier-plugin

This log was last generated on Thu, 31 Dec 2026 01:20:09 GMT and should not be manually modified.

## 5.9.9
Thu, 31 Dec 2026 01:20:09 GMT

_Version update only_

## 5.9.8
Wed, 30 Dec 2026 00:16:39 GMT

_Version update only_

## 5.9.7
Mon, 21 Dec 2026 01:01:45 GMT

_Version update only_

## 5.9.6
Tue, 15 Dec 2026 06:04:48 GMT

_Version update only_

## 5.9.5
Wed, 09 Dec 2026 01:19:41 GMT

_Version update only_

## 5.9.4
Fri, 27 Nov 2026 02:53:51 GMT

_Version update only_

## 5.9.3
Fri, 30 Oct 2026 21:34:21 GMT

_Version update only_

## 5.9.2
Fri, 30 Oct 2026 06:31:27 GMT

_Version update only_

## 5.9.1
Thu, 29 Oct 2026 21:44:28 GMT

### Patches

- Ensure runtime-only chunks are submitted for minification instead of being skipped when no ordinary JavaScript modules are present.

## 5.9.0
Tue, 27 Oct 2026 00:20:25 GMT

### Minor changes

- Add an opt-in `inlineShortLicenses` option to inline complete license comments when they are smaller than the companion-file reference banner, and preserve license banners for chunks containing only inlined modules.

## 5.8.32
Tue, 06 Oct 2026 00:04:37 GMT

_Version update only_

## 5.8.31
Mon, 28 Sep 2026 20:08:27 GMT

_Version update only_

## 5.8.30
Tue, 22 Sep 2026 17:35:41 GMT

_Version update only_

## 5.8.29
Mon, 14 Sep 2026 22:42:32 GMT

_Version update only_

## 5.8.28
Sat, 05 Sep 2026 00:15:08 GMT

_Version update only_

## 5.8.27
Fri, 21 Aug 2026 15:16:34 GMT

_Version update only_

## 5.8.26
Thu, 20 Aug 2026 00:16:38 GMT

_Version update only_

## 5.8.25
Fri, 14 Aug 2026 00:18:07 GMT

_Version update only_

## 5.8.24
Tue, 21 Jul 2026 02:53:23 GMT

_Version update only_

## 5.8.23
Fri, 17 Jul 2026 00:16:00 GMT

_Version update only_

## 5.8.22
Thu, 16 Jul 2026 00:16:13 GMT

_Version update only_

## 5.8.21
Sat, 13 Jun 2026 00:16:19 GMT

_Version update only_

## 5.8.20
Mon, 08 Jun 2026 15:15:50 GMT

_Version update only_

## 5.8.19
Mon, 20 Apr 2026 23:31:13 GMT

_Version update only_

## 5.8.18
Mon, 20 Apr 2026 15:15:25 GMT

_Version update only_

## 5.8.17
Sat, 18 Apr 2026 03:47:10 GMT

_Version update only_

## 5.8.16
Sat, 18 Apr 2026 00:15:17 GMT

_Version update only_

## 5.8.15
Fri, 17 Apr 2026 15:14:57 GMT

_Version update only_

## 5.8.14
Fri, 10 Apr 2026 22:46:34 GMT

_Version update only_

## 5.8.13
Thu, 09 Apr 2026 00:15:07 GMT

_Version update only_

## 5.8.12
Sat, 04 Apr 2026 00:14:00 GMT

_Version update only_

## 5.8.11
Thu, 02 Apr 2026 00:14:38 GMT

_Version update only_

## 5.8.10
Wed, 01 Apr 2026 15:13:38 GMT

_Version update only_

## 5.8.9
Tue, 31 Mar 2026 15:14:15 GMT

_Version update only_

## 5.8.8
Tue, 10 Mar 2026 15:13:12 GMT

_Version update only_

## 5.8.7
Mon, 09 Mar 2026 15:14:08 GMT

_Version update only_

## 5.8.6
Wed, 25 Feb 2026 21:39:42 GMT

_Version update only_

## 5.8.5
Wed, 25 Feb 2026 00:34:30 GMT

_Version update only_

## 5.8.4
Tue, 24 Feb 2026 01:13:27 GMT

_Version update only_

## 5.8.3
Mon, 23 Feb 2026 00:42:21 GMT

_Version update only_

## 5.8.2
Fri, 20 Feb 2026 16:14:49 GMT

_Version update only_

## 5.8.1
Fri, 20 Feb 2026 00:15:04 GMT

### Patches

- Add `"node"` condition before `"import"` in the `"exports"` map so that Node.js uses the CJS output (which handles extensionless imports), while bundlers still use ESM via `"import"`. Fixes https://github.com/microsoft/rushstack/issues/5644.

## 5.8.0
Thu, 19 Feb 2026 00:04:53 GMT

### Minor changes

- Normalize package layout. CommonJS is now under `lib-commonjs`, DTS is now under `lib-dts`, and ESM is now under `lib-esm`. Imports to `lib` still work as before, handled by the `"exports"` field in `package.json`.

## 5.7.0
Thu, 12 Feb 2026 23:00:53 GMT

### Minor changes

- Add support for webpack's ECMAScript method shorthand format. The plugin now detects when modules are emitted using method shorthand syntax (without 'function' keyword or arrow syntax) and wraps them appropriately for minification.

## 5.6.14
Sat, 07 Feb 2026 01:13:26 GMT

_Version update only_

## 5.6.13
Wed, 04 Feb 2026 20:42:47 GMT

_Version update only_

## 5.6.12
Wed, 04 Feb 2026 16:13:27 GMT

_Version update only_

## 5.6.11
Fri, 30 Jan 2026 01:16:13 GMT

_Version update only_

## 5.6.10
Thu, 08 Jan 2026 01:12:30 GMT

_Version update only_

## 5.6.9
Wed, 07 Jan 2026 01:12:25 GMT

_Version update only_

## 5.6.8
Mon, 05 Jan 2026 16:12:49 GMT

_Version update only_

## 5.6.7
Sat, 06 Dec 2025 01:12:28 GMT

_Version update only_

## 5.6.6
Fri, 21 Nov 2025 16:13:56 GMT

_Version update only_

## 5.6.5
Wed, 12 Nov 2025 01:12:56 GMT

_Version update only_

## 5.6.4
Tue, 04 Nov 2025 08:15:15 GMT

_Version update only_

## 5.6.3
Fri, 24 Oct 2025 00:13:38 GMT

_Version update only_

## 5.6.2
Wed, 22 Oct 2025 00:57:54 GMT

_Version update only_

## 5.6.1
Wed, 08 Oct 2025 00:13:29 GMT

_Version update only_

## 5.6.0
Fri, 03 Oct 2025 20:10:00 GMT

### Minor changes

- Normalize import of builtin modules to use the `node:` protocol.

## 5.5.114
Tue, 30 Sep 2025 23:57:45 GMT

_Version update only_

## 5.5.113
Tue, 30 Sep 2025 20:33:51 GMT

_Version update only_

## 5.5.112
Fri, 12 Sep 2025 15:13:07 GMT

_Version update only_

## 5.5.111
Thu, 11 Sep 2025 00:22:31 GMT

_Version update only_

## 5.5.110
Tue, 19 Aug 2025 20:45:02 GMT

_Version update only_

## 5.5.109
Fri, 01 Aug 2025 00:12:49 GMT

_Version update only_

## 5.5.108
Wed, 23 Jul 2025 20:55:57 GMT

_Version update only_

## 5.5.107
Sat, 21 Jun 2025 00:13:15 GMT

_Version update only_

## 5.5.106
Tue, 13 May 2025 02:09:20 GMT

_Version update only_

## 5.5.105
Thu, 01 May 2025 15:11:33 GMT

_Version update only_

## 5.5.104
Thu, 01 May 2025 00:11:12 GMT

_Version update only_

## 5.5.103
Fri, 25 Apr 2025 00:11:32 GMT

_Version update only_

## 5.5.102
Mon, 21 Apr 2025 22:24:25 GMT

_Version update only_

## 5.5.101
Thu, 17 Apr 2025 00:11:21 GMT

_Version update only_

## 5.5.100
Tue, 15 Apr 2025 15:11:58 GMT

_Version update only_

## 5.5.99
Wed, 09 Apr 2025 00:11:03 GMT

_Version update only_

## 5.5.98
Fri, 04 Apr 2025 18:34:35 GMT

_Version update only_

## 5.5.97
Tue, 25 Mar 2025 15:11:16 GMT

_Version update only_

## 5.5.96
Wed, 12 Mar 2025 22:41:36 GMT

_Version update only_

## 5.5.95
Wed, 12 Mar 2025 00:11:32 GMT

_Version update only_

## 5.5.94
Tue, 11 Mar 2025 02:12:34 GMT

_Version update only_

## 5.5.93
Tue, 11 Mar 2025 00:11:25 GMT

_Version update only_

## 5.5.92
Sat, 01 Mar 2025 05:00:09 GMT

_Version update only_

## 5.5.91
Thu, 27 Feb 2025 01:10:39 GMT

_Version update only_

## 5.5.90
Wed, 26 Feb 2025 16:11:12 GMT

_Version update only_

## 5.5.89
Sat, 22 Feb 2025 01:11:12 GMT

_Version update only_

## 5.5.88
Wed, 19 Feb 2025 18:53:48 GMT

_Version update only_

## 5.5.87
Wed, 12 Feb 2025 01:10:52 GMT

_Version update only_

## 5.5.86
Thu, 30 Jan 2025 16:10:36 GMT

_Version update only_

## 5.5.85
Thu, 30 Jan 2025 01:11:42 GMT

_Version update only_

## 5.5.84
Wed, 22 Jan 2025 03:03:48 GMT

_Version update only_

## 5.5.83
Thu, 09 Jan 2025 01:10:10 GMT

_Version update only_

## 5.5.82
Tue, 07 Jan 2025 22:17:32 GMT

_Version update only_

## 5.5.81
Sat, 14 Dec 2024 01:11:07 GMT

_Version update only_

## 5.5.80
Mon, 09 Dec 2024 20:31:43 GMT

_Version update only_

## 5.5.79
Tue, 03 Dec 2024 16:11:08 GMT

_Version update only_

## 5.5.78
Sat, 23 Nov 2024 01:18:55 GMT

_Version update only_

## 5.5.77
Fri, 22 Nov 2024 01:10:43 GMT

_Version update only_

## 5.5.76
Thu, 24 Oct 2024 00:15:48 GMT

_Version update only_

## 5.5.75
Mon, 21 Oct 2024 18:50:10 GMT

_Version update only_

## 5.5.74
Thu, 17 Oct 2024 08:35:06 GMT

_Version update only_

## 5.5.73
Tue, 15 Oct 2024 00:12:32 GMT

_Version update only_

## 5.5.72
Wed, 02 Oct 2024 00:11:19 GMT

### Patches

- Ensure compatibility with webpack 5.95.0

## 5.5.71
Tue, 01 Oct 2024 00:11:28 GMT

_Version update only_

## 5.5.70
Mon, 30 Sep 2024 15:12:19 GMT

_Version update only_

## 5.5.69
Fri, 13 Sep 2024 00:11:43 GMT

_Version update only_

## 5.5.68
Tue, 10 Sep 2024 20:08:11 GMT

_Version update only_

## 5.5.67
Wed, 21 Aug 2024 05:43:04 GMT

_Version update only_

## 5.5.66
Mon, 12 Aug 2024 22:16:04 GMT

_Version update only_

## 5.5.65
Fri, 02 Aug 2024 17:26:42 GMT

_Version update only_

## 5.5.64
Sat, 27 Jul 2024 00:10:27 GMT

### Patches

- Include CHANGELOG.md in published releases again

## 5.5.63
Wed, 24 Jul 2024 00:12:14 GMT

_Version update only_

## 5.5.62
Wed, 17 Jul 2024 06:55:10 GMT

_Version update only_

## 5.5.61
Wed, 17 Jul 2024 00:11:19 GMT

_Version update only_

## 5.5.60
Tue, 16 Jul 2024 00:36:22 GMT

_Version update only_

## 5.5.59
Thu, 27 Jun 2024 21:01:36 GMT

_Version update only_

## 5.5.58
Mon, 03 Jun 2024 23:43:15 GMT

_Version update only_

## 5.5.57
Thu, 30 May 2024 00:13:05 GMT

_Version update only_

## 5.5.56
Wed, 29 May 2024 02:03:51 GMT

_Version update only_

## 5.5.55
Wed, 29 May 2024 00:10:52 GMT

_Version update only_

## 5.5.54
Tue, 28 May 2024 15:10:09 GMT

_Version update only_

## 5.5.53
Tue, 28 May 2024 00:09:47 GMT

_Version update only_

## 5.5.52
Sat, 25 May 2024 04:54:08 GMT

_Version update only_

## 5.5.51
Fri, 24 May 2024 00:15:08 GMT

_Version update only_

## 5.5.50
Thu, 23 May 2024 02:26:56 GMT

_Version update only_

## 5.5.49
Thu, 16 May 2024 15:10:22 GMT

_Version update only_

## 5.5.48
Wed, 15 May 2024 23:42:58 GMT

_Version update only_

## 5.5.47
Wed, 15 May 2024 06:04:17 GMT

_Version update only_

## 5.5.46
Fri, 10 May 2024 05:33:34 GMT

_Version update only_

## 5.5.45
Wed, 08 May 2024 22:23:51 GMT

_Version update only_

## 5.5.44
Mon, 06 May 2024 15:11:04 GMT

_Version update only_

## 5.5.43
Fri, 12 Apr 2024 00:12:46 GMT

### Patches

- Fixes bug where maps would only map back to minification chunk code

## 5.5.42
Wed, 10 Apr 2024 15:10:09 GMT

_Version update only_

## 5.5.41
Thu, 28 Mar 2024 22:42:24 GMT

_Version update only_

## 5.5.40
Tue, 19 Mar 2024 15:10:18 GMT

_Version update only_

## 5.5.39
Sat, 16 Mar 2024 00:11:37 GMT

_Version update only_

## 5.5.38
Fri, 15 Mar 2024 00:12:40 GMT

_Version update only_

## 5.5.37
Tue, 05 Mar 2024 01:19:24 GMT

_Version update only_

## 5.5.36
Sun, 03 Mar 2024 20:58:13 GMT

_Version update only_

## 5.5.35
Sat, 02 Mar 2024 02:22:24 GMT

_Version update only_

## 5.5.34
Fri, 01 Mar 2024 01:10:08 GMT

_Version update only_

## 5.5.33
Thu, 29 Feb 2024 07:11:46 GMT

_Version update only_

## 5.5.32
Wed, 28 Feb 2024 16:09:27 GMT

_Version update only_

## 5.5.31
Sat, 24 Feb 2024 23:02:51 GMT

_Version update only_

## 5.5.30
Thu, 22 Feb 2024 01:36:09 GMT

_Version update only_

## 5.5.29
Wed, 21 Feb 2024 21:45:28 GMT

_Version update only_

## 5.5.28
Wed, 21 Feb 2024 08:55:47 GMT

_Version update only_

## 5.5.27
Tue, 20 Feb 2024 21:45:10 GMT

_Version update only_

## 5.5.26
Tue, 20 Feb 2024 16:10:53 GMT

_Version update only_

## 5.5.25
Mon, 19 Feb 2024 21:54:27 GMT

_Version update only_

## 5.5.24
Sat, 17 Feb 2024 06:24:35 GMT

_Version update only_

## 5.5.23
Thu, 08 Feb 2024 01:09:21 GMT

_Version update only_

## 5.5.22
Wed, 07 Feb 2024 01:11:18 GMT

_Version update only_

## 5.5.21
Mon, 05 Feb 2024 23:46:52 GMT

_Version update only_

## 5.5.20
Thu, 25 Jan 2024 01:09:30 GMT

_Version update only_

## 5.5.19
Tue, 23 Jan 2024 20:12:58 GMT

_Version update only_

## 5.5.18
Tue, 23 Jan 2024 16:15:06 GMT

_Version update only_

## 5.5.17
Tue, 16 Jan 2024 18:30:11 GMT

### Patches

- Upgrade build dependencies

## 5.5.16
Wed, 03 Jan 2024 00:31:18 GMT

_Version update only_

## 5.5.15
Wed, 20 Dec 2023 01:09:46 GMT

_Version update only_

## 5.5.14
Thu, 07 Dec 2023 03:44:13 GMT

_Version update only_

## 5.5.13
Tue, 05 Dec 2023 01:10:16 GMT

_Version update only_

## 5.5.12
Fri, 10 Nov 2023 18:02:04 GMT

_Version update only_

## 5.5.11
Wed, 01 Nov 2023 23:11:36 GMT

### Patches

- Fix line endings in published package.

## 5.5.10
Mon, 30 Oct 2023 23:36:37 GMT

_Version update only_

## 5.5.9
Sun, 01 Oct 2023 02:56:30 GMT

_Version update only_

## 5.5.8
Sat, 30 Sep 2023 00:20:51 GMT

_Version update only_

## 5.5.7
Thu, 28 Sep 2023 20:53:17 GMT

_Version update only_

## 5.5.6
Wed, 27 Sep 2023 00:21:39 GMT

_Version update only_

## 5.5.5
Tue, 26 Sep 2023 21:02:30 GMT

_Version update only_

## 5.5.4
Tue, 26 Sep 2023 09:30:33 GMT

### Patches

- Update type-only imports to include the type modifier.

## 5.5.3
Mon, 25 Sep 2023 23:38:28 GMT

_Version update only_

## 5.5.2
Fri, 22 Sep 2023 00:05:51 GMT

_Version update only_

## 5.5.1
Tue, 19 Sep 2023 15:21:52 GMT

_Version update only_

## 5.5.0
Fri, 15 Sep 2023 00:36:58 GMT

### Minor changes

- Update @types/node from 14 to 18

## 5.4.34
Tue, 08 Aug 2023 07:10:40 GMT

_Version update only_

## 5.4.33
Mon, 31 Jul 2023 15:19:06 GMT

_Version update only_

## 5.4.32
Sat, 29 Jul 2023 00:22:51 GMT

_Version update only_

## 5.4.31
Thu, 20 Jul 2023 20:47:28 GMT

_Version update only_

## 5.4.30
Wed, 19 Jul 2023 00:20:31 GMT

### Patches

- Fix calculation of rendered module positions to properly reflect character codes, not raw bytes.

## 5.4.29
Fri, 14 Jul 2023 15:20:45 GMT

_Version update only_

## 5.4.28
Thu, 13 Jul 2023 00:22:37 GMT

_Version update only_

## 5.4.27
Wed, 12 Jul 2023 15:20:40 GMT

_Version update only_

## 5.4.26
Wed, 12 Jul 2023 00:23:30 GMT

_Version update only_

## 5.4.25
Fri, 07 Jul 2023 00:19:33 GMT

_Version update only_

## 5.4.24
Thu, 06 Jul 2023 00:16:20 GMT

_Version update only_

## 5.4.23
Tue, 04 Jul 2023 00:18:47 GMT

_Version update only_

## 5.4.22
Mon, 19 Jun 2023 22:40:21 GMT

_Version update only_

## 5.4.21
Thu, 15 Jun 2023 00:21:02 GMT

_Version update only_

## 5.4.20
Wed, 14 Jun 2023 00:19:42 GMT

_Version update only_

## 5.4.19
Tue, 13 Jun 2023 15:17:20 GMT

_Version update only_

## 5.4.18
Tue, 13 Jun 2023 01:49:01 GMT

### Patches

- Bump webpack to v5.82.1

## 5.4.17
Fri, 09 Jun 2023 18:05:35 GMT

_Version update only_

## 5.4.16
Fri, 09 Jun 2023 15:23:15 GMT

_Version update only_

## 5.4.15
Fri, 09 Jun 2023 00:19:49 GMT

_Version update only_

## 5.4.14
Thu, 08 Jun 2023 15:21:17 GMT

_Version update only_

## 5.4.13
Thu, 08 Jun 2023 00:20:03 GMT

_Version update only_

## 5.4.12
Wed, 07 Jun 2023 22:45:17 GMT

_Version update only_

## 5.4.11
Tue, 06 Jun 2023 02:52:51 GMT

_Version update only_

## 5.4.10
Mon, 05 Jun 2023 21:45:21 GMT

_Version update only_

## 5.4.9
Fri, 02 Jun 2023 02:01:13 GMT

_Version update only_

## 5.4.8
Mon, 29 May 2023 15:21:15 GMT

_Version update only_

## 5.4.7
Mon, 22 May 2023 06:34:33 GMT

_Version update only_

## 5.4.6
Fri, 12 May 2023 00:23:05 GMT

_Version update only_

## 5.4.5
Thu, 04 May 2023 15:17:38 GMT

_Version update only_

## 5.4.4
Thu, 04 May 2023 00:20:29 GMT

_Version update only_

## 5.4.3
Mon, 01 May 2023 15:23:20 GMT

_Version update only_

## 5.4.2
Sat, 29 Apr 2023 00:23:03 GMT

_Version update only_

## 5.4.1
Thu, 27 Apr 2023 17:18:43 GMT

_Version update only_

## 5.4.0
Wed, 26 Apr 2023 00:22:30 GMT

### Minor changes

- Emit metadata about character position of rendered modules.

## 5.3.6
Thu, 20 Apr 2023 15:16:55 GMT

### Patches

- Update webpack to v5.80.0

## 5.3.5
Fri, 07 Apr 2023 22:19:21 GMT

### Patches

- Bump webpack to 5.78.0

## 5.3.4
Tue, 04 Apr 2023 22:36:28 GMT

_Version update only_

## 5.3.3
Sat, 18 Mar 2023 00:20:56 GMT

_Version update only_

## 5.3.2
Fri, 10 Feb 2023 01:18:51 GMT

_Version update only_

## 5.3.1
Sun, 05 Feb 2023 03:02:02 GMT

### Patches

- Change the peer dependency selector on `@types/node` to a wildcard (`*`).

## 5.3.0
Wed, 01 Feb 2023 02:16:34 GMT

### Minor changes

- Bump @types/node peerDependency to ^14.18.36.

## 5.2.0
Mon, 30 Jan 2023 16:22:30 GMT

### Minor changes

- Move the @types/node dependency to an optional peerDependency.

## 5.1.49
Mon, 30 Jan 2023 00:55:44 GMT

_Version update only_

## 5.1.48
Sat, 28 Jan 2023 01:22:02 GMT

_Version update only_

## 5.1.47
Thu, 26 Jan 2023 02:55:10 GMT

### Patches

- Upgrade to webpack 5.75.0

## 5.1.46
Wed, 25 Jan 2023 07:26:55 GMT

_Version update only_

## 5.1.45
Wed, 18 Jan 2023 22:44:12 GMT

_Version update only_

## 5.1.44
Tue, 20 Dec 2022 01:18:22 GMT

### Patches

- Fix a formatting issue in the LICENSE file.

## 5.1.43
Thu, 15 Dec 2022 01:18:56 GMT

### Patches

- Make @types/estree a dependency instead of devDependency

## 5.1.42
Fri, 09 Dec 2022 16:18:28 GMT

_Version update only_

## 5.1.41
Tue, 29 Nov 2022 01:16:49 GMT

_Version update only_

## 5.1.40
Tue, 08 Nov 2022 01:20:56 GMT

_Version update only_

## 5.1.39
Wed, 26 Oct 2022 00:16:16 GMT

_Version update only_

## 5.1.38
Mon, 17 Oct 2022 22:14:21 GMT

_Version update only_

## 5.1.37
Mon, 17 Oct 2022 15:16:00 GMT

_Version update only_

## 5.1.36
Fri, 14 Oct 2022 15:26:32 GMT

_Version update only_

## 5.1.35
Thu, 13 Oct 2022 00:20:15 GMT

_Version update only_

## 5.1.34
Tue, 11 Oct 2022 23:49:12 GMT

_Version update only_

## 5.1.33
Mon, 10 Oct 2022 15:23:44 GMT

_Version update only_

## 5.1.32
Thu, 29 Sep 2022 07:13:06 GMT

_Version update only_

## 5.1.31
Tue, 27 Sep 2022 22:17:20 GMT

_Version update only_

## 5.1.30
Wed, 21 Sep 2022 20:21:10 GMT

_Version update only_

## 5.1.29
Thu, 15 Sep 2022 00:18:52 GMT

_Version update only_

## 5.1.28
Tue, 13 Sep 2022 00:16:55 GMT

_Version update only_

## 5.1.27
Mon, 12 Sep 2022 22:27:48 GMT

_Version update only_

## 5.1.26
Fri, 02 Sep 2022 17:48:43 GMT

_Version update only_

## 5.1.25
Wed, 31 Aug 2022 01:45:06 GMT

_Version update only_

## 5.1.24
Wed, 31 Aug 2022 00:42:46 GMT

_Version update only_

## 5.1.23
Wed, 24 Aug 2022 03:01:22 GMT

_Version update only_

## 5.1.22
Wed, 24 Aug 2022 00:14:38 GMT

_Version update only_

## 5.1.21
Fri, 19 Aug 2022 00:17:20 GMT

_Version update only_

## 5.1.20
Wed, 10 Aug 2022 09:52:12 GMT

_Version update only_

## 5.1.19
Wed, 10 Aug 2022 08:12:16 GMT

_Version update only_

## 5.1.18
Wed, 03 Aug 2022 18:40:35 GMT

_Version update only_

## 5.1.17
Mon, 01 Aug 2022 02:45:32 GMT

_Version update only_

## 5.1.16
Thu, 28 Jul 2022 00:18:19 GMT

### Patches

- Fix typings reference.

## 5.1.15
Thu, 21 Jul 2022 23:30:27 GMT

_Version update only_

## 5.1.14
Thu, 21 Jul 2022 00:16:14 GMT

_Version update only_

## 5.1.13
Wed, 13 Jul 2022 21:31:13 GMT

_Version update only_

## 5.1.12
Fri, 08 Jul 2022 15:17:47 GMT

_Version update only_

## 5.1.11
Mon, 04 Jul 2022 15:15:13 GMT

_Version update only_

## 5.1.10
Thu, 30 Jun 2022 04:48:54 GMT

_Version update only_

## 5.1.9
Tue, 28 Jun 2022 22:47:14 GMT

_Version update only_

## 5.1.8
Tue, 28 Jun 2022 00:23:32 GMT

_Version update only_

## 5.1.7
Mon, 27 Jun 2022 18:43:09 GMT

_Version update only_

## 5.1.6
Sat, 25 Jun 2022 21:00:40 GMT

_Version update only_

## 5.1.5
Sat, 25 Jun 2022 01:54:29 GMT

_Version update only_

## 5.1.4
Fri, 24 Jun 2022 07:16:47 GMT

_Version update only_

## 5.1.3
Thu, 23 Jun 2022 22:14:24 GMT

_Version update only_

## 5.1.2
Tue, 21 Jun 2022 20:27:19 GMT

### Patches

- Update readme.

## 5.1.1
Tue, 07 Jun 2022 09:37:05 GMT

_Version update only_

## 5.1.0
Thu, 02 Jun 2022 15:13:07 GMT

### Minor changes

- Initial implementation of @rushstack/webpack5-module-minifier-plugin. Supports externals, inline modules, concatenation, and recording of minified module sizes.

