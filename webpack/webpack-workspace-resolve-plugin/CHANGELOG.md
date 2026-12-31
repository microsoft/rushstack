# Change Log - @rushstack/webpack-workspace-resolve-plugin

This log was last generated on Thu, 31 Dec 2026 01:20:09 GMT and should not be manually modified.

## 0.7.3
Thu, 31 Dec 2026 01:20:09 GMT

_Version update only_

## 0.7.2
Wed, 30 Dec 2026 00:16:39 GMT

_Version update only_

## 0.7.1
Mon, 21 Dec 2026 01:01:45 GMT

_Version update only_

## 0.7.0
Fri, 18 Dec 2026 12:01:13 GMT

### Minor changes

- Support version 2 resolver caches for package-root links and preserve nested package scopes regardless of cache order. An unnamed package.json blocks the enclosing package's implicit self-reference but still allows normal node_modules resolution. Upgrade the webpack plugin before generating version 2 caches.

## 0.6.35
Tue, 15 Dec 2026 06:04:48 GMT

_Version update only_

## 0.6.34
Wed, 09 Dec 2026 01:19:41 GMT

_Version update only_

## 0.6.33
Fri, 27 Nov 2026 02:53:51 GMT

_Version update only_

## 0.6.32
Fri, 30 Oct 2026 21:34:21 GMT

_Version update only_

## 0.6.31
Tue, 27 Oct 2026 00:20:25 GMT

_Version update only_

## 0.6.30
Tue, 06 Oct 2026 00:04:37 GMT

_Version update only_

## 0.6.29
Mon, 28 Sep 2026 20:08:27 GMT

_Version update only_

## 0.6.28
Tue, 22 Sep 2026 17:35:41 GMT

_Version update only_

## 0.6.27
Mon, 14 Sep 2026 22:42:32 GMT

_Version update only_

## 0.6.26
Sat, 05 Sep 2026 00:15:08 GMT

_Version update only_

## 0.6.25
Fri, 21 Aug 2026 15:16:34 GMT

_Version update only_

## 0.6.24
Thu, 20 Aug 2026 00:16:38 GMT

_Version update only_

## 0.6.23
Fri, 14 Aug 2026 00:18:07 GMT

_Version update only_

## 0.6.22
Tue, 21 Jul 2026 02:53:23 GMT

_Version update only_

## 0.6.21
Fri, 17 Jul 2026 00:16:00 GMT

_Version update only_

## 0.6.20
Thu, 16 Jul 2026 00:16:13 GMT

_Version update only_

## 0.6.19
Sat, 13 Jun 2026 00:16:19 GMT

_Version update only_

## 0.6.18
Mon, 08 Jun 2026 15:15:50 GMT

_Version update only_

## 0.6.17
Mon, 20 Apr 2026 23:31:13 GMT

_Version update only_

## 0.6.16
Mon, 20 Apr 2026 15:15:24 GMT

_Version update only_

## 0.6.15
Sat, 18 Apr 2026 03:47:10 GMT

_Version update only_

## 0.6.14
Sat, 18 Apr 2026 00:15:17 GMT

_Version update only_

## 0.6.13
Fri, 17 Apr 2026 15:14:57 GMT

_Version update only_

## 0.6.12
Fri, 10 Apr 2026 22:46:34 GMT

_Version update only_

## 0.6.11
Thu, 09 Apr 2026 00:15:07 GMT

_Version update only_

## 0.6.10
Sat, 04 Apr 2026 00:14:00 GMT

_Version update only_

## 0.6.9
Wed, 01 Apr 2026 15:13:38 GMT

_Version update only_

## 0.6.8
Tue, 31 Mar 2026 15:14:15 GMT

_Version update only_

## 0.6.7
Mon, 09 Mar 2026 15:14:08 GMT

_Version update only_

## 0.6.6
Wed, 25 Feb 2026 21:39:42 GMT

_Version update only_

## 0.6.5
Wed, 25 Feb 2026 00:34:30 GMT

_Version update only_

## 0.6.4
Tue, 24 Feb 2026 01:13:27 GMT

_Version update only_

## 0.6.3
Mon, 23 Feb 2026 00:42:21 GMT

_Version update only_

## 0.6.2
Fri, 20 Feb 2026 16:14:49 GMT

_Version update only_

