# Change Log - @rushstack/module-minifier

This log was last generated on Thu, 31 Dec 2026 01:20:09 GMT and should not be manually modified.

## 0.9.41
Thu, 31 Dec 2026 01:20:09 GMT

_Version update only_

## 0.9.40
Wed, 30 Dec 2026 00:16:39 GMT

_Version update only_

## 0.9.39
Mon, 21 Dec 2026 01:01:45 GMT

_Version update only_

## 0.9.38
Tue, 15 Dec 2026 06:04:48 GMT

_Version update only_

## 0.9.37
Wed, 09 Dec 2026 01:19:41 GMT

_Version update only_

## 0.9.36
Fri, 27 Nov 2026 02:53:51 GMT

_Version update only_

## 0.9.35
Fri, 30 Oct 2026 21:34:21 GMT

_Version update only_

## 0.9.34
Fri, 30 Oct 2026 06:31:27 GMT

### Patches

- Upgrade serialize-javascript to ~7.1.3 to include the fix for GHSA-m5mm-p8h7-m29v.

## 0.9.33
Tue, 27 Oct 2026 00:20:25 GMT

_Version update only_

## 0.9.32
Tue, 06 Oct 2026 00:04:37 GMT

_Version update only_

## 0.9.31
Mon, 28 Sep 2026 20:08:27 GMT

_Version update only_

## 0.9.30
Tue, 22 Sep 2026 17:35:41 GMT

_Version update only_

## 0.9.29
Mon, 14 Sep 2026 22:42:32 GMT

_Version update only_

## 0.9.28
Sat, 05 Sep 2026 00:15:08 GMT

_Version update only_

## 0.9.27
Fri, 21 Aug 2026 15:16:34 GMT

_Version update only_

## 0.9.26
Thu, 20 Aug 2026 00:16:38 GMT

### Patches

- Compile package output for ES2022.
- Remove the Node.js 18 Web Crypto polyfill.

## 0.9.25
Fri, 14 Aug 2026 00:18:07 GMT

_Version update only_

## 0.9.24
Tue, 21 Jul 2026 02:53:23 GMT

_Version update only_

## 0.9.23
Fri, 17 Jul 2026 00:16:00 GMT

_Version update only_

## 0.9.22
Thu, 16 Jul 2026 00:16:13 GMT

_Version update only_

## 0.9.21
Sat, 13 Jun 2026 00:16:19 GMT

_Version update only_

## 0.9.20
Mon, 08 Jun 2026 15:15:50 GMT

_Version update only_

## 0.9.19
Mon, 20 Apr 2026 23:31:13 GMT

_Version update only_

## 0.9.18
Mon, 20 Apr 2026 15:15:24 GMT

_Version update only_

## 0.9.17
Sat, 18 Apr 2026 03:47:10 GMT

_Version update only_

## 0.9.16
Sat, 18 Apr 2026 00:15:17 GMT

_Version update only_

## 0.9.15
Fri, 17 Apr 2026 15:14:57 GMT

_Version update only_

## 0.9.14
Fri, 10 Apr 2026 22:46:34 GMT

_Version update only_

## 0.9.13
Thu, 09 Apr 2026 00:15:07 GMT

_Version update only_

## 0.9.12
Sat, 04 Apr 2026 00:14:00 GMT

_Version update only_

## 0.9.11
Thu, 02 Apr 2026 00:14:38 GMT

### Patches

- Bump serialize-javascript 7.0.5 to address CVE GHSA-qj8w-gfj5-8c6v

## 0.9.10
Wed, 01 Apr 2026 15:13:38 GMT

_Version update only_

## 0.9.9
Tue, 31 Mar 2026 15:14:15 GMT

_Version update only_

## 0.9.8
Tue, 10 Mar 2026 15:13:12 GMT

### Patches

- Bump `serialize-javascript` to partially mitigate CVE-2020-7660.

## 0.9.7
Mon, 09 Mar 2026 15:14:08 GMT

