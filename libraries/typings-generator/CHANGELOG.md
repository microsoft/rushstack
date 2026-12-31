# Change Log - @rushstack/typings-generator

This log was last generated on Thu, 31 Dec 2026 01:20:08 GMT and should not be manually modified.

## 0.19.0
Thu, 31 Dec 2026 01:20:08 GMT

### Minor changes

- Add deleteTypingsAsync for explicitly removing generated files when a host owns input watching.
- Add generateTypingsForFilesAsync for explicit input batches where an empty array does not trigger discovery.

### Patches

- Include possible declaration maps in output enumeration so standalone watcher unlink cleanup removes maps alongside declarations.
- Correct standalone watcher debouncing and log unlink cleanup failures instead of leaving unhandled listener rejections.

## 0.18.0
Wed, 30 Dec 2026 00:16:38 GMT

### Minor changes

- Add an optional typingsFileSuffix to generate additional per-file import variants while preserving the source-relative folder layout.

## 0.17.14
Mon, 21 Dec 2026 01:01:45 GMT

_Version update only_

## 0.17.13
Tue, 15 Dec 2026 06:04:48 GMT

_Version update only_

## 0.17.12
Wed, 09 Dec 2026 01:19:41 GMT

_Version update only_

## 0.17.11
Fri, 27 Nov 2026 02:53:51 GMT

_Version update only_

## 0.17.10
Fri, 30 Oct 2026 21:34:21 GMT

_Version update only_

## 0.17.9
Tue, 27 Oct 2026 00:20:25 GMT

_Version update only_

## 0.17.8
Tue, 06 Oct 2026 00:04:37 GMT

_Version update only_

## 0.17.7
Mon, 28 Sep 2026 20:08:27 GMT

_Version update only_

## 0.17.6
Tue, 22 Sep 2026 17:35:41 GMT

_Version update only_

## 0.17.5
Mon, 14 Sep 2026 22:42:32 GMT

_Version update only_

## 0.17.4
Sat, 05 Sep 2026 00:15:08 GMT

_Version update only_

## 0.17.3
Fri, 21 Aug 2026 15:16:35 GMT

_Version update only_

## 0.17.2
Thu, 20 Aug 2026 00:16:38 GMT

_Version update only_

## 0.17.1
Fri, 14 Aug 2026 00:18:07 GMT

_Version update only_

## 0.17.0
Tue, 04 Aug 2026 00:17:24 GMT

### Minor changes

- Add opt-in declaration source map generation so editors can resolve go-to-definition from generated typings to the original source file.

## 0.16.22
Tue, 21 Jul 2026 02:53:23 GMT

_Version update only_

## 0.16.21
Fri, 17 Jul 2026 00:16:00 GMT

_Version update only_

## 0.16.20
Thu, 16 Jul 2026 00:16:13 GMT

_Version update only_

## 0.16.19
Sat, 13 Jun 2026 00:16:19 GMT

_Version update only_

## 0.16.18
Mon, 08 Jun 2026 15:15:50 GMT

_Version update only_

## 0.16.17
Mon, 20 Apr 2026 23:31:13 GMT

_Version update only_

## 0.16.16
Mon, 20 Apr 2026 15:15:25 GMT

_Version update only_

## 0.16.15
Sat, 18 Apr 2026 03:47:10 GMT

_Version update only_

## 0.16.14
Sat, 18 Apr 2026 00:15:17 GMT

_Version update only_

## 0.16.13
Fri, 17 Apr 2026 15:14:57 GMT

_Version update only_

## 0.16.12
Fri, 10 Apr 2026 22:46:35 GMT

_Version update only_

## 0.16.11
Thu, 09 Apr 2026 00:15:07 GMT

_Version update only_

## 0.16.10
Sat, 04 Apr 2026 00:14:00 GMT

_Version update only_

## 0.16.9
Wed, 01 Apr 2026 15:13:39 GMT

_Version update only_

## 0.16.8
Tue, 31 Mar 2026 15:14:15 GMT

_Version update only_

## 0.16.7
Mon, 09 Mar 2026 15:14:08 GMT

_Version update only_

## 0.16.6
Wed, 25 Feb 2026 21:39:42 GMT

_Version update only_

## 0.16.5
Wed, 25 Feb 2026 00:34:30 GMT

_Version update only_

## 0.16.4
Tue, 24 Feb 2026 01:13:27 GMT

_Version update only_

## 0.16.3
Mon, 23 Feb 2026 00:42:21 GMT

_Version update only_

## 0.16.2
Fri, 20 Feb 2026 16:14:49 GMT

_Version update only_

## 0.16.1
Fri, 20 Feb 2026 00:15:04 GMT

### Patches

- Add `"node"` condition before `"import"` in the `"exports"` map so that Node.js uses the CJS output (which handles extensionless imports), while bundlers still use ESM via `"import"`. Fixes https://github.com/microsoft/rushstack/issues/5644.

## 0.16.0
Thu, 19 Feb 2026 00:04:53 GMT

### Minor changes

- Normalize package layout. CommonJS is now under `lib-commonjs`, DTS is now under `lib-dts`, and ESM is now under `lib-esm`. Imports to `lib` still work as before, handled by the `"exports"` field in `package.json`.

## 0.15.14
Sat, 07 Feb 2026 01:13:26 GMT