## 0.6.1
Fri, 20 Feb 2026 00:15:04 GMT

### Patches

- Add `"node"` condition before `"import"` in the `"exports"` map so that Node.js uses the CJS output (which handles extensionless imports), while bundlers still use ESM via `"import"`. Fixes https://github.com/microsoft/rushstack/issues/5644.

## 0.6.0
Thu, 19 Feb 2026 00:04:53 GMT

### Minor changes

- Normalize package layout. CommonJS is now under `lib-commonjs`, DTS is now under `lib-dts`, and ESM is now under `lib-esm`. Imports to `lib` still work as before, handled by the `"exports"` field in `package.json`.

## 0.5.14
Sat, 07 Feb 2026 01:13:26 GMT

_Version update only_

## 0.5.13
Wed, 04 Feb 2026 20:42:47 GMT

_Version update only_

## 0.5.12
Wed, 04 Feb 2026 16:13:27 GMT

_Version update only_

## 0.5.11
Fri, 30 Jan 2026 01:16:13 GMT

_Version update only_

## 0.5.10
Thu, 08 Jan 2026 01:12:30 GMT

_Version update only_

## 0.5.9
Wed, 07 Jan 2026 01:12:25 GMT

_Version update only_

## 0.5.8
Mon, 05 Jan 2026 16:12:49 GMT

_Version update only_

## 0.5.7
Sat, 06 Dec 2025 01:12:28 GMT

_Version update only_

## 0.5.6
Fri, 21 Nov 2025 16:13:56 GMT

_Version update only_

## 0.5.5
Wed, 12 Nov 2025 01:12:56 GMT

_Version update only_

## 0.5.4
Tue, 04 Nov 2025 08:15:15 GMT

_Version update only_

## 0.5.3
Fri, 24 Oct 2025 00:13:38 GMT

_Version update only_

## 0.5.2
Wed, 22 Oct 2025 00:57:54 GMT

_Version update only_

## 0.5.1
Wed, 08 Oct 2025 00:13:29 GMT

_Version update only_

## 0.5.0
Fri, 03 Oct 2025 20:10:00 GMT

### Minor changes

- Normalize import of builtin modules to use the `node:` protocol.

## 0.4.32
Tue, 30 Sep 2025 23:57:45 GMT

_Version update only_

## 0.4.31
Tue, 30 Sep 2025 20:33:51 GMT

_Version update only_

## 0.4.30
Fri, 12 Sep 2025 15:13:07 GMT

_Version update only_

## 0.4.29
Thu, 11 Sep 2025 00:22:31 GMT

_Version update only_

## 0.4.28
Tue, 19 Aug 2025 20:45:02 GMT

_Version update only_

## 0.4.27
Fri, 01 Aug 2025 00:12:49 GMT

_Version update only_

## 0.4.26
Wed, 23 Jul 2025 20:55:57 GMT

_Version update only_

## 0.4.25
Sat, 21 Jun 2025 00:13:15 GMT

_Version update only_

## 0.4.24
Tue, 13 May 2025 20:32:55 GMT

_Version update only_

## 0.4.23
Tue, 13 May 2025 02:09:20 GMT

_Version update only_

## 0.4.22
Thu, 08 May 2025 00:11:15 GMT

_Version update only_

## 0.4.21
Thu, 01 May 2025 15:11:33 GMT

_Version update only_

## 0.4.20
Thu, 01 May 2025 00:11:12 GMT

_Version update only_

## 0.4.19
Fri, 25 Apr 2025 00:11:32 GMT

_Version update only_

## 0.4.18
Mon, 21 Apr 2025 22:24:25 GMT

_Version update only_

## 0.4.17
Thu, 17 Apr 2025 00:11:21 GMT

_Version update only_

## 0.4.16
Tue, 15 Apr 2025 15:11:58 GMT

_Version update only_

## 0.4.15
Wed, 09 Apr 2025 00:11:03 GMT

_Version update only_

## 0.4.14
Fri, 04 Apr 2025 18:34:35 GMT

_Version update only_

## 0.4.13
Tue, 25 Mar 2025 15:11:16 GMT

_Version update only_

## 0.4.12
Wed, 12 Mar 2025 22:41:36 GMT

_Version update only_

## 0.4.11
Wed, 12 Mar 2025 00:11:32 GMT

