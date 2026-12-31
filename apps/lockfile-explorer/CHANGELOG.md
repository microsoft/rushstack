# Change Log - @rushstack/lockfile-explorer

This log was last generated on Thu, 31 Dec 2026 01:20:09 GMT and should not be manually modified.

## 2.2.39
Thu, 31 Dec 2026 01:20:09 GMT

_Version update only_

## 2.2.38
Wed, 30 Dec 2026 00:16:39 GMT

_Version update only_

## 2.2.37
Mon, 21 Dec 2026 01:01:45 GMT

_Version update only_

## 2.2.36
Tue, 15 Dec 2026 06:04:48 GMT

_Version update only_

## 2.2.35
Wed, 09 Dec 2026 01:19:41 GMT

_Version update only_

## 2.2.34
Fri, 27 Nov 2026 02:53:51 GMT

_Version update only_

## 2.2.33
Fri, 30 Oct 2026 21:34:21 GMT

_Version update only_

## 2.2.32
Tue, 27 Oct 2026 00:20:25 GMT

_Version update only_

## 2.2.31
Tue, 06 Oct 2026 00:04:37 GMT

_Version update only_

## 2.2.30
Mon, 28 Sep 2026 20:08:26 GMT

### Patches

- Update js-yaml dependency to ~4.3.2 to address security advisories for CPU consumption with certain inputs.

## 2.2.29
Tue, 22 Sep 2026 17:35:41 GMT

_Version update only_

## 2.2.28
Mon, 14 Sep 2026 22:42:32 GMT

_Version update only_

## 2.2.27
Sat, 05 Sep 2026 00:15:08 GMT

_Version update only_

## 2.2.26
Fri, 21 Aug 2026 15:16:34 GMT

_Version update only_

## 2.2.25
Thu, 20 Aug 2026 00:16:38 GMT

_Version update only_

## 2.2.24
Fri, 14 Aug 2026 00:18:07 GMT

_Version update only_

## 2.2.23
Tue, 21 Jul 2026 02:53:23 GMT

_Version update only_

## 2.2.22
Fri, 17 Jul 2026 00:16:00 GMT

_Version update only_

## 2.2.21
Thu, 16 Jul 2026 00:16:13 GMT

_Version update only_

## 2.2.20
Sat, 13 Jun 2026 00:16:19 GMT

_Version update only_

## 2.2.19
Mon, 08 Jun 2026 15:15:50 GMT

_Version update only_

## 2.2.18
Mon, 20 Apr 2026 23:31:13 GMT

### Patches

- Replace `update-notifier` with a simpler built-in solution.

## 2.2.17
Mon, 20 Apr 2026 15:15:24 GMT

_Version update only_

## 2.2.16
Sat, 18 Apr 2026 03:47:09 GMT

### Patches

- Remove open dependency; use `Executable.spawn()` from `node-core-library` to launch the browser.

## 2.2.15
Sat, 18 Apr 2026 00:15:16 GMT

### Patches

- Bump semver.

## 2.2.14
Fri, 17 Apr 2026 15:14:57 GMT

_Version update only_

## 2.2.13
Fri, 10 Apr 2026 22:46:34 GMT

_Version update only_

## 2.2.12
Thu, 09 Apr 2026 00:15:07 GMT

_Version update only_

## 2.2.11
Sat, 04 Apr 2026 00:14:00 GMT

_Version update only_

## 2.2.10
Wed, 01 Apr 2026 15:13:38 GMT

_Version update only_

## 2.2.9
Tue, 31 Mar 2026 15:14:15 GMT

_Version update only_

## 2.2.8
Mon, 09 Mar 2026 15:14:08 GMT

_Version update only_

## 2.2.7
Wed, 25 Feb 2026 21:39:42 GMT

_Version update only_

## 2.2.6
Wed, 25 Feb 2026 00:34:30 GMT

_Version update only_

## 2.2.5
Tue, 24 Feb 2026 01:13:27 GMT

_Version update only_

## 2.2.4
Mon, 23 Feb 2026 00:42:21 GMT

_Version update only_

## 2.2.3
Fri, 20 Feb 2026 16:14:49 GMT

_Version update only_

## 2.2.2
Fri, 20 Feb 2026 00:15:04 GMT

### Patches

