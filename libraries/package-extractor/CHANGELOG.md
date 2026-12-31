# Change Log - @rushstack/package-extractor

This log was last generated on Thu, 31 Dec 2026 01:20:09 GMT and should not be manually modified.

## 0.14.5
Thu, 31 Dec 2026 01:20:09 GMT

_Version update only_

## 0.14.4
Wed, 30 Dec 2026 00:16:39 GMT

_Version update only_

## 0.14.3
Mon, 21 Dec 2026 01:01:45 GMT

_Version update only_

## 0.14.2
Tue, 15 Dec 2026 06:04:48 GMT

_Version update only_

## 0.14.1
Wed, 09 Dec 2026 01:19:41 GMT

_Version update only_

## 0.14.0
Fri, 27 Nov 2026 02:53:51 GMT

### Minor changes

- Support `.tar`, `.tar.gz`, and `.tgz` deployment archives using native tar, staging archive-only assets in a temporary folder.
- Expose shared, memoized native tar discovery and execution for use by Rush build caching.

## 0.13.20
Fri, 30 Oct 2026 21:34:21 GMT

_Version update only_

## 0.13.19
Tue, 27 Oct 2026 00:20:25 GMT

_Version update only_

## 0.13.18
Tue, 06 Oct 2026 00:04:37 GMT

_Version update only_

## 0.13.17
Mon, 28 Sep 2026 20:08:27 GMT

_Version update only_

## 0.13.16
Tue, 22 Sep 2026 17:35:41 GMT

_Version update only_

## 0.13.15
Mon, 14 Sep 2026 22:42:32 GMT

_Version update only_

## 0.13.14
Sat, 05 Sep 2026 00:15:08 GMT

_Version update only_

## 0.13.13
Fri, 21 Aug 2026 15:16:34 GMT

_Version update only_

## 0.13.12
Thu, 20 Aug 2026 00:16:38 GMT

_Version update only_

## 0.13.11
Fri, 14 Aug 2026 00:18:07 GMT

_Version update only_

## 0.13.10
Tue, 21 Jul 2026 02:53:22 GMT

_Version update only_

## 0.13.9
Fri, 17 Jul 2026 00:16:00 GMT

_Version update only_

## 0.13.8
Thu, 16 Jul 2026 00:16:13 GMT

_Version update only_

## 0.13.7
Sat, 13 Jun 2026 00:16:19 GMT

_Version update only_

## 0.13.6
Mon, 08 Jun 2026 15:15:50 GMT

_Version update only_

## 0.13.5
Mon, 20 Apr 2026 23:31:13 GMT

_Version update only_

## 0.13.4
Mon, 20 Apr 2026 15:15:24 GMT

_Version update only_

## 0.13.3
Sat, 18 Apr 2026 03:47:10 GMT

_Version update only_

## 0.13.2
Sat, 18 Apr 2026 00:15:16 GMT

### Patches

- Bump semver.

## 0.13.1
Fri, 17 Apr 2026 15:14:57 GMT

_Version update only_

## 0.13.0
Tue, 14 Apr 2026 15:19:52 GMT

### Minor changes

- Update `_collectFoldersAsync` to process all starting folders in a single shared queue instead of serially. Add `pnpmNodeModulesHoistingEnabled` option to `IExtractorSubspace` to skip virtual store hoisting lookup when hoisting is disabled.

## 0.12.15
Fri, 10 Apr 2026 22:46:34 GMT

_Version update only_

## 0.12.14
Thu, 09 Apr 2026 00:15:07 GMT

_Version update only_

## 0.12.13
Sat, 04 Apr 2026 00:14:00 GMT

_Version update only_

## 0.12.12
Thu, 02 Apr 2026 00:14:38 GMT

_Version update only_

## 0.12.11
Wed, 01 Apr 2026 15:13:38 GMT

_Version update only_

## 0.12.10
Tue, 31 Mar 2026 15:14:15 GMT

_Version update only_

## 0.12.9
Wed, 25 Mar 2026 01:00:26 GMT

### Patches

- preventing duplicate-copy conflicts across npm-packlist versions

## 0.12.8
Mon, 09 Mar 2026 15:14:08 GMT

### Patches

- Bump `minimatch` version from `10.2.1` to `10.2.3` to address CVE-2026-27903.