_Version update only_

## 0.15.13
Wed, 04 Feb 2026 20:42:47 GMT

_Version update only_

## 0.15.12
Wed, 04 Feb 2026 16:13:27 GMT

_Version update only_

## 0.15.11
Fri, 30 Jan 2026 01:16:13 GMT

_Version update only_

## 0.15.10
Thu, 08 Jan 2026 01:12:30 GMT

_Version update only_

## 0.15.9
Wed, 07 Jan 2026 01:12:25 GMT

_Version update only_

## 0.15.8
Mon, 05 Jan 2026 16:12:49 GMT

_Version update only_

## 0.15.7
Sat, 06 Dec 2025 01:12:29 GMT

_Version update only_

## 0.15.6
Fri, 21 Nov 2025 16:13:56 GMT

_Version update only_

## 0.15.5
Wed, 12 Nov 2025 01:12:56 GMT

_Version update only_

## 0.15.4
Tue, 04 Nov 2025 08:15:15 GMT

_Version update only_

## 0.15.3
Fri, 24 Oct 2025 00:13:38 GMT

_Version update only_

## 0.15.2
Wed, 22 Oct 2025 00:57:54 GMT

_Version update only_

## 0.15.1
Wed, 08 Oct 2025 00:13:29 GMT

_Version update only_

## 0.15.0
Fri, 03 Oct 2025 20:10:00 GMT

### Minor changes

- Normalize import of builtin modules to use the `node:` protocol.

## 0.14.47
Tue, 30 Sep 2025 23:57:45 GMT

_Version update only_

## 0.14.46
Tue, 30 Sep 2025 20:33:51 GMT

_Version update only_

## 0.14.45
Fri, 12 Sep 2025 15:13:07 GMT

_Version update only_

## 0.14.44
Thu, 11 Sep 2025 00:22:31 GMT

_Version update only_

## 0.14.43
Tue, 19 Aug 2025 20:45:02 GMT

_Version update only_

## 0.14.42
Fri, 01 Aug 2025 00:12:49 GMT

_Version update only_

## 0.14.41
Wed, 23 Jul 2025 20:55:57 GMT

_Version update only_

## 0.14.40
Sat, 21 Jun 2025 00:13:15 GMT

_Version update only_

## 0.14.39
Tue, 13 May 2025 02:09:20 GMT

_Version update only_

## 0.14.38
Thu, 01 May 2025 15:11:33 GMT

_Version update only_

## 0.14.37
Thu, 01 May 2025 00:11:12 GMT

_Version update only_

## 0.14.36
Fri, 25 Apr 2025 00:11:32 GMT

_Version update only_

## 0.14.35
Mon, 21 Apr 2025 22:24:25 GMT

_Version update only_

## 0.14.34
Thu, 17 Apr 2025 00:11:21 GMT

_Version update only_

## 0.14.33
Tue, 15 Apr 2025 15:11:58 GMT

_Version update only_

## 0.14.32
Wed, 09 Apr 2025 00:11:03 GMT

_Version update only_

## 0.14.31
Fri, 04 Apr 2025 18:34:35 GMT

_Version update only_

## 0.14.30
Tue, 25 Mar 2025 15:11:16 GMT

_Version update only_

## 0.14.29
Wed, 12 Mar 2025 22:41:36 GMT

_Version update only_

## 0.14.28
Wed, 12 Mar 2025 00:11:32 GMT

_Version update only_

## 0.14.27
Tue, 11 Mar 2025 02:12:34 GMT

_Version update only_

## 0.14.26
Tue, 11 Mar 2025 00:11:25 GMT

_Version update only_

## 0.14.25
Sat, 01 Mar 2025 05:00:09 GMT

_Version update only_

## 0.14.24
Thu, 27 Feb 2025 01:10:39 GMT

_Version update only_

## 0.14.23
Wed, 26 Feb 2025 16:11:11 GMT

_Version update only_

## 0.14.22
Sat, 22 Feb 2025 01:11:12 GMT

_Version update only_

## 0.14.21
Wed, 19 Feb 2025 18:53:48 GMT

_Version update only_

## 0.14.20
Wed, 12 Feb 2025 01:10:52 GMT

_Version update only_

## 0.14.19
Thu, 30 Jan 2025 16:10:36 GMT

_Version update only_

## 0.14.18
Thu, 30 Jan 2025 01:11:42 GMT

_Version update only_

## 0.14.17
Thu, 09 Jan 2025 01:10:10 GMT

_Version update only_

## 0.14.16
Tue, 07 Jan 2025 22:17:32 GMT

_Version update only_

## 0.14.15
Sat, 14 Dec 2024 01:11:07 GMT

_Version update only_

## 0.14.14
Mon, 09 Dec 2024 20:31:43 GMT

_Version update only_

## 0.14.13
Tue, 03 Dec 2024 16:11:08 GMT

_Version update only_

## 0.14.12
Sat, 23 Nov 2024 01:18:55 GMT

_Version update only_

## 0.14.11
Fri, 22 Nov 2024 01:10:43 GMT

_Version update only_

## 0.14.10
Thu, 24 Oct 2024 00:15:48 GMT

_Version update only_

## 0.14.9
Mon, 21 Oct 2024 18:50:10 GMT

_Version update only_

## 0.14.8
Thu, 17 Oct 2024 08:35:06 GMT