- Add `"node"` condition before `"import"` in the `"exports"` map so that Node.js uses the CJS output (which handles extensionless imports), while bundlers still use ESM via `"import"`. Fixes https://github.com/microsoft/rushstack/issues/5644.

## 2.2.1
Thu, 19 Feb 2026 16:14:02 GMT

### Patches

- Publish patch release because dependencies of 2.2.0 were incorrectly published.

## 2.2.0
Thu, 19 Feb 2026 00:04:53 GMT

### Minor changes

- Normalize package layout. CommonJS is now under `lib-commonjs`, DTS is now under `lib-dts`, and ESM is now under `lib-esm`. Imports to `lib` still work as before, handled by the `"exports"` field in `package.json`.

## 2.1.7
Sat, 07 Feb 2026 01:13:26 GMT

_Version update only_

## 2.1.6
Wed, 04 Feb 2026 20:42:47 GMT

_Version update only_

## 2.1.5
Wed, 04 Feb 2026 16:13:27 GMT

_Version update only_

## 2.1.4
Fri, 30 Jan 2026 01:16:13 GMT

_Version update only_

## 2.1.3
Thu, 08 Jan 2026 01:12:30 GMT

_Version update only_

## 2.1.2
Wed, 07 Jan 2026 01:12:25 GMT

_Version update only_

## 2.1.1
Mon, 05 Jan 2026 16:12:50 GMT

_Version update only_

## 2.1.0
Mon, 29 Dec 2025 16:12:51 GMT

### Minor changes

- Bump React to v19.

## 2.0.9
Wed, 24 Dec 2025 01:12:52 GMT

### Patches

- Use pnpm dependency path implementation from `@rushstack/rush-pnpm-kit-v8`

## 2.0.8
Sat, 06 Dec 2025 01:12:28 GMT

_Version update only_

## 2.0.7
Fri, 21 Nov 2025 16:13:56 GMT

_Version update only_

## 2.0.6
Wed, 12 Nov 2025 01:12:56 GMT

_Version update only_

## 2.0.5
Tue, 04 Nov 2025 08:15:14 GMT

_Version update only_

## 2.0.4
Fri, 24 Oct 2025 00:13:38 GMT

_Version update only_

## 2.0.3
Wed, 22 Oct 2025 00:57:54 GMT

_Version update only_

## 2.0.2
Wed, 08 Oct 2025 00:13:29 GMT

_Version update only_

## 2.0.1
Fri, 03 Oct 2025 20:10:00 GMT

_Version update only_

## 2.0.0
Fri, 03 Oct 2025 17:28:43 GMT

### Breaking changes

- Add support for PNPM 10 lockfile format

### Patches

- Numerous improvements to the lockfile parser

## 1.8.1
Tue, 30 Sep 2025 23:57:45 GMT

_Version update only_

## 1.8.0
Tue, 30 Sep 2025 20:33:51 GMT

### Minor changes

- Add syntax highlighter
- Isolate .pnpmcfile.cjs evaluation

### Patches

- Bump "express" to 4.21.1 to address reported vulnerabilities in 4.20.0.
- Upgraded `js-yaml` dependency
- Improve support for PNPM lockfile format V6.0
- Refactoring to support future work

## 1.7.42
Fri, 12 Sep 2025 15:13:07 GMT

_Version update only_

## 1.7.41
Thu, 11 Sep 2025 00:22:31 GMT

_Version update only_

## 1.7.40
Tue, 19 Aug 2025 20:45:02 GMT

_Version update only_

## 1.7.39
Fri, 01 Aug 2025 00:12:49 GMT

_Version update only_

## 1.7.38
Wed, 23 Jul 2025 20:55:57 GMT

_Version update only_

## 1.7.37
Sat, 21 Jun 2025 00:13:15 GMT

_Version update only_

## 1.7.36
Tue, 13 May 2025 02:09:20 GMT

_Version update only_

## 1.7.35
Thu, 01 May 2025 15:11:33 GMT

_Version update only_

## 1.7.34
Thu, 01 May 2025 00:11:12 GMT

_Version update only_

## 1.7.33
Fri, 25 Apr 2025 00:11:32 GMT

_Version update only_

## 1.7.32
Mon, 21 Apr 2025 22:24:25 GMT

_Version update only_

## 1.7.31
Thu, 17 Apr 2025 00:11:21 GMT

### Patches

- Update documentation for `extends`

## 1.7.30
Tue, 15 Apr 2025 15:11:58 GMT