## 0.12.7
Wed, 25 Feb 2026 21:39:42 GMT

_Version update only_

## 0.12.6
Wed, 25 Feb 2026 00:34:29 GMT

_Version update only_

## 0.12.5
Tue, 24 Feb 2026 01:13:27 GMT

_Version update only_

## 0.12.4
Mon, 23 Feb 2026 00:42:21 GMT

_Version update only_

## 0.12.3
Fri, 20 Feb 2026 16:14:49 GMT

### Patches

- Bump minimatch from 10.1.2 to 10.2.1

## 0.12.2
Fri, 20 Feb 2026 00:15:04 GMT

### Patches

- Add `"node"` condition before `"import"` in the `"exports"` map so that Node.js uses the CJS output (which handles extensionless imports), while bundlers still use ESM via `"import"`. Fixes https://github.com/microsoft/rushstack/issues/5644.

## 0.12.1
Thu, 19 Feb 2026 01:30:06 GMT

### Patches

- Fix an issue where `lib-` folders were excluded from publish.

## 0.12.0
Thu, 19 Feb 2026 00:04:53 GMT

### Minor changes

- Normalize package layout. CommonJS is now under `lib-commonjs`, DTS is now under `lib-dts`, and ESM is now under `lib-esm`. Imports to `lib` still work as before, handled by the `"exports"` field in `package.json`.

## 0.11.16
Sat, 07 Feb 2026 01:13:26 GMT

_Version update only_

## 0.11.15
Wed, 04 Feb 2026 20:42:47 GMT

### Patches

- Update minimatch dependency from 10.0.3 to 10.1.2

## 0.11.14
Wed, 04 Feb 2026 16:13:27 GMT

_Version update only_

## 0.11.13
Fri, 30 Jan 2026 01:16:13 GMT

_Version update only_

## 0.11.12
Tue, 27 Jan 2026 16:13:30 GMT

### Patches

- Upgrade npm-packlist from ~2.1.2 to ~5.1.3 to remove deprecated glob@7 and inflight dependencies

## 0.11.11
Thu, 08 Jan 2026 01:12:30 GMT

_Version update only_

## 0.11.10
Wed, 07 Jan 2026 01:12:25 GMT

_Version update only_

## 0.11.9
Mon, 05 Jan 2026 16:12:49 GMT

_Version update only_

## 0.11.8
Sat, 06 Dec 2025 01:12:28 GMT

_Version update only_

## 0.11.7
Fri, 21 Nov 2025 16:13:56 GMT

_Version update only_

## 0.11.6
Wed, 12 Nov 2025 01:12:56 GMT

_Version update only_

## 0.11.5
Tue, 04 Nov 2025 08:15:15 GMT

_Version update only_

## 0.11.4
Fri, 24 Oct 2025 00:13:38 GMT

_Version update only_

## 0.11.3
Wed, 22 Oct 2025 00:57:54 GMT

_Version update only_

## 0.11.2
Fri, 17 Oct 2025 23:22:33 GMT

_Version update only_

## 0.11.1
Wed, 08 Oct 2025 00:13:28 GMT

_Version update only_

## 0.11.0
Fri, 03 Oct 2025 20:09:59 GMT

### Minor changes

- Normalize import of builtin modules to use the `node:` protocol.

## 0.10.40
Tue, 30 Sep 2025 23:57:45 GMT

_Version update only_

## 0.10.39
Tue, 30 Sep 2025 20:33:51 GMT

_Version update only_

## 0.10.38
Fri, 12 Sep 2025 15:13:07 GMT

_Version update only_

## 0.10.37
Thu, 11 Sep 2025 00:22:31 GMT

_Version update only_

## 0.10.36
Fri, 29 Aug 2025 00:08:01 GMT

_Version update only_

## 0.10.35
Tue, 26 Aug 2025 00:12:57 GMT

_Version update only_

## 0.10.34
Tue, 19 Aug 2025 20:45:02 GMT

_Version update only_

## 0.10.33
Fri, 01 Aug 2025 00:12:48 GMT

### Patches

- Upgrades the minimatch dependency from ~3.0.3 to 10.0.3 across the entire Rush monorepo to address a Regular Expression Denial of Service (ReDoS) vulnerability in the underlying brace-expansion dependency.

