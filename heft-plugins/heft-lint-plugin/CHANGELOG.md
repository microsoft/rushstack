# Change Log - @rushstack/heft-lint-plugin

This log was last generated on Thu, 31 Dec 2026 01:20:09 GMT and should not be manually modified.

## 1.4.8
Thu, 31 Dec 2026 01:20:09 GMT

_Version update only_

## 1.4.7
Wed, 30 Dec 2026 00:16:39 GMT

_Version update only_

## 1.4.6
Mon, 21 Dec 2026 01:01:45 GMT

_Version update only_

## 1.4.5
Tue, 15 Dec 2026 06:04:48 GMT

_Version update only_

## 1.4.4
Wed, 09 Dec 2026 01:19:41 GMT

_Version update only_

## 1.4.3
Fri, 27 Nov 2026 02:53:51 GMT

_Version update only_

## 1.4.2
Fri, 30 Oct 2026 21:34:21 GMT

_Version update only_

## 1.4.1
Tue, 27 Oct 2026 00:20:25 GMT

_Version update only_

## 1.4.0
Tue, 06 Oct 2026 00:04:37 GMT

### Minor changes

- Add a `lintInWatchMode` option that lints changed files and files with earlier failures on each watch run. Fix the ESLint cache treating a file with a suppressed message as passing when it also had unsuppressed warnings or errors.

## 1.3.1
Mon, 28 Sep 2026 20:08:27 GMT

_Version update only_

## 1.3.0
Tue, 22 Sep 2026 17:35:41 GMT

### Minor changes

- Lint files selected by ESLint flat config even when they are not part of the TypeScript program.

## 1.2.27
Mon, 14 Sep 2026 22:42:32 GMT

_Version update only_

## 1.2.26
Sat, 05 Sep 2026 00:15:08 GMT

_Version update only_

## 1.2.25
Fri, 21 Aug 2026 15:16:34 GMT

_Version update only_

## 1.2.24
Thu, 20 Aug 2026 00:16:38 GMT

_Version update only_

## 1.2.23
Fri, 14 Aug 2026 00:18:07 GMT

_Version update only_

## 1.2.22
Tue, 21 Jul 2026 02:53:23 GMT

_Version update only_

## 1.2.21
Fri, 17 Jul 2026 00:16:00 GMT

_Version update only_

## 1.2.20
Thu, 16 Jul 2026 00:16:13 GMT

_Version update only_

## 1.2.19
Sat, 13 Jun 2026 00:16:19 GMT

_Version update only_

## 1.2.18
Mon, 08 Jun 2026 15:15:50 GMT

_Version update only_

## 1.2.17
Mon, 20 Apr 2026 23:31:13 GMT

_Version update only_

## 1.2.16
Mon, 20 Apr 2026 15:15:24 GMT

_Version update only_

## 1.2.15
Sat, 18 Apr 2026 03:47:10 GMT

_Version update only_

## 1.2.14
Sat, 18 Apr 2026 00:15:16 GMT

### Patches

- Bump semver.

## 1.2.13
Fri, 17 Apr 2026 15:14:57 GMT

_Version update only_

## 1.2.12
Fri, 10 Apr 2026 22:46:34 GMT

_Version update only_

## 1.2.11
Thu, 09 Apr 2026 00:15:07 GMT

_Version update only_

## 1.2.10
Sat, 04 Apr 2026 00:14:00 GMT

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
Thu, 19 Feb 2026 00:04:52 GMT

### Minor changes

- Normalize package layout. CommonJS is now under `lib-commonjs`, DTS is now under `lib-dts`, and ESM is now under `lib-esm`. Imports to `lib` still work as before, handled by the `"exports"` field in `package.json`.

## 1.1.17
Sat, 07 Feb 2026 01:13:26 GMT

_Version update only_

## 1.1.16
Wed, 04 Feb 2026 20:42:47 GMT

_Version update only_

## 1.1.15
Wed, 04 Feb 2026 16:13:27 GMT

_Version update only_

## 1.1.14
Fri, 30 Jan 2026 01:16:13 GMT

_Version update only_

## 1.1.13
Thu, 08 Jan 2026 01:12:30 GMT

_Version update only_

## 1.1.12
Wed, 07 Jan 2026 01:12:25 GMT

_Version update only_