_Version update only_

## 0.14.7
Tue, 15 Oct 2024 00:12:32 GMT

_Version update only_

## 0.14.6
Wed, 02 Oct 2024 00:11:19 GMT

_Version update only_

## 0.14.5
Tue, 01 Oct 2024 00:11:28 GMT

_Version update only_

## 0.14.4
Mon, 30 Sep 2024 15:12:19 GMT

_Version update only_

## 0.14.3
Sat, 28 Sep 2024 00:11:41 GMT

### Patches

- Fix reference to terminal documentation in README

## 0.14.2
Fri, 13 Sep 2024 00:11:43 GMT

_Version update only_

## 0.14.1
Tue, 10 Sep 2024 20:08:11 GMT

_Version update only_

## 0.14.0
Mon, 26 Aug 2024 02:00:11 GMT

### Minor changes

- Add a `valueDocumentationComment` option to `exportAsDefault` that allows a documentation comment to be generated for the exported value.
- Rename the `documentationComment` property in the `exportAsDefault` value to `interfaceDocumentationComment`.

## 0.13.0
Wed, 21 Aug 2024 05:43:04 GMT

### Minor changes

- Expand the `exportAsDefault` option for `StringValuesTypingsGenerator` to take an object with the following properties: `interfaceName` and `documentationComment`. Note that the `exportAsDefaultInterfaceName` option has been deprecated.
- Add an optional `exportAsDefault` property to the return value of `parseAndGenerateTypings` that overrides options provided by the same property in the `StringValuesTypingsGenerator`'s options object.

## 0.12.63
Mon, 12 Aug 2024 22:16:04 GMT

_Version update only_

## 0.12.62
Fri, 02 Aug 2024 17:26:42 GMT

_Version update only_

## 0.12.61
Sat, 27 Jul 2024 00:10:27 GMT

### Patches

- Include CHANGELOG.md in published releases again

## 0.12.60
Wed, 24 Jul 2024 00:12:15 GMT

_Version update only_

## 0.12.59
Wed, 17 Jul 2024 06:55:10 GMT

_Version update only_

## 0.12.58
Wed, 17 Jul 2024 00:11:19 GMT

_Version update only_

## 0.12.57
Tue, 16 Jul 2024 00:36:22 GMT

_Version update only_

## 0.12.56
Thu, 27 Jun 2024 21:01:36 GMT

_Version update only_

## 0.12.55
Mon, 03 Jun 2024 23:43:15 GMT

_Version update only_

## 0.12.54
Thu, 30 May 2024 00:13:05 GMT

_Version update only_

## 0.12.53
Wed, 29 May 2024 02:03:51 GMT

_Version update only_

## 0.12.52
Wed, 29 May 2024 00:10:52 GMT

_Version update only_

## 0.12.51
Tue, 28 May 2024 15:10:09 GMT

_Version update only_

## 0.12.50
Tue, 28 May 2024 00:09:47 GMT

_Version update only_

## 0.12.49
Sat, 25 May 2024 04:54:08 GMT

_Version update only_

## 0.12.48
Fri, 24 May 2024 00:15:09 GMT

_Version update only_

## 0.12.47
Thu, 23 May 2024 02:26:56 GMT

_Version update only_

## 0.12.46
Thu, 16 May 2024 15:10:22 GMT

_Version update only_

## 0.12.45
Wed, 15 May 2024 23:42:58 GMT

_Version update only_

## 0.12.44
Wed, 15 May 2024 06:04:17 GMT

_Version update only_

## 0.12.43
Fri, 10 May 2024 05:33:34 GMT

_Version update only_

## 0.12.42
Wed, 08 May 2024 22:23:51 GMT

_Version update only_

## 0.12.41
Mon, 06 May 2024 15:11:05 GMT

_Version update only_

## 0.12.40
Wed, 10 Apr 2024 15:10:09 GMT

_Version update only_

## 0.12.39
Tue, 19 Mar 2024 15:10:18 GMT

_Version update only_

## 0.12.38
Fri, 15 Mar 2024 00:12:41 GMT

_Version update only_

## 0.12.37
Tue, 05 Mar 2024 01:19:24 GMT

_Version update only_

## 0.12.36
Sun, 03 Mar 2024 20:58:13 GMT

_Version update only_

## 0.12.35
Sat, 02 Mar 2024 02:22:24 GMT

_Version update only_

## 0.12.34
Fri, 01 Mar 2024 01:10:09 GMT

_Version update only_

## 0.12.33
Thu, 29 Feb 2024 07:11:46 GMT

_Version update only_

## 0.12.32
Wed, 28 Feb 2024 16:09:28 GMT

_Version update only_

## 0.12.31
Sat, 24 Feb 2024 23:02:51 GMT

_Version update only_

## 0.12.30
Thu, 22 Feb 2024 01:36:09 GMT

_Version update only_

## 0.12.29
Wed, 21 Feb 2024 21:45:28 GMT

_Version update only_

## 0.12.28
Wed, 21 Feb 2024 08:55:47 GMT

_Version update only_

## 0.12.27
Tue, 20 Feb 2024 21:45:10 GMT

_Version update only_

## 0.12.26
Tue, 20 Feb 2024 16:10:53 GMT

_Version update only_

## 0.12.25
Mon, 19 Feb 2024 21:54:27 GMT