_Version update only_

## 1.7.29
Wed, 09 Apr 2025 00:11:03 GMT

_Version update only_

## 1.7.28
Fri, 04 Apr 2025 18:34:35 GMT

_Version update only_

## 1.7.27
Tue, 25 Mar 2025 15:11:16 GMT

_Version update only_

## 1.7.26
Wed, 12 Mar 2025 22:41:36 GMT

_Version update only_

## 1.7.25
Wed, 12 Mar 2025 00:11:32 GMT

_Version update only_

## 1.7.24
Tue, 11 Mar 2025 02:12:34 GMT

_Version update only_

## 1.7.23
Tue, 11 Mar 2025 00:11:25 GMT

_Version update only_

## 1.7.22
Sat, 01 Mar 2025 05:00:09 GMT

_Version update only_

## 1.7.21
Thu, 27 Feb 2025 01:10:39 GMT

_Version update only_

## 1.7.20
Wed, 26 Feb 2025 16:11:12 GMT

_Version update only_

## 1.7.19
Sat, 22 Feb 2025 01:11:12 GMT

_Version update only_

## 1.7.18
Wed, 19 Feb 2025 18:53:48 GMT

_Version update only_

## 1.7.17
Wed, 12 Feb 2025 01:10:52 GMT

_Version update only_

## 1.7.16
Thu, 30 Jan 2025 16:10:36 GMT

_Version update only_

## 1.7.15
Thu, 30 Jan 2025 01:11:42 GMT

_Version update only_

## 1.7.14
Thu, 09 Jan 2025 01:10:10 GMT

_Version update only_

## 1.7.13
Tue, 07 Jan 2025 22:17:32 GMT

_Version update only_

## 1.7.12
Sat, 14 Dec 2024 01:11:07 GMT

_Version update only_

## 1.7.11
Mon, 09 Dec 2024 20:31:43 GMT

_Version update only_

## 1.7.10
Tue, 03 Dec 2024 16:11:08 GMT

_Version update only_

## 1.7.9
Sat, 23 Nov 2024 01:18:55 GMT

_Version update only_

## 1.7.8
Fri, 22 Nov 2024 01:10:43 GMT

_Version update only_

## 1.7.7
Thu, 24 Oct 2024 00:15:48 GMT

_Version update only_

## 1.7.6
Mon, 21 Oct 2024 18:50:10 GMT

_Version update only_

## 1.7.5
Thu, 17 Oct 2024 08:35:06 GMT

_Version update only_

## 1.7.4
Tue, 15 Oct 2024 00:12:31 GMT

_Version update only_

## 1.7.3
Wed, 02 Oct 2024 00:11:19 GMT

_Version update only_

## 1.7.2
Tue, 01 Oct 2024 00:11:28 GMT

_Version update only_

## 1.7.1
Mon, 30 Sep 2024 15:12:19 GMT

_Version update only_

## 1.7.0
Thu, 26 Sep 2024 21:47:44 GMT

### Minor changes

- Update to use a new API from rush-sdk.

## 1.6.0
Tue, 24 Sep 2024 00:11:19 GMT

### Minor changes

- Bump express dependency to 4.20.0

## 1.5.11
Fri, 13 Sep 2024 00:11:43 GMT

_Version update only_

## 1.5.10
Tue, 10 Sep 2024 20:08:11 GMT

_Version update only_

## 1.5.9
Wed, 21 Aug 2024 05:43:04 GMT

_Version update only_

## 1.5.8
Mon, 12 Aug 2024 22:16:04 GMT

_Version update only_

## 1.5.7
Fri, 02 Aug 2024 17:26:42 GMT

_Version update only_

## 1.5.6
Sat, 27 Jul 2024 00:10:27 GMT

### Patches

- Include CHANGELOG.md in published releases again

## 1.5.5
Wed, 24 Jul 2024 00:12:14 GMT

_Version update only_

## 1.5.4
Wed, 17 Jul 2024 06:55:09 GMT

_Version update only_

## 1.5.3
Wed, 17 Jul 2024 00:11:19 GMT

_Version update only_

## 1.5.2
Tue, 16 Jul 2024 00:36:22 GMT

_Version update only_

## 1.5.1
Thu, 27 Jun 2024 21:01:36 GMT

_Version update only_

## 1.5.0
Tue, 25 Jun 2024 06:01:28 GMT