## 1.1.11
Mon, 05 Jan 2026 16:12:49 GMT

_Version update only_

## 1.1.10
Sat, 06 Dec 2025 01:12:28 GMT

_Version update only_

## 1.1.9
Wed, 03 Dec 2025 01:12:28 GMT

### Patches

- Stabilize the hash suffix in the linter cache file by using tsconfig path hash instead of file list hash

## 1.1.8
Fri, 21 Nov 2025 16:13:56 GMT

_Version update only_

## 1.1.7
Wed, 12 Nov 2025 01:57:54 GMT

### Patches

- Forward suppressed messages to formatters.

## 1.1.6
Wed, 12 Nov 2025 01:12:56 GMT

_Version update only_

## 1.1.5
Tue, 11 Nov 2025 16:13:26 GMT

### Patches

- Ensure that `parserOptions.tsconfigRootDir` is set for use by custom lint rules.

## 1.1.4
Tue, 04 Nov 2025 08:15:14 GMT

### Patches

- Fix bug where TypeScript program is not reused in ESLint 9.

## 1.1.3
Fri, 24 Oct 2025 00:13:38 GMT

_Version update only_

## 1.1.2
Wed, 22 Oct 2025 00:57:54 GMT

_Version update only_

## 1.1.1
Wed, 08 Oct 2025 00:13:29 GMT

_Version update only_

## 1.1.0
Fri, 03 Oct 2025 20:09:59 GMT

### Minor changes

- Normalize import of builtin modules to use the `node:` protocol.

## 1.0.0
Tue, 30 Sep 2025 23:57:45 GMT

### Breaking changes

- Release Heft version 1.0.0

## 0.7.7
Tue, 30 Sep 2025 20:33:51 GMT

_Version update only_

## 0.7.6
Fri, 12 Sep 2025 15:13:07 GMT

_Version update only_

## 0.7.5
Thu, 11 Sep 2025 00:22:31 GMT

_Version update only_

## 0.7.4
Tue, 19 Aug 2025 20:45:02 GMT

_Version update only_

## 0.7.3
Fri, 01 Aug 2025 00:12:49 GMT

_Version update only_

## 0.7.2
Mon, 28 Jul 2025 15:11:56 GMT

_Version update only_

## 0.7.1
Wed, 23 Jul 2025 20:55:57 GMT

_Version update only_

## 0.7.0
Thu, 26 Jun 2025 18:57:04 GMT

### Minor changes

- Add support for ESLint 9. When using ESLint 9, the configuration will be loaded from `eslint.config.js`, and flat configs will be required by the Heft plugin

## 0.6.1
Sat, 21 Jun 2025 00:13:15 GMT

_Version update only_

## 0.6.0
Fri, 06 Jun 2025 00:11:09 GMT

### Minor changes

- Add support for using heft-lint-plugin standalone without a typescript phase

## 0.5.38
Tue, 13 May 2025 02:09:20 GMT

_Version update only_

## 0.5.37
Thu, 01 May 2025 15:11:33 GMT

_Version update only_

## 0.5.36
Thu, 01 May 2025 00:11:12 GMT

_Version update only_

## 0.5.35
Fri, 25 Apr 2025 00:11:32 GMT

_Version update only_

## 0.5.34
Mon, 21 Apr 2025 22:24:25 GMT

_Version update only_

## 0.5.33
Thu, 17 Apr 2025 00:11:21 GMT

_Version update only_

## 0.5.32
Tue, 15 Apr 2025 15:11:57 GMT

_Version update only_

## 0.5.31
Wed, 09 Apr 2025 00:11:02 GMT

_Version update only_

## 0.5.30
Fri, 04 Apr 2025 18:34:35 GMT

_Version update only_

## 0.5.29
Tue, 25 Mar 2025 15:11:16 GMT

_Version update only_

## 0.5.28
Tue, 25 Mar 2025 00:12:04 GMT

### Patches

- Fix the `--fix` argument when the file only contains fixable issues.

## 0.5.27
Wed, 12 Mar 2025 22:41:36 GMT

_Version update only_

## 0.5.26
Wed, 12 Mar 2025 00:11:31 GMT

_Version update only_

## 0.5.25
Tue, 11 Mar 2025 02:12:33 GMT

_Version update only_

## 0.5.24
Tue, 11 Mar 2025 00:11:25 GMT