_Version update only_

## 0.12.24
Sat, 17 Feb 2024 06:24:35 GMT

### Patches

- Fix broken link to API documentation

## 0.12.23
Thu, 08 Feb 2024 01:09:22 GMT

_Version update only_

## 0.12.22
Wed, 07 Feb 2024 01:11:19 GMT

_Version update only_

## 0.12.21
Mon, 05 Feb 2024 23:46:52 GMT

_Version update only_

## 0.12.20
Thu, 25 Jan 2024 01:09:30 GMT

_Version update only_

## 0.12.19
Tue, 23 Jan 2024 20:12:58 GMT

_Version update only_

## 0.12.18
Tue, 23 Jan 2024 16:15:06 GMT

_Version update only_

## 0.12.17
Tue, 16 Jan 2024 18:30:11 GMT

_Version update only_

## 0.12.16
Wed, 03 Jan 2024 00:31:18 GMT

_Version update only_

## 0.12.15
Wed, 20 Dec 2023 01:09:46 GMT

_Version update only_

## 0.12.14
Thu, 07 Dec 2023 03:44:13 GMT

_Version update only_

## 0.12.13
Tue, 05 Dec 2023 01:10:16 GMT

_Version update only_

## 0.12.12
Fri, 10 Nov 2023 18:02:04 GMT

_Version update only_

## 0.12.11
Wed, 01 Nov 2023 23:11:36 GMT

### Patches

- Fix line endings in published package.

## 0.12.10
Mon, 30 Oct 2023 23:36:38 GMT

_Version update only_

## 0.12.9
Sun, 01 Oct 2023 02:56:30 GMT

_Version update only_

## 0.12.8
Sat, 30 Sep 2023 00:20:51 GMT

_Version update only_

## 0.12.7
Thu, 28 Sep 2023 20:53:17 GMT

_Version update only_

## 0.12.6
Wed, 27 Sep 2023 00:21:39 GMT

_Version update only_

## 0.12.5
Tue, 26 Sep 2023 21:02:31 GMT

_Version update only_

## 0.12.4
Tue, 26 Sep 2023 09:30:33 GMT

### Patches

- Update type-only imports to include the type modifier.

## 0.12.3
Mon, 25 Sep 2023 23:38:28 GMT

_Version update only_

## 0.12.2
Fri, 22 Sep 2023 00:05:50 GMT

_Version update only_

## 0.12.1
Tue, 19 Sep 2023 15:21:52 GMT

_Version update only_

## 0.12.0
Fri, 15 Sep 2023 00:36:58 GMT

### Minor changes

- Update @types/node from 14 to 18

## 0.11.1
Tue, 08 Aug 2023 07:10:40 GMT

_Version update only_

## 0.11.0
Sat, 05 Aug 2023 00:20:19 GMT

### Minor changes

- Allow customization of how the TypingsGenerator reads files.

## 0.10.37
Fri, 04 Aug 2023 00:22:37 GMT

### Patches

- Switch from glob to fast-glob.

## 0.10.36
Mon, 31 Jul 2023 15:19:06 GMT

_Version update only_

## 0.10.35
Sat, 29 Jul 2023 00:22:51 GMT

_Version update only_

## 0.10.34
Thu, 20 Jul 2023 20:47:29 GMT

_Version update only_

## 0.10.33
Wed, 19 Jul 2023 00:20:32 GMT

_Version update only_

## 0.10.32
Fri, 14 Jul 2023 15:20:46 GMT

_Version update only_

## 0.10.31
Thu, 13 Jul 2023 00:22:37 GMT

_Version update only_

## 0.10.30
Wed, 12 Jul 2023 15:20:40 GMT

_Version update only_

## 0.10.29
Wed, 12 Jul 2023 00:23:30 GMT

_Version update only_

## 0.10.28
Fri, 07 Jul 2023 00:19:33 GMT

_Version update only_

## 0.10.27
Thu, 06 Jul 2023 00:16:20 GMT

_Version update only_

## 0.10.26
Tue, 04 Jul 2023 00:18:47 GMT

_Version update only_

## 0.10.25
Mon, 19 Jun 2023 22:40:21 GMT

_Version update only_

## 0.10.24
Thu, 15 Jun 2023 00:21:02 GMT

_Version update only_

## 0.10.23
Wed, 14 Jun 2023 00:19:42 GMT

_Version update only_

## 0.10.22
Tue, 13 Jun 2023 15:17:21 GMT

_Version update only_

## 0.10.21
Tue, 13 Jun 2023 01:49:02 GMT

_Version update only_

## 0.10.20
Fri, 09 Jun 2023 18:05:35 GMT

_Version update only_

## 0.10.19
Fri, 09 Jun 2023 15:23:15 GMT

_Version update only_

## 0.10.18
Fri, 09 Jun 2023 00:19:49 GMT

_Version update only_

## 0.10.17
Thu, 08 Jun 2023 15:21:17 GMT

_Version update only_

## 0.10.16
Thu, 08 Jun 2023 00:20:03 GMT

_Version update only_

## 0.10.15
Wed, 07 Jun 2023 22:45:17 GMT

_Version update only_

## 0.10.14
Tue, 06 Jun 2023 02:52:51 GMT

_Version update only_

## 0.10.13
Mon, 05 Jun 2023 21:45:21 GMT