_Version update only_

## 0.9.6
Wed, 25 Feb 2026 21:39:42 GMT

_Version update only_

## 0.9.5
Wed, 25 Feb 2026 00:34:30 GMT

_Version update only_

## 0.9.4
Tue, 24 Feb 2026 01:13:27 GMT

_Version update only_

## 0.9.3
Mon, 23 Feb 2026 00:42:21 GMT

_Version update only_

## 0.9.2
Fri, 20 Feb 2026 16:14:49 GMT

_Version update only_

## 0.9.1
Fri, 20 Feb 2026 00:15:04 GMT

### Patches

- Add `"node"` condition before `"import"` in the `"exports"` map so that Node.js uses the CJS output (which handles extensionless imports), while bundlers still use ESM via `"import"`. Fixes https://github.com/microsoft/rushstack/issues/5644.

## 0.9.0
Thu, 19 Feb 2026 00:04:53 GMT

### Minor changes

- Normalize package layout. CommonJS is now under `lib-commonjs`, DTS is now under `lib-dts`, and ESM is now under `lib-esm`. Imports to `lib` still work as before, handled by the `"exports"` field in `package.json`.

## 0.8.14
Sat, 07 Feb 2026 01:13:26 GMT

_Version update only_

## 0.8.13
Wed, 04 Feb 2026 20:42:47 GMT

_Version update only_

## 0.8.12
Wed, 04 Feb 2026 16:13:27 GMT

_Version update only_

## 0.8.11
Fri, 30 Jan 2026 01:16:13 GMT

_Version update only_

## 0.8.10
Thu, 08 Jan 2026 01:12:30 GMT

_Version update only_

## 0.8.9
Wed, 07 Jan 2026 01:12:25 GMT

_Version update only_

## 0.8.8
Mon, 05 Jan 2026 16:12:49 GMT

_Version update only_

## 0.8.7
Sat, 06 Dec 2025 01:12:28 GMT

_Version update only_

## 0.8.6
Fri, 21 Nov 2025 16:13:56 GMT

_Version update only_

## 0.8.5
Wed, 12 Nov 2025 01:12:56 GMT

_Version update only_

## 0.8.4
Tue, 04 Nov 2025 08:15:15 GMT

_Version update only_

## 0.8.3
Fri, 24 Oct 2025 00:13:38 GMT

_Version update only_

## 0.8.2
Wed, 22 Oct 2025 00:57:54 GMT

_Version update only_

## 0.8.1
Wed, 08 Oct 2025 00:13:29 GMT

_Version update only_

## 0.8.0
Fri, 03 Oct 2025 20:09:59 GMT

### Minor changes

- Normalize import of builtin modules to use the `node:` protocol.

## 0.7.30
Tue, 30 Sep 2025 23:57:45 GMT

_Version update only_

## 0.7.29
Tue, 30 Sep 2025 20:33:51 GMT

_Version update only_

## 0.7.28
Fri, 12 Sep 2025 15:13:07 GMT

_Version update only_

## 0.7.27
Thu, 11 Sep 2025 00:22:31 GMT

_Version update only_

## 0.7.26
Tue, 19 Aug 2025 20:45:02 GMT

_Version update only_

## 0.7.25
Fri, 01 Aug 2025 00:12:49 GMT

_Version update only_

## 0.7.24
Wed, 23 Jul 2025 20:55:57 GMT

_Version update only_

## 0.7.23
Sat, 21 Jun 2025 00:13:15 GMT

_Version update only_

## 0.7.22
Tue, 13 May 2025 02:09:20 GMT

_Version update only_

## 0.7.21
Thu, 01 May 2025 15:11:33 GMT

_Version update only_

## 0.7.20
Thu, 01 May 2025 00:11:12 GMT

_Version update only_

## 0.7.19
Fri, 25 Apr 2025 00:11:32 GMT

_Version update only_

## 0.7.18
Mon, 21 Apr 2025 22:24:25 GMT

_Version update only_