## 0.10.32
Sat, 26 Jul 2025 00:12:22 GMT

_Version update only_

## 0.10.31
Wed, 23 Jul 2025 20:55:57 GMT

_Version update only_

## 0.10.30
Sat, 21 Jun 2025 00:13:15 GMT

_Version update only_

## 0.10.29
Tue, 13 May 2025 02:09:20 GMT

_Version update only_

## 0.10.28
Thu, 01 May 2025 15:11:33 GMT

_Version update only_

## 0.10.27
Thu, 01 May 2025 00:11:12 GMT

_Version update only_

## 0.10.26
Fri, 25 Apr 2025 00:11:32 GMT

_Version update only_

## 0.10.25
Mon, 21 Apr 2025 22:24:25 GMT

_Version update only_

## 0.10.24
Thu, 17 Apr 2025 00:11:21 GMT

_Version update only_

## 0.10.23
Tue, 15 Apr 2025 15:11:57 GMT

_Version update only_

## 0.10.22
Wed, 09 Apr 2025 00:11:03 GMT

_Version update only_

## 0.10.21
Fri, 04 Apr 2025 18:34:35 GMT

_Version update only_

## 0.10.20
Tue, 25 Mar 2025 15:11:16 GMT

_Version update only_

## 0.10.19
Wed, 12 Mar 2025 22:41:36 GMT

_Version update only_

## 0.10.18
Wed, 12 Mar 2025 00:11:32 GMT

_Version update only_

## 0.10.17
Tue, 11 Mar 2025 02:12:34 GMT

_Version update only_

## 0.10.16
Tue, 11 Mar 2025 00:11:25 GMT

_Version update only_

## 0.10.15
Sat, 01 Mar 2025 05:00:09 GMT

_Version update only_

## 0.10.14
Thu, 27 Feb 2025 01:10:39 GMT

_Version update only_

## 0.10.13
Wed, 26 Feb 2025 16:11:11 GMT

_Version update only_

## 0.10.12
Sat, 22 Feb 2025 01:11:12 GMT

_Version update only_

## 0.10.11
Wed, 19 Feb 2025 18:53:48 GMT

_Version update only_

## 0.10.10
Wed, 12 Feb 2025 01:10:52 GMT

_Version update only_

## 0.10.9
Thu, 30 Jan 2025 16:10:36 GMT

### Patches

- Prefer `os.availableParallelism()` to `os.cpus().length`.

## 0.10.8
Thu, 30 Jan 2025 01:11:42 GMT

_Version update only_

## 0.10.7
Thu, 09 Jan 2025 01:10:10 GMT

_Version update only_

## 0.10.6
Tue, 07 Jan 2025 22:17:32 GMT

_Version update only_

## 0.10.5
Sat, 14 Dec 2024 01:11:07 GMT

_Version update only_

## 0.10.4
Mon, 09 Dec 2024 20:31:43 GMT

_Version update only_

## 0.10.3
Tue, 03 Dec 2024 16:11:08 GMT

_Version update only_

## 0.10.2
Sat, 23 Nov 2024 01:18:55 GMT

_Version update only_

## 0.10.1
Fri, 22 Nov 2024 01:10:43 GMT

_Version update only_

## 0.10.0
Thu, 24 Oct 2024 15:11:19 GMT

### Minor changes

- Add bin linking support when calling the create-links.js script with the "--link-bins" parameter

## 0.9.9
Thu, 24 Oct 2024 00:15:48 GMT

_Version update only_

## 0.9.8
Tue, 22 Oct 2024 22:12:40 GMT

### Patches

- Fix an issue where the `node_modules/.bin` folder symlinks were not created for extracted packages when using the "default" link creation mode

## 0.9.7
Mon, 21 Oct 2024 18:50:10 GMT

_Version update only_

## 0.9.6
Thu, 17 Oct 2024 08:35:06 GMT

_Version update only_

## 0.9.5
Tue, 15 Oct 2024 00:12:31 GMT

_Version update only_

## 0.9.4
Wed, 02 Oct 2024 00:11:19 GMT

_Version update only_

## 0.9.3
Tue, 01 Oct 2024 00:11:28 GMT

_Version update only_

## 0.9.2
Mon, 30 Sep 2024 15:12:19 GMT

_Version update only_

