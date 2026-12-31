# Change Log - @microsoft/api-documenter

This log was last generated on Thu, 31 Dec 2026 01:20:08 GMT and should not be manually modified.

## 7.30.26
Thu, 31 Dec 2026 01:20:08 GMT

_Version update only_

## 7.30.25
Wed, 30 Dec 2026 00:16:39 GMT

_Version update only_

## 7.30.24
Mon, 21 Dec 2026 01:01:45 GMT

_Version update only_

## 7.30.23
Tue, 15 Dec 2026 06:04:48 GMT

_Version update only_

## 7.30.22
Wed, 09 Dec 2026 01:19:41 GMT

_Version update only_

## 7.30.21
Fri, 27 Nov 2026 02:53:51 GMT

_Version update only_

## 7.30.20
Fri, 30 Oct 2026 21:34:20 GMT

_Version update only_

## 7.30.19
Tue, 27 Oct 2026 00:20:25 GMT

_Version update only_

## 7.30.18
Tue, 06 Oct 2026 00:04:37 GMT

_Version update only_

## 7.30.17
Mon, 28 Sep 2026 20:08:26 GMT

### Patches

- Update js-yaml dependency to ~4.3.2 to address security advisories for CPU consumption with certain inputs.

## 7.30.16
Tue, 22 Sep 2026 17:35:41 GMT

### Patches

- Update the `@microsoft/tsdoc` dependency to `~0.17.0`.

## 7.30.15
Mon, 14 Sep 2026 22:42:32 GMT

_Version update only_

## 7.30.14
Sat, 05 Sep 2026 00:15:08 GMT

_Version update only_

## 7.30.13
Fri, 21 Aug 2026 15:16:34 GMT

_Version update only_

## 7.30.12
Thu, 20 Aug 2026 00:16:38 GMT

_Version update only_

## 7.30.11
Fri, 14 Aug 2026 00:18:07 GMT

_Version update only_

## 7.30.10
Tue, 21 Jul 2026 02:53:22 GMT

_Version update only_

## 7.30.9
Fri, 17 Jul 2026 00:15:59 GMT

### Patches

- Replace `@override` with the `override` keyword.

## 7.30.8
Thu, 16 Jul 2026 00:16:13 GMT

_Version update only_

## 7.30.7
Sat, 13 Jun 2026 00:16:19 GMT

_Version update only_

## 7.30.6
Mon, 08 Jun 2026 15:15:49 GMT

_Version update only_

## 7.30.5
Mon, 20 Apr 2026 23:31:13 GMT

_Version update only_

## 7.30.4
Mon, 20 Apr 2026 15:15:24 GMT

_Version update only_

## 7.30.3
Sat, 18 Apr 2026 03:47:09 GMT

_Version update only_

## 7.30.2
Sat, 18 Apr 2026 00:15:16 GMT

_Version update only_

## 7.30.1
Fri, 17 Apr 2026 15:14:57 GMT

_Version update only_

## 7.30.0
Fri, 10 Apr 2026 22:46:34 GMT

### Minor changes

- Add support for @defaultValue in Markdown and Yaml documenters

## 7.29.11
Thu, 09 Apr 2026 00:15:07 GMT

_Version update only_

## 7.29.10
Sat, 04 Apr 2026 00:14:00 GMT

_Version update only_

## 7.29.9
Wed, 01 Apr 2026 15:13:38 GMT

_Version update only_

## 7.29.8
Tue, 31 Mar 2026 15:14:14 GMT

_Version update only_

## 7.29.7
Mon, 09 Mar 2026 15:14:08 GMT

_Version update only_

## 7.29.6
Wed, 25 Feb 2026 21:39:42 GMT

_Version update only_

## 7.29.5
Wed, 25 Feb 2026 00:34:29 GMT

_Version update only_

## 7.29.4
Tue, 24 Feb 2026 01:13:27 GMT

_Version update only_

## 7.29.3
Mon, 23 Feb 2026 00:42:21 GMT

_Version update only_

## 7.29.2
Fri, 20 Feb 2026 16:14:49 GMT

_Version update only_

## 7.29.1
Fri, 20 Feb 2026 00:15:03 GMT

### Patches

- Add `"node"` condition before `"import"` in the `"exports"` map so that Node.js uses the CJS output (which handles extensionless imports), while bundlers still use ESM via `"import"`. Fixes https://github.com/microsoft/rushstack/issues/5644.

## 7.29.0
Thu, 19 Feb 2026 00:04:52 GMT

### Minor changes

- Normalize package layout. CommonJS is now under `lib-commonjs`, DTS is now under `lib-dts`, and ESM is now under `lib-esm`. Imports to `lib` still work as before, handled by the `"exports"` field in `package.json`.

## 7.28.9
Sat, 07 Feb 2026 01:13:26 GMT

_Version update only_

## 7.28.8
Wed, 04 Feb 2026 20:42:47 GMT

_Version update only_

## 7.28.7
Wed, 04 Feb 2026 16:13:27 GMT

_Version update only_

## 7.28.6
Fri, 30 Jan 2026 01:16:13 GMT

_Version update only_

## 7.28.5
Thu, 08 Jan 2026 01:12:30 GMT

_Version update only_

## 7.28.4
Wed, 07 Jan 2026 01:12:24 GMT

_Version update only_

## 7.28.3
Mon, 05 Jan 2026 16:12:49 GMT

_Version update only_

## 7.28.2
Sat, 06 Dec 2025 01:12:28 GMT

_Version update only_

## 7.28.1
Fri, 21 Nov 2025 16:13:56 GMT

_Version update only_

## 7.28.0
Wed, 12 Nov 2025 01:12:56 GMT

### Minor changes

- Bump the `@microsoft/tsdoc` dependency to `~0.16.0`.

## 7.27.4
Tue, 04 Nov 2025 08:15:14 GMT

_Version update only_

## 7.27.3
Fri, 24 Oct 2025 00:13:38 GMT

_Version update only_

## 7.27.2
Wed, 22 Oct 2025 00:57:54 GMT

_Version update only_

## 7.27.1
Wed, 08 Oct 2025 00:13:28 GMT

_Version update only_

## 7.27.0
Fri, 03 Oct 2025 20:09:59 GMT

### Minor changes

- Normalize import of builtin modules to use the `node:` protocol.

## 7.26.36
Tue, 30 Sep 2025 23:57:45 GMT

_Version update only_

## 7.26.35
Tue, 30 Sep 2025 20:33:50 GMT

### Patches

- Upgraded `js-yaml` dependency

## 7.26.34
Fri, 12 Sep 2025 15:13:07 GMT

_Version update only_

## 7.26.33
Thu, 11 Sep 2025 00:22:31 GMT

_Version update only_

## 7.26.32
Tue, 19 Aug 2025 20:45:02 GMT

_Version update only_

## 7.26.31
Fri, 01 Aug 2025 00:12:48 GMT

_Version update only_

## 7.26.30
Wed, 23 Jul 2025 20:55:57 GMT

_Version update only_

## 7.26.29
Tue, 24 Jun 2025 00:11:43 GMT

### Patches

- Ensure a new line is inserted after rendering a table

## 7.26.28
Sat, 21 Jun 2025 00:13:15 GMT

_Version update only_

## 7.26.27
Tue, 13 May 2025 02:09:20 GMT

_Version update only_

## 7.26.26
Thu, 01 May 2025 15:11:33 GMT

_Version update only_

## 7.26.25
Thu, 01 May 2025 00:11:12 GMT

_Version update only_

## 7.26.24
Fri, 25 Apr 2025 00:11:32 GMT

_Version update only_

## 7.26.23
Mon, 21 Apr 2025 22:24:25 GMT

_Version update only_

## 7.26.22
Thu, 17 Apr 2025 00:11:21 GMT

_Version update only_

## 7.26.21
Tue, 15 Apr 2025 15:11:57 GMT

_Version update only_

## 7.26.20
Wed, 09 Apr 2025 00:11:02 GMT

_Version update only_

## 7.26.19
Fri, 04 Apr 2025 18:34:35 GMT

_Version update only_

## 7.26.18
Tue, 25 Mar 2025 15:11:15 GMT

_Version update only_

## 7.26.17
Wed, 12 Mar 2025 22:41:36 GMT

_Version update only_

## 7.26.16
Wed, 12 Mar 2025 00:11:31 GMT

_Version update only_

## 7.26.15
Tue, 11 Mar 2025 02:12:33 GMT

_Version update only_

## 7.26.14
Tue, 11 Mar 2025 00:11:25 GMT

_Version update only_

## 7.26.13
Sat, 01 Mar 2025 05:00:09 GMT

_Version update only_

## 7.26.12
Thu, 27 Feb 2025 01:10:39 GMT

_Version update only_

## 7.26.11
Wed, 26 Feb 2025 16:11:11 GMT

_Version update only_

## 7.26.10
Sat, 22 Feb 2025 01:11:11 GMT

_Version update only_

## 7.26.9
Wed, 19 Feb 2025 18:53:48 GMT

_Version update only_

## 7.26.8
Wed, 12 Feb 2025 01:10:52 GMT

_Version update only_

## 7.26.7
Thu, 30 Jan 2025 16:10:36 GMT

_Version update only_

## 7.26.6
Thu, 30 Jan 2025 01:11:42 GMT

_Version update only_

## 7.26.5
Thu, 09 Jan 2025 01:10:10 GMT

_Version update only_

## 7.26.4
Tue, 07 Jan 2025 22:17:32 GMT

_Version update only_

## 7.26.3
Sat, 14 Dec 2024 01:11:07 GMT

_Version update only_

## 7.26.2
Mon, 09 Dec 2024 20:31:43 GMT

_Version update only_

## 7.26.1
Tue, 03 Dec 2024 16:11:07 GMT

_Version update only_

## 7.26.0
Sat, 23 Nov 2024 01:18:55 GMT

### Minor changes

- Update TSDoc dependencies.

## 7.25.22
Fri, 22 Nov 2024 01:10:43 GMT