## 0.7.17
Thu, 17 Apr 2025 00:11:21 GMT

_Version update only_

## 0.7.16
Tue, 15 Apr 2025 15:11:58 GMT

_Version update only_

## 0.7.15
Wed, 09 Apr 2025 00:11:03 GMT

_Version update only_

## 0.7.14
Fri, 04 Apr 2025 18:34:35 GMT

_Version update only_

## 0.7.13
Tue, 25 Mar 2025 15:11:16 GMT

_Version update only_

## 0.7.12
Wed, 12 Mar 2025 22:41:36 GMT

_Version update only_

## 0.7.11
Wed, 12 Mar 2025 00:11:32 GMT

_Version update only_

## 0.7.10
Tue, 11 Mar 2025 02:12:34 GMT

_Version update only_

## 0.7.9
Tue, 11 Mar 2025 00:11:25 GMT

_Version update only_

## 0.7.8
Sat, 01 Mar 2025 05:00:09 GMT

_Version update only_

## 0.7.7
Thu, 27 Feb 2025 01:10:39 GMT

_Version update only_

## 0.7.6
Wed, 26 Feb 2025 16:11:12 GMT

_Version update only_

## 0.7.5
Sat, 22 Feb 2025 01:11:12 GMT

_Version update only_

## 0.7.4
Wed, 19 Feb 2025 18:53:48 GMT

_Version update only_

## 0.7.3
Wed, 12 Feb 2025 01:10:52 GMT

### Patches

- Bump the `serialize-javascript` dependency.

## 0.7.2
Thu, 30 Jan 2025 16:10:36 GMT

### Patches

- Prefer `os.availableParallelism()` to `os.cpus().length`.

## 0.7.1
Thu, 30 Jan 2025 01:11:42 GMT

_Version update only_

## 0.7.0
Wed, 22 Jan 2025 03:03:47 GMT

### Minor changes

- Add a `workerResourceLimits` option to the `WorkerPoolMinifier` constructor to control the available resources to the workers.

## 0.6.36
Thu, 09 Jan 2025 01:10:10 GMT

_Version update only_

## 0.6.35
Tue, 07 Jan 2025 22:17:32 GMT

_Version update only_

## 0.6.34
Sat, 14 Dec 2024 01:11:07 GMT

_Version update only_

## 0.6.33
Mon, 09 Dec 2024 20:31:43 GMT

_Version update only_

## 0.6.32
Tue, 03 Dec 2024 16:11:08 GMT

_Version update only_

## 0.6.31
Sat, 23 Nov 2024 01:18:55 GMT

_Version update only_

## 0.6.30
Fri, 22 Nov 2024 01:10:43 GMT

_Version update only_

## 0.6.29
Thu, 24 Oct 2024 00:15:48 GMT

_Version update only_

## 0.6.28
Mon, 21 Oct 2024 18:50:10 GMT

_Version update only_

## 0.6.27
Thu, 17 Oct 2024 08:35:06 GMT

_Version update only_

## 0.6.26
Tue, 15 Oct 2024 00:12:31 GMT

_Version update only_

## 0.6.25
Wed, 02 Oct 2024 00:11:19 GMT

_Version update only_

## 0.6.24
Tue, 01 Oct 2024 00:11:28 GMT

_Version update only_

## 0.6.23
Mon, 30 Sep 2024 15:12:19 GMT

_Version update only_

## 0.6.22
Fri, 13 Sep 2024 00:11:43 GMT

_Version update only_

## 0.6.21
Tue, 10 Sep 2024 20:08:11 GMT

_Version update only_

## 0.6.20
Wed, 21 Aug 2024 05:43:04 GMT

_Version update only_

## 0.6.19
Mon, 12 Aug 2024 22:16:04 GMT

_Version update only_

## 0.6.18
Fri, 02 Aug 2024 17:26:42 GMT

_Version update only_

## 0.6.17
Sat, 27 Jul 2024 00:10:27 GMT

### Patches