_Version update only_

## 0.10.12
Fri, 02 Jun 2023 02:01:13 GMT

_Version update only_

## 0.10.11
Mon, 29 May 2023 15:21:15 GMT

_Version update only_

## 0.10.10
Mon, 22 May 2023 06:34:33 GMT

_Version update only_

## 0.10.9
Fri, 12 May 2023 00:23:05 GMT

_Version update only_

## 0.10.8
Thu, 04 May 2023 00:20:29 GMT

_Version update only_

## 0.10.7
Mon, 01 May 2023 15:23:20 GMT

_Version update only_

## 0.10.6
Sat, 29 Apr 2023 00:23:03 GMT

_Version update only_

## 0.10.5
Thu, 27 Apr 2023 17:18:43 GMT

_Version update only_

## 0.10.4
Tue, 04 Apr 2023 22:36:28 GMT

_Version update only_

## 0.10.3
Sat, 18 Mar 2023 00:20:56 GMT

_Version update only_

## 0.10.2
Fri, 10 Feb 2023 01:18:51 GMT

_Version update only_

## 0.10.1
Sun, 05 Feb 2023 03:02:02 GMT

### Patches

- Change the peer dependency selector on `@types/node` to a wildcard (`*`).

## 0.10.0
Wed, 01 Feb 2023 02:16:34 GMT

### Minor changes

- Bump @types/node peerDependency to ^14.18.36.

## 0.9.0
Mon, 30 Jan 2023 16:22:30 GMT

### Minor changes

- Move the @types/node dependency to an optional peerDependency.

## 0.8.18
Mon, 30 Jan 2023 00:55:44 GMT

_Version update only_

## 0.8.17
Thu, 26 Jan 2023 02:55:10 GMT

_Version update only_

## 0.8.16
Wed, 25 Jan 2023 07:26:56 GMT

_Version update only_

## 0.8.15
Wed, 18 Jan 2023 22:44:12 GMT

_Version update only_

## 0.8.14
Tue, 20 Dec 2022 01:18:23 GMT

_Version update only_

## 0.8.13
Fri, 09 Dec 2022 16:18:28 GMT

_Version update only_

## 0.8.12
Thu, 01 Dec 2022 03:22:36 GMT

### Patches

- Add a check to ensure that relative paths passed to generateTypingsAsync and getOutputFilePaths are actually relative.

## 0.8.11
Tue, 29 Nov 2022 01:16:50 GMT

_Version update only_

## 0.8.10
Tue, 08 Nov 2022 01:20:56 GMT

_Version update only_

## 0.8.9
Wed, 26 Oct 2022 00:16:16 GMT

_Version update only_

## 0.8.8
Mon, 17 Oct 2022 22:14:21 GMT

_Version update only_

## 0.8.7
Mon, 17 Oct 2022 15:16:00 GMT

_Version update only_

## 0.8.6
Fri, 14 Oct 2022 15:26:32 GMT

_Version update only_

## 0.8.5
Thu, 13 Oct 2022 00:20:15 GMT

_Version update only_

## 0.8.4
Tue, 11 Oct 2022 23:49:12 GMT

_Version update only_

## 0.8.3
Mon, 10 Oct 2022 15:23:44 GMT

_Version update only_

## 0.8.2
Thu, 29 Sep 2022 07:13:06 GMT

_Version update only_

## 0.8.1
Tue, 27 Sep 2022 22:17:20 GMT

_Version update only_

## 0.8.0
Wed, 21 Sep 2022 20:21:10 GMT

### Minor changes

- Expose the "ignoredFileGlobs," "inputFileGlob," and "sourceFolderPath" properties.
- Add an optional parameter to the `TypingsGenerator.generateTypingsAsync` function allowing the paths of files for which typings will be generated to be provided.

## 0.7.23
Thu, 15 Sep 2022 00:18:52 GMT

_Version update only_

## 0.7.22
Tue, 13 Sep 2022 00:16:55 GMT

_Version update only_

## 0.7.21
Mon, 12 Sep 2022 22:27:48 GMT

_Version update only_

## 0.7.20
Fri, 02 Sep 2022 17:48:43 GMT

_Version update only_

## 0.7.19
Wed, 31 Aug 2022 01:45:06 GMT

_Version update only_

## 0.7.18
Wed, 31 Aug 2022 00:42:46 GMT

_Version update only_

## 0.7.17
Wed, 24 Aug 2022 03:01:22 GMT

_Version update only_

## 0.7.16
Wed, 24 Aug 2022 00:14:38 GMT

_Version update only_

## 0.7.15
Fri, 19 Aug 2022 00:17:20 GMT

_Version update only_

## 0.7.14
Wed, 10 Aug 2022 09:52:12 GMT

_Version update only_

## 0.7.13
Wed, 10 Aug 2022 08:12:16 GMT

_Version update only_

## 0.7.12
Wed, 03 Aug 2022 18:40:35 GMT

_Version update only_

## 0.7.11
Mon, 01 Aug 2022 02:45:32 GMT

_Version update only_

## 0.7.10
Thu, 21 Jul 2022 23:30:28 GMT

_Version update only_

## 0.7.9
Thu, 21 Jul 2022 00:16:14 GMT

_Version update only_

## 0.7.8
Wed, 13 Jul 2022 21:31:13 GMT