_Version update only_

## 0.5.23
Thu, 06 Mar 2025 01:10:42 GMT

### Patches

- Fix an issue where the cache is only populated for incremental TypeScript builds.

## 0.5.22
Sat, 01 Mar 2025 07:23:16 GMT

_Version update only_

## 0.5.21
Sat, 01 Mar 2025 05:00:09 GMT

_Version update only_

## 0.5.20
Thu, 27 Feb 2025 01:10:39 GMT

_Version update only_

## 0.5.19
Wed, 26 Feb 2025 16:11:11 GMT

_Version update only_

## 0.5.18
Tue, 25 Feb 2025 01:11:55 GMT

### Patches

- Add verbose logging around finding the lint config file.

## 0.5.17
Sat, 22 Feb 2025 01:11:12 GMT

_Version update only_

## 0.5.16
Wed, 19 Feb 2025 18:53:48 GMT

_Version update only_

## 0.5.15
Wed, 12 Feb 2025 01:10:52 GMT

_Version update only_

## 0.5.14
Thu, 30 Jan 2025 16:10:36 GMT

_Version update only_

## 0.5.13
Thu, 30 Jan 2025 01:11:42 GMT

_Version update only_

## 0.5.12
Thu, 09 Jan 2025 01:10:10 GMT

_Version update only_

## 0.5.11
Tue, 07 Jan 2025 22:17:32 GMT

_Version update only_

## 0.5.10
Sat, 14 Dec 2024 01:11:07 GMT

_Version update only_

## 0.5.9
Mon, 09 Dec 2024 20:31:43 GMT

_Version update only_

## 0.5.8
Tue, 03 Dec 2024 16:11:08 GMT

_Version update only_

## 0.5.7
Sat, 23 Nov 2024 01:18:55 GMT

_Version update only_

## 0.5.6
Fri, 22 Nov 2024 01:10:43 GMT

_Version update only_

## 0.5.5
Thu, 24 Oct 2024 00:15:48 GMT

_Version update only_

## 0.5.4
Mon, 21 Oct 2024 18:50:10 GMT

_Version update only_

## 0.5.3
Thu, 17 Oct 2024 08:35:06 GMT

_Version update only_

## 0.5.2
Wed, 16 Oct 2024 00:11:20 GMT

_Version update only_

## 0.5.1
Tue, 15 Oct 2024 00:12:31 GMT

_Version update only_

## 0.5.0
Thu, 10 Oct 2024 00:11:51 GMT

### Minor changes

- Add an option `sarifLogPath` that, when specified, will emit logs in the SARIF format: https://sarifweb.azurewebsites.net/. Note that this is only supported by ESLint.

## 0.4.6
Wed, 02 Oct 2024 00:11:19 GMT

_Version update only_

## 0.4.5
Tue, 01 Oct 2024 00:11:28 GMT

_Version update only_

## 0.4.4
Mon, 30 Sep 2024 15:12:19 GMT

_Version update only_

## 0.4.3
Fri, 13 Sep 2024 00:11:43 GMT

_Version update only_

## 0.4.2
Tue, 10 Sep 2024 20:08:11 GMT

_Version update only_

## 0.4.1
Wed, 21 Aug 2024 05:43:04 GMT

_Version update only_

## 0.4.0
Wed, 14 Aug 2024 22:37:32 GMT

### Minor changes

- Add autofix functionality for ESLint and TSLint. Fixes can now be applied by providing the "--fix" command-line argument, or setting the "alwaysFix" plugin option to "true"

### Patches

- Unintrusively disable "--fix" mode when running in "--production" mode

## 0.3.48
Tue, 13 Aug 2024 18:17:05 GMT

### Patches

- Supported linters (ESLint, TSLint) are now loaded asynchronously

## 0.3.47
Mon, 12 Aug 2024 22:16:04 GMT

_Version update only_

## 0.3.46
Fri, 02 Aug 2024 17:26:42 GMT

_Version update only_

## 0.3.45
Sat, 27 Jul 2024 00:10:27 GMT

### Patches

- Include CHANGELOG.md in published releases again

## 0.3.44
Wed, 24 Jul 2024 00:12:14 GMT

_Version update only_

## 0.3.43
Wed, 17 Jul 2024 06:55:09 GMT

_Version update only_