### Minor changes

- Add new "lockfile-lint" command

## 1.4.17
Mon, 03 Jun 2024 23:43:15 GMT

_Version update only_

## 1.4.16
Thu, 30 May 2024 00:13:05 GMT

_Version update only_

## 1.4.15
Wed, 29 May 2024 02:03:51 GMT

_Version update only_

## 1.4.14
Wed, 29 May 2024 00:10:52 GMT

_Version update only_

## 1.4.13
Tue, 28 May 2024 15:10:09 GMT

_Version update only_

## 1.4.12
Tue, 28 May 2024 00:09:47 GMT

_Version update only_

## 1.4.11
Sat, 25 May 2024 04:54:07 GMT

_Version update only_

## 1.4.10
Fri, 24 May 2024 00:15:08 GMT

_Version update only_

## 1.4.9
Thu, 23 May 2024 02:26:56 GMT

_Version update only_

## 1.4.8
Thu, 16 May 2024 15:10:22 GMT

_Version update only_

## 1.4.7
Wed, 15 May 2024 23:42:58 GMT

_Version update only_

## 1.4.6
Wed, 15 May 2024 15:09:57 GMT

### Patches

- Update the exit code to 0 for `lockfile-explorer --help`.

## 1.4.5
Wed, 15 May 2024 06:04:17 GMT

_Version update only_

## 1.4.4
Wed, 15 May 2024 03:05:43 GMT

### Patches

- Fix some issues when parsing certain lockfile syntaxes

## 1.4.3
Fri, 10 May 2024 05:33:34 GMT

_Version update only_

## 1.4.2
Wed, 08 May 2024 22:23:51 GMT

_Version update only_

## 1.4.1
Mon, 06 May 2024 15:11:04 GMT

_Version update only_

## 1.4.0
Tue, 30 Apr 2024 05:42:40 GMT

### Minor changes

- Add `--subspace` command-line parameter to support Rush subspaces

## 1.3.1
Wed, 10 Apr 2024 15:10:09 GMT

_Version update only_

## 1.3.0
Tue, 02 Apr 2024 00:09:59 GMT

### Minor changes

- Bump express.

## 1.2.39
Tue, 19 Mar 2024 15:10:18 GMT

_Version update only_

## 1.2.38
Fri, 15 Mar 2024 00:12:40 GMT

_Version update only_

## 1.2.37
Tue, 05 Mar 2024 01:19:24 GMT

_Version update only_

## 1.2.36
Sun, 03 Mar 2024 20:58:13 GMT

_Version update only_

## 1.2.35
Sat, 02 Mar 2024 02:22:24 GMT

_Version update only_

## 1.2.34
Fri, 01 Mar 2024 01:10:08 GMT

_Version update only_

## 1.2.33
Thu, 29 Feb 2024 07:11:46 GMT

_Version update only_

## 1.2.32
Wed, 28 Feb 2024 16:09:27 GMT

_Version update only_

## 1.2.31
Sat, 24 Feb 2024 23:02:51 GMT

_Version update only_

## 1.2.30
Thu, 22 Feb 2024 01:36:09 GMT

_Version update only_

## 1.2.29
Wed, 21 Feb 2024 21:45:28 GMT

### Patches

- Replace the dependency on the `colors` package with `Colorize` from `@rushstack/terminal`.

## 1.2.28
Wed, 21 Feb 2024 08:55:47 GMT

_Version update only_

## 1.2.27
Tue, 20 Feb 2024 21:45:10 GMT

_Version update only_

## 1.2.26
Tue, 20 Feb 2024 16:10:53 GMT

_Version update only_

## 1.2.25
Mon, 19 Feb 2024 21:54:27 GMT

_Version update only_

## 1.2.24
Sat, 17 Feb 2024 06:24:35 GMT

_Version update only_

## 1.2.23
Thu, 08 Feb 2024 01:09:21 GMT

_Version update only_

## 1.2.22
Wed, 07 Feb 2024 01:11:18 GMT

_Version update only_

## 1.2.21
Mon, 05 Feb 2024 23:46:52 GMT

_Version update only_

## 1.2.20
Thu, 25 Jan 2024 01:09:30 GMT

_Version update only_

## 1.2.19
Tue, 23 Jan 2024 20:12:58 GMT

_Version update only_

## 1.2.18
Tue, 23 Jan 2024 16:15:06 GMT