_Version update only_

## 7.25.21
Thu, 24 Oct 2024 00:15:47 GMT

_Version update only_

## 7.25.20
Mon, 21 Oct 2024 18:50:09 GMT

_Version update only_

## 7.25.19
Thu, 17 Oct 2024 08:35:06 GMT

_Version update only_

## 7.25.18
Tue, 15 Oct 2024 00:12:31 GMT

_Version update only_

## 7.25.17
Wed, 02 Oct 2024 00:11:19 GMT

_Version update only_

## 7.25.16
Tue, 01 Oct 2024 00:11:28 GMT

_Version update only_

## 7.25.15
Mon, 30 Sep 2024 15:12:19 GMT

_Version update only_

## 7.25.14
Fri, 13 Sep 2024 00:11:42 GMT

_Version update only_

## 7.25.13
Tue, 10 Sep 2024 20:08:11 GMT

_Version update only_

## 7.25.12
Wed, 21 Aug 2024 05:43:04 GMT

_Version update only_

## 7.25.11
Mon, 12 Aug 2024 22:16:04 GMT

_Version update only_

## 7.25.10
Fri, 02 Aug 2024 17:26:42 GMT

_Version update only_

## 7.25.9
Sat, 27 Jul 2024 00:10:27 GMT

### Patches

- Include CHANGELOG.md in published releases again

## 7.25.8
Wed, 24 Jul 2024 00:12:14 GMT

_Version update only_

## 7.25.7
Wed, 17 Jul 2024 06:55:09 GMT

_Version update only_

## 7.25.6
Wed, 17 Jul 2024 00:11:19 GMT

_Version update only_

## 7.25.5
Tue, 16 Jul 2024 00:36:21 GMT

_Version update only_

## 7.25.4
Thu, 27 Jun 2024 21:01:36 GMT

_Version update only_

## 7.25.3
Mon, 03 Jun 2024 23:43:15 GMT

_Version update only_

## 7.25.2
Thu, 30 May 2024 00:13:05 GMT

### Patches

- Include missing `type` modifiers on type-only exports.

## 7.25.1
Wed, 29 May 2024 02:03:50 GMT

_Version update only_

## 7.25.0
Wed, 29 May 2024 00:10:52 GMT

### Minor changes

- Bump TSDoc dependencies.

## 7.24.13
Tue, 28 May 2024 15:10:09 GMT

_Version update only_

## 7.24.12
Tue, 28 May 2024 00:09:47 GMT

_Version update only_

## 7.24.11
Sat, 25 May 2024 04:54:07 GMT

_Version update only_

## 7.24.10
Fri, 24 May 2024 00:15:08 GMT

_Version update only_

## 7.24.9
Thu, 23 May 2024 02:26:56 GMT

_Version update only_

## 7.24.8
Thu, 16 May 2024 15:10:22 GMT

_Version update only_

## 7.24.7
Wed, 15 May 2024 23:42:58 GMT

_Version update only_

## 7.24.6
Wed, 15 May 2024 06:04:17 GMT

_Version update only_

## 7.24.5
Fri, 10 May 2024 05:33:33 GMT

_Version update only_

## 7.24.4
Wed, 08 May 2024 22:23:50 GMT

_Version update only_

## 7.24.3
Mon, 06 May 2024 15:11:04 GMT

_Version update only_

## 7.24.2
Wed, 10 Apr 2024 15:10:09 GMT

_Version update only_

## 7.24.1
Tue, 19 Mar 2024 15:10:18 GMT

_Version update only_

## 7.24.0
Sat, 16 Mar 2024 00:11:37 GMT

### Minor changes

- Emit HTML tags for tables instead of Markdown code.

## 7.23.38
Fri, 15 Mar 2024 00:12:40 GMT

_Version update only_

## 7.23.37
Tue, 05 Mar 2024 01:19:24 GMT

_Version update only_

## 7.23.36
Sun, 03 Mar 2024 20:58:12 GMT

_Version update only_

## 7.23.35
Sat, 02 Mar 2024 02:22:23 GMT

_Version update only_

## 7.23.34
Fri, 01 Mar 2024 01:10:08 GMT

_Version update only_

## 7.23.33
Thu, 29 Feb 2024 07:11:45 GMT

_Version update only_

## 7.23.32
Wed, 28 Feb 2024 16:09:27 GMT

_Version update only_

## 7.23.31
Sat, 24 Feb 2024 23:02:51 GMT

_Version update only_

## 7.23.30
Thu, 22 Feb 2024 01:36:09 GMT

_Version update only_

## 7.23.29
Wed, 21 Feb 2024 21:45:28 GMT

### Patches

- Replace the dependency on the `colors` package with `Colorize` from `@rushstack/terminal`.

## 7.23.28
Wed, 21 Feb 2024 08:55:47 GMT

_Version update only_

## 7.23.27
Tue, 20 Feb 2024 21:45:10 GMT

_Version update only_

## 7.23.26
Tue, 20 Feb 2024 16:10:52 GMT

_Version update only_

## 7.23.25
Mon, 19 Feb 2024 21:54:27 GMT

_Version update only_

## 7.23.24
Sat, 17 Feb 2024 06:24:34 GMT

### Patches

- Fix broken link to API documentation

## 7.23.23
Thu, 08 Feb 2024 01:09:21 GMT

_Version update only_

## 7.23.22
Wed, 07 Feb 2024 01:11:18 GMT

_Version update only_

## 7.23.21
Mon, 05 Feb 2024 23:46:52 GMT

_Version update only_

## 7.23.20
Thu, 25 Jan 2024 01:09:30 GMT

_Version update only_

## 7.23.19
Tue, 23 Jan 2024 20:12:57 GMT

_Version update only_

## 7.23.18
Tue, 23 Jan 2024 16:15:05 GMT

_Version update only_

## 7.23.17
Tue, 16 Jan 2024 18:30:11 GMT

_Version update only_

## 7.23.16
Wed, 03 Jan 2024 00:31:18 GMT

_Version update only_

## 7.23.15
Wed, 20 Dec 2023 01:09:45 GMT

_Version update only_

## 7.23.14
Thu, 07 Dec 2023 03:44:13 GMT

_Version update only_

## 7.23.13
Tue, 05 Dec 2023 01:10:16 GMT

_Version update only_

## 7.23.12
Fri, 10 Nov 2023 18:02:04 GMT

_Version update only_

## 7.23.11
Wed, 01 Nov 2023 23:11:35 GMT

### Patches

- Fix line endings in published package.

## 7.23.10
Mon, 30 Oct 2023 23:36:37 GMT

_Version update only_

## 7.23.9
Sun, 01 Oct 2023 02:56:29 GMT

_Version update only_

## 7.23.8
Sat, 30 Sep 2023 00:20:51 GMT

### Patches

- Add notes for @alpha items when encountered. Mimics the existing behavior for @beta items.

## 7.23.7
Thu, 28 Sep 2023 20:53:17 GMT

_Version update only_

## 7.23.6
Wed, 27 Sep 2023 00:21:38 GMT

_Version update only_

## 7.23.5
Tue, 26 Sep 2023 21:02:30 GMT

_Version update only_

## 7.23.4
Tue, 26 Sep 2023 09:30:33 GMT

### Patches

- Update type-only imports to include the type modifier.

## 7.23.3
Mon, 25 Sep 2023 23:38:28 GMT

_Version update only_

## 7.23.2
Fri, 22 Sep 2023 00:05:50 GMT

_Version update only_

## 7.23.1
Tue, 19 Sep 2023 15:21:51 GMT

_Version update only_

## 7.23.0
Fri, 15 Sep 2023 00:36:58 GMT

### Minor changes

- Update @types/node from 14 to 18

## 7.22.33
Tue, 08 Aug 2023 07:10:39 GMT

_Version update only_

## 7.22.32
Mon, 31 Jul 2023 15:19:05 GMT

_Version update only_

## 7.22.31
Sat, 29 Jul 2023 00:22:50 GMT

_Version update only_

## 7.22.30
Thu, 20 Jul 2023 20:47:28 GMT

_Version update only_

## 7.22.29
Wed, 19 Jul 2023 00:20:31 GMT

_Version update only_

## 7.22.28
Fri, 14 Jul 2023 15:20:45 GMT

_Version update only_

## 7.22.27
Thu, 13 Jul 2023 00:22:37 GMT

_Version update only_

## 7.22.26
Wed, 12 Jul 2023 15:20:39 GMT

_Version update only_

## 7.22.25
Wed, 12 Jul 2023 00:23:29 GMT

_Version update only_

## 7.22.24
Fri, 07 Jul 2023 00:19:32 GMT

_Version update only_

## 7.22.23
Thu, 06 Jul 2023 00:16:19 GMT

_Version update only_

## 7.22.22
Tue, 04 Jul 2023 00:18:47 GMT

_Version update only_

## 7.22.21
Mon, 19 Jun 2023 22:40:21 GMT

_Version update only_

## 7.22.20
Thu, 15 Jun 2023 00:21:01 GMT

_Version update only_

## 7.22.19
Wed, 14 Jun 2023 00:19:42 GMT

_Version update only_

## 7.22.18
Tue, 13 Jun 2023 15:17:20 GMT

_Version update only_

## 7.22.17
Tue, 13 Jun 2023 01:49:01 GMT

_Version update only_

## 7.22.16
Fri, 09 Jun 2023 18:05:34 GMT

_Version update only_

## 7.22.15
Fri, 09 Jun 2023 15:23:15 GMT

_Version update only_

## 7.22.14
Fri, 09 Jun 2023 00:19:49 GMT

_Version update only_

## 7.22.13
Thu, 08 Jun 2023 15:21:17 GMT

_Version update only_

## 7.22.12
Thu, 08 Jun 2023 00:20:02 GMT

_Version update only_

## 7.22.11
Wed, 07 Jun 2023 22:45:16 GMT

_Version update only_

## 7.22.10
Tue, 06 Jun 2023 02:52:51 GMT