_Version update only_

## 0.7.7
Fri, 08 Jul 2022 15:17:47 GMT

_Version update only_

## 0.7.6
Mon, 04 Jul 2022 15:15:13 GMT

_Version update only_

## 0.7.5
Thu, 30 Jun 2022 04:48:54 GMT

_Version update only_

## 0.7.4
Tue, 28 Jun 2022 22:47:14 GMT

_Version update only_

## 0.7.3
Tue, 28 Jun 2022 00:23:32 GMT

_Version update only_

## 0.7.2
Mon, 27 Jun 2022 18:43:09 GMT

_Version update only_

## 0.7.1
Sat, 25 Jun 2022 21:00:40 GMT

_Version update only_

## 0.7.0
Sat, 25 Jun 2022 01:54:29 GMT

### Minor changes

- Add an option to output typings to additional output folders.

## 0.6.30
Fri, 24 Jun 2022 07:16:47 GMT

_Version update only_

## 0.6.29
Thu, 23 Jun 2022 22:14:25 GMT

_Version update only_

## 0.6.28
Fri, 17 Jun 2022 09:17:54 GMT

_Version update only_

## 0.6.27
Fri, 17 Jun 2022 00:16:18 GMT

_Version update only_

## 0.6.26
Tue, 07 Jun 2022 09:37:05 GMT

_Version update only_

## 0.6.25
Wed, 25 May 2022 22:25:08 GMT

_Version update only_

## 0.6.24
Thu, 19 May 2022 15:13:21 GMT

_Version update only_

## 0.6.23
Sat, 14 May 2022 03:01:27 GMT

_Version update only_

## 0.6.22
Tue, 10 May 2022 01:20:44 GMT

_Version update only_

## 0.6.21
Wed, 04 May 2022 23:29:13 GMT

_Version update only_

## 0.6.20
Tue, 26 Apr 2022 00:10:15 GMT

_Version update only_

## 0.6.19
Sat, 23 Apr 2022 02:13:07 GMT

_Version update only_

## 0.6.18
Fri, 15 Apr 2022 00:12:36 GMT

_Version update only_

## 0.6.17
Wed, 13 Apr 2022 15:12:41 GMT

_Version update only_

## 0.6.16
Tue, 12 Apr 2022 23:29:34 GMT

_Version update only_

## 0.6.15
Tue, 12 Apr 2022 02:58:32 GMT

_Version update only_

## 0.6.14
Sat, 09 Apr 2022 19:07:48 GMT

_Version update only_

## 0.6.13
Sat, 09 Apr 2022 02:24:27 GMT

### Patches

- Rename the "master" branch to "main".

## 0.6.12
Fri, 08 Apr 2022 20:05:59 GMT

_Version update only_

## 0.6.11
Wed, 06 Apr 2022 22:35:23 GMT

_Version update only_

## 0.6.10
Thu, 31 Mar 2022 02:06:06 GMT

_Version update only_

## 0.6.9
Sat, 19 Mar 2022 08:05:38 GMT

_Version update only_

## 0.6.8
Tue, 15 Mar 2022 19:15:54 GMT

_Version update only_

## 0.6.7
Fri, 11 Feb 2022 10:30:26 GMT

_Version update only_

## 0.6.6
Tue, 25 Jan 2022 01:11:07 GMT

_Version update only_

## 0.6.5
Fri, 21 Jan 2022 01:10:41 GMT

_Version update only_

## 0.6.4
Thu, 20 Jan 2022 02:43:46 GMT

_Version update only_

## 0.6.3
Wed, 05 Jan 2022 16:07:47 GMT

_Version update only_

## 0.6.2
Mon, 27 Dec 2021 16:10:40 GMT

_Version update only_

## 0.6.1
Tue, 14 Dec 2021 19:27:52 GMT

_Version update only_

## 0.6.0
Fri, 10 Dec 2021 01:09:33 GMT

### Minor changes

- Support additional output files beyond the typings files.

## 0.5.7
Thu, 09 Dec 2021 20:34:41 GMT

_Version update only_

## 0.5.6
Thu, 09 Dec 2021 00:21:54 GMT

_Version update only_

## 0.5.5
Wed, 08 Dec 2021 19:05:08 GMT

_Version update only_

## 0.5.4
Wed, 08 Dec 2021 16:14:05 GMT

_Version update only_

## 0.5.3
Mon, 06 Dec 2021 16:08:33 GMT

_Version update only_

## 0.5.2
Fri, 03 Dec 2021 03:05:23 GMT

_Version update only_

## 0.5.1
Tue, 30 Nov 2021 20:18:41 GMT

_Version update only_

## 0.5.0
Mon, 29 Nov 2021 07:26:16 GMT

### Minor changes

- (BREAKING CHANGE) Remove "filesToIgnore" option in favor of "globsToIgnore."

## 0.4.6
Sat, 06 Nov 2021 00:09:13 GMT

_Version update only_

## 0.4.5
Fri, 05 Nov 2021 15:09:18 GMT

_Version update only_

## 0.4.4
Wed, 27 Oct 2021 00:08:15 GMT

### Patches

- Update the package.json repository field to include the directory property.

## 0.4.3
Wed, 13 Oct 2021 15:09:54 GMT

_Version update only_

## 0.4.2
Fri, 08 Oct 2021 08:08:34 GMT