- Include CHANGELOG.md in published releases again

## 0.6.16
Wed, 24 Jul 2024 00:12:14 GMT

_Version update only_

## 0.6.15
Wed, 17 Jul 2024 06:55:10 GMT

_Version update only_

## 0.6.14
Wed, 17 Jul 2024 00:11:19 GMT

_Version update only_

## 0.6.13
Tue, 16 Jul 2024 00:36:22 GMT

_Version update only_

## 0.6.12
Thu, 27 Jun 2024 21:01:36 GMT

_Version update only_

## 0.6.11
Mon, 03 Jun 2024 23:43:15 GMT

_Version update only_

## 0.6.10
Thu, 30 May 2024 00:13:05 GMT

_Version update only_

## 0.6.9
Wed, 29 May 2024 02:03:51 GMT

_Version update only_

## 0.6.8
Wed, 29 May 2024 00:10:52 GMT

_Version update only_

## 0.6.7
Tue, 28 May 2024 15:10:09 GMT

_Version update only_

## 0.6.6
Tue, 28 May 2024 00:09:47 GMT

_Version update only_

## 0.6.5
Sat, 25 May 2024 04:54:07 GMT

_Version update only_

## 0.6.4
Fri, 24 May 2024 00:15:09 GMT

_Version update only_

## 0.6.3
Thu, 23 May 2024 02:26:56 GMT

_Version update only_

## 0.6.2
Thu, 16 May 2024 15:10:22 GMT

_Version update only_

## 0.6.1
Wed, 15 May 2024 23:42:58 GMT

_Version update only_

## 0.6.0
Wed, 15 May 2024 06:04:17 GMT

### Minor changes

- Rename `IMinifierConnection.disconnect` to `IMinifierConnection.disconnectAsync` and `IModuleMinifier.connect` to `IModuleMinifier.connectAsync`. The old functions are marked as `@deprecated`.

## 0.5.4
Fri, 10 May 2024 05:33:34 GMT

_Version update only_

## 0.5.3
Wed, 08 May 2024 22:23:51 GMT

_Version update only_

## 0.5.2
Mon, 06 May 2024 15:11:04 GMT

_Version update only_

## 0.5.1
Wed, 10 Apr 2024 15:10:09 GMT

_Version update only_

## 0.5.0
Thu, 28 Mar 2024 22:42:23 GMT

### Minor changes

- Gracefully exit minifier worker instead of using `process.exit(0)`.

## 0.4.40
Tue, 19 Mar 2024 15:10:18 GMT

_Version update only_

## 0.4.39
Sat, 16 Mar 2024 00:11:37 GMT

### Patches

- Fix an issue where the assets listed in sourcemaps were incomplete or missing.

## 0.4.38
Fri, 15 Mar 2024 00:12:40 GMT

_Version update only_

## 0.4.37
Tue, 05 Mar 2024 01:19:24 GMT

_Version update only_

## 0.4.36
Sun, 03 Mar 2024 20:58:13 GMT

_Version update only_

## 0.4.35
Sat, 02 Mar 2024 02:22:24 GMT

_Version update only_

## 0.4.34
Fri, 01 Mar 2024 01:10:08 GMT

_Version update only_

## 0.4.33
Thu, 29 Feb 2024 07:11:46 GMT

_Version update only_

## 0.4.32
Wed, 28 Feb 2024 16:09:27 GMT

_Version update only_

## 0.4.31
Sat, 24 Feb 2024 23:02:51 GMT

_Version update only_

## 0.4.30
Thu, 22 Feb 2024 01:36:09 GMT

_Version update only_

## 0.4.29
Wed, 21 Feb 2024 21:45:28 GMT

_Version update only_

## 0.4.28
Wed, 21 Feb 2024 08:55:47 GMT

_Version update only_

## 0.4.27
Tue, 20 Feb 2024 21:45:10 GMT

_Version update only_

## 0.4.26
Tue, 20 Feb 2024 16:10:53 GMT

_Version update only_