_Version update only_

## 7.22.9
Mon, 05 Jun 2023 21:45:21 GMT

_Version update only_

## 7.22.8
Fri, 02 Jun 2023 02:01:12 GMT

_Version update only_

## 7.22.7
Mon, 29 May 2023 15:21:15 GMT

_Version update only_

## 7.22.6
Mon, 22 May 2023 06:34:33 GMT

_Version update only_

## 7.22.5
Fri, 12 May 2023 00:23:05 GMT

_Version update only_

## 7.22.4
Thu, 04 May 2023 00:20:28 GMT

_Version update only_

## 7.22.3
Mon, 01 May 2023 15:23:19 GMT

_Version update only_

## 7.22.2
Sat, 29 Apr 2023 00:23:02 GMT

_Version update only_

## 7.22.1
Thu, 27 Apr 2023 17:18:42 GMT

_Version update only_

## 7.22.0
Thu, 27 Apr 2023 00:22:57 GMT

### Minor changes

- Update OfficeYamlDocumenter to label all samples as TypeScript and no longer escape asterisks.

## 7.21.7
Tue, 04 Apr 2023 22:36:28 GMT

_Version update only_

## 7.21.6
Sat, 18 Mar 2023 00:20:56 GMT

_Version update only_

## 7.21.5
Fri, 10 Feb 2023 01:18:50 GMT

_Version update only_

## 7.21.4
Sun, 05 Feb 2023 03:02:02 GMT

_Version update only_

## 7.21.3
Wed, 01 Feb 2023 02:16:34 GMT

_Version update only_

## 7.21.2
Mon, 30 Jan 2023 16:22:30 GMT

_Version update only_

## 7.21.1
Mon, 30 Jan 2023 00:55:44 GMT

_Version update only_

## 7.21.0
Sun, 29 Jan 2023 20:09:58 GMT

### Minor changes

- Fix an issue where `<b>`/`<i>` tags sometimes interfered with parsing of other Markdown on the same line; italics and boldface are now emitted using `*` and `_`

## 7.20.1
Thu, 26 Jan 2023 02:55:10 GMT

_Version update only_

## 7.20.0
Wed, 25 Jan 2023 07:26:55 GMT

### Minor changes