_Version update only_

## 0.4.1
Thu, 07 Oct 2021 07:13:35 GMT

_Version update only_

## 0.4.0
Tue, 05 Oct 2021 15:08:38 GMT

### Minor changes

- Use ITerminal instead of Terminal to allow for compatibility with other versions of @rushstack/node-core-library.

## 0.3.13
Fri, 24 Sep 2021 00:09:29 GMT

_Version update only_

## 0.3.12
Thu, 23 Sep 2021 00:10:41 GMT

### Patches

- Upgrade the `@types/node` dependency to version to version 12.

## 0.3.11
Tue, 14 Sep 2021 01:17:04 GMT

_Version update only_

## 0.3.10
Mon, 13 Sep 2021 15:07:06 GMT

_Version update only_

## 0.3.9
Wed, 11 Aug 2021 00:07:21 GMT

_Version update only_

## 0.3.8
Mon, 12 Jul 2021 23:08:26 GMT

_Version update only_

## 0.3.7
Fri, 04 Jun 2021 19:59:53 GMT

_Version update only_

## 0.3.6
Wed, 19 May 2021 00:11:39 GMT

_Version update only_

## 0.3.5
Mon, 03 May 2021 15:10:29 GMT

_Version update only_

## 0.3.4
Mon, 12 Apr 2021 15:10:28 GMT

_Version update only_

## 0.3.3
Tue, 06 Apr 2021 15:14:22 GMT

_Version update only_

## 0.3.2
Mon, 29 Mar 2021 05:02:06 GMT

### Patches

- Fix a bug where watched files would not honor typings generation excludeFiles settings

## 0.3.1
Fri, 05 Feb 2021 16:10:42 GMT

_Version update only_

## 0.3.0
Wed, 06 Jan 2021 16:10:43 GMT

### Minor changes

- Do not empty typings folder when running in watch mode.

## 0.2.32
Thu, 10 Dec 2020 23:25:49 GMT

_Version update only_

## 0.2.31
Sat, 05 Dec 2020 01:11:23 GMT

_Version update only_

## 0.2.30
Mon, 30 Nov 2020 16:11:49 GMT

_Version update only_

## 0.2.29
Wed, 18 Nov 2020 08:19:54 GMT

_Version update only_

## 0.2.28
Wed, 18 Nov 2020 06:21:57 GMT

_Version update only_

## 0.2.27
Fri, 13 Nov 2020 01:11:00 GMT

### Patches

- Add register dependency feature for typings generation. 

## 0.2.26
Wed, 11 Nov 2020 01:08:58 GMT

_Version update only_

## 0.2.25
Tue, 10 Nov 2020 23:13:12 GMT

_Version update only_

## 0.2.24
Fri, 30 Oct 2020 06:38:39 GMT

_Version update only_

## 0.2.23
Fri, 30 Oct 2020 00:10:14 GMT

_Version update only_

## 0.2.22
Thu, 29 Oct 2020 06:14:19 GMT

_Version update only_

## 0.2.21
Wed, 28 Oct 2020 01:18:03 GMT

_Version update only_

## 0.2.20
Tue, 27 Oct 2020 15:10:13 GMT

_Version update only_

## 0.2.19
Sat, 24 Oct 2020 00:11:18 GMT

### Patches

- Support `undefined` as a result from parseFileAndGenerateTypings.

## 0.2.18
Thu, 15 Oct 2020 00:59:08 GMT

_Version update only_

## 0.2.17
Tue, 06 Oct 2020 00:24:06 GMT

_Version update only_

## 0.2.16
Mon, 05 Oct 2020 22:36:57 GMT

_Version update only_

## 0.2.15
Mon, 05 Oct 2020 15:10:42 GMT

_Version update only_

## 0.2.14
Thu, 01 Oct 2020 20:27:16 GMT

_Version update only_

## 0.2.13
Thu, 01 Oct 2020 18:51:21 GMT

### Patches

- Handle export names with special chars in exportAsDefault interface keys.

## 0.2.12
Wed, 30 Sep 2020 18:39:17 GMT

_Version update only_

## 0.2.11
Wed, 30 Sep 2020 06:53:53 GMT

### Patches

- Update README.md

## 0.2.10
Tue, 22 Sep 2020 05:45:57 GMT

_Version update only_

## 0.2.9
Tue, 22 Sep 2020 01:45:31 GMT

_Version update only_

## 0.2.8
Tue, 22 Sep 2020 00:08:53 GMT

_Version update only_

## 0.2.7
Sat, 19 Sep 2020 04:37:27 GMT

_Version update only_

## 0.2.6
Sat, 19 Sep 2020 03:33:07 GMT

_Version update only_

## 0.2.5
Fri, 18 Sep 2020 22:57:24 GMT

_Version update only_

## 0.2.4
Fri, 18 Sep 2020 21:49:54 GMT

_Version update only_

## 0.2.3
Wed, 16 Sep 2020 05:30:26 GMT

_Version update only_

## 0.2.2
Tue, 15 Sep 2020 01:51:37 GMT

_Version update only_

## 0.2.1
Mon, 14 Sep 2020 15:09:49 GMT

_Version update only_

## 0.2.0
Sun, 13 Sep 2020 01:53:20 GMT

### Minor changes