## 0.9.1
Sat, 21 Sep 2024 00:10:27 GMT

_Version update only_

## 0.9.0
Mon, 16 Sep 2024 02:09:00 GMT

### Minor changes

- Add a `files` field to the `extractor-metadata.json` file

## 0.8.1
Fri, 13 Sep 2024 00:11:43 GMT

_Version update only_

## 0.8.0
Wed, 11 Sep 2024 19:54:47 GMT

### Minor changes

- Add the ability to change where the "create-links.js" file and the associated metadata file are generated when running in the "script" linkCreation mode

## 0.7.26
Tue, 10 Sep 2024 20:08:11 GMT

_Version update only_

## 0.7.25
Wed, 21 Aug 2024 05:43:04 GMT

_Version update only_

## 0.7.24
Mon, 12 Aug 2024 22:16:04 GMT

_Version update only_

## 0.7.23
Fri, 02 Aug 2024 17:26:42 GMT

_Version update only_

## 0.7.22
Sat, 27 Jul 2024 00:10:27 GMT

### Patches

- Include CHANGELOG.md in published releases again

## 0.7.21
Wed, 24 Jul 2024 00:12:14 GMT

_Version update only_

## 0.7.20
Wed, 17 Jul 2024 06:55:09 GMT

_Version update only_

## 0.7.19
Wed, 17 Jul 2024 00:11:19 GMT

_Version update only_

## 0.7.18
Tue, 16 Jul 2024 00:36:21 GMT

_Version update only_

## 0.7.17
Thu, 27 Jun 2024 21:01:36 GMT

_Version update only_

## 0.7.16
Fri, 07 Jun 2024 15:10:25 GMT

_Version update only_

## 0.7.15
Mon, 03 Jun 2024 23:43:15 GMT

_Version update only_

## 0.7.14
Thu, 30 May 2024 00:13:05 GMT

_Version update only_

## 0.7.13
Wed, 29 May 2024 02:03:50 GMT

_Version update only_

## 0.7.12
Wed, 29 May 2024 00:10:52 GMT

_Version update only_

## 0.7.11
Tue, 28 May 2024 15:10:09 GMT

_Version update only_

## 0.7.10
Tue, 28 May 2024 00:09:47 GMT

_Version update only_

## 0.7.9
Sat, 25 May 2024 04:54:07 GMT

_Version update only_

## 0.7.8
Fri, 24 May 2024 00:15:08 GMT

_Version update only_

## 0.7.7
Thu, 23 May 2024 02:26:56 GMT

_Version update only_

## 0.7.6
Thu, 16 May 2024 15:10:22 GMT

_Version update only_

## 0.7.5
Wed, 15 May 2024 23:42:58 GMT

_Version update only_

## 0.7.4
Wed, 15 May 2024 06:04:17 GMT

_Version update only_

## 0.7.3
Fri, 10 May 2024 05:33:34 GMT

_Version update only_

## 0.7.2
Wed, 08 May 2024 22:23:50 GMT

_Version update only_

## 0.7.1
Mon, 06 May 2024 15:11:04 GMT

_Version update only_

## 0.7.0
Thu, 18 Apr 2024 23:19:43 GMT

### Minor changes

- Add support for Rush subspaces

## 0.6.43
Wed, 10 Apr 2024 15:10:09 GMT

_Version update only_

## 0.6.42
Tue, 19 Mar 2024 15:10:18 GMT

_Version update only_

## 0.6.41
Fri, 15 Mar 2024 00:12:40 GMT

_Version update only_

## 0.6.40
Tue, 05 Mar 2024 01:19:24 GMT

_Version update only_

## 0.6.39
Sun, 03 Mar 2024 20:58:13 GMT

_Version update only_

## 0.6.38
Sat, 02 Mar 2024 02:22:24 GMT

_Version update only_

## 0.6.37
Fri, 01 Mar 2024 01:10:08 GMT

_Version update only_

## 0.6.36
Thu, 29 Feb 2024 07:11:45 GMT

_Version update only_

## 0.6.35
Wed, 28 Feb 2024 16:09:27 GMT

_Version update only_

## 0.6.34
Sat, 24 Feb 2024 23:02:51 GMT

_Version update only_

## 0.6.33
Thu, 22 Feb 2024 01:36:09 GMT

_Version update only_