## 0.3.42
Wed, 17 Jul 2024 00:11:19 GMT

_Version update only_

## 0.3.41
Tue, 16 Jul 2024 00:36:22 GMT

_Version update only_

## 0.3.40
Thu, 27 Jun 2024 21:01:36 GMT

_Version update only_

## 0.3.39
Mon, 03 Jun 2024 23:43:15 GMT

_Version update only_

## 0.3.38
Thu, 30 May 2024 00:13:05 GMT

_Version update only_

## 0.3.37
Wed, 29 May 2024 02:03:50 GMT

_Version update only_

## 0.3.36
Wed, 29 May 2024 00:10:52 GMT

_Version update only_

## 0.3.35
Tue, 28 May 2024 15:10:09 GMT

_Version update only_

## 0.3.34
Tue, 28 May 2024 00:09:47 GMT

_Version update only_

## 0.3.33
Sat, 25 May 2024 04:54:07 GMT

_Version update only_

## 0.3.32
Fri, 24 May 2024 00:15:09 GMT

_Version update only_

## 0.3.31
Thu, 23 May 2024 02:26:56 GMT

_Version update only_

## 0.3.30
Thu, 16 May 2024 15:10:22 GMT

_Version update only_

## 0.3.29
Wed, 15 May 2024 23:42:58 GMT

_Version update only_

## 0.3.28
Wed, 15 May 2024 06:04:17 GMT

_Version update only_

## 0.3.27
Fri, 10 May 2024 05:33:34 GMT

_Version update only_

## 0.3.26
Wed, 08 May 2024 22:23:51 GMT

_Version update only_

## 0.3.25
Mon, 06 May 2024 15:11:04 GMT

_Version update only_

## 0.3.24
Wed, 10 Apr 2024 15:10:09 GMT

_Version update only_

## 0.3.23
Thu, 28 Mar 2024 22:42:23 GMT

_Version update only_

## 0.3.22
Tue, 19 Mar 2024 15:10:18 GMT

_Version update only_

## 0.3.21
Fri, 15 Mar 2024 00:12:40 GMT

_Version update only_

## 0.3.20
Tue, 05 Mar 2024 01:19:24 GMT

_Version update only_

## 0.3.19
Sun, 03 Mar 2024 20:58:13 GMT

_Version update only_

## 0.3.18
Sat, 02 Mar 2024 02:22:24 GMT

_Version update only_

## 0.3.17
Fri, 01 Mar 2024 01:10:08 GMT

_Version update only_

## 0.3.16
Thu, 29 Feb 2024 07:11:45 GMT

_Version update only_

## 0.3.15
Wed, 28 Feb 2024 16:09:27 GMT

_Version update only_

## 0.3.14
Sat, 24 Feb 2024 23:02:51 GMT

_Version update only_

## 0.3.13
Thu, 22 Feb 2024 01:36:09 GMT

_Version update only_

## 0.3.12
Wed, 21 Feb 2024 21:45:28 GMT

_Version update only_

## 0.3.11
Wed, 21 Feb 2024 08:55:47 GMT

_Version update only_

## 0.3.10
Tue, 20 Feb 2024 21:45:10 GMT

_Version update only_

## 0.3.9
Tue, 20 Feb 2024 16:10:53 GMT

_Version update only_

## 0.3.8
Mon, 19 Feb 2024 21:54:26 GMT

_Version update only_

## 0.3.7
Sat, 17 Feb 2024 06:24:35 GMT

_Version update only_

## 0.3.6
Thu, 08 Feb 2024 01:09:21 GMT

_Version update only_

## 0.3.5
Wed, 07 Feb 2024 01:11:18 GMT

_Version update only_

## 0.3.4
Mon, 05 Feb 2024 23:46:52 GMT

_Version update only_

## 0.3.3
Thu, 25 Jan 2024 01:09:30 GMT

_Version update only_

## 0.3.2
Tue, 23 Jan 2024 20:12:58 GMT

_Version update only_

## 0.3.1
Tue, 23 Jan 2024 16:15:05 GMT

_Version update only_

## 0.3.0
Tue, 16 Jan 2024 18:30:10 GMT

### Minor changes

- Add support for TypeScript 5.3

## 0.2.16
Wed, 03 Jan 2024 00:31:18 GMT

_Version update only_