- Display the 'abstract' modifier for classes and members (GitHub #3661)

## 7.19.28
Wed, 18 Jan 2023 22:44:12 GMT

_Version update only_

## 7.19.27
Tue, 20 Dec 2022 01:18:22 GMT

_Version update only_

## 7.19.26
Fri, 09 Dec 2022 16:18:28 GMT

_Version update only_

## 7.19.25
Tue, 29 Nov 2022 01:16:49 GMT

_Version update only_

## 7.19.24
Tue, 08 Nov 2022 01:20:55 GMT

_Version update only_

## 7.19.23
Wed, 26 Oct 2022 00:16:16 GMT

### Patches

- Update the @microsoft/tsdoc dependency version to 0.14.2.

## 7.19.22
Mon, 17 Oct 2022 22:14:21 GMT

_Version update only_

## 7.19.21
Mon, 17 Oct 2022 15:16:00 GMT

_Version update only_

## 7.19.20
Fri, 14 Oct 2022 15:26:31 GMT

_Version update only_

## 7.19.19
Thu, 13 Oct 2022 00:20:15 GMT

_Version update only_

## 7.19.18
Tue, 11 Oct 2022 23:49:12 GMT

_Version update only_

## 7.19.17
Mon, 10 Oct 2022 15:23:44 GMT

_Version update only_

## 7.19.16
Thu, 29 Sep 2022 07:13:06 GMT

_Version update only_

## 7.19.15
Tue, 27 Sep 2022 22:17:20 GMT

_Version update only_

## 7.19.14
Wed, 21 Sep 2022 20:21:10 GMT

_Version update only_

## 7.19.13
Thu, 15 Sep 2022 00:18:51 GMT

_Version update only_

## 7.19.12
Tue, 13 Sep 2022 00:16:55 GMT

_Version update only_

## 7.19.11
Mon, 12 Sep 2022 22:27:48 GMT

_Version update only_

## 7.19.10
Fri, 02 Sep 2022 17:48:43 GMT

_Version update only_

## 7.19.9
Wed, 31 Aug 2022 01:45:06 GMT

_Version update only_

## 7.19.8
Wed, 31 Aug 2022 00:42:46 GMT

_Version update only_

## 7.19.7
Wed, 24 Aug 2022 03:01:22 GMT

_Version update only_

## 7.19.6
Wed, 24 Aug 2022 00:14:38 GMT

_Version update only_

## 7.19.5
Fri, 19 Aug 2022 00:17:19 GMT

_Version update only_

## 7.19.4
Wed, 10 Aug 2022 09:52:12 GMT

_Version update only_

## 7.19.3
Wed, 10 Aug 2022 08:12:16 GMT

_Version update only_

## 7.19.2
Wed, 03 Aug 2022 18:40:35 GMT

_Version update only_

## 7.19.1
Mon, 01 Aug 2022 02:45:32 GMT

_Version update only_

## 7.19.0
Thu, 21 Jul 2022 23:30:27 GMT

### Minor changes

- Add showInheritedMembers config to api-documenter that allows it to show an API item's inherited members.

## 7.18.4
Thu, 21 Jul 2022 00:16:14 GMT

_Version update only_

## 7.18.3
Wed, 13 Jul 2022 21:31:13 GMT

_Version update only_

## 7.18.2
Fri, 08 Jul 2022 15:17:46 GMT

_Version update only_

## 7.18.1
Mon, 04 Jul 2022 15:15:13 GMT

_Version update only_

## 7.18.0
Thu, 30 Jun 2022 04:48:53 GMT

### Minor changes

- Show protected and readonly modifiers for relevant API items

## 7.17.26
Tue, 28 Jun 2022 22:47:13 GMT

_Version update only_

## 7.17.25
Tue, 28 Jun 2022 00:23:32 GMT

_Version update only_

## 7.17.24
Mon, 27 Jun 2022 18:43:09 GMT

_Version update only_

## 7.17.23
Sat, 25 Jun 2022 21:00:40 GMT

### Patches

- Minor change to support the new ApiInitializerMixin mixin.

## 7.17.22
Sat, 25 Jun 2022 01:54:29 GMT

_Version update only_

## 7.17.21
Fri, 24 Jun 2022 07:16:47 GMT

_Version update only_

## 7.17.20
Thu, 23 Jun 2022 22:14:24 GMT

_Version update only_

## 7.17.19
Fri, 17 Jun 2022 09:17:54 GMT

_Version update only_

## 7.17.18
Fri, 17 Jun 2022 00:16:18 GMT

_Version update only_

## 7.17.17
Tue, 07 Jun 2022 09:37:04 GMT

_Version update only_

## 7.17.16
Wed, 25 May 2022 22:25:07 GMT

_Version update only_

## 7.17.15
Thu, 19 May 2022 15:13:20 GMT

_Version update only_

## 7.17.14
Sat, 14 May 2022 03:01:27 GMT

_Version update only_

## 7.17.13
Tue, 10 May 2022 01:20:43 GMT

_Version update only_

## 7.17.12
Wed, 04 May 2022 23:29:13 GMT

_Version update only_

## 7.17.11
Tue, 26 Apr 2022 00:10:15 GMT

_Version update only_

## 7.17.10
Sat, 23 Apr 2022 02:13:06 GMT

_Version update only_

## 7.17.9
Fri, 15 Apr 2022 00:12:36 GMT

_Version update only_

## 7.17.8
Wed, 13 Apr 2022 15:12:40 GMT

_Version update only_

## 7.17.7
Tue, 12 Apr 2022 23:29:34 GMT

_Version update only_

## 7.17.6
Tue, 12 Apr 2022 02:58:32 GMT

### Patches

- Update TSDoc dependencies.

## 7.17.5
Sat, 09 Apr 2022 19:07:48 GMT

_Version update only_

## 7.17.4
Sat, 09 Apr 2022 02:24:26 GMT

### Patches

- Rename the "master" branch to "main".

## 7.17.3
Fri, 08 Apr 2022 20:05:59 GMT

_Version update only_

## 7.17.2
Wed, 06 Apr 2022 22:35:23 GMT

_Version update only_

## 7.17.1
Tue, 05 Apr 2022 15:12:22 GMT

### Patches

- Update requirement set links in OfficeYamlDocumenter

## 7.17.0
Thu, 31 Mar 2022 02:06:05 GMT

### Minor changes

- Updated api-documenter to surface whether a parameter is optional.

## 7.16.0
Sat, 19 Mar 2022 08:05:37 GMT

### Minor changes

- Add --yaml-format flag for `api-documenter yaml` command, which allows for choosing between UDP (DocFX 2.x) and SDP (DocFX 3.x)

## 7.15.4
Tue, 15 Mar 2022 19:15:53 GMT

_Version update only_

## 7.15.3
Fri, 11 Feb 2022 10:30:25 GMT

_Version update only_

## 7.15.2
Wed, 09 Feb 2022 16:18:11 GMT

### Patches

- Adding PowerPoint option to OfficeYamlDocumenter API set mapping

## 7.15.1
Tue, 25 Jan 2022 01:11:07 GMT

_Version update only_

## 7.15.0
Fri, 21 Jan 2022 01:10:41 GMT

### Minor changes

- Add support for type aliases to the YAML output format.

## 7.14.2
Thu, 20 Jan 2022 02:43:46 GMT

_Version update only_

## 7.14.1
Wed, 05 Jan 2022 16:07:47 GMT

_Version update only_

## 7.14.0
Wed, 05 Jan 2022 01:09:53 GMT

### Minor changes

- Add support for @example when generating yaml

## 7.13.78
Mon, 27 Dec 2021 16:10:40 GMT

_Version update only_

## 7.13.77
Tue, 14 Dec 2021 19:27:51 GMT

_Version update only_

## 7.13.76
Thu, 09 Dec 2021 20:34:41 GMT

_Version update only_

## 7.13.75
Thu, 09 Dec 2021 00:21:54 GMT

_Version update only_

## 7.13.74
Wed, 08 Dec 2021 19:05:08 GMT

_Version update only_

## 7.13.73
Wed, 08 Dec 2021 16:14:05 GMT

_Version update only_

## 7.13.72
Mon, 06 Dec 2021 16:08:32 GMT

_Version update only_

## 7.13.71
Fri, 03 Dec 2021 03:05:22 GMT

_Version update only_

## 7.13.70
Tue, 30 Nov 2021 20:18:41 GMT

_Version update only_

## 7.13.69
Mon, 29 Nov 2021 07:26:16 GMT

_Version update only_

## 7.13.68
Tue, 09 Nov 2021 01:09:37 GMT

### Patches

- Links to enum members go to the enum page in markdown output

## 7.13.67
Sat, 06 Nov 2021 00:09:13 GMT

_Version update only_

## 7.13.66
Fri, 05 Nov 2021 15:09:18 GMT

_Version update only_

## 7.13.65
Thu, 28 Oct 2021 00:08:22 GMT

_Version update only_

## 7.13.64
Wed, 27 Oct 2021 00:08:14 GMT

### Patches

- Update the package.json repository field to include the directory property.

## 7.13.63
Wed, 13 Oct 2021 15:09:54 GMT

_Version update only_

## 7.13.62
Fri, 08 Oct 2021 09:35:07 GMT

_Version update only_

## 7.13.61
Fri, 08 Oct 2021 08:08:34 GMT

_Version update only_

## 7.13.60
Thu, 07 Oct 2021 23:43:12 GMT

_Version update only_

## 7.13.59
Thu, 07 Oct 2021 07:13:35 GMT

_Version update only_

## 7.13.58
Wed, 06 Oct 2021 15:08:25 GMT

_Version update only_

## 7.13.57
Wed, 06 Oct 2021 02:41:48 GMT

_Version update only_

## 7.13.56
Tue, 05 Oct 2021 15:08:38 GMT

_Version update only_

## 7.13.55
Mon, 04 Oct 2021 15:10:18 GMT

_Version update only_

## 7.13.54
Fri, 24 Sep 2021 00:09:29 GMT

_Version update only_

## 7.13.53
Thu, 23 Sep 2021 00:10:40 GMT

### Patches

- Upgrade the `@types/node` dependency to version to version 12.

## 7.13.52
Wed, 22 Sep 2021 03:27:12 GMT

_Version update only_

## 7.13.51
Wed, 22 Sep 2021 00:09:32 GMT

_Version update only_

## 7.13.50
Sat, 18 Sep 2021 03:05:57 GMT

_Version update only_

## 7.13.49
Tue, 14 Sep 2021 01:17:04 GMT

_Version update only_

## 7.13.48
Mon, 13 Sep 2021 15:07:05 GMT

_Version update only_

## 7.13.47
Fri, 10 Sep 2021 15:08:28 GMT

_Version update only_

## 7.13.46
Wed, 08 Sep 2021 19:06:22 GMT

_Version update only_

## 7.13.45
Wed, 08 Sep 2021 00:08:03 GMT

_Version update only_

## 7.13.44
Fri, 03 Sep 2021 00:09:09 GMT

_Version update only_

## 7.13.43
Thu, 02 Sep 2021 00:06:51 GMT

### Patches

- Remove redundant newline in fenced code blocks

## 7.13.42
Tue, 31 Aug 2021 00:07:11 GMT

_Version update only_

## 7.13.41
Fri, 27 Aug 2021 00:07:25 GMT

_Version update only_

## 7.13.40
Fri, 20 Aug 2021 15:08:10 GMT

_Version update only_

## 7.13.39
Fri, 13 Aug 2021 00:09:14 GMT

_Version update only_

## 7.13.38
Thu, 12 Aug 2021 18:11:18 GMT

_Version update only_

## 7.13.37
Thu, 12 Aug 2021 01:28:38 GMT

_Version update only_

## 7.13.36
Wed, 11 Aug 2021 23:14:17 GMT

_Version update only_

## 7.13.35
Wed, 11 Aug 2021 00:07:21 GMT

_Version update only_

## 7.13.34
Sat, 31 Jul 2021 00:52:11 GMT

_Version update only_

## 7.13.33
Wed, 14 Jul 2021 15:06:29 GMT

_Version update only_

## 7.13.32
Tue, 13 Jul 2021 23:00:33 GMT

_Version update only_

## 7.13.31
Mon, 12 Jul 2021 23:08:26 GMT

_Version update only_

## 7.13.30
Thu, 08 Jul 2021 23:41:17 GMT

_Version update only_

## 7.13.29
Thu, 08 Jul 2021 06:00:48 GMT

_Version update only_

## 7.13.28
Thu, 01 Jul 2021 15:08:27 GMT

_Version update only_

## 7.13.27
Wed, 30 Jun 2021 19:16:19 GMT

_Version update only_

## 7.13.26
Wed, 30 Jun 2021 15:06:54 GMT

_Version update only_

## 7.13.25
Wed, 30 Jun 2021 01:37:17 GMT

_Version update only_

## 7.13.24
Fri, 25 Jun 2021 00:08:28 GMT

_Version update only_

## 7.13.23
Fri, 18 Jun 2021 06:23:05 GMT

_Version update only_

## 7.13.22
Wed, 16 Jun 2021 18:53:52 GMT

_Version update only_

## 7.13.21
Wed, 16 Jun 2021 15:07:24 GMT

_Version update only_

## 7.13.20
Tue, 15 Jun 2021 20:38:35 GMT

_Version update only_

## 7.13.19
Fri, 11 Jun 2021 23:26:16 GMT

_Version update only_

## 7.13.18
Fri, 11 Jun 2021 00:34:02 GMT

_Version update only_

## 7.13.17
Thu, 10 Jun 2021 15:08:16 GMT

_Version update only_

## 7.13.16
Fri, 04 Jun 2021 19:59:53 GMT

_Version update only_

## 7.13.15
Fri, 04 Jun 2021 15:08:20 GMT

_Version update only_

## 7.13.14
Fri, 04 Jun 2021 00:08:34 GMT

_Version update only_

## 7.13.13
Tue, 01 Jun 2021 18:29:26 GMT

_Version update only_

## 7.13.12
Sat, 29 May 2021 01:05:06 GMT

_Version update only_

## 7.13.11
Fri, 28 May 2021 06:19:57 GMT

_Version update only_

## 7.13.10
Tue, 25 May 2021 00:12:21 GMT

_Version update only_

## 7.13.9
Wed, 19 May 2021 00:11:39 GMT

_Version update only_

## 7.13.8
Thu, 13 May 2021 01:52:46 GMT

_Version update only_

## 7.13.7
Tue, 11 May 2021 22:19:17 GMT

_Version update only_

## 7.13.6
Mon, 03 May 2021 15:10:28 GMT

_Version update only_

## 7.13.5
Thu, 29 Apr 2021 23:26:50 GMT

_Version update only_

## 7.13.4
Thu, 29 Apr 2021 01:07:29 GMT

_Version update only_

## 7.13.3
Fri, 23 Apr 2021 22:00:06 GMT

_Version update only_

## 7.13.2
Fri, 23 Apr 2021 15:11:20 GMT

_Version update only_

## 7.13.1
Wed, 21 Apr 2021 15:12:27 GMT

_Version update only_

## 7.13.0
Tue, 20 Apr 2021 04:59:51 GMT

### Minor changes

- Add support for projects that define custom tags using a tsdoc.json file

## 7.12.22
Thu, 15 Apr 2021 02:59:25 GMT

_Version update only_

## 7.12.21
Mon, 12 Apr 2021 15:10:28 GMT

### Patches

- split events from properties

## 7.12.20
Thu, 08 Apr 2021 20:41:54 GMT

_Version update only_

## 7.12.19
Thu, 08 Apr 2021 06:05:31 GMT

_Version update only_

## 7.12.18
Thu, 08 Apr 2021 00:10:18 GMT

_Version update only_

## 7.12.17
Tue, 06 Apr 2021 15:14:22 GMT

_Version update only_

## 7.12.16
Wed, 31 Mar 2021 15:10:36 GMT

_Version update only_

## 7.12.15
Mon, 29 Mar 2021 05:02:06 GMT

_Version update only_

## 7.12.14
Fri, 19 Mar 2021 22:31:37 GMT

_Version update only_

## 7.12.13
Wed, 17 Mar 2021 05:04:37 GMT

_Version update only_

## 7.12.12
Fri, 12 Mar 2021 01:13:27 GMT

_Version update only_

## 7.12.11
Wed, 10 Mar 2021 06:23:29 GMT

_Version update only_

## 7.12.10
Wed, 10 Mar 2021 05:10:05 GMT

_Version update only_

## 7.12.9
Thu, 04 Mar 2021 01:11:31 GMT

_Version update only_

## 7.12.8
Tue, 02 Mar 2021 23:25:05 GMT

_Version update only_

## 7.12.7
Fri, 05 Feb 2021 16:10:42 GMT

_Version update only_

## 7.12.6
Fri, 22 Jan 2021 05:39:22 GMT

_Version update only_

## 7.12.5
Thu, 21 Jan 2021 04:19:00 GMT

_Version update only_

## 7.12.4
Wed, 13 Jan 2021 01:11:06 GMT

_Version update only_

## 7.12.3
Fri, 08 Jan 2021 07:28:50 GMT

_Version update only_

## 7.12.2
Wed, 06 Jan 2021 16:10:43 GMT

_Version update only_

## 7.12.1
Mon, 14 Dec 2020 16:12:20 GMT

### Patches

- change udp to sdp

## 7.12.0
Thu, 10 Dec 2020 23:25:49 GMT

### Minor changes

- Implement rendering of the "@decorator" TSDoc tag

## 7.11.3
Sat, 05 Dec 2020 01:11:23 GMT

_Version update only_

## 7.11.2
Tue, 01 Dec 2020 01:10:38 GMT

_Version update only_

## 7.11.1
Mon, 30 Nov 2020 16:11:50 GMT

_Version update only_

## 7.11.0
Wed, 18 Nov 2020 08:19:54 GMT

### Minor changes

- Both methods and properties can now be displayed as "optional" in the documentation

## 7.10.1
Wed, 18 Nov 2020 06:21:58 GMT

_Version update only_

## 7.10.0
Wed, 18 Nov 2020 03:15:22 GMT

### Minor changes

- Support for generating hyperlinks from type aliases

### Patches

- Marking optional properties on interface reference docs

## 7.9.33
Tue, 17 Nov 2020 01:17:38 GMT

_Version update only_

## 7.9.32
Mon, 16 Nov 2020 01:57:58 GMT

_Version update only_

## 7.9.31
Fri, 13 Nov 2020 01:11:00 GMT

_Version update only_

## 7.9.30
Thu, 12 Nov 2020 01:11:10 GMT

_Version update only_

## 7.9.29
Wed, 11 Nov 2020 01:08:58 GMT

_Version update only_

## 7.9.28
Tue, 10 Nov 2020 23:13:11 GMT

_Version update only_

## 7.9.27
Tue, 10 Nov 2020 16:11:42 GMT

_Version update only_

## 7.9.26
Sun, 08 Nov 2020 22:52:49 GMT

_Version update only_

## 7.9.25
Fri, 06 Nov 2020 16:09:30 GMT

_Version update only_

## 7.9.24
Tue, 03 Nov 2020 01:11:18 GMT

_Version update only_

## 7.9.23
Mon, 02 Nov 2020 16:12:05 GMT

_Version update only_

## 7.9.22
Fri, 30 Oct 2020 06:38:38 GMT

_Version update only_

## 7.9.21
Fri, 30 Oct 2020 00:10:14 GMT

_Version update only_

## 7.9.20
Thu, 29 Oct 2020 06:14:19 GMT

_Version update only_

## 7.9.19
Thu, 29 Oct 2020 00:11:33 GMT

_Version update only_

## 7.9.18
Wed, 28 Oct 2020 01:18:03 GMT

_Version update only_

## 7.9.17
Tue, 27 Oct 2020 15:10:13 GMT

_Version update only_

## 7.9.16
Sat, 24 Oct 2020 00:11:18 GMT

_Version update only_

## 7.9.15
Wed, 21 Oct 2020 05:09:44 GMT

_Version update only_

## 7.9.14
Wed, 21 Oct 2020 02:28:17 GMT

_Version update only_

## 7.9.13
Fri, 16 Oct 2020 23:32:58 GMT

_Version update only_

## 7.9.12
Thu, 15 Oct 2020 00:59:08 GMT

_Version update only_

## 7.9.11
Wed, 14 Oct 2020 23:30:14 GMT

_Version update only_

## 7.9.10
Tue, 13 Oct 2020 15:11:28 GMT

_Version update only_

## 7.9.9
Mon, 12 Oct 2020 15:11:16 GMT

_Version update only_

## 7.9.8
Fri, 09 Oct 2020 15:11:08 GMT

_Version update only_

## 7.9.7
Tue, 06 Oct 2020 00:24:06 GMT

_Version update only_

## 7.9.6
Mon, 05 Oct 2020 22:36:57 GMT

_Version update only_

## 7.9.5
Mon, 05 Oct 2020 15:10:42 GMT

_Version update only_

## 7.9.4
Fri, 02 Oct 2020 00:10:59 GMT

_Version update only_

## 7.9.3
Thu, 01 Oct 2020 20:27:16 GMT

_Version update only_

## 7.9.2
Thu, 01 Oct 2020 18:51:21 GMT

_Version update only_

## 7.9.1
Wed, 30 Sep 2020 18:39:17 GMT

### Patches

- Update to build with @rushstack/heft-node-rig

## 7.9.0
Wed, 30 Sep 2020 06:53:53 GMT

### Minor changes

- Upgrade compiler; the API now requires TypeScript 3.9 or newer

### Patches

- Update README.md

## 7.8.56
Tue, 22 Sep 2020 05:45:56 GMT

_Version update only_

## 7.8.55
Tue, 22 Sep 2020 01:45:31 GMT

_Version update only_

## 7.8.54
Tue, 22 Sep 2020 00:08:53 GMT

_Version update only_

## 7.8.53
Sat, 19 Sep 2020 04:37:26 GMT

_Version update only_

## 7.8.52
Sat, 19 Sep 2020 03:33:06 GMT

_Version update only_

## 7.8.51
Fri, 18 Sep 2020 22:57:24 GMT

_Version update only_

## 7.8.50
Fri, 18 Sep 2020 21:49:53 GMT

_Version update only_

## 7.8.49
Wed, 16 Sep 2020 05:30:25 GMT

_Version update only_

## 7.8.48
Tue, 15 Sep 2020 01:51:37 GMT

_Version update only_

## 7.8.47
Mon, 14 Sep 2020 15:09:48 GMT

_Version update only_

## 7.8.46
Sun, 13 Sep 2020 01:53:20 GMT

_Version update only_

## 7.8.45
Fri, 11 Sep 2020 02:13:35 GMT

_Version update only_

## 7.8.44
Wed, 09 Sep 2020 03:29:01 GMT

_Version update only_

## 7.8.43
Wed, 09 Sep 2020 00:38:48 GMT

_Version update only_

## 7.8.42
Mon, 07 Sep 2020 07:37:37 GMT

_Version update only_

## 7.8.41
Sat, 05 Sep 2020 18:56:35 GMT

_Version update only_

## 7.8.40
Fri, 04 Sep 2020 15:06:28 GMT

_Version update only_

## 7.8.39
Thu, 03 Sep 2020 15:09:59 GMT

_Version update only_

## 7.8.38
Wed, 02 Sep 2020 23:01:13 GMT

_Version update only_

## 7.8.37
Wed, 02 Sep 2020 15:10:17 GMT

_Version update only_

## 7.8.36
Thu, 27 Aug 2020 11:27:06 GMT

_Version update only_

## 7.8.35
Tue, 25 Aug 2020 00:10:12 GMT

_Version update only_

## 7.8.34
Mon, 24 Aug 2020 07:35:20 GMT

_Version update only_

## 7.8.33
Sat, 22 Aug 2020 05:55:42 GMT

_Version update only_

## 7.8.32
Fri, 21 Aug 2020 01:21:17 GMT

_Version update only_

## 7.8.31
Thu, 20 Aug 2020 18:41:47 GMT

_Version update only_

## 7.8.30
Thu, 20 Aug 2020 15:13:52 GMT

_Version update only_

## 7.8.29
Tue, 18 Aug 2020 23:59:42 GMT

_Version update only_

## 7.8.28
Tue, 18 Aug 2020 03:03:23 GMT

_Version update only_

## 7.8.27
Mon, 17 Aug 2020 05:31:53 GMT

_Version update only_

## 7.8.26
Mon, 17 Aug 2020 04:53:23 GMT

### Patches

- Fix an issue where an error was sometimes incorrectly reported: "The constructed subclass was not an instance of MarkdownDocumenterFeature"

## 7.8.25
Thu, 13 Aug 2020 09:26:39 GMT

_Version update only_

## 7.8.24
Thu, 13 Aug 2020 04:57:38 GMT

_Version update only_

## 7.8.23
Wed, 12 Aug 2020 00:10:05 GMT

### Patches

- Updated project to build with Heft

## 7.8.22
Wed, 05 Aug 2020 18:27:32 GMT

_Version update only_

## 7.8.21
Fri, 03 Jul 2020 15:09:04 GMT

_Version update only_

## 7.8.20
Fri, 03 Jul 2020 05:46:41 GMT

_Version update only_

## 7.8.19
Sat, 27 Jun 2020 00:09:38 GMT

_Version update only_

## 7.8.18
Fri, 26 Jun 2020 22:16:39 GMT

_Version update only_

## 7.8.17
Thu, 25 Jun 2020 06:43:35 GMT

_Version update only_

## 7.8.16
Wed, 24 Jun 2020 09:50:48 GMT

_Version update only_

## 7.8.15
Wed, 24 Jun 2020 09:04:28 GMT

_Version update only_

## 7.8.14
Sun, 21 Jun 2020 04:21:01 GMT

### Patches

- Improve the Markdown target to show hyperlinked "extends" and "implements" types for class and interface APIs

## 7.8.13
Mon, 15 Jun 2020 22:17:17 GMT

_Version update only_

## 7.8.12
Fri, 12 Jun 2020 09:19:21 GMT

_Version update only_

## 7.8.11
Wed, 10 Jun 2020 20:48:30 GMT

_Version update only_

## 7.8.10
Mon, 01 Jun 2020 08:34:17 GMT

_Version update only_

## 7.8.9
Sat, 30 May 2020 02:59:54 GMT

_Version update only_

## 7.8.8
Thu, 28 May 2020 05:59:02 GMT

_Version update only_

## 7.8.7
Wed, 27 May 2020 05:15:10 GMT

_Version update only_

## 7.8.6
Tue, 26 May 2020 23:00:25 GMT

_Version update only_

## 7.8.5
Fri, 22 May 2020 15:08:42 GMT

_Version update only_

## 7.8.4
Thu, 21 May 2020 23:09:44 GMT

_Version update only_

## 7.8.3
Thu, 21 May 2020 15:41:59 GMT

_Version update only_

## 7.8.2
Tue, 19 May 2020 15:08:19 GMT

_Version update only_

## 7.8.1
Fri, 15 May 2020 08:10:59 GMT

_Version update only_

## 7.8.0
Wed, 06 May 2020 08:23:45 GMT

### Minor changes

- For markdown output, parameter types and return types are now hyperlinked to the corresponding API item

## 7.7.20
Sat, 02 May 2020 00:08:16 GMT

_Version update only_

## 7.7.19
Fri, 24 Apr 2020 15:09:06 GMT

### Patches

- Properly encode xrefs that contain '#' characters.

## 7.7.18
Wed, 08 Apr 2020 04:07:33 GMT

_Version update only_

## 7.7.17
Fri, 03 Apr 2020 15:10:15 GMT

_Version update only_

## 7.7.16
Sun, 29 Mar 2020 00:04:12 GMT

_Version update only_

## 7.7.15
Sat, 28 Mar 2020 00:37:16 GMT

### Patches

- Upgrade to TSdoc 0.12.19

## 7.7.14
Wed, 18 Mar 2020 15:07:47 GMT

_Version update only_

## 7.7.13
Tue, 17 Mar 2020 23:55:58 GMT

### Patches

- Replace dependencies whose NPM scope was renamed from `@microsoft` to `@rushstack`

## 7.7.12
Tue, 28 Jan 2020 02:23:44 GMT

_Version update only_

## 7.7.11
Fri, 24 Jan 2020 00:27:39 GMT

_Version update only_

## 7.7.10
Thu, 23 Jan 2020 01:07:56 GMT

_Version update only_

## 7.7.9
Tue, 21 Jan 2020 21:56:13 GMT

_Version update only_

## 7.7.8
Sun, 19 Jan 2020 02:26:52 GMT

### Patches

- Upgrade Node typings to Node 10

## 7.7.7
Fri, 17 Jan 2020 01:08:23 GMT

_Version update only_

## 7.7.6
Tue, 14 Jan 2020 01:34:15 GMT

_Version update only_

## 7.7.5
Sat, 11 Jan 2020 05:18:23 GMT

_Version update only_

## 7.7.4
Thu, 09 Jan 2020 06:44:12 GMT

_Version update only_

## 7.7.3
Wed, 08 Jan 2020 00:11:30 GMT

_Version update only_

## 7.7.2
Wed, 04 Dec 2019 23:17:55 GMT

_Version update only_

## 7.7.1
Tue, 03 Dec 2019 03:17:43 GMT

_Version update only_

## 7.7.0
Sun, 24 Nov 2019 00:54:04 GMT

### Minor changes

- Add a new command-line option --new-docfx-namespaces to improve how namespaces are represented when generating YAML for DocFX
- Added support for `@throws`

## 7.6.1
Wed, 20 Nov 2019 06:14:28 GMT

_Version update only_

## 7.6.0
Fri, 15 Nov 2019 04:50:50 GMT

### Minor changes

- Make newline type for generated files configurable

## 7.5.8
Mon, 11 Nov 2019 16:07:56 GMT

_Version update only_

## 7.5.7
Wed, 06 Nov 2019 22:44:18 GMT

_Version update only_

## 7.5.6
Tue, 05 Nov 2019 06:49:28 GMT

_Version update only_

## 7.5.5
Tue, 05 Nov 2019 01:08:39 GMT

_Version update only_

## 7.5.4
Fri, 25 Oct 2019 15:08:54 GMT

_Version update only_

## 7.5.3
Tue, 22 Oct 2019 06:24:44 GMT

_Version update only_

## 7.5.2
Mon, 21 Oct 2019 05:22:43 GMT

_Version update only_

## 7.5.1
Fri, 18 Oct 2019 15:15:00 GMT

_Version update only_

## 7.5.0
Sun, 06 Oct 2019 00:27:39 GMT

### Minor changes

- For the markdown target, reorder the "Remarks" section to appear before the members for classes, interfaces, namespaces, and packages (GitHub #1550)

## 7.4.9
Fri, 04 Oct 2019 00:15:22 GMT

_Version update only_

## 7.4.8
Sun, 29 Sep 2019 23:56:29 GMT

### Patches

- Update repository URL

## 7.4.7
Wed, 25 Sep 2019 15:15:31 GMT

### Patches

- Disambiguate output files for items with colliding names

## 7.4.6
Tue, 24 Sep 2019 02:58:49 GMT

_Version update only_

## 7.4.5
Mon, 23 Sep 2019 15:14:55 GMT

_Version update only_

## 7.4.4
Fri, 20 Sep 2019 21:27:22 GMT

_Version update only_

## 7.4.3
Wed, 11 Sep 2019 19:56:23 GMT

### Patches

- Updating OfficeYamlDocumenter to account for new deeply linked types

## 7.4.2
Tue, 10 Sep 2019 22:32:23 GMT

### Patches

- Update documentation

## 7.4.1
Tue, 10 Sep 2019 20:38:33 GMT

### Patches

- Add support for emitting deeply linked types in YamlDocumenter

## 7.4.0
Fri, 06 Sep 2019 15:14:57 GMT

### Minor changes

- For the markdown target, generate an "index.md" file with an inventory of documented packages

### Patches

- (Experimental) Expand the API for API Documenter plugins

## 7.3.20
Thu, 05 Sep 2019 15:15:09 GMT

### Patches

- (Experimental) Introduce an API for writing API Documenter plugins

## 7.3.19
Wed, 04 Sep 2019 18:28:06 GMT

_Version update only_

## 7.3.18
Wed, 04 Sep 2019 15:15:37 GMT

### Patches

- Update TSDoc dependency to 0.12.14

## 7.3.17
Fri, 30 Aug 2019 00:14:32 GMT

_Version update only_

## 7.3.16
Tue, 13 Aug 2019 00:14:22 GMT

### Patches

- Improve algorithm for UID generation to prevent certain naming collisions (e.g. between static/instance members with the same name)

## 7.3.15
Mon, 12 Aug 2019 15:15:14 GMT

_Version update only_

## 7.3.14
Thu, 08 Aug 2019 15:14:17 GMT

_Version update only_

## 7.3.13
Thu, 08 Aug 2019 00:49:05 GMT

_Version update only_

## 7.3.12
Mon, 05 Aug 2019 22:04:32 GMT

_Version update only_

## 7.3.11
Tue, 23 Jul 2019 19:14:38 GMT

_Version update only_

## 7.3.10
Tue, 23 Jul 2019 01:13:01 GMT

### Patches

- Fix an issue where generated filenames sometimes mcontained invalid characters

## 7.3.9
Mon, 22 Jul 2019 19:13:10 GMT

_Version update only_

## 7.3.8
Fri, 12 Jul 2019 19:12:46 GMT

_Version update only_

## 7.3.7
Thu, 11 Jul 2019 19:13:08 GMT

_Version update only_

## 7.3.6
Tue, 09 Jul 2019 19:13:24 GMT

_Version update only_

## 7.3.5
Mon, 08 Jul 2019 19:12:18 GMT

_Version update only_

## 7.3.4
Sat, 29 Jun 2019 02:30:10 GMT

### Patches

- Avoid reporting a fatal error when an unknown block tag is encountered

## 7.3.3
Wed, 12 Jun 2019 19:12:33 GMT

_Version update only_

## 7.3.2
Tue, 11 Jun 2019 00:48:06 GMT

### Patches

- Add support for emitting type parameters in the YamlDocumenter

## 7.3.1
Thu, 06 Jun 2019 22:33:36 GMT

_Version update only_

## 7.3.0
Wed, 05 Jun 2019 19:12:34 GMT

### Minor changes

- Improved the experimental api-documenter generate command.

### Patches

- Fix an issue where TSDoc index selectors (ApiParameterListMixin.overloadIndex) started from 0, whereas TSDoc requires a nonzero number

## 7.2.2
Tue, 04 Jun 2019 05:51:53 GMT

_Version update only_

## 7.2.1
Mon, 27 May 2019 04:13:44 GMT

### Patches

- Improve the markdown generator to document class constructors

## 7.2.0
Thu, 16 May 2019 22:15:20 GMT

### Minor changes

- Add optional config file `api-documenter.json` to allow building custom Table of Contents for YamlDocumenter.

## 7.1.7
Mon, 13 May 2019 02:08:35 GMT

_Version update only_

## 7.1.6
Mon, 06 May 2019 20:46:21 GMT

_Version update only_

## 7.1.5
Mon, 06 May 2019 19:34:54 GMT

_Version update only_

## 7.1.4
Mon, 06 May 2019 19:11:16 GMT

_Version update only_

## 7.1.3
Tue, 30 Apr 2019 23:08:02 GMT

_Version update only_

## 7.1.2
Mon, 29 Apr 2019 19:13:03 GMT

### Patches

- Fix the "Home" link in the breadcrumb when viewing docs using GitHub's markdown renderer

## 7.1.1
Wed, 17 Apr 2019 19:12:31 GMT

### Patches

- Fix newline rendering when code blocks are used in tables

## 7.1.0
Tue, 16 Apr 2019 11:01:37 GMT

### Minor changes

- Initial stable release of API Extractor 7

### Patches

- Adding an extra newline to the OfficeYamlDocumenter Examples header insertion

## 7.0.51
Fri, 12 Apr 2019 06:13:16 GMT

_Version update only_

## 7.0.50
Thu, 11 Apr 2019 07:14:01 GMT

_Version update only_

## 7.0.49
Tue, 09 Apr 2019 05:31:01 GMT

### Patches

- Add 'do not edit' header to generated documentation files

## 7.0.48
Mon, 08 Apr 2019 19:12:52 GMT

_Version update only_

## 7.0.47
Sat, 06 Apr 2019 02:05:51 GMT

_Version update only_

## 7.0.46
Fri, 05 Apr 2019 04:16:17 GMT

_Version update only_

## 7.0.45
Wed, 03 Apr 2019 02:58:33 GMT

_Version update only_

## 7.0.44
Tue, 02 Apr 2019 01:12:02 GMT

_Version update only_

## 7.0.43
Sat, 30 Mar 2019 22:27:16 GMT

### Patches

- Add limited support for resolving @inheritDoc references to external packages by postprocessing them in api-documenter

## 7.0.42
Thu, 28 Mar 2019 19:14:27 GMT

_Version update only_

## 7.0.41
Wed, 27 Mar 2019 19:57:45 GMT

### Patches

- Fix an issue with type unions rendering in markdown tables (addresses #1065)

## 7.0.40
Tue, 26 Mar 2019 20:54:18 GMT

_Version update only_

## 7.0.39
Sat, 23 Mar 2019 03:48:31 GMT

_Version update only_

## 7.0.38
Thu, 21 Mar 2019 04:59:11 GMT

_Version update only_

## 7.0.37
Thu, 21 Mar 2019 01:15:32 GMT

_Version update only_

## 7.0.36
Wed, 20 Mar 2019 19:14:49 GMT

_Version update only_

## 7.0.35
Mon, 18 Mar 2019 04:28:43 GMT

_Version update only_

## 7.0.34
Fri, 15 Mar 2019 19:13:25 GMT

_Version update only_

## 7.0.33
Wed, 13 Mar 2019 19:13:14 GMT

### Patches

- Refactor code to move the IndentedWriter API from api-extractor-model to api-documenter

## 7.0.32
Wed, 13 Mar 2019 01:14:05 GMT

### Patches

- Upgrade TSDoc

## 7.0.31
Mon, 11 Mar 2019 16:13:36 GMT

### Patches

- Update api-documenter to use the new NPM package @microsoft/api-extractor-model; eliminate dependencies on @microsoft/api-extractor or the TypeScript compiler

## 7.0.30
Tue, 05 Mar 2019 17:13:11 GMT

_Version update only_

## 7.0.29
Mon, 04 Mar 2019 17:13:19 GMT

_Version update only_

## 7.0.28
Wed, 27 Feb 2019 22:13:58 GMT

_Version update only_

## 7.0.27
Wed, 27 Feb 2019 17:13:17 GMT

_Version update only_

## 7.0.26
Mon, 18 Feb 2019 17:13:23 GMT

_Version update only_

## 7.0.25
Tue, 12 Feb 2019 17:13:12 GMT

_Version update only_

## 7.0.24
Mon, 11 Feb 2019 10:32:37 GMT

_Version update only_

## 7.0.23
Mon, 11 Feb 2019 08:55:57 GMT

_Version update only_

## 7.0.22
Mon, 11 Feb 2019 03:31:55 GMT

_Version update only_

## 7.0.21
Thu, 31 Jan 2019 17:03:49 GMT

### Patches

- Fix issue where docs were not generated for function parameters and return types (GitHub #1055)
- Upgrade to TSDoc 0.12.5

## 7.0.20
Wed, 30 Jan 2019 20:49:11 GMT

_Version update only_

## 7.0.19
Sat, 19 Jan 2019 03:47:47 GMT

_Version update only_

## 7.0.18
Sat, 19 Jan 2019 01:17:51 GMT

### Patches

- [api-documenter] Enable Office snippets to match multiple versions

## 7.0.17
Fri, 18 Jan 2019 22:04:59 GMT

### Patches

- MarkdownEmitter: break for inline tags

## 7.0.16
Fri, 18 Jan 2019 00:52:21 GMT

_Version update only_

## 7.0.15
Thu, 17 Jan 2019 00:37:54 GMT

_Version update only_

## 7.0.14
Tue, 15 Jan 2019 17:04:09 GMT

_Version update only_

## 7.0.13
Thu, 10 Jan 2019 01:57:52 GMT

### Patches

- Work around an issue where GitHub Pages cannot render `<p></p>` inside a pipes-and-dashes table (even though GHFM supports this)

## 7.0.12
Wed, 09 Jan 2019 22:04:17 GMT

### Patches

- Support more API types for the markdown generator: namespace, function, type alias, variable

## 7.0.11
Mon, 07 Jan 2019 17:04:07 GMT

_Version update only_

## 7.0.10
Thu, 20 Dec 2018 17:04:08 GMT

_Version update only_

## 7.0.9
Wed, 19 Dec 2018 05:57:33 GMT

### Patches

- Update to work with refactored ApiModel classes

## 7.0.8
Fri, 14 Dec 2018 19:43:46 GMT

### Patches

- Update web site URLs

## 7.0.7
Thu, 13 Dec 2018 02:58:10 GMT

_Version update only_

## 7.0.6
Wed, 12 Dec 2018 17:04:19 GMT

### Patches

- The YAML exporter now documents "extends" and "implements" heritage

## 7.0.5
Sat, 08 Dec 2018 06:35:35 GMT

_Version update only_

## 7.0.4
Fri, 07 Dec 2018 17:04:56 GMT

### Patches

- Updated to use the new InternalError class for reporting software defects

## 7.0.3
Wed, 05 Dec 2018 19:57:03 GMT

_Version update only_

## 7.0.2
Wed, 05 Dec 2018 17:04:18 GMT

_Version update only_

## 7.0.1
Fri, 30 Nov 2018 23:34:57 GMT

_Version update only_

## 7.0.0
Thu, 29 Nov 2018 07:02:09 GMT

### Breaking changes

- THIS IS A BETA RELEASE - We are bumping the version to "7.0.0" to simplify dogfooding. This release is not yet ready for general usage.

## 1.5.59
Thu, 29 Nov 2018 00:35:38 GMT

_Version update only_

## 1.5.58
Wed, 28 Nov 2018 19:29:53 GMT

_Version update only_

## 1.5.57
Wed, 28 Nov 2018 02:17:11 GMT

### Patches

- add uid to implements and extends blocks, fix uid references

## 1.5.56
Fri, 16 Nov 2018 21:37:10 GMT

_Version update only_

## 1.5.55
Fri, 16 Nov 2018 00:59:00 GMT

_Version update only_

## 1.5.54
Fri, 09 Nov 2018 23:07:39 GMT

_Version update only_

## 1.5.53
Fri, 09 Nov 2018 17:03:15 GMT

### Patches

- Removing the OfficeYamlDocumenter logic to correct escape characters within code ticks
- Fix issue where broken hyperlinks sometimes appear in docs.microsoft.com due to matching of IYamlItem.fullName

## 1.5.52
Wed, 07 Nov 2018 21:04:35 GMT

_Version update only_

## 1.5.51
Wed, 07 Nov 2018 17:03:03 GMT

_Version update only_

## 1.5.50
Mon, 05 Nov 2018 17:04:24 GMT

_Version update only_

## 1.5.49
Thu, 01 Nov 2018 21:33:52 GMT

_Version update only_

## 1.5.48
Thu, 01 Nov 2018 19:32:52 GMT

_Version update only_

## 1.5.47
Wed, 31 Oct 2018 21:17:50 GMT

_Version update only_

## 1.5.46
Wed, 31 Oct 2018 17:00:55 GMT

_Version update only_

## 1.5.45
Sat, 27 Oct 2018 03:45:51 GMT

_Version update only_

## 1.5.44
Sat, 27 Oct 2018 02:17:18 GMT

_Version update only_

## 1.5.43
Sat, 27 Oct 2018 00:26:56 GMT

_Version update only_

## 1.5.42
Thu, 25 Oct 2018 23:20:40 GMT

_Version update only_

## 1.5.41
Thu, 25 Oct 2018 08:56:02 GMT

_Version update only_

## 1.5.40
Wed, 24 Oct 2018 16:03:10 GMT

_Version update only_

## 1.5.39
Thu, 18 Oct 2018 05:30:14 GMT

_Version update only_

## 1.5.38
Thu, 18 Oct 2018 01:32:21 GMT

_Version update only_

## 1.5.37
Wed, 17 Oct 2018 21:04:49 GMT

_Version update only_

## 1.5.36
Wed, 17 Oct 2018 14:43:24 GMT

_Version update only_

## 1.5.35
Thu, 11 Oct 2018 23:26:07 GMT

_Version update only_

## 1.5.34
Thu, 11 Oct 2018 21:04:51 GMT

### Patches

- Update URLs in OfficeYamlDocumenter

## 1.5.33
Tue, 09 Oct 2018 06:58:01 GMT

_Version update only_

## 1.5.32
Mon, 08 Oct 2018 16:04:27 GMT

_Version update only_

## 1.5.31
Sun, 07 Oct 2018 06:15:56 GMT

_Version update only_

## 1.5.30
Fri, 28 Sep 2018 16:05:35 GMT

_Version update only_

## 1.5.29
Wed, 26 Sep 2018 21:39:40 GMT

_Version update only_

## 1.5.28
Mon, 24 Sep 2018 23:06:40 GMT

_Version update only_

## 1.5.27
Mon, 24 Sep 2018 16:04:28 GMT

_Version update only_

## 1.5.26
Fri, 21 Sep 2018 16:04:42 GMT

_Version update only_

## 1.5.25
Thu, 20 Sep 2018 23:57:21 GMT

_Version update only_

## 1.5.24
Tue, 18 Sep 2018 21:04:55 GMT

_Version update only_

## 1.5.23
Mon, 10 Sep 2018 23:23:01 GMT

_Version update only_

## 1.5.22
Thu, 06 Sep 2018 01:25:25 GMT

### Patches

- Update "repository" field in package.json

## 1.5.21
Tue, 04 Sep 2018 21:34:10 GMT

_Version update only_

## 1.5.20
Mon, 03 Sep 2018 16:04:45 GMT

_Version update only_

## 1.5.19
Thu, 30 Aug 2018 22:47:34 GMT

_Version update only_

## 1.5.18
Thu, 30 Aug 2018 19:23:16 GMT

_Version update only_

## 1.5.17
Thu, 30 Aug 2018 18:45:12 GMT

_Version update only_

## 1.5.16
Wed, 29 Aug 2018 21:43:23 GMT

_Version update only_

## 1.5.15
Wed, 29 Aug 2018 06:36:50 GMT

_Version update only_

## 1.5.14
Thu, 23 Aug 2018 18:18:53 GMT

### Patches

- Republish all packages in web-build-tools to resolve GitHub issue #782

## 1.5.13
Wed, 22 Aug 2018 20:58:58 GMT

_Version update only_

## 1.5.12
Wed, 22 Aug 2018 16:03:25 GMT

_Version update only_

## 1.5.11
Tue, 21 Aug 2018 16:04:38 GMT

### Patches

- render markdown for namespace; fix api ref check for namespace

## 1.5.10
Mon, 20 Aug 2018 16:04:29 GMT

### Patches

- Allow markdown to continue generating when api reference check failed

## 1.5.9
Thu, 09 Aug 2018 21:58:02 GMT

_Version update only_

## 1.5.8
Thu, 09 Aug 2018 21:03:22 GMT

_Version update only_

## 1.5.7
Thu, 09 Aug 2018 16:04:24 GMT

_Version update only_

## 1.5.6
Tue, 07 Aug 2018 22:27:31 GMT

_Version update only_

## 1.5.5
Wed, 01 Aug 2018 21:02:43 GMT

### Patches

- Updating OfficeYamlDocumenter to append snippets to non-empty sections

## 1.5.4
Thu, 26 Jul 2018 23:53:43 GMT

_Version update only_

## 1.5.3
Thu, 26 Jul 2018 16:04:17 GMT

_Version update only_

## 1.5.2
Wed, 25 Jul 2018 21:02:57 GMT

_Version update only_

## 1.5.1
Fri, 20 Jul 2018 16:04:52 GMT

_Version update only_

## 1.5.0
Tue, 17 Jul 2018 16:02:52 GMT

### Minor changes

- Add support for the "@eventproperty" AEDoc tag, which indicates that a class/interface property should be documented as an event

## 1.4.4
Fri, 13 Jul 2018 19:04:50 GMT

_Version update only_

## 1.4.3
Thu, 12 Jul 2018 16:03:26 GMT

### Patches

- Changing Office's APIExtractor add-on to unescape characters in code blocks

## 1.4.2
Tue, 03 Jul 2018 21:03:31 GMT

_Version update only_

## 1.4.1
Fri, 29 Jun 2018 02:56:51 GMT

_Version update only_

## 1.4.0
Tue, 26 Jun 2018 23:54:17 GMT

### Minor changes

- The YAML target now automatically hyperlinks type references, but only if the type name is simple and not ambiguous

## 1.3.1
Tue, 26 Jun 2018 16:04:59 GMT

### Patches

- Improve OfficeYamlDocumenter to replace escaped function arrows in code lines with =>

## 1.3.0
Sat, 23 Jun 2018 02:21:20 GMT

### Minor changes

- Add support for rendering the new IMarkupHtmlTag

### Patches

- Fix a issue where Office Documentation had markdown characters escaped

## 1.2.8
Fri, 22 Jun 2018 16:05:15 GMT

_Version update only_

## 1.2.7
Thu, 21 Jun 2018 08:27:29 GMT

_Version update only_

## 1.2.6
Tue, 19 Jun 2018 19:35:11 GMT

_Version update only_

## 1.2.5
Fri, 15 Jun 2018 16:05:34 GMT

### Patches

- The output folder is not automatically created if it doesn't exist yet

## 1.2.4
Fri, 08 Jun 2018 08:43:52 GMT

_Version update only_

## 1.2.3
Thu, 31 May 2018 01:39:33 GMT

_Version update only_

## 1.2.2
Thu, 24 May 2018 16:03:20 GMT

### Patches

- Update API Set URL resolution in OfficeYamlDocumenter

## 1.2.1
Tue, 15 May 2018 02:26:45 GMT

_Version update only_

## 1.2.0
Tue, 15 May 2018 00:18:10 GMT

### Minor changes

- Add support for new AEDoc tags @sealed, @virtual, and @override

## 1.1.40
Fri, 11 May 2018 22:43:14 GMT

_Version update only_

## 1.1.39
Fri, 04 May 2018 00:42:38 GMT

_Version update only_

## 1.1.38
Tue, 01 May 2018 22:03:20 GMT

_Version update only_

## 1.1.37
Fri, 27 Apr 2018 03:04:32 GMT

_Version update only_

## 1.1.36
Fri, 20 Apr 2018 16:06:11 GMT

_Version update only_

## 1.1.35
Thu, 19 Apr 2018 21:25:56 GMT

_Version update only_

## 1.1.34
Thu, 19 Apr 2018 17:02:06 GMT

_Version update only_

## 1.1.33
Fri, 06 Apr 2018 16:03:14 GMT

### Patches

- Change name and set href for TOC root node.

## 1.1.32
Tue, 03 Apr 2018 16:05:29 GMT

_Version update only_

## 1.1.31
Mon, 02 Apr 2018 16:05:24 GMT

### Patches

- Refactor to use new @microsoft/node-core-library

## 1.1.30
Tue, 27 Mar 2018 01:34:25 GMT

_Version update only_

## 1.1.29
Mon, 26 Mar 2018 19:12:42 GMT

_Version update only_

## 1.1.28
Sun, 25 Mar 2018 01:26:19 GMT

_Version update only_

## 1.1.27
Fri, 23 Mar 2018 00:34:53 GMT

### Patches

- Upgrade colors to version ~1.2.1

## 1.1.26
Thu, 22 Mar 2018 18:34:13 GMT

_Version update only_

## 1.1.25
Wed, 21 Mar 2018 21:05:22 GMT

### Patches

- Change heading for code snippets section from `## Snippets` to `#### Examples`.
- Customize the `API Set #.#` hyperlink target by host. 
- Designate proper language for each code snippet (TypeScript or JavaScript).

## 1.1.24
Tue, 20 Mar 2018 02:44:45 GMT

_Version update only_

## 1.1.23
Sat, 17 Mar 2018 02:54:22 GMT

_Version update only_

## 1.1.22
Thu, 15 Mar 2018 20:00:50 GMT

### Patches

- Fix an issue where GitHub changed its markdown parser such that "./" is now required for relative hyperlinks
- Fix a bug where MarkdownRenderer did not handle newlines properly inside table cells
- Improve appearance of warning messages

## 1.1.21
Thu, 15 Mar 2018 16:05:43 GMT

_Version update only_

## 1.1.20
Tue, 13 Mar 2018 23:11:32 GMT

_Version update only_

## 1.1.19
Mon, 12 Mar 2018 20:36:19 GMT

### Patches

- Locked down some "@types/" dependency versions to avoid upgrade conflicts

## 1.1.18
Tue, 06 Mar 2018 17:04:51 GMT

_Version update only_

## 1.1.17
Fri, 02 Mar 2018 01:13:59 GMT

_Version update only_

## 1.1.16
Tue, 27 Feb 2018 22:05:57 GMT

_Version update only_

## 1.1.15
Wed, 21 Feb 2018 22:04:19 GMT

_Version update only_

## 1.1.14
Wed, 21 Feb 2018 03:13:29 GMT

_Version update only_

## 1.1.13
Sat, 17 Feb 2018 02:53:49 GMT

_Version update only_

## 1.1.12
Fri, 16 Feb 2018 22:05:23 GMT

_Version update only_

## 1.1.11
Fri, 16 Feb 2018 17:05:11 GMT

_Version update only_

## 1.1.10
Wed, 07 Feb 2018 17:05:11 GMT

_Version update only_

## 1.1.9
Fri, 26 Jan 2018 22:05:30 GMT

_Version update only_

## 1.1.8
Fri, 26 Jan 2018 17:53:38 GMT

### Patches

- Force a patch bump in case the previous version was an empty package

## 1.1.7
Fri, 26 Jan 2018 00:36:51 GMT

_Version update only_

## 1.1.6
Tue, 23 Jan 2018 17:05:28 GMT

_Version update only_

## 1.1.5
Thu, 18 Jan 2018 03:23:46 GMT

_Version update only_

## 1.1.4
Thu, 18 Jan 2018 00:48:06 GMT

_Version update only_

## 1.1.3
Wed, 17 Jan 2018 10:49:31 GMT

_Version update only_

## 1.1.2
Fri, 12 Jan 2018 03:35:22 GMT

_Version update only_

## 1.1.1
Thu, 11 Jan 2018 22:31:51 GMT

_Version update only_

## 1.1.0
Wed, 10 Jan 2018 20:40:01 GMT

### Minor changes

- Upgrade to Node 8

## 1.0.17
Sun, 07 Jan 2018 05:12:08 GMT

_Version update only_

## 1.0.16
Fri, 05 Jan 2018 20:26:45 GMT

_Version update only_

## 1.0.15
Fri, 05 Jan 2018 00:48:41 GMT

### Patches

- Update Jest to ~21.2.1

## 1.0.14
Fri, 22 Dec 2017 17:04:46 GMT

_Version update only_

## 1.0.13
Tue, 12 Dec 2017 03:33:26 GMT

_Version update only_

## 1.0.12
Thu, 30 Nov 2017 23:59:09 GMT

_Version update only_

## 1.0.11
Thu, 30 Nov 2017 23:12:21 GMT

_Version update only_

## 1.0.10
Wed, 29 Nov 2017 17:05:37 GMT

_Version update only_

## 1.0.9
Tue, 28 Nov 2017 23:43:55 GMT

_Version update only_

## 1.0.8
Mon, 13 Nov 2017 17:04:50 GMT

_Version update only_

## 1.0.7
Mon, 06 Nov 2017 17:04:18 GMT

_Version update only_

## 1.0.6
Thu, 02 Nov 2017 16:05:24 GMT

### Patches

- lock the reference version between web build tools projects

## 1.0.5
Wed, 01 Nov 2017 21:06:08 GMT

_Version update only_

## 1.0.4
Tue, 31 Oct 2017 21:04:04 GMT

_Version update only_

## 1.0.3
Tue, 31 Oct 2017 16:04:55 GMT

_Version update only_

## 1.0.2
Wed, 25 Oct 2017 20:03:59 GMT

### Patches

- Updated to work with the latest api-extractor

## 1.0.1
Tue, 24 Oct 2017 18:17:12 GMT

_Version update only_

## 1.0.0
Mon, 23 Oct 2017 21:53:12 GMT

### Breaking changes

- Initial release