## 0.6.32
Wed, 21 Feb 2024 21:45:28 GMT

_Version update only_

## 0.6.31
Wed, 21 Feb 2024 08:55:47 GMT

_Version update only_

## 0.6.30
Tue, 20 Feb 2024 21:45:10 GMT

_Version update only_

## 0.6.29
Tue, 20 Feb 2024 16:10:53 GMT

_Version update only_

## 0.6.28
Mon, 19 Feb 2024 21:54:27 GMT

_Version update only_

## 0.6.27
Sat, 17 Feb 2024 06:24:35 GMT

### Patches

- Fix broken link to API documentation

## 0.6.26
Thu, 08 Feb 2024 01:09:21 GMT

_Version update only_

## 0.6.25
Wed, 07 Feb 2024 01:11:18 GMT

_Version update only_

## 0.6.24
Mon, 05 Feb 2024 23:46:52 GMT

_Version update only_

## 0.6.23
Thu, 25 Jan 2024 01:09:30 GMT

_Version update only_

## 0.6.22
Tue, 23 Jan 2024 20:12:58 GMT

_Version update only_

## 0.6.21
Tue, 23 Jan 2024 16:15:06 GMT

_Version update only_

## 0.6.20
Tue, 16 Jan 2024 18:30:11 GMT

_Version update only_

## 0.6.19
Wed, 03 Jan 2024 00:31:18 GMT

_Version update only_

## 0.6.18
Wed, 20 Dec 2023 01:09:45 GMT

_Version update only_

## 0.6.17
Tue, 12 Dec 2023 00:20:33 GMT

### Patches

- Fix an issue with the `folderToCopy` option, where the folder contents would be copied into a subfolder instead of into the target folder root.

## 0.6.16
Thu, 07 Dec 2023 03:44:13 GMT

_Version update only_

## 0.6.15
Tue, 05 Dec 2023 01:10:16 GMT

_Version update only_

## 0.6.14
Thu, 16 Nov 2023 01:09:56 GMT

### Patches

- Links that target a path outside of the source directory can now be ignored using "patternsToInclude" and "patternsToExclude" options

## 0.6.13
Fri, 10 Nov 2023 18:02:04 GMT

_Version update only_

## 0.6.12
Wed, 01 Nov 2023 23:11:35 GMT

### Patches

- Fix line endings in published package.

## 0.6.11
Mon, 30 Oct 2023 23:36:37 GMT

_Version update only_

## 0.6.10
Sun, 01 Oct 2023 02:56:30 GMT

_Version update only_

## 0.6.9
Sat, 30 Sep 2023 00:20:51 GMT

### Patches

- Ensure the "folderToCopy" field is included in generated archives

## 0.6.8
Thu, 28 Sep 2023 20:53:17 GMT

_Version update only_

## 0.6.7
Wed, 27 Sep 2023 00:21:38 GMT

_Version update only_

## 0.6.6
Tue, 26 Sep 2023 21:02:30 GMT

_Version update only_

## 0.6.5
Tue, 26 Sep 2023 09:30:33 GMT

### Patches

- Update type-only imports to include the type modifier.

## 0.6.4
Mon, 25 Sep 2023 23:38:28 GMT

_Version update only_

## 0.6.3
Fri, 22 Sep 2023 00:05:50 GMT

_Version update only_

## 0.6.2
Tue, 19 Sep 2023 15:21:52 GMT

_Version update only_

## 0.6.1
Tue, 19 Sep 2023 00:36:30 GMT

_Version update only_

## 0.6.0
Fri, 15 Sep 2023 00:36:58 GMT

### Minor changes

- Update @types/node from 14 to 18

## 0.5.3
Wed, 13 Sep 2023 00:32:29 GMT

_Version update only_

## 0.5.2
Wed, 06 Sep 2023 19:00:39 GMT

### Patches

- Fix an issue where subdirectory inclusion patterns (ex. "src/subdir/**/*") would get ignored during extraction

## 0.5.1
Thu, 24 Aug 2023 15:20:46 GMT

_Version update only_

## 0.5.0
Wed, 23 Aug 2023 00:20:45 GMT

### Minor changes

- Add option field dependenciesConfigurations in PackageExtractor to filter files for third party dependencies

## 0.4.1
Tue, 08 Aug 2023 07:10:40 GMT