## 0.2.15
Wed, 20 Dec 2023 01:09:46 GMT

_Version update only_

## 0.2.14
Thu, 07 Dec 2023 03:44:13 GMT

_Version update only_

## 0.2.13
Tue, 05 Dec 2023 01:10:16 GMT

_Version update only_

## 0.2.12
Fri, 10 Nov 2023 18:02:04 GMT

_Version update only_

## 0.2.11
Wed, 01 Nov 2023 23:11:35 GMT

### Patches

- Fix line endings in published package.

## 0.2.10
Mon, 30 Oct 2023 23:36:38 GMT

_Version update only_

## 0.2.9
Sun, 01 Oct 2023 02:56:30 GMT

_Version update only_

## 0.2.8
Sat, 30 Sep 2023 00:20:51 GMT

_Version update only_

## 0.2.7
Thu, 28 Sep 2023 20:53:17 GMT

_Version update only_

## 0.2.6
Wed, 27 Sep 2023 00:21:38 GMT

_Version update only_

## 0.2.5
Tue, 26 Sep 2023 21:02:30 GMT

_Version update only_

## 0.2.4
Tue, 26 Sep 2023 09:30:33 GMT

### Patches

- Update type-only imports to include the type modifier.

## 0.2.3
Mon, 25 Sep 2023 23:38:28 GMT

_Version update only_

## 0.2.2
Fri, 22 Sep 2023 00:05:51 GMT

_Version update only_

## 0.2.1
Tue, 19 Sep 2023 15:21:51 GMT

_Version update only_

## 0.2.0
Fri, 15 Sep 2023 00:36:58 GMT

### Minor changes

- Update @types/node from 14 to 18

### Patches

- Reduce verbosity by only printing the "not supported in watch mode" warning during the initial build.

## 0.1.22
Tue, 08 Aug 2023 07:10:40 GMT

_Version update only_

## 0.1.21
Sat, 29 Jul 2023 00:22:51 GMT

_Version update only_

## 0.1.20
Thu, 20 Jul 2023 20:47:29 GMT

_Version update only_

## 0.1.19
Wed, 19 Jul 2023 00:20:31 GMT

### Patches

- Updated semver dependency

## 0.1.18
Fri, 14 Jul 2023 15:20:45 GMT

### Patches

- Treat a malformed cache file the same as no cache file (i.e. recheck everything) instead of throwing an error..

## 0.1.17
Thu, 13 Jul 2023 00:22:37 GMT

_Version update only_

## 0.1.16
Wed, 12 Jul 2023 15:20:40 GMT

_Version update only_

## 0.1.15
Wed, 12 Jul 2023 00:23:29 GMT

_Version update only_

## 0.1.14
Fri, 07 Jul 2023 00:19:33 GMT

_Version update only_

## 0.1.13
Thu, 06 Jul 2023 00:16:20 GMT

_Version update only_

## 0.1.12
Tue, 04 Jul 2023 00:18:47 GMT

_Version update only_

## 0.1.11
Mon, 19 Jun 2023 22:40:21 GMT

_Version update only_

## 0.1.10
Thu, 15 Jun 2023 00:21:02 GMT

_Version update only_

## 0.1.9
Wed, 14 Jun 2023 00:19:42 GMT

_Version update only_

## 0.1.8
Tue, 13 Jun 2023 15:17:20 GMT

_Version update only_

## 0.1.7
Tue, 13 Jun 2023 01:49:01 GMT

_Version update only_

## 0.1.6
Fri, 09 Jun 2023 18:05:35 GMT

_Version update only_

## 0.1.5
Fri, 09 Jun 2023 00:19:49 GMT

_Version update only_

## 0.1.4
Thu, 08 Jun 2023 15:21:17 GMT

_Version update only_

## 0.1.3
Thu, 08 Jun 2023 00:20:02 GMT

### Patches

- Use the temp folder instead of the cache folder.

## 0.1.2
Wed, 07 Jun 2023 22:45:16 GMT

_Version update only_

## 0.1.1
Mon, 05 Jun 2023 21:45:21 GMT

### Patches

- Fix a regression that caused this error: "[build:lint] The create() function for rule ___ did not return an object."

## 0.1.0
Fri, 02 Jun 2023 02:01:12 GMT

### Minor changes

- Prepare for official release.