## 0.4.25
Mon, 19 Feb 2024 21:54:27 GMT

_Version update only_

## 0.4.24
Sat, 17 Feb 2024 06:24:34 GMT

### Patches

- Fix broken link to API documentation

## 0.4.23
Thu, 08 Feb 2024 01:09:21 GMT

_Version update only_

## 0.4.22
Wed, 07 Feb 2024 01:11:18 GMT

_Version update only_

## 0.4.21
Mon, 05 Feb 2024 23:46:52 GMT

_Version update only_

## 0.4.20
Thu, 25 Jan 2024 01:09:30 GMT

_Version update only_

## 0.4.19
Tue, 23 Jan 2024 20:12:58 GMT

_Version update only_

## 0.4.18
Tue, 23 Jan 2024 16:15:06 GMT

_Version update only_

## 0.4.17
Tue, 16 Jan 2024 18:30:11 GMT

_Version update only_

## 0.4.16
Wed, 03 Jan 2024 00:31:18 GMT

_Version update only_

## 0.4.15
Wed, 20 Dec 2023 01:09:46 GMT

_Version update only_

## 0.4.14
Thu, 07 Dec 2023 03:44:13 GMT

_Version update only_

## 0.4.13
Tue, 05 Dec 2023 01:10:16 GMT

_Version update only_

## 0.4.12
Fri, 10 Nov 2023 18:02:04 GMT

_Version update only_

## 0.4.11
Wed, 01 Nov 2023 23:11:35 GMT

### Patches

- Fix line endings in published package.

## 0.4.10
Mon, 30 Oct 2023 23:36:38 GMT

_Version update only_

## 0.4.9
Sun, 01 Oct 2023 02:56:30 GMT

_Version update only_

## 0.4.8
Sat, 30 Sep 2023 00:20:51 GMT

_Version update only_

## 0.4.7
Thu, 28 Sep 2023 20:53:17 GMT

_Version update only_

## 0.4.6
Wed, 27 Sep 2023 00:21:38 GMT

_Version update only_

## 0.4.5
Tue, 26 Sep 2023 21:02:30 GMT

_Version update only_

## 0.4.4
Tue, 26 Sep 2023 09:30:33 GMT

### Patches

- Update type-only imports to include the type modifier.

## 0.4.3
Mon, 25 Sep 2023 23:38:28 GMT

_Version update only_

## 0.4.2
Fri, 22 Sep 2023 00:05:50 GMT

_Version update only_

## 0.4.1
Tue, 19 Sep 2023 15:21:52 GMT

_Version update only_

## 0.4.0
Fri, 15 Sep 2023 00:36:58 GMT

### Minor changes

- Update @types/node from 14 to 18

## 0.3.38
Tue, 08 Aug 2023 07:10:40 GMT

_Version update only_

## 0.3.37
Mon, 31 Jul 2023 15:19:06 GMT

_Version update only_

## 0.3.36
Sat, 29 Jul 2023 00:22:51 GMT

_Version update only_

## 0.3.35
Thu, 20 Jul 2023 20:47:28 GMT

_Version update only_

## 0.3.34
Wed, 19 Jul 2023 00:20:32 GMT

_Version update only_

## 0.3.33
Fri, 14 Jul 2023 15:20:45 GMT

_Version update only_

## 0.3.32
Thu, 13 Jul 2023 00:22:37 GMT

_Version update only_

## 0.3.31
Wed, 12 Jul 2023 15:20:40 GMT

_Version update only_

## 0.3.30
Wed, 12 Jul 2023 00:23:30 GMT

_Version update only_

## 0.3.29
Fri, 07 Jul 2023 00:19:33 GMT

_Version update only_

## 0.3.28
Thu, 06 Jul 2023 00:16:20 GMT

_Version update only_

## 0.3.27
Tue, 04 Jul 2023 00:18:47 GMT

_Version update only_

## 0.3.26
Mon, 19 Jun 2023 22:40:21 GMT

_Version update only_