- Change TypingsGenerator to support async methods. Typings generation now returns a promise.

## 0.1.52
Fri, 11 Sep 2020 02:13:35 GMT

_Version update only_

## 0.1.51
Wed, 09 Sep 2020 03:29:01 GMT

_Version update only_

## 0.1.50
Wed, 09 Sep 2020 00:38:48 GMT

_Version update only_

## 0.1.49
Mon, 07 Sep 2020 07:37:37 GMT

_Version update only_

## 0.1.48
Sat, 05 Sep 2020 18:56:35 GMT

_Version update only_

## 0.1.47
Fri, 04 Sep 2020 15:06:28 GMT

_Version update only_

## 0.1.46
Thu, 03 Sep 2020 15:09:59 GMT

_Version update only_

## 0.1.45
Wed, 02 Sep 2020 23:01:13 GMT

_Version update only_

## 0.1.44
Wed, 02 Sep 2020 15:10:17 GMT

_Version update only_

## 0.1.43
Thu, 27 Aug 2020 11:27:06 GMT

_Version update only_

## 0.1.42
Tue, 25 Aug 2020 00:10:12 GMT

_Version update only_

## 0.1.41
Mon, 24 Aug 2020 07:35:20 GMT

_Version update only_

## 0.1.40
Sat, 22 Aug 2020 05:55:43 GMT

_Version update only_

## 0.1.39
Fri, 21 Aug 2020 01:21:18 GMT

_Version update only_

## 0.1.38
Thu, 20 Aug 2020 18:41:47 GMT

_Version update only_

## 0.1.37
Thu, 20 Aug 2020 15:13:53 GMT

_Version update only_

## 0.1.36
Tue, 18 Aug 2020 23:59:42 GMT

_Version update only_

## 0.1.35
Tue, 18 Aug 2020 03:03:24 GMT

_Version update only_

## 0.1.34
Mon, 17 Aug 2020 05:31:53 GMT

_Version update only_

## 0.1.33
Mon, 17 Aug 2020 04:53:23 GMT

_Version update only_

## 0.1.32
Thu, 13 Aug 2020 09:26:40 GMT

_Version update only_

## 0.1.31
Thu, 13 Aug 2020 04:57:38 GMT

_Version update only_

## 0.1.30
Wed, 12 Aug 2020 00:10:05 GMT

### Patches

- Updated project to build with Heft

## 0.1.29
Wed, 05 Aug 2020 18:27:32 GMT

_Version update only_

## 0.1.28
Fri, 03 Jul 2020 15:09:04 GMT

_Version update only_

## 0.1.27
Fri, 03 Jul 2020 05:46:42 GMT

_Version update only_

## 0.1.26
Sat, 27 Jun 2020 00:09:38 GMT

_Version update only_

## 0.1.25
Fri, 26 Jun 2020 22:16:39 GMT

_Version update only_

## 0.1.24
Thu, 25 Jun 2020 06:43:34 GMT

_Version update only_

## 0.1.23
Wed, 24 Jun 2020 09:50:48 GMT

_Version update only_

## 0.1.22
Wed, 24 Jun 2020 09:04:28 GMT

_Version update only_

## 0.1.21
Mon, 15 Jun 2020 22:17:18 GMT

_Version update only_

## 0.1.20
Fri, 12 Jun 2020 09:19:21 GMT

_Version update only_

## 0.1.19
Wed, 10 Jun 2020 20:48:30 GMT

_Version update only_

## 0.1.18
Mon, 01 Jun 2020 08:34:17 GMT

_Version update only_

## 0.1.17
Sat, 30 May 2020 02:59:54 GMT

_Version update only_

## 0.1.16
Thu, 28 May 2020 05:59:02 GMT

_Version update only_

## 0.1.15
Wed, 27 May 2020 05:15:11 GMT

_Version update only_

## 0.1.14
Tue, 26 May 2020 23:00:25 GMT

_Version update only_

## 0.1.13
Fri, 22 May 2020 15:08:43 GMT

_Version update only_

## 0.1.12
Thu, 21 May 2020 23:09:44 GMT

_Version update only_

## 0.1.11
Thu, 21 May 2020 15:42:00 GMT

_Version update only_

## 0.1.10
Tue, 19 May 2020 15:08:19 GMT

_Version update only_

## 0.1.9
Fri, 15 May 2020 08:10:59 GMT

_Version update only_

## 0.1.8
Wed, 06 May 2020 08:23:45 GMT

_Version update only_

## 0.1.7
Sat, 02 May 2020 00:08:16 GMT

_Version update only_

## 0.1.6
Wed, 08 Apr 2020 04:07:33 GMT

_Version update only_

## 0.1.5
Fri, 03 Apr 2020 15:10:15 GMT

_Version update only_

## 0.1.4
Sun, 29 Mar 2020 00:04:12 GMT

_Version update only_

## 0.1.3
Sat, 28 Mar 2020 00:37:16 GMT

_Version update only_

## 0.1.2
Wed, 18 Mar 2020 15:07:47 GMT

_Version update only_

## 0.1.1
Tue, 17 Mar 2020 23:55:58 GMT

### Patches

- Replace dependencies whose NPM scope was renamed from `@microsoft` to `@rushstack`

## 0.1.0
Thu, 12 Mar 2020 15:08:44 GMT

### Minor changes

- Initial implementation.