_Version update only_

## 1.2.17
Tue, 16 Jan 2024 18:30:11 GMT

_Version update only_

## 1.2.16
Wed, 03 Jan 2024 00:31:18 GMT

_Version update only_

## 1.2.15
Wed, 20 Dec 2023 01:09:46 GMT

_Version update only_

## 1.2.14
Thu, 07 Dec 2023 03:44:13 GMT

_Version update only_

## 1.2.13
Tue, 05 Dec 2023 01:10:16 GMT

_Version update only_

## 1.2.12
Fri, 10 Nov 2023 18:02:04 GMT

_Version update only_

## 1.2.11
Wed, 01 Nov 2023 23:11:35 GMT

### Patches

- Fix line endings in published package.

## 1.2.10
Mon, 30 Oct 2023 23:36:38 GMT

_Version update only_

## 1.2.9
Sun, 01 Oct 2023 02:56:30 GMT

_Version update only_

## 1.2.8
Sat, 30 Sep 2023 00:20:51 GMT

_Version update only_

## 1.2.7
Thu, 28 Sep 2023 20:53:17 GMT

_Version update only_

## 1.2.6
Wed, 27 Sep 2023 00:21:38 GMT

_Version update only_

## 1.2.5
Tue, 26 Sep 2023 21:02:30 GMT

_Version update only_

## 1.2.4
Tue, 26 Sep 2023 09:30:33 GMT

### Patches

- Update type-only imports to include the type modifier.

## 1.2.3
Mon, 25 Sep 2023 23:38:28 GMT

_Version update only_

## 1.2.2
Fri, 22 Sep 2023 00:05:50 GMT

_Version update only_

## 1.2.1
Tue, 19 Sep 2023 15:21:52 GMT

_Version update only_

## 1.2.0
Fri, 15 Sep 2023 00:36:58 GMT

### Minor changes

- Update @types/node from 14 to 18

## 1.1.0
Thu, 14 Sep 2023 15:32:38 GMT

### Minor changes

- Add support for the V6 lockfile used by PNPM 8.

## 1.0.43
Tue, 08 Aug 2023 07:10:40 GMT

_Version update only_

## 1.0.42
Mon, 31 Jul 2023 15:19:06 GMT

_Version update only_

## 1.0.41
Sat, 29 Jul 2023 00:22:51 GMT

_Version update only_

## 1.0.40
Thu, 20 Jul 2023 20:47:28 GMT

_Version update only_

## 1.0.39
Wed, 19 Jul 2023 00:20:32 GMT

_Version update only_

## 1.0.38
Fri, 14 Jul 2023 15:20:45 GMT

_Version update only_

## 1.0.37
Thu, 13 Jul 2023 00:22:37 GMT

_Version update only_

## 1.0.36
Wed, 12 Jul 2023 15:20:40 GMT

_Version update only_

## 1.0.35
Wed, 12 Jul 2023 00:23:30 GMT

_Version update only_

## 1.0.34
Fri, 07 Jul 2023 00:19:33 GMT

_Version update only_

## 1.0.33
Thu, 06 Jul 2023 00:16:20 GMT

_Version update only_

## 1.0.32
Tue, 04 Jul 2023 00:18:47 GMT

_Version update only_

## 1.0.31
Mon, 19 Jun 2023 22:40:21 GMT

_Version update only_

## 1.0.30
Thu, 15 Jun 2023 00:21:02 GMT

_Version update only_

## 1.0.29
Wed, 14 Jun 2023 00:19:42 GMT

_Version update only_

## 1.0.28
Tue, 13 Jun 2023 15:17:20 GMT

_Version update only_

## 1.0.27
Tue, 13 Jun 2023 01:49:02 GMT

_Version update only_

## 1.0.26
Fri, 09 Jun 2023 18:05:35 GMT

_Version update only_

## 1.0.25
Fri, 09 Jun 2023 15:23:15 GMT

_Version update only_

## 1.0.24
Fri, 09 Jun 2023 00:19:49 GMT

_Version update only_

## 1.0.23
Thu, 08 Jun 2023 15:21:17 GMT

_Version update only_

## 1.0.22
Thu, 08 Jun 2023 00:20:03 GMT

_Version update only_

## 1.0.21
Wed, 07 Jun 2023 22:45:16 GMT

_Version update only_