## 0.3.25
Thu, 15 Jun 2023 00:21:02 GMT

_Version update only_

## 0.3.24
Wed, 14 Jun 2023 00:19:42 GMT

_Version update only_

## 0.3.23
Tue, 13 Jun 2023 15:17:20 GMT

_Version update only_

## 0.3.22
Tue, 13 Jun 2023 01:49:02 GMT

_Version update only_

## 0.3.21
Fri, 09 Jun 2023 18:05:35 GMT

_Version update only_

## 0.3.20
Fri, 09 Jun 2023 15:23:15 GMT

_Version update only_

## 0.3.19
Fri, 09 Jun 2023 00:19:49 GMT

_Version update only_

## 0.3.18
Thu, 08 Jun 2023 15:21:17 GMT

_Version update only_

## 0.3.17
Thu, 08 Jun 2023 00:20:03 GMT

_Version update only_

## 0.3.16
Wed, 07 Jun 2023 22:45:17 GMT

_Version update only_

## 0.3.15
Tue, 06 Jun 2023 02:52:51 GMT

_Version update only_

## 0.3.14
Mon, 05 Jun 2023 21:45:21 GMT

_Version update only_

## 0.3.13
Fri, 02 Jun 2023 02:01:12 GMT

_Version update only_

## 0.3.12
Mon, 29 May 2023 15:21:15 GMT

_Version update only_

## 0.3.11
Mon, 22 May 2023 06:34:33 GMT

_Version update only_

## 0.3.10
Fri, 12 May 2023 00:23:05 GMT

_Version update only_

## 0.3.9
Thu, 04 May 2023 15:17:38 GMT

### Patches

- Switch terser dependency to ^5.9.0.

## 0.3.8
Thu, 04 May 2023 00:20:29 GMT

_Version update only_

## 0.3.7
Mon, 01 May 2023 15:23:19 GMT

_Version update only_

## 0.3.6
Sat, 29 Apr 2023 00:23:03 GMT

_Version update only_

## 0.3.5
Thu, 27 Apr 2023 17:18:43 GMT

_Version update only_

## 0.3.4
Tue, 04 Apr 2023 22:36:28 GMT

_Version update only_

## 0.3.3
Sat, 18 Mar 2023 00:20:56 GMT

_Version update only_

## 0.3.2
Fri, 10 Feb 2023 01:18:51 GMT

_Version update only_

## 0.3.1
Sun, 05 Feb 2023 03:02:01 GMT

### Patches

- Change the peer dependency selector on `@types/node` to a wildcard (`*`).

## 0.3.0
Wed, 01 Feb 2023 02:16:34 GMT

### Minor changes

- Bump @types/node peerDependency to ^14.18.36.

## 0.2.0
Mon, 30 Jan 2023 16:22:30 GMT

### Minor changes

- Move the @types/node dependency to an optional peerDependency.

## 0.1.49
Mon, 30 Jan 2023 00:55:44 GMT

_Version update only_

## 0.1.48
Sat, 28 Jan 2023 01:22:02 GMT

### Patches

- Ensure updates to the version of Terser trigger a hash change.

## 0.1.47
Thu, 26 Jan 2023 02:55:10 GMT

_Version update only_

## 0.1.46
Wed, 25 Jan 2023 07:26:55 GMT

_Version update only_

## 0.1.45
Wed, 18 Jan 2023 22:44:12 GMT

### Patches

- Update to terser 5.16.1

## 0.1.44
Tue, 20 Dec 2022 01:18:22 GMT

_Version update only_

## 0.1.43
Fri, 09 Dec 2022 16:18:28 GMT

_Version update only_

## 0.1.42
Tue, 29 Nov 2022 01:16:49 GMT

_Version update only_

## 0.1.41
Tue, 08 Nov 2022 01:20:56 GMT

_Version update only_

## 0.1.40
Wed, 26 Oct 2022 00:16:16 GMT

_Version update only_