_Version update only_

## 0.4.0
Fri, 04 Aug 2023 15:22:44 GMT

### Minor changes

- Include an API for getting files that are included in a npm package.

## 0.3.13
Mon, 31 Jul 2023 15:19:05 GMT

_Version update only_

## 0.3.12
Sat, 29 Jul 2023 00:22:51 GMT

_Version update only_

## 0.3.11
Thu, 20 Jul 2023 20:47:28 GMT

_Version update only_

## 0.3.10
Wed, 19 Jul 2023 00:20:31 GMT

_Version update only_

## 0.3.9
Fri, 14 Jul 2023 15:20:45 GMT

_Version update only_

## 0.3.8
Thu, 13 Jul 2023 00:22:37 GMT

_Version update only_

## 0.3.7
Wed, 12 Jul 2023 15:20:39 GMT

_Version update only_

## 0.3.6
Wed, 12 Jul 2023 00:23:29 GMT

_Version update only_

## 0.3.5
Fri, 07 Jul 2023 00:19:32 GMT

_Version update only_

## 0.3.4
Thu, 06 Jul 2023 00:16:20 GMT

_Version update only_

## 0.3.3
Tue, 04 Jul 2023 00:18:47 GMT

_Version update only_

## 0.3.2
Mon, 26 Jun 2023 23:45:21 GMT

### Patches

- Fix patternsToInclude and patternsToExclude filters when provided patterns target subdirectories of folders that do not match the provided patterns

## 0.3.1
Mon, 19 Jun 2023 22:40:21 GMT

_Version update only_

## 0.3.0
Sat, 17 Jun 2023 00:21:54 GMT

### Minor changes

- Allow for include and exclude filters to be provided for projects. This allows for an additional layer of filtering when extracting a package.

## 0.2.18
Thu, 15 Jun 2023 00:21:02 GMT

_Version update only_

## 0.2.17
Wed, 14 Jun 2023 00:19:42 GMT

_Version update only_

## 0.2.16
Tue, 13 Jun 2023 15:17:20 GMT

_Version update only_

## 0.2.15
Tue, 13 Jun 2023 01:49:01 GMT

### Patches

- Bump webpack to v5.82.1

## 0.2.14
Fri, 09 Jun 2023 18:05:35 GMT

_Version update only_

## 0.2.13
Fri, 09 Jun 2023 15:23:15 GMT

_Version update only_

## 0.2.12
Fri, 09 Jun 2023 00:19:49 GMT

_Version update only_

## 0.2.11
Thu, 08 Jun 2023 15:21:17 GMT

_Version update only_

## 0.2.10
Thu, 08 Jun 2023 00:20:02 GMT

_Version update only_

## 0.2.9
Wed, 07 Jun 2023 22:45:17 GMT

_Version update only_

## 0.2.8
Tue, 06 Jun 2023 02:52:51 GMT

_Version update only_

## 0.2.7
Mon, 05 Jun 2023 21:45:21 GMT

_Version update only_

## 0.2.6
Fri, 02 Jun 2023 02:01:12 GMT

_Version update only_

## 0.2.5
Mon, 29 May 2023 15:21:15 GMT

_Version update only_

## 0.2.4
Mon, 22 May 2023 06:34:33 GMT

_Version update only_

## 0.2.3
Fri, 12 May 2023 00:23:05 GMT

_Version update only_

## 0.2.2
Fri, 05 May 2023 00:23:06 GMT

### Patches

- Export typings for the extractor-metadata.json file

## 0.2.1
Thu, 04 May 2023 00:20:28 GMT

_Version update only_

## 0.2.0
Wed, 03 May 2023 00:17:46 GMT

### Minor changes

- Bundle the `create-links` script to ensure any imports that are added in the future don't cause issues.

## 0.1.3
Mon, 01 May 2023 15:23:19 GMT

_Version update only_

## 0.1.2
Sat, 29 Apr 2023 00:23:03 GMT

_Version update only_

## 0.1.1
Fri, 28 Apr 2023 19:36:47 GMT

### Patches

- Fix typings reference in package.json

## 0.1.0
Thu, 27 Apr 2023 17:18:42 GMT

### Minor changes

- Create new @rushstack/package-extractor package allowing for deployment of a target package and associated dependencies