## 1.0.20
Tue, 06 Jun 2023 02:52:51 GMT

_Version update only_

## 1.0.19
Mon, 05 Jun 2023 21:45:21 GMT

_Version update only_

## 1.0.18
Fri, 02 Jun 2023 02:01:12 GMT

_Version update only_

## 1.0.17
Mon, 29 May 2023 15:21:15 GMT

_Version update only_

## 1.0.16
Mon, 22 May 2023 06:34:33 GMT

_Version update only_

## 1.0.15
Fri, 12 May 2023 00:23:05 GMT

_Version update only_

## 1.0.14
Thu, 04 May 2023 00:20:29 GMT

_Version update only_

## 1.0.13
Mon, 01 May 2023 15:23:19 GMT

_Version update only_

## 1.0.12
Sat, 29 Apr 2023 00:23:03 GMT

_Version update only_

## 1.0.11
Thu, 27 Apr 2023 17:18:43 GMT

_Version update only_

## 1.0.10
Tue, 04 Apr 2023 22:36:28 GMT

_Version update only_

## 1.0.9
Sat, 18 Mar 2023 00:20:56 GMT

_Version update only_

## 1.0.8
Fri, 10 Feb 2023 01:18:51 GMT

_Version update only_

## 1.0.7
Wed, 08 Feb 2023 19:58:16 GMT

### Patches

- Support context parameter in pnpmfile readPackage

## 1.0.6
Sun, 05 Feb 2023 03:02:02 GMT

_Version update only_

## 1.0.5
Wed, 01 Feb 2023 02:16:34 GMT

_Version update only_

## 1.0.4
Mon, 30 Jan 2023 16:22:31 GMT

_Version update only_

## 1.0.3
Mon, 30 Jan 2023 00:55:44 GMT

_Version update only_

## 1.0.2
Thu, 26 Jan 2023 02:55:10 GMT

_Version update only_

## 1.0.1
Wed, 25 Jan 2023 07:26:55 GMT

_Version update only_

## 1.0.0
Wed, 25 Jan 2023 03:01:43 GMT

### Breaking changes

- Initial feature-complete release of Lockfile Explorer

## 0.2.2
Tue, 24 Jan 2023 00:16:54 GMT

### Patches

- Fix an issue with the tab component

## 0.2.1
Sun, 22 Jan 2023 20:37:08 GMT

### Patches

- Fix an issue where the upgrade notice wasn't displayed until after pressing CTRL+C
- Fix a regression where some CSS styles were not being loaded properly

## 0.2.0
Sat, 21 Jan 2023 04:36:33 GMT

### Minor changes

- Add "lfx" as an alias for the "lockfile-explorer" shell command

### Patches

- Add some basic command-line help and improve some message strings
- Add support for rush components

## 0.1.8
Wed, 18 Jan 2023 22:44:12 GMT

_Version update only_

## 0.1.7
Wed, 18 Jan 2023 05:02:16 GMT

### Patches

- Print an upgrade notice when there is a newer release of the @rushstack/lockfile-explorer package

## 0.1.6
Tue, 20 Dec 2022 01:18:22 GMT

_Version update only_

## 0.1.5
Fri, 16 Dec 2022 16:20:52 GMT

### Patches

- Fix an issue where an Error is thrown when a pnpmfile does not exist.

## 0.1.4
Fri, 09 Dec 2022 23:31:28 GMT

### Patches

- Lockfile Explorer now displays a disconnection message if the client / server is disconnected

## 0.1.3
Fri, 09 Dec 2022 16:18:28 GMT

_Version update only_

## 0.1.2
Tue, 29 Nov 2022 01:16:49 GMT

_Version update only_

## 0.1.1
Fri, 18 Nov 2022 06:06:02 GMT

### Patches

- Fix an issue where some assets were not packaged in the production release

## 0.1.0
Fri, 18 Nov 2022 00:55:17 GMT

### Minor changes

- Fixed issues related to influencer resolution in lockfile explorer; Cleaned up UI & improved UX.

## 0.0.3
Tue, 08 Nov 2022 01:20:56 GMT

_Version update only_

## 0.0.2
Mon, 07 Nov 2022 16:22:32 GMT

### Patches

- The CLI now supports a "--debug" parameter for troubleshooting

## 0.0.1
Fri, 04 Nov 2022 17:48:07 GMT

### Patches

- Initial preview release