## 0.1.39
Mon, 17 Oct 2022 22:14:21 GMT

_Version update only_

## 0.1.38
Mon, 17 Oct 2022 15:16:00 GMT

_Version update only_

## 0.1.37
Fri, 14 Oct 2022 15:26:32 GMT

_Version update only_

## 0.1.36
Thu, 13 Oct 2022 00:20:15 GMT

_Version update only_

## 0.1.35
Tue, 11 Oct 2022 23:49:12 GMT

_Version update only_

## 0.1.34
Mon, 10 Oct 2022 15:23:44 GMT

_Version update only_

## 0.1.33
Thu, 29 Sep 2022 07:13:06 GMT

_Version update only_

## 0.1.32
Tue, 27 Sep 2022 22:17:20 GMT

_Version update only_

## 0.1.31
Wed, 21 Sep 2022 20:21:10 GMT

_Version update only_

## 0.1.30
Thu, 15 Sep 2022 00:18:52 GMT

_Version update only_

## 0.1.29
Tue, 13 Sep 2022 00:16:55 GMT

_Version update only_

## 0.1.28
Mon, 12 Sep 2022 22:27:48 GMT

_Version update only_

## 0.1.27
Fri, 02 Sep 2022 17:48:43 GMT

_Version update only_

## 0.1.26
Wed, 31 Aug 2022 01:45:06 GMT

_Version update only_

## 0.1.25
Wed, 31 Aug 2022 00:42:46 GMT

_Version update only_

## 0.1.24
Wed, 24 Aug 2022 03:01:22 GMT

_Version update only_

## 0.1.23
Wed, 24 Aug 2022 00:14:38 GMT

_Version update only_

## 0.1.22
Fri, 19 Aug 2022 00:17:20 GMT

_Version update only_

## 0.1.21
Wed, 10 Aug 2022 09:52:12 GMT

_Version update only_

## 0.1.20
Wed, 10 Aug 2022 08:12:16 GMT

_Version update only_

## 0.1.19
Wed, 03 Aug 2022 18:40:35 GMT

_Version update only_

## 0.1.18
Mon, 01 Aug 2022 02:45:32 GMT

_Version update only_

## 0.1.17
Thu, 21 Jul 2022 23:30:27 GMT

_Version update only_

## 0.1.16
Thu, 21 Jul 2022 00:16:14 GMT

_Version update only_

## 0.1.15
Wed, 13 Jul 2022 21:31:13 GMT

_Version update only_

## 0.1.14
Fri, 08 Jul 2022 15:17:47 GMT

_Version update only_

## 0.1.13
Mon, 04 Jul 2022 15:15:13 GMT

_Version update only_

## 0.1.12
Thu, 30 Jun 2022 04:48:54 GMT

_Version update only_

## 0.1.11
Tue, 28 Jun 2022 22:47:14 GMT

_Version update only_

## 0.1.10
Tue, 28 Jun 2022 00:23:32 GMT

_Version update only_

## 0.1.9
Mon, 27 Jun 2022 18:43:09 GMT

_Version update only_

## 0.1.8
Sat, 25 Jun 2022 21:00:40 GMT

_Version update only_

## 0.1.7
Sat, 25 Jun 2022 01:54:29 GMT

_Version update only_

## 0.1.6
Fri, 24 Jun 2022 07:16:47 GMT

_Version update only_

## 0.1.5
Thu, 23 Jun 2022 22:14:24 GMT

_Version update only_

## 0.1.4
Fri, 17 Jun 2022 09:17:54 GMT

_Version update only_

## 0.1.3
Fri, 17 Jun 2022 00:16:18 GMT

_Version update only_

## 0.1.2
Tue, 07 Jun 2022 09:37:05 GMT

_Version update only_

## 0.1.1
Wed, 25 May 2022 22:25:07 GMT

_Version update only_

## 0.1.0
Fri, 20 May 2022 00:11:55 GMT

### Minor changes

- Factor out minifiers from @rushstack/module-minifier-plugin.