_Version update only_

## 0.4.10
Tue, 11 Mar 2025 02:12:34 GMT

_Version update only_

## 0.4.9
Tue, 11 Mar 2025 00:11:25 GMT

_Version update only_

## 0.4.8
Sat, 01 Mar 2025 05:00:09 GMT

_Version update only_

## 0.4.7
Thu, 27 Feb 2025 01:10:39 GMT

_Version update only_

## 0.4.6
Wed, 26 Feb 2025 16:11:12 GMT

_Version update only_

## 0.4.5
Sat, 22 Feb 2025 01:11:12 GMT

_Version update only_

## 0.4.4
Wed, 19 Feb 2025 18:53:48 GMT

_Version update only_

## 0.4.3
Wed, 12 Feb 2025 01:10:52 GMT

_Version update only_

## 0.4.2
Thu, 30 Jan 2025 16:10:36 GMT

_Version update only_

## 0.4.1
Thu, 30 Jan 2025 01:11:42 GMT

_Version update only_

## 0.4.0
Tue, 14 Jan 2025 01:11:21 GMT

### Minor changes

- (BREAKING CHANGE) Switch constructor to an options object. Add option to specify which webpack resolvers to apply the plugin to. Improve performance by using an object literal instead of the spread operator when updating the resolve request. Upgrade compilation target to not polyfill optional chaining.

## 0.3.20
Thu, 09 Jan 2025 01:10:10 GMT

_Version update only_

## 0.3.19
Tue, 07 Jan 2025 22:17:32 GMT

_Version update only_

## 0.3.18
Wed, 18 Dec 2024 01:11:33 GMT

### Patches

- Fix a bug with path handling on Windows. Tap hooks earlier to ensure that these plugins run before builtin behavior.

## 0.3.17
Sat, 14 Dec 2024 01:11:07 GMT

_Version update only_

## 0.3.16
Mon, 09 Dec 2024 20:31:43 GMT

_Version update only_

## 0.3.15
Tue, 03 Dec 2024 16:11:08 GMT

_Version update only_

## 0.3.14
Sat, 23 Nov 2024 01:18:55 GMT

_Version update only_

## 0.3.13
Fri, 22 Nov 2024 01:10:43 GMT

_Version update only_

## 0.3.12
Thu, 24 Oct 2024 00:15:48 GMT

_Version update only_

## 0.3.11
Mon, 21 Oct 2024 18:50:10 GMT

_Version update only_

## 0.3.10
Thu, 17 Oct 2024 20:25:42 GMT

_Version update only_

## 0.3.9
Thu, 17 Oct 2024 08:35:06 GMT

_Version update only_

## 0.3.8
Tue, 15 Oct 2024 00:12:31 GMT

_Version update only_

## 0.3.7
Thu, 03 Oct 2024 15:11:00 GMT

_Version update only_

## 0.3.6
Wed, 02 Oct 2024 00:11:19 GMT

### Patches

- Ensure compatibility with webpack 5.95.0

## 0.3.5
Tue, 01 Oct 2024 00:11:28 GMT

_Version update only_

## 0.3.4
Mon, 30 Sep 2024 15:12:19 GMT

_Version update only_

## 0.3.3
Fri, 13 Sep 2024 00:11:43 GMT

_Version update only_

## 0.3.2
Tue, 10 Sep 2024 20:08:11 GMT

_Version update only_

## 0.3.1
Thu, 29 Aug 2024 00:11:32 GMT

### Patches

- Fix description file resolution after cross-package import.

## 0.3.0
Wed, 28 Aug 2024 00:11:41 GMT

### Minor changes

- Expect the base path to be part of the resolver cache file.

## 0.2.0
Tue, 27 Aug 2024 15:12:33 GMT

### Minor changes

- Support hierarchical `node_modules` folders.

## 0.1.2
Mon, 26 Aug 2024 02:00:11 GMT

### Patches

- Fix bug caused by mutating resolver request object.

## 0.1.1
Wed, 21 Aug 2024 05:43:04 GMT

_Version update only_

## 0.1.0
Fri, 16 Aug 2024 00:11:49 GMT

### Minor changes

- Add plugin for more efficient import resolution in a monorepo with known structure. Optimizes lookup of the relevant `package.json` for a given path, and lookup of npm dependencies of the containing package.

